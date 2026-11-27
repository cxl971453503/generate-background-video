import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createRequire,
  registerHooks,
  syncBuiltinESMExports,
} from "node:module";
import {
  mkdtemp,
  mkdir,
  copyFile,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RenderInternals } from "@remotion/renderer";
import { PNG } from "pngjs";

const sandbox = await mkdtemp(join(tmpdir(), "loop-studio-recovery-"));
const paths = { userData: sandbox, videos: join(sandbox, "videos") };
const workspacePath = join(sandbox, "workspace", "workspace.json");
const root = join(paths.videos, "Loop Studio");
const nativeFs = createRequire(import.meta.url)("node:fs/promises");
const nativeRename = rename;
const electronStub = `data:text/javascript,${encodeURIComponent(
  `export const app = {getPath: (name) => (${JSON.stringify(paths)})[name]};
   export const nativeImage = {}, safeStorage = {};`,
)}`;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "electron")
      return { url: electronStub, shortCircuit: true };
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith("."))
        throw error;
      return nextResolve(specifier + ".ts", context);
    }
  },
});
const readWorkspace = async () =>
  JSON.parse(await readFile(workspacePath, "utf8"));

function failRenameTo(destination) {
  nativeFs.rename = async (source, target) => {
    if (target === destination)
      throw Object.assign(new Error(`模拟写入被拒绝：${target}`), {
        code: "EACCES",
      });
    await nativeRename(source, target);
  };
  syncBuiltinESMExports();
}

function restoreRename() {
  nativeFs.rename = nativeRename;
  syncBuiltinESMExports();
}

try {
  const artifacts = await import("../src/main/render-export.ts");
  const media = await import("../src/main/render-export-media.ts");
  const store = await import("../src/main/workspace-store.ts");
  const service = await import("../src/main/render-service.ts");
  const expected = { width: 64, height: 64, fps: 30, durationSeconds: 5 };
  const fixture = join(sandbox, "fixture.mp4");
  const framePath = join(sandbox, "frame.png");
  const frame = new PNG({ width: expected.width, height: expected.height });
  frame.data.fill(255);
  await writeFile(framePath, PNG.sync.write(frame));
  await RenderInternals.callFf({
    bin: "ffmpeg",
    args: [
      "-hide_banner",
      "-loglevel",
      "error",
      "-loop",
      "1",
      "-framerate",
      "30",
      "-i",
      framePath,
      "-t",
      "5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      fixture,
    ],
    indent: false,
    logLevel: "error",
    binariesDirectory: null,
    cancelSignal: undefined,
  });

  const workspace = await store.createSongTask("恢复测试");
  const task = workspace.tasks[0];
  const song = { jobId: randomUUID(), taskId: task.id };
  const songJob = {
    id: song.jobId,
    songTaskId: song.taskId,
    styleOptionId: randomUUID(),
    status: "validating",
    progress: 99,
    exportParent: join("测试曲目", task.id),
  };
  task.renderJobs.push(songJob);
  const promptJob = {
    id: randomUUID(),
    status: "validating",
    progress: 98,
    exportParent: "Prompt Videos",
  };
  await store.saveWorkspace(workspace);

  const songParent = join(root, songJob.exportParent);
  const songPart = await artifacts.prepareExport(
    songParent,
    {
      ...song,
      videoName: "song.mp4",
      resourceName: "song.mp4",
      media: expected,
      tags: [],
    },
    (path) => ({
      "visual_spec.json": { example: true, omittedField: undefined },
      "meta.json": {
        jobId: song.jobId,
        specPath: path.replace(/\.mp4$/, ".visual_spec.json"),
      },
      "audiomap.json": undefined,
    }),
  );
  await copyFile(fixture, songPart);
  const songDirs = artifacts.exportDirectories(songParent, song.jobId);
  failRenameTo(join(songDirs.staged, "song.mp4"));
  await assert.rejects(
    artifacts.finishEncoding(songParent, song, media.validateEncodedVideo),
    /EACCES|模拟/,
  );
  restoreRename();
  assert.equal(
    (
      await artifacts.inspectExport(songParent, song, () =>
        assert.fail("已编码凭据应直接复用"),
      )
    ).stage,
    "encoded",
  );
  assert.equal(await artifacts.statIfPresent(songDirs.published), undefined);
  const blockedSidecar = join(songDirs.staged, "song.meta.json");
  await mkdir(blockedSidecar);
  await service.resumeQueuedRenderJobs();
  assert.equal(
    (await readWorkspace()).tasks[0].renderJobs[0].status,
    "validating",
  );
  assert.match(
    service
      .getRenderRecoveryIssues()
      .find((issue) => issue.jobId === song.jobId).message,
    /song\.meta\.json/,
  );
  await rmdir(blockedSidecar);
  await service.retryRenderRecovery(song.jobId);
  const savedSong = (await readWorkspace()).tasks[0].renderJobs[0];
  assert.equal(savedSong.status, "completed");
  assert.equal(savedSong.resourceId, song.jobId);
  const songMeta = JSON.parse(
    await readFile(join(songDirs.published, "song.meta.json"), "utf8"),
  );
  assert.equal(
    songMeta.specPath,
    join(songDirs.published, "song.visual_spec.json"),
  );

  const afterSong = await readWorkspace();
  afterSong.promptVideoJobs.push(promptJob);
  await store.saveWorkspace(afterSong);
  const prompt = { jobId: promptJob.id };
  const promptParent = join(root, promptJob.exportParent);
  const promptPart = await artifacts.prepareExport(
    promptParent,
    {
      ...prompt,
      videoName: "prompt.mp4",
      resourceName: "prompt.mp4",
      media: expected,
      tags: [],
    },
    () => ({}),
  );
  await copyFile(fixture, promptPart);
  const promptEncoded = await artifacts.inspectExport(
    promptParent,
    prompt,
    media.inspectUnmarkedVideo,
  );
  assert.equal(promptEncoded.stage, "encoded");
  const promptExport = await artifacts.publishExport(
    promptParent,
    promptEncoded,
    () => {},
  );
  failRenameTo(workspacePath);
  await assert.rejects(store.commitRenderedExport(promptExport), /模拟/);
  assert.equal(
    (await readWorkspace()).resources.some(
      (item) => item.sourceJobId === prompt.jobId,
    ),
    false,
  );
  const resourcePath = join(
    sandbox,
    "workspace",
    "resources",
    "rendered",
    prompt.jobId + ".mp4",
  );
  await artifacts.verifyDigest(resourcePath, promptExport.video);
  restoreRename();
  const restarted = await import("../src/main/render-service.ts?restart");
  await restarted.resumeQueuedRenderJobs();
  await restarted.resumeQueuedRenderJobs();
  const savedPrompt = await readWorkspace();
  assert.equal(savedPrompt.promptVideoJobs[0].status, "completed");
  assert.equal(savedPrompt.promptVideoJobs[0].resourceId, prompt.jobId);
  assert.equal(
    savedPrompt.resources.filter((item) => item.sourceJobId === prompt.jobId)
      .length,
    1,
  );
  assert.equal(
    (await readdir(join(sandbox, "workspace", "resources", "rendered"))).length,
    2,
  );

  const large = { jobId: randomUUID() };
  const largePath = join(sandbox, "large.mp4");
  await copyFile(fixture, largePath);
  await truncate(largePath, 300 * 1024 * 1024 + 1);
  const cancelId = randomUUID();
  savedPrompt.promptVideoJobs.push(
    { id: large.jobId, status: "validating" },
    { id: cancelId, status: "queued" },
  );
  await store.saveWorkspace(savedPrompt);
  const largeResult = await store.commitRenderedExport({
    ...large,
    media: expected,
    video: { size: (await stat(largePath)).size, sha256: "0".repeat(64) },
    resourceId: large.jobId,
    outputPath: largePath,
    resourceName: "large.mp4",
    tags: [],
  });
  assert.equal(
    largeResult.promptVideoJobs.find((item) => item.id === large.jobId)
      .libraryStatus,
    "skipped_size_limit",
  );
  assert.equal(largeResult.resources.length, 2);
  assert.equal((await stat(largePath)).size, 300 * 1024 * 1024 + 1);

  failRenameTo(workspacePath);
  await service.cancelPromptVideoJob(cancelId);
  const terminalPath = join(
    sandbox,
    "workspace",
    "recovery",
    cancelId + ".json",
  );
  assert.equal(
    JSON.parse(await readFile(terminalPath, "utf8")).status,
    "cancelled",
  );
  assert.equal(
    (await readWorkspace()).promptVideoJobs.find((item) => item.id === cancelId)
      .status,
    "queued",
  );
  assert.match(
    service.getRenderRecoveryIssues().find((issue) => issue.jobId === cancelId)
      .message,
    /终态待保存/,
  );
  restoreRename();
  await restarted.resumeQueuedRenderJobs();
  await service.retryRenderRecovery(cancelId);
  assert.equal(
    (await readWorkspace()).promptVideoJobs.find((item) => item.id === cancelId)
      .status,
    "cancelled",
  );
  assert.equal(await artifacts.statIfPresent(terminalPath), undefined);
  assert.deepEqual(service.getRenderRecoveryIssues(), []);

  const beforeFailure = await readWorkspace();
  const failedId = randomUUID();
  beforeFailure.tasks[0].renderJobs.push({
    ...songJob,
    id: failedId,
    status: "rendering",
    logs: [],
  });
  await store.saveWorkspace(beforeFailure);
  const failedRecord = join(
    sandbox,
    "workspace",
    "recovery",
    failedId + ".json",
  );
  await artifacts.writeAtomicJson(failedRecord, {
    status: "failed",
    error: "模拟编码失败",
  });
  failRenameTo(workspacePath);
  await restarted.resumeQueuedRenderJobs();
  assert.equal(
    (await readWorkspace()).tasks[0].renderJobs.find(
      ({ id }) => id === failedId,
    ).status,
    "rendering",
  );
  assert.ok(
    restarted.getRenderRecoveryIssues().some(({ jobId }) => jobId === failedId),
  );
  restoreRename();
  await restarted.retryRenderRecovery(failedId);
  const failedJob = (await readWorkspace()).tasks[0].renderJobs.find(
    ({ id }) => id === failedId,
  );
  assert.equal(failedJob.status, "failed");
  assert.match(failedJob.logs.at(-1).message, /模拟编码失败/);
  assert.equal(await artifacts.statIfPresent(failedRecord), undefined);
  console.log("导出恢复验证通过");
} finally {
  restoreRename();
  hooks.deregister();
  await rm(sandbox, { recursive: true, force: true });
}
