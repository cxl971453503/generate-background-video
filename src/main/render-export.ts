import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { fingerprintFile } from "./frozen-render";

const fileName = z.string().regex(/^[\p{L}\p{N}_-]+\.mp4$/u);
const digestSchema = z.object({
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const mediaSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  durationSeconds: z.number().positive(),
});
const sidecarSuffixes = [
  "visual_spec.json",
  "audiomap.json",
  "emotion_profile.json",
  "meta.json",
] as const;
const intentSchema = z.object({
  version: z.literal(1),
  jobId: z.uuid(),
  taskId: z.uuid().optional(),
  resourceId: z.uuid(),
  videoName: fileName,
  resourceName: fileName,
  media: mediaSchema,
  tags: z.array(z.string()),
  prompt: z.string().optional(),
  sidecars: z.partialRecord(z.enum(sidecarSuffixes), z.json()),
});
const encodedSchema = z.object({
  video: digestSchema,
  media: mediaSchema,
});
const manifestSchema = z.object({
  version: z.literal(1),
  jobId: z.uuid(),
  resourceId: z.uuid(),
  files: z.record(z.string(), digestSchema),
});

export type ExportTarget = { jobId: string; taskId?: string };
type ExportIntent = z.infer<typeof intentSchema>;
export type VideoDigest = z.infer<typeof digestSchema>;
export type ExportMedia = z.infer<typeof mediaSchema>;
type Encoded = z.infer<typeof encodedSchema>;
export type PublishedExport = ExportTarget & {
  outputPath: string;
  resourceId: string;
  resourceName: string;
  tags: string[];
  prompt?: string;
  video: VideoDigest;
  media: ExportMedia;
};

export function exportDirectories(parent: string, jobId: string) {
  if (!z.uuid().safeParse(jobId).success) throw new Error("导出作业 ID 无效");
  return {
    staged: join(parent, ".staging", jobId),
    published: join(parent, jobId),
  };
}

export async function statIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/** 用户删除导出时保留归档目录中手动加入的其他文件。 */
export async function removePublishedExport(outputPath: string) {
  const directory = dirname(outputPath);
  const base = outputPath.slice(0, -4);
  for (const path of [
    outputPath,
    ...sidecarSuffixes.map((suffix) => `${base}.${suffix}`),
    ...["intent.json", "encoded.json", "manifest.json"].map((name) =>
      join(directory, name),
    ),
  ]) {
    await rm(path, { force: true });
  }
  try {
    await rmdir(directory);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST")
      throw error;
  }
}

export async function digestFile(path: string): Promise<VideoDigest> {
  const file = await lstat(path);
  if (!file.isFile() || !file.size)
    throw new Error(`文件为空或类型无效：${path}`);
  return { size: file.size, sha256: await fingerprintFile(path) };
}

export async function verifyDigest(path: string, expected: VideoDigest) {
  const actual = await digestFile(path);
  if (actual.size !== expected.size || actual.sha256 !== expected.sha256)
    throw new Error(`导出文件校验失败：${path}`);
}

export async function syncFile(path: string) {
  const file = await open(path, "r+");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function syncDirectory(path: string) {
  if (process.platform === "win32") return;
  const directory = await open(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function writeAtomicJson(path: string, data: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx");
    try {
      await file.writeFile(JSON.stringify(data, null, 2), "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    await syncDirectory(dirname(path));
  } catch (error) {
    await rm(temporary, { force: true }).catch((cleanupError) => {
      console.error("清理未提交的 JSON 临时文件失败", temporary, cleanupError);
    });
    throw error;
  }
}

async function readJson<T>(path: string, schema: z.ZodType<T>) {
  const file = await statIfPresent(path);
  if (!file) return undefined;
  if (!file.isFile()) throw new Error(`导出凭据类型无效：${path}`);
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    throw new Error(`无法读取导出凭据：${path}（${String(error)}）`, {
      cause: error,
    });
  }
}

function validateIntent(intent: ExportIntent, target: ExportTarget) {
  if (
    intent.jobId !== target.jobId ||
    intent.taskId !== target.taskId ||
    intent.resourceId !== intent.jobId ||
    (target.taskId &&
      (!intent.sidecars["visual_spec.json"] || !intent.sidecars["meta.json"]))
  ) {
    throw new Error(`导出凭据与作业不匹配：${target.jobId}`);
  }
}

function sidecarFiles(intent: ExportIntent) {
  const base = intent.videoName.slice(0, -4);
  return sidecarSuffixes.flatMap((suffix) =>
    intent.sidecars[suffix] === undefined
      ? []
      : [{ name: `${base}.${suffix}`, content: intent.sidecars[suffix] }],
  );
}

export async function prepareExport(
  parent: string,
  input: Omit<ExportIntent, "version" | "resourceId" | "sidecars">,
  sidecars: (outputPath: string) => Record<string, unknown>,
) {
  const { staged, published } = exportDirectories(parent, input.jobId);
  if (await statIfPresent(published))
    throw new Error(`最终导出目录已存在：${published}`);
  const intent = intentSchema.parse({
    ...input,
    version: 1,
    resourceId: input.jobId,
    sidecars: JSON.parse(
      JSON.stringify(sidecars(join(published, input.videoName))),
    ),
  });
  validateIntent(intent, input);
  await mkdir(dirname(staged), { recursive: true });
  await mkdir(staged);
  await writeAtomicJson(join(staged, "intent.json"), intent);
  return join(staged, "video.part.mp4");
}

async function recordEncoded(
  staged: string,
  candidate: string,
  media: ExportMedia,
) {
  await syncFile(candidate);
  const encoded = {
    video: await digestFile(candidate),
    media: mediaSchema.parse(media),
  };
  await writeAtomicJson(join(staged, "encoded.json"), encoded);
  return encoded;
}

function publishedResult(
  directory: string,
  intent: ExportIntent,
  encoded: Encoded,
): PublishedExport {
  return {
    jobId: intent.jobId,
    taskId: intent.taskId,
    resourceId: intent.resourceId,
    resourceName: intent.resourceName,
    outputPath: join(directory, intent.videoName),
    tags: intent.tags,
    prompt: intent.prompt,
    ...encoded,
  };
}

export type ExportInspection =
  | { stage: "missing" }
  | { stage: "incomplete"; staged: string; truncated: boolean }
  | { stage: "encoded"; staged: string; intent: ExportIntent; encoded: Encoded }
  | { stage: "published"; result: PublishedExport };

export async function inspectExport(
  parent: string,
  target: ExportTarget,
  inspectUnmarked: (
    path: string,
    expected: ExportMedia,
  ) => Promise<ExportMedia | null>,
): Promise<ExportInspection> {
  const { staged, published } = exportDirectories(parent, target.jobId);
  const finalDirectory = await statIfPresent(published);
  const directory = finalDirectory ? published : staged;
  const entry = finalDirectory ?? (await statIfPresent(staged));
  if (!entry) return { stage: "missing" };
  if (!entry.isDirectory()) throw new Error(`导出目录类型无效：${directory}`);
  const intent = await readJson(join(directory, "intent.json"), intentSchema);
  if (!intent) {
    if (
      !finalDirectory &&
      (await readdir(staged)).every((name) =>
        /^intent\.json\.[a-f0-9-]{36}\.tmp$/i.test(name),
      )
    )
      return { stage: "incomplete", staged, truncated: false };
    throw new Error(`导出目录缺少 intent.json：${directory}`);
  }
  validateIntent(intent, target);
  let encoded = await readJson(join(directory, "encoded.json"), encodedSchema);
  if (
    encoded &&
    (encoded.media.width !== intent.media.width ||
      encoded.media.height !== intent.media.height ||
      encoded.media.fps !== intent.media.fps ||
      Math.abs(encoded.media.durationSeconds - intent.media.durationSeconds) >
        1 / intent.media.fps + 0.001)
  )
    throw new Error(`已编码视频的规格凭据与导出意图不匹配：${directory}`);
  if (finalDirectory) {
    const manifest = await readJson(
      join(directory, "manifest.json"),
      manifestSchema,
    );
    const expectedNames = [
      intent.videoName,
      ...sidecarFiles(intent).map(({ name }) => name),
    ];
    if (
      !encoded ||
      !manifest ||
      manifest.jobId !== intent.jobId ||
      manifest.resourceId !== intent.resourceId ||
      Object.keys(manifest.files).length !== expectedNames.length ||
      manifest.files[intent.videoName]?.sha256 !== encoded.video.sha256 ||
      manifest.files[intent.videoName]?.size !== encoded.video.size
    ) {
      throw new Error(`最终导出目录缺少有效清单：${directory}`);
    }
    for (const name of expectedNames) {
      const digest = manifest.files[name];
      if (!digest) throw new Error(`清单缺少必需文件：${name}`);
      await verifyDigest(join(directory, name), digest);
    }
    return {
      stage: "published",
      result: publishedResult(directory, intent, encoded),
    };
  }

  const videoPath = join(staged, intent.videoName);
  const partPath = join(staged, "video.part.mp4");
  const video = await statIfPresent(videoPath);
  const part = await statIfPresent(partPath);
  if ((video && !video.isFile()) || (part && !part.isFile()) || (video && part))
    throw new Error(`暂存目录中的视频文件冲突：${staged}`);
  if (!video && !part) {
    if (encoded) throw new Error(`暂存目录中的已编码视频缺失：${staged}`);
    return { stage: "incomplete", staged, truncated: false };
  }
  const candidate = video ? videoPath : partPath;
  if (encoded) {
    await verifyDigest(candidate, encoded.video);
  } else {
    const media = await inspectUnmarked(candidate, intent.media);
    if (!media) return { stage: "incomplete", staged, truncated: true };
    encoded = await recordEncoded(staged, candidate, media);
  }
  if (!video) await rename(partPath, videoPath);
  return { stage: "encoded", staged, intent, encoded };
}

export async function finishEncoding(
  parent: string,
  target: ExportTarget,
  validate: (path: string, expected: ExportMedia) => Promise<ExportMedia>,
): Promise<Extract<ExportInspection, { stage: "encoded" }>> {
  const { staged } = exportDirectories(parent, target.jobId);
  const intent = await readJson(join(staged, "intent.json"), intentSchema);
  if (!intent) throw new Error(`导出缺少 intent.json：${staged}`);
  validateIntent(intent, target);
  const partPath = join(staged, "video.part.mp4");
  const encoded = await recordEncoded(
    staged,
    partPath,
    await validate(partPath, intent.media),
  );
  await rename(partPath, join(staged, intent.videoName));
  return { stage: "encoded", staged, intent, encoded };
}

export async function publishExport(
  parent: string,
  { staged, intent, encoded }: Extract<ExportInspection, { stage: "encoded" }>,
  beforePublish: () => void,
): Promise<PublishedExport> {
  const { published } = exportDirectories(parent, intent.jobId);
  const files = { [intent.videoName]: encoded.video };
  for (const { name, content } of sidecarFiles(intent)) {
    const path = join(staged, name);
    await writeAtomicJson(path, content);
    files[name] = await digestFile(path);
  }
  await writeAtomicJson(join(staged, "manifest.json"), {
    version: 1,
    jobId: intent.jobId,
    resourceId: intent.resourceId,
    files,
  });
  if (await statIfPresent(published))
    throw new Error(`最终导出目录已存在：${published}`);
  beforePublish();
  await rename(staged, published);
  await syncDirectory(parent);
  await syncDirectory(dirname(staged));
  return publishedResult(published, intent, encoded);
}
