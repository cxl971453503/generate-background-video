import { bundle } from "@remotion/bundler";
import {
  RenderInternals,
  getVideoMetadata,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { z } from "zod";
import { createServer } from "vite";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const projectRoot = resolve(".");
const temporaryDirectory = await mkdtemp(
  join(tmpdir(), "song-loop-templates-"),
);
let viteServer;
/** 使用用户系统已安装的浏览器；Remotion 未安装浏览器时使用其默认运行时。 */
async function findBrowserExecutable() {
  const candidates = [
    process.env.REMOTION_BROWSER_EXECUTABLE,
    process.env.PROGRAMFILES &&
      join(
        process.env.PROGRAMFILES,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
    process.env["PROGRAMFILES(X86)"] &&
      join(
        process.env["PROGRAMFILES(X86)"],
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
    process.env.LOCALAPPDATA &&
      join(
        process.env.LOCALAPPDATA,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
    process.env.PROGRAMFILES &&
      join(
        process.env.PROGRAMFILES,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe",
      ),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      /* 找不到此候选浏览器时继续检查后续位置。 */
    }
  }
  return undefined;
}

/** 计算两张 PNG 的平均 RGB 通道差，单位为 8 位颜色值。 */
function compareFrames(firstBuffer, lastBuffer) {
  const first = PNG.sync.read(firstBuffer);
  const last = PNG.sync.read(lastBuffer);
  if (first.width !== last.width || first.height !== last.height)
    throw new Error("首尾帧图像规格不一致");
  let difference = 0;
  for (let offset = 0; offset < first.data.length; offset += 4)
    for (let channel = 0; channel < 3; channel += 1)
      difference += Math.abs(
        first.data[offset + channel] - last.data[offset + channel],
      );
  return difference / (first.width * first.height * 3);
}

/** 计算首尾帧中 RGB 差异超过 40 的像素比例。 */
function changedPixelRatio(firstBuffer, lastBuffer) {
  const first = PNG.sync.read(firstBuffer);
  const last = PNG.sync.read(lastBuffer);
  let changed = 0;
  const pixelCount = first.width * first.height;
  for (let offset = 0; offset < first.data.length; offset += 4) {
    const maximumDifference = Math.max(
      ...[0, 1, 2].map((channel) =>
        Math.abs(first.data[offset + channel] - last.data[offset + channel]),
      ),
    );
    if (maximumDifference > 40) changed += 1;
  }
  return changed / pixelCount;
}

try {
  viteServer = await createServer({
    configFile: false,
    root: projectRoot,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  const { createDefaultVisualSpec, normalizeVisualSpec, validateVisualSpec } =
    await viteServer.ssrLoadModule("/src/shared/visual-spec.ts");
  const { resolveAudioTiming, resolveVideoTiming, getVideoPlayback } =
    await viteServer.ssrLoadModule("/src/shared/loop-timing.ts");
  const { createPromptVisualSpec } = await viteServer.ssrLoadModule(
    "/src/shared/prompt-spec.ts",
  );
  const { analyzeAudioBuffer } = await viteServer.ssrLoadModule(
    "/src/renderer/audio-analysis.ts",
  );
  const cases = [
    { name: "default", spec: createDefaultVisualSpec(15, 30) },
    {
      name: "warm-geometry",
      spec: {
        ...createDefaultVisualSpec(15, 30),
        global_palette: {
          background: "#20120D",
          primary: "#B87943",
          accent: "#F1D09B",
          mood: "warm_soft",
        },
        elements: [
          {
            type: "gradient_background",
            opacity: 1,
            motion_pattern: "sine",
            params: {
              angle_deg: 140,
              drift_amount: 0.12,
              color_slots: ["background", "primary"],
            },
          },
          {
            type: "geometry_layer",
            opacity: 0.72,
            motion_pattern: "pulse",
            params: {
              shape: "ring",
              count: 8,
              size_range: [110, 480],
              stroke_width: 5,
              fill: false,
              color_slot: "accent",
            },
          },
        ],
      },
    },
    {
      name: "dark-grid",
      spec: {
        ...createDefaultVisualSpec(15, 30),
        global_palette: {
          background: "#080A12",
          primary: "#41537D",
          accent: "#C2C9D8",
          mood: "dark_high_contrast",
        },
        elements: [
          {
            type: "gradient_background",
            opacity: 1,
            motion_pattern: "static",
            params: {
              angle_deg: 210,
              drift_amount: 0,
              color_slots: ["background", "primary"],
            },
          },
          {
            type: "grid_drift",
            opacity: 0.5,
            motion_pattern: "linear_loop",
            params: {
              cell_size: 72,
              direction: "up",
              speed: 0.5,
              line_width: 2,
              color_slot: "accent",
            },
          },
          {
            type: "light_streak",
            opacity: 0.45,
            motion_pattern: "linear_loop",
            params: {
              count: 3,
              width_range: [4, 9],
              length_range: [250, 700],
              angle_deg: 15,
              speed: 0.4,
              color_slot: "primary",
            },
          },
        ],
      },
    },
    {
      name: "path-layer",
      spec: {
        ...createDefaultVisualSpec(15, 30),
        elements: [
          {
            type: "gradient_background",
            opacity: 1,
            motion_pattern: "static",
            params: {
              angle_deg: 180,
              drift_amount: 0,
              color_slots: ["background", "primary"],
            },
          },
          {
            type: "path_layer",
            opacity: 0.65,
            motion_pattern: "drift_loop",
            params: {
              path_data: "M 0 -80 L 70 60 L -70 60 Z",
              count: 4,
              size_range: [90, 260],
              stroke_width: 4,
              fill: false,
              color_slot: "accent",
            },
          },
        ],
      },
    },
  ];
  const fixture = new PNG({ width: 2, height: 2 });
  fixture.data.fill(220);
  const fixtureUrl = `data:image/png;base64,${PNG.sync.write(fixture).toString("base64")}`;
  cases.push({
    name: "sanctuary-visible-motion",
    spec: {
      ...createDefaultVisualSpec(6, 30),
      global_palette: {
        background: "#201B18",
        primary: "#9A9185",
        accent: "#E8D5A5",
        mood: "warm_soft",
      },
      elements: [
        {
          type: "gradient_background",
          source_element_ids: ["chapel"],
          opacity: 1,
          motion_pattern: "static",
          params: {
            angle_deg: 180,
            drift_amount: 0,
            color_slots: ["background", "primary"],
          },
        },
        {
          type: "geometry_layer",
          source_element_ids: ["window-rings"],
          opacity: 0.66,
          motion_pattern: "pulse",
          params: {
            shape: "ellipse_ring",
            count: 3,
            size_range: [150, 340],
            stroke_width: 5,
            fill: false,
            color_slot: "accent",
            center_x_percent: 50,
            center_y_percent: 29,
            ellipse_ratio: 0.58,
            breath_amount: 0.15,
          },
        },
        {
          type: "particle_field",
          source_element_ids: ["window-particles"],
          opacity: 0.55,
          motion_pattern: "drift_loop",
          params: {
            count: 72,
            size_range: [1.8, 4.2],
            speed: 0.3,
            color_slot: "accent",
            center_x_percent: 50,
            center_y_percent: 29,
            spread_x_percent: 28,
            spread_y_percent: 16,
          },
        },
      ],
    },
  });
  cases.push({
    name: "image-asset",
    spec: {
      ...createDefaultVisualSpec(15, 30),
      planned_assets: [
        {
          asset_key: "fixture",
          kind: "image",
          prompt: "a neutral abstract texture",
          description: "测试图片",
          search_terms: ["测试图片"],
        },
      ],
      elements: [
        {
          type: "gradient_background",
          opacity: 1,
          motion_pattern: "static",
          params: {
            angle_deg: 180,
            drift_amount: 0,
            color_slots: ["background", "primary"],
          },
        },
        {
          type: "image_asset",
          opacity: 0.5,
          motion_pattern: "sine",
          params: {
            asset_key: "fixture",
            x_percent: 15,
            y_percent: 15,
            width_percent: 70,
            height_percent: 70,
            fit: "cover",
            corner_radius: 0,
            zoom_amount: 0.05,
          },
        },
      ],
    },
    inputProps: { assetSources: { fixture: fixtureUrl } },
  });
  const paintSpec = createPromptVisualSpec(
    "很多色彩的调色盘，多个颜色互相冲击，新的颜色仿佛被笔甩在画面上，循环播放",
    20,
  );
  cases.push({
    name: "paint-splash-prompt",
    spec: paintSpec,
  });
  cases.push({
    name: "paint-splash-line-guard",
    spec: {
      ...paintSpec,
      elements: [
        ...paintSpec.elements,
        {
          type: "light_streak",
          opacity: 0.35,
          motion_pattern: "linear_loop",
          params: {
            count: 2,
            width_range: [6, 10],
            length_range: [600, 900],
            angle_deg: 22,
            speed: 0.7,
            color_slot: "accent",
          },
        },
        {
          type: "path_layer",
          opacity: 0.35,
          motion_pattern: "static",
          params: {
            path_data: "M 0 0 L 1920 1080",
            count: 1,
            size_range: [1200, 1200],
            stroke_width: 14,
            fill: false,
            color_slot: "primary",
          },
        },
        {
          type: "grid_drift",
          opacity: 0.35,
          motion_pattern: "linear_loop",
          params: {
            cell_size: 72,
            direction: "up",
            speed: 0.6,
            line_width: 5,
            color_slot: "accent",
          },
        },
        {
          type: "geometry_layer",
          opacity: 0.35,
          motion_pattern: "static",
          params: {
            shape: "line",
            count: 1,
            size_range: [300, 1200],
            stroke_width: 20,
            fill: false,
            color_slot: "primary",
          },
        },
      ],
    },
  });
  const forbiddenRandom = /Math\.random\s*\(/;
  for (const path of ["src/video"]) {
    const files = [
      "lib/loop.ts",
      "lib/seededRandom.ts",
      "lib/palette.ts",
      "lib/registry.ts",
      "Root.tsx",
      "entry.tsx",
      "compositions/LoopBackground.tsx",
      "primitives/GradientBackground.tsx",
      "primitives/ParticleField.tsx",
      "primitives/GeometryLayer.tsx",
      "primitives/PathLayer.tsx",
      "primitives/MediaAssetLayer.tsx",
      "primitives/GridDrift.tsx",
      "primitives/NoiseOverlay.tsx",
      "primitives/LightStreak.tsx",
      "primitives/RippleLayer.tsx",
      "primitives/PaintSplashLayer.tsx",
      "primitives/AudioVisualizerLayer.tsx",
    ];
    for (const file of files)
      if (
        forbiddenRandom.test(
          await readFile(join(projectRoot, path, file), "utf8"),
        )
      )
        throw new Error(`${file} 不得使用 Math.random`);
  }
  const invalid = normalizeVisualSpec({
    ...cases[0].spec,
    elements: [
      {
        type: "particle_field",
        opacity: 0.4,
        motion_pattern: "linear_loop",
        params: {
          count: 700,
          size_range: [1, 3],
          speed: 0.3,
          color_slot: "accent",
        },
      },
    ],
  });
  if (!invalid.fallback || invalid.issues.length === 0)
    throw new Error("非法视觉规格没有触发默认回退");
  const sampleRate = 16000;
  const duration = 8;
  const samples = new Float32Array(sampleRate * duration);
  for (let beatTime = 0; beatTime < duration; beatTime += 0.5) {
    const start = Math.round(beatTime * sampleRate);
    for (let offset = 0; offset < Math.round(sampleRate * 0.035); offset += 1)
      samples[start + offset] =
        Math.sin(offset * 0.72) * Math.exp(-offset / 65);
  }
  const audioMap = analyzeAudioBuffer({
    sampleRate,
    length: samples.length,
    numberOfChannels: 1,
    duration,
    getChannelData: () => samples,
  });
  if (
    audioMap.source !== "audio" ||
    audioMap.beats.length < 10 ||
    audioMap.bpm === null ||
    Math.abs(audioMap.bpm - 120) > 2
  )
    throw new Error(
      `本地音频分析冒烟测试失败：${JSON.stringify({ bpm: audioMap.bpm, beatCount: audioMap.beats.length })}`,
    );
  if (
    !audioMap.spectrum_curve?.length ||
    audioMap.spectrum_curve.some((sample) => sample.bands.length !== 16)
  )
    throw new Error("本地频谱分析冒烟测试失败");
  const audioVisualizerSpec = {
    ...createDefaultVisualSpec(15, 30),
    elements: [
      {
        type: "gradient_background",
        opacity: 1,
        motion_pattern: "static",
        params: {
          angle_deg: 180,
          drift_amount: 0,
          color_slots: ["background", "primary"],
        },
      },
      {
        type: "audio_visualizer",
        opacity: 0.9,
        motion_pattern: "audio_reactive",
        params: {
          mode: "bars",
          visual_style: "glass",
          layout: "mirror",
          bar_count: 32,
          amplitude: 0.72,
          smoothing: 0.58,
          glow: 0.72,
          texture: 0.72,
          depth: 0.68,
          color_slot: "primary",
          secondary_color_slot: "accent",
        },
      },
    ],
  };
  cases.push({
    name: "audio-visualizer",
    spec: audioVisualizerSpec,
    inputProps: { audiomap: audioMap },
  });
  cases.push({
    name: "audio-visualizer-unknown-beat",
    spec: audioVisualizerSpec,
    inputProps: {
      audiomap: {
        ...audioMap,
        beat_status: "unknown",
        bpm: null,
        bpm_confidence: null,
        beats: [],
        summary_for_llm: { ...audioMap.summary_for_llm, bpm: null },
      },
    },
  });
  const promptAudioSpec = createPromptVisualSpec("节拍频谱波形可视化", 10);
  if (
    !promptAudioSpec.elements.some(
      (element) => element.type === "audio_visualizer",
    )
  )
    throw new Error("音频可视化提示词没有选择 audio_visualizer 原语");
  if (
    promptAudioSpec.elements.some((element) => element.type === "noise_overlay")
  )
    throw new Error("音频可视化提示词意外叠加颗粒纹理");
  const promptAudioStyleSpec = createPromptVisualSpec(
    "底部胶囊柱状频谱音频可视化",
    10,
  );
  const promptAudioStyle = promptAudioStyleSpec.elements.find(
    (element) => element.type === "audio_visualizer",
  );
  if (
    promptAudioStyle?.params.visual_style !== "capsule" ||
    promptAudioStyle.params.layout !== "bottom"
  )
    throw new Error("音频可视化提示词样式没有正确映射");
  const outputDirectory = join(temporaryDirectory, "bundle");
  const serveUrl = await bundle({
    entryPoint: join(projectRoot, "src/video/entry.tsx"),
    outDir: outputDirectory,
    rootDir: projectRoot,
    enableCaching: false,
    onProgress: () => undefined,
  });
  const browserExecutable = await findBrowserExecutable();
  const results = [];
  let paintBaseFrame;
  let paintLineGuardDifference;
  let sanctuaryMotionDifference;
  for (const testCase of cases) {
    const validation = validateVisualSpec(testCase.spec);
    if (validation.issues.length)
      throw new Error(
        `${testCase.name} 视觉规格非法：${JSON.stringify(validation.issues)}`,
      );
    const inputProps = { spec: testCase.spec, ...(testCase.inputProps ?? {}) };
    const composition = await selectComposition({
      serveUrl,
      id: "LoopBackground",
      inputProps,
      browserExecutable,
    });
    if (
      composition.durationInFrames !==
      Math.round(testCase.spec.duration_seconds * testCase.spec.fps)
    )
      throw new Error(`${testCase.name} 合成时长与规格不一致`);
    const [first, last] = await Promise.all([
      renderStill({
        serveUrl,
        composition,
        inputProps,
        frame: 0,
        imageFormat: "png",
        output: null,
        browserExecutable,
      }),
      renderStill({
        serveUrl,
        composition,
        inputProps,
        frame: composition.durationInFrames - 1,
        imageFormat: "png",
        output: null,
        browserExecutable,
      }),
    ]);
    if (!first.buffer || !last.buffer)
      throw new Error(`${testCase.name} 无法生成首尾帧`);
    const meanDifference = compareFrames(first.buffer, last.buffer);
    if (meanDifference >= 2)
      throw new Error(
        `${testCase.name} 循环首尾帧 MAE 超标：${meanDifference.toFixed(3)}/255`,
      );
    if (testCase.name === "sanctuary-visible-motion") {
      const middle = await renderStill({
        serveUrl,
        composition,
        inputProps,
        frame: 45,
        imageFormat: "png",
        output: null,
        browserExecutable,
      });
      if (!middle.buffer) throw new Error("窗光动效中间帧无法生成");
      sanctuaryMotionDifference = compareFrames(first.buffer, middle.buffer);
      if (sanctuaryMotionDifference < 0.01)
        throw new Error(
          `窗光动效可见变化不足：MAE ${sanctuaryMotionDifference.toFixed(4)}/255`,
        );
    }
    if (testCase.name === "paint-splash-prompt") paintBaseFrame = first.buffer;
    if (testCase.name === "paint-splash-line-guard") {
      if (!paintBaseFrame) throw new Error("颜料线条回归检查没有基准帧");
      paintLineGuardDifference = compareFrames(paintBaseFrame, first.buffer);
      if (paintLineGuardDifference > 0)
        throw new Error(
          `颜料主题屏蔽线条失败：基准帧差异 ${paintLineGuardDifference.toFixed(4)}/255`,
        );
    }
    results.push({
      name: testCase.name,
      frames: composition.durationInFrames,
      meanFrameDifference: Number(meanDifference.toFixed(4)),
    });
  }
  const schemaChecks = await viteServer.ssrLoadModule(
    "/src/shared/visual-spec.ts",
  );
  if (
    !JSON.stringify(z.toJSONSchema(schemaChecks.visualSpecSchema)).includes(
      "confidence",
    )
  )
    throw new Error("视觉规格 JSON Schema 未能导出给模型提示词");
  const invalidParams = {
    ...cases[0].spec,
    elements: [
      {
        type: "particle_field",
        opacity: 0.4,
        motion_pattern: "linear_loop",
        params: {
          count: 700,
          size_range: [1, 3],
          speed: 0.3,
          color_slot: "accent",
        },
      },
    ],
  };
  if (schemaChecks.visualSpecSchema.safeParse(invalidParams).success)
    throw new Error("视觉规格主 Schema 未拦截超出范围的原语参数");
  const wrongMotion = {
    ...cases[0].spec,
    elements: [
      {
        type: "gradient_background",
        opacity: 1,
        motion_pattern: "vortex_loop",
        params: {
          angle_deg: 90,
          drift_amount: 0.2,
          color_slots: ["background", "primary"],
        },
      },
    ],
  };
  if (schemaChecks.visualSpecSchema.safeParse(wrongMotion).success)
    throw new Error("视觉规格主 Schema 未拦截当前原语不支持的运动模式");
  const incompleteSpec = { ...cases[0].spec };
  delete incompleteSpec.confidence;
  if (schemaChecks.visualSpecSchema.safeParse(incompleteSpec).success)
    throw new Error("视觉规格 Schema 未要求置信度");
  const outputPath = join(temporaryDirectory, "template-smoke-test.mp4");
  const testSpec = cases[0].spec;
  const inputProps = { spec: testSpec };
  const composition = await selectComposition({
    serveUrl,
    id: "LoopBackground",
    inputProps,
    browserExecutable,
  });
  await renderMedia({
    serveUrl,
    composition,
    inputProps,
    codec: "h264",
    outputLocation: outputPath,
    frameRange: [0, 59],
    crf: 24,
    concurrency: 2,
    browserExecutable,
  });
  const [outputStats, metadata] = await Promise.all([
    stat(outputPath),
    getVideoMetadata(outputPath, { logLevel: "error" }),
  ]);
  if (
    outputStats.size < 1024 ||
    metadata.codec !== "h264" ||
    metadata.width !== testSpec.resolution.width ||
    metadata.height !== testSpec.resolution.height ||
    metadata.fps !== testSpec.fps ||
    metadata.durationInSeconds !== 2
  )
    throw new Error(`MP4 模板冒烟测试规格不符：${JSON.stringify(metadata)}`);
  const videoSpec = {
    ...createDefaultVisualSpec(7, 30, { width: 320, height: 256 }),
    planned_assets: [
      {
        asset_key: "fixture_video",
        kind: "video",
        prompt: "a generated moving background video for testing",
        description: "测试视频",
        search_terms: ["测试视频"],
      },
    ],
    elements: [
      {
        type: "gradient_background",
        opacity: 1,
        motion_pattern: "static",
        params: {
          angle_deg: 180,
          drift_amount: 0,
          color_slots: ["background", "primary"],
        },
      },
      {
        type: "video_asset",
        opacity: 1,
        motion_pattern: "static",
        params: {
          asset_key: "fixture_video",
          x_percent: 0,
          y_percent: 0,
          width_percent: 100,
          height_percent: 100,
          fit: "cover",
          corner_radius: 0,
        },
      },
    ],
  };
  const videoTiming = resolveVideoTiming(
    videoSpec.loop.loop_frames,
    videoSpec.fps,
    2,
  );
  const { overlapOutputFrames } = getVideoPlayback(videoTiming);
  if (
    videoTiming.periodFrames === videoSpec.loop.loop_frames ||
    60 % videoTiming.periodFrames === 0
  )
    throw new Error("视频夹具必须覆盖源时长与素材周期不整除的情况");
  const videoInputProps = {
    assetSources: {
      fixture_video: `data:video/mp4;base64,${(await readFile(outputPath)).toString("base64")}`,
    },
    timing: {
      version: 2,
      fps: 30,
      totalFrames: 210,
      loopFrames: 210,
      audio: resolveAudioTiming(videoSpec),
      assets: {
        fixture_video: {
          kind: "video",
          resourceId: "fixture",
          fingerprint: "a".repeat(64),
          timing: videoTiming,
        },
      },
    },
  };
  const videoComposition = await selectComposition({
    serveUrl,
    id: "LoopBackground",
    inputProps: { spec: videoSpec, ...videoInputProps },
    browserExecutable,
  });
  const [videoFirst, videoLast] = await Promise.all([
    renderStill({
      serveUrl,
      composition: videoComposition,
      inputProps: { spec: videoSpec, ...videoInputProps },
      frame: 0,
      imageFormat: "png",
      output: null,
      browserExecutable,
    }),
    renderStill({
      serveUrl,
      composition: videoComposition,
      inputProps: { spec: videoSpec, ...videoInputProps },
      frame: videoComposition.durationInFrames - 1,
      imageFormat: "png",
      output: null,
      browserExecutable,
    }),
  ]);
  if (!videoFirst.buffer || !videoLast.buffer)
    throw new Error("无法渲染本地视频素材循环测试帧");
  const videoLoopMeanDifference = compareFrames(
    videoFirst.buffer,
    videoLast.buffer,
  );
  const videoLoopChangedRatio = changedPixelRatio(
    videoFirst.buffer,
    videoLast.buffer,
  );
  if (videoLoopMeanDifference >= 2 || videoLoopChangedRatio > 0.16)
    throw new Error(
      `视频素材循环接缝超标：MAE ${videoLoopMeanDifference.toFixed(3)}/255，显著变化 ${(videoLoopChangedRatio * 100).toFixed(2)}%`,
    );
  const videoFrame = async (frame) => {
    const still = await renderStill({
      serveUrl,
      composition: videoComposition,
      inputProps: { spec: videoSpec, ...videoInputProps },
      frame,
      imageFormat: "png",
      output: null,
      browserExecutable,
    });
    if (!still.buffer) throw new Error(`无法读取素材测试帧 ${frame}`);
    return still.buffer;
  };
  const [internalLeft, internalRight, mixEndLeft, mixEndRight, nextMixEnd] =
    await Promise.all(
      [
        videoTiming.periodFrames - 1,
        videoTiming.periodFrames,
        overlapOutputFrames - 1,
        overlapOutputFrames,
        videoTiming.periodFrames + overlapOutputFrames,
      ].map(videoFrame),
    );
  const internalDifference = compareFrames(internalLeft, internalRight);
  if (
    internalDifference >= 2 ||
    compareFrames(mixEndLeft, mixEndRight) >= 2 ||
    compareFrames(videoFirst.buffer, internalRight) > 0.1 ||
    compareFrames(mixEndRight, nextMixEnd) > 0.1
  )
    throw new Error(
      `视频素材内部回绕或混合出口不连续：${internalDifference.toFixed(3)}/255`,
    );
  if (compareFrames(videoFirst.buffer, mixEndRight) <= 0.1)
    throw new Error("视频素材夹具应能观察到素材播放，而非静止背景");

  const seamOutput = join(temporaryDirectory, "video-asset-loop.mp4");
  await renderMedia({
    serveUrl,
    composition: videoComposition,
    inputProps: { spec: videoSpec, ...videoInputProps },
    outputLocation: seamOutput,
    codec: "h264",
    concurrency: 2,
    browserExecutable,
  });
  const { durationInFrames } = videoComposition;
  const decodedFrameNumbers = [
    ...new Set([
      0,
      durationInFrames - 1,
      videoTiming.periodFrames - 1,
      videoTiming.periodFrames,
      overlapOutputFrames - 1,
      overlapOutputFrames,
    ]),
  ].sort((a, b) => a - b);
  const ffmpeg = RenderInternals.getExecutablePath({
    type: "ffmpeg",
    binariesDirectory: null,
    indent: false,
    logLevel: "error",
  });
  await promisify(execFile)(ffmpeg, [
    "-v",
    "error",
    "-i",
    seamOutput,
    "-fps_mode",
    "passthrough",
    "-c:v",
    "png",
    "-threads:v",
    "1",
    "-start_number",
    "0",
    join(temporaryDirectory, "decoded-seam-%03d.png"),
  ]);
  const decodedFrames = new Map(
    await Promise.all(
      decodedFrameNumbers.map(async (frame) => [
        frame,
        await readFile(
          join(
            temporaryDirectory,
            `decoded-seam-${String(frame).padStart(3, "0")}.png`,
          ),
        ),
      ]),
    ),
  );
  const encodedDifference = Math.max(
    ...[durationInFrames, videoTiming.periodFrames, overlapOutputFrames].map(
      (frame) =>
        compareFrames(
          decodedFrames.get(frame - 1),
          decodedFrames.get(frame % durationInFrames),
        ),
    ),
  );
  if (encodedDifference >= 2)
    throw new Error(
      `编码后的素材循环接缝超标：${encodedDifference.toFixed(3)}/255`,
    );
  console.log(
    JSON.stringify(
      {
        ok: true,
        validatedCases: results,
        sanctuaryVisibleMotion: {
          middleFrameDifference: Number(sanctuaryMotionDifference.toFixed(4)),
        },
        paintLineGuard: { meanFrameDifference: paintLineGuardDifference },
        videoAssetLoop: {
          meanFrameDifference: Number(videoLoopMeanDifference.toFixed(4)),
          changedPixelRatio: Number(videoLoopChangedRatio.toFixed(4)),
          internalBoundaryDifference: Number(internalDifference.toFixed(4)),
          encodedBoundaryDifference: Number(encodedDifference.toFixed(4)),
        },
        schemaValidation: "passed",
        localAudioAnalysis: {
          bpm: audioMap.bpm,
          beatCount: audioMap.beats.length,
          onsetCount: audioMap.onsets.length,
        },
        mp4: {
          codec: metadata.codec,
          width: metadata.width,
          height: metadata.height,
          fps: metadata.fps,
          seconds: metadata.durationInSeconds,
        },
        invalidSpecFallback: "passed",
      },
      null,
      2,
    ),
  );
} finally {
  await viteServer?.close();
  await rm(temporaryDirectory, { recursive: true, force: true });
}
