import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { analyzeAudioInWorker } from "./local-audio";
import {
  AudioLines,
  ArrowDown,
  ArrowUp,
  Check,
  CircleHelp,
  Copy,
  ChevronDown,
  ChevronUp,
  FileImage,
  Film,
  FolderOpen,
  Images,
  Library,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  DEFAULT_RENDER_DURATION_SECONDS,
  MAX_RENDER_DURATION_SECONDS,
  MIN_RENDER_DURATION_SECONDS,
  areFocusedProfileFieldsReviewed,
  emptySongProfile,
  getSongTaskStatus,
  profileFieldNeedsFocusedReview,
} from "../shared/domain";
import type {
  ImageProviderConfigInput,
  ImageProviderEntrySettings,
  ImageProviderKind,
  PromptVideoJob,
  RecognitionReview,
  RenderRecoveryIssue,
  SongProfile,
  SongTask,
  StyleRecommendationReview,
  StyleOption,
  VisionProviderSettings,
  WorkspaceState,
  ResourceAsset,
} from "../shared/domain";
import type { AudioMap } from "../shared/visual-spec";
import { scoreRhythmSchema } from "../shared/score-rhythm";
import type { ScoreRhythm } from "../shared/score-rhythm";
import {
  MIN_TEMPO_BPM,
  MAX_TEMPO_BPM,
  tempoUnitLabels,
  tempoUnits,
  tempoUnitSchema,
} from "../shared/song-rhythm";
import type { SongVisualContentDrafts } from "../shared/content-planning";
import { capabilityCatalog } from "../video/lib/registry";
import type { RegisteredElementType } from "../video/lib/registry";
import { VisualPlanReviewEditor } from "./VisualPlanReviewEditor";
import { RenderPlanReviewEditor } from "./RenderPlanReviewEditor";
import {
  getSuggestedContentPlanDurationSeconds,
  renderPlanSchema,
  validateRenderPlanAgainstCatalog,
} from "../shared/visual-content-plan";
import { visualSpecCompilationMaterial } from "../shared/visual-content-plan";
import type {
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";
import {
  planningPromptSnapshotSchema,
  visualPlanCandidatesSchema,
} from "../shared/content-planning";
import type {
  PlanningPromptSnapshot,
  VisualPlanCandidates,
} from "../shared/content-planning";

type PromptPlanDraftSnapshot = {
  prompt: string;
  candidates: VisualPlanCandidates;
  promptSnapshot: PlanningPromptSnapshot;
  renderPlan?: RenderPlan;
};
const promptPlanStorageKey = "loop-studio.visual-content-plan.prompt.v1";
const promptPlanLatestKey = `${promptPlanStorageKey}.latest`;
const promptPlanStorageKeyFor = (prompt: string) =>
  `${promptPlanStorageKey}:${encodeURIComponent(prompt.trim())}`;

function readPromptPlanDraft(prompt?: string): PromptPlanDraftSnapshot | null {
  try {
    const storageKey =
      prompt === undefined
        ? localStorage.getItem(promptPlanLatestKey)
        : promptPlanStorageKeyFor(prompt);
    if (!storageKey) return null;
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? "null",
    );
    if (!parsed || typeof parsed !== "object") return null;
    const snapshot = parsed as PromptPlanDraftSnapshot;
    if (
      typeof snapshot.prompt !== "string" ||
      !snapshot.candidates ||
      !snapshot.promptSnapshot
    )
      return null;
    const candidates = visualPlanCandidatesSchema.safeParse(
      snapshot.candidates,
    );
    const promptSnapshot = planningPromptSnapshotSchema.safeParse(
      snapshot.promptSnapshot,
    );
    const renderPlan =
      snapshot.renderPlan === undefined
        ? undefined
        : renderPlanSchema.safeParse(snapshot.renderPlan);
    return candidates.success && promptSnapshot.success
      ? {
          ...snapshot,
          candidates: candidates.data,
          promptSnapshot: promptSnapshot.data,
          renderPlan: renderPlan?.success ? renderPlan.data : undefined,
        }
      : null;
  } catch {
    return null;
  }
}

function emotionEvidenceSourceLabel(
  sourceRef: string,
  audiomapSource: AudioMap["source"],
): string {
  if (sourceRef === "song_profile.lyrics") return "歌词";
  if (sourceRef === "song_profile.mood") return "已确认情绪";
  if (sourceRef.startsWith("song_profile.")) return "歌曲资料";
  if (sourceRef.startsWith("audiomap."))
    return audiomapSource === "audio" ? "本地音频分析" : "简谱参考";
  return "已确认资料";
}

function emotionConfidenceLabel(confidence: number): string {
  if (confidence >= 0.75) return "较高";
  if (confidence >= 0.45) return "一般";
  return "较低";
}

const primitiveDetails: Record<
  RegisteredElementType,
  { name: string; summary: string; parameters: string; example: string }
> = {
  gradient_background: {
    name: "氛围渐变",
    summary: "用调色板颜色生成整屏渐变，可缓慢改变渐变角度。",
    parameters: "颜色槽、角度 0–360°、漂移强度 0–1",
    example: "适合作为所有方案的底层色彩与明暗氛围。",
  },
  particle_field: {
    name: "粒子场",
    summary: "在画面中布置确定性粒子，可做漂移、涡旋或周期摆动。",
    parameters: "20–500 粒子、大小 0.5–40、速度 0–1、颜色",
    example: "可表达尘埃、星点、微光；不会自动组成具体物体。",
  },
  geometry_layer: {
    name: "几何图形",
    summary: "重复绘制圆、矩形、圆环轮廓或线条，支持脉冲与轻微位移。",
    parameters: "1–24 个、形状、尺寸范围、描边、填充、颜色",
    example: "适合抽象结构、同心圆、简单几何构图。",
  },
  path_layer: {
    name: "SVG 路径",
    summary:
      "绘制经过安全校验的星形、多边形或自定义 SVG 路径，可重复布局并循环运动。",
    parameters: "路径数据、1–12 个、尺寸、描边、填充、颜色",
    example: "适合十字、拱门、星形和品牌化轮廓等非矩形结构。",
  },
  image_asset: {
    name: "图片素材",
    summary: "从本地资源库读取图片并按区域、裁切和轻微缩放运动放入画面。",
    parameters: "素材键、位置、尺寸、cover/contain、圆角、缩放",
    example:
      "适合教堂、山海、人物等具体语义画面；缺失时可调用已配置图片模型生成。",
  },
  video_asset: {
    name: "视频素材",
    summary: "从本地资源库读取静音视频，按区域循环铺设为背景或前景层。",
    parameters: "素材键、位置、尺寸、cover/contain、圆角",
    example: "适合云层、水面、光影和实拍素材；视频需要先导入资源库。",
  },
  grid_drift: {
    name: "漂移网格",
    summary: "重复平铺的细网格，可沿上下左右方向循环移动。",
    parameters: "网格间距 10–200、方向、速度 0–1、线宽",
    example: "适合科技感、透视空间感的抽象底纹。",
  },
  noise_overlay: {
    name: "颗粒纹理",
    summary: "叠加确定性 SVG 噪声纹理，调整颗粒尺度与透明度。",
    parameters: "尺度 0.5–3、强度 0–1、颜色",
    example: "用于轻微胶片颗粒或表面质感，不会生成照片纹理。",
  },
  light_streak: {
    name: "流动光带",
    summary: "绘制斜向细长光带，并让它们按周期穿过画面。",
    parameters: "1–12 条、宽度、长度、角度、速度、颜色",
    example: "适合少量扫光和流动高光；不是实拍镜头光效。",
  },
  ripple_layer: {
    name: "扩散涟漪",
    summary: "从若干中心点周期绘制同心圆波纹。",
    parameters: "1–8 组、最大半径、速度、线宽、颜色",
    example: "适合水波、声波、扩散等抽象意象。",
  },
  paint_splash: {
    name: "颜料飞溅",
    summary:
      "多色颜料从画面边缘甩入，带有拖尾、撞击色团与飞散液滴；动作按整数周期循环。",
    parameters: "4–12 色、笔触数量、飞点、速度、扩散和纹理",
    example: "适合律动强、色彩丰富的单一循环背景。",
  },
  audio_visualizer: {
    name: "音频可视化",
    summary:
      "根据本机音频分析的能量、频谱、节拍和起音，绘制有色调层次与柔和环境光晕的柱状、波形或环形响应动画。",
    parameters: "模式、视觉样式、布局、8–64 段、振幅、平滑、色调对比、环境辉光",
    example: "适合把歌曲的强弱与节奏直接映射到有质感的背景动效。",
  },
};

const motionPatternLabels: Record<string, string> = {
  sine: "正弦摆动",
  linear_loop: "线性循环",
  vortex_loop: "涡旋循环",
  pulse: "脉冲",
  static: "静态",
  drift_loop: "漂移循环",
  ripple_loop: "涟漪循环",
  splash_loop: "甩笔飞溅循环",
  audio_reactive: "音频响应",
};

/** 绘制模板原语的静态示意缩略图，帮助用户理解当前可组合的图形类别。 */
function PrimitiveThumbnail({ type }: { type: RegisteredElementType }) {
  return (
    <svg
      className={`primitive-thumbnail primitive-thumbnail--${type}`}
      viewBox="0 0 320 150"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={`thumb-gradient-${type}`}
          x1="0"
          y1="0"
          x2="1"
          y2="1"
        >
          <stop offset="0" stopColor="#131824" />
          <stop offset="1" stopColor="#34435e" />
        </linearGradient>
        <linearGradient id={`thumb-streak-${type}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#9ab8ed" stopOpacity="0" />
          <stop offset=".5" stopColor="#d5e2ff" stopOpacity=".9" />
          <stop offset="1" stopColor="#9ab8ed" stopOpacity="0" />
        </linearGradient>
        <filter id={`thumb-noise-${type}`}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".7"
            numOctaves="2"
            seed="4"
          />
        </filter>
        <pattern
          id={`thumb-grid-${type}`}
          width="30"
          height="30"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M30 0H0V30"
            fill="none"
            stroke="#9baed0"
            strokeOpacity=".4"
            strokeWidth="1"
          />
        </pattern>
      </defs>
      <rect
        width="320"
        height="150"
        rx="12"
        fill={`url(#thumb-gradient-${type})`}
      />
      {type === "gradient_background" && (
        <>
          <circle cx="246" cy="45" r="74" fill="#b2a5fa" opacity=".18" />
          <circle cx="72" cy="122" r="88" fill="#75b9d4" opacity=".2" />
        </>
      )}
      {type === "particle_field" && (
        <g fill="#c9d7f7">
          {[
            [30, 32, 2],
            [68, 93, 3],
            [98, 48, 1.5],
            [133, 112, 2.4],
            [160, 32, 2],
            [196, 84, 3],
            [224, 46, 1.6],
            [269, 100, 2.3],
            [294, 31, 2.8],
            [42, 124, 1.5],
            [108, 134, 2],
            [246, 128, 1.5],
            [183, 125, 1.5],
            [285, 70, 1.7],
            [76, 23, 1.3],
          ].map(([cx, cy, r], i) => (
            <circle key={i} cx={cx} cy={cy} r={r} />
          ))}
        </g>
      )}
      {type === "geometry_layer" && (
        <g fill="none" stroke="#d3c9ff" strokeWidth="2">
          <circle cx="160" cy="75" r="22" />
          <circle cx="160" cy="75" r="44" opacity=".75" />
          <circle cx="160" cy="75" r="66" opacity=".45" />
          <rect x="30" y="30" width="36" height="36" rx="5" opacity=".55" />
          <path d="M256 108h34" opacity=".75" />
        </g>
      )}
      {type === "path_layer" && (
        <g fill="none" stroke="#d3c9ff" strokeWidth="2">
          <path d="M160 24L178 62L220 66L188 94L198 136L160 113L122 136L132 94L100 66L142 62Z" />
          <path d="M45 119V72A27 27 0 0 1 99 72V119" opacity=".5" />
          <path d="M245 31L278 64L245 97L212 64Z" opacity=".6" />
        </g>
      )}
      {type === "image_asset" && (
        <>
          <rect
            x="42"
            y="26"
            width="236"
            height="98"
            rx="8"
            fill="#647a93"
            opacity=".42"
          />
          <circle cx="105" cy="59" r="13" fill="#e3cf9d" opacity=".75" />
          <path
            d="M50 112L112 73L151 99L191 58L270 112Z"
            fill="#b8d7ba"
            opacity=".55"
          />
        </>
      )}
      {type === "video_asset" && (
        <>
          <rect
            x="42"
            y="26"
            width="236"
            height="98"
            rx="8"
            fill="#4d6376"
            opacity=".5"
          />
          <path d="M146 51L201 75L146 99Z" fill="#e9e2d3" opacity=".85" />
          <path
            d="M60 114H260"
            stroke="#c6d8ea"
            strokeOpacity=".45"
            strokeWidth="3"
          />
        </>
      )}
      {type === "grid_drift" && (
        <rect
          width="320"
          height="150"
          rx="12"
          fill={`url(#thumb-grid-${type})`}
        />
      )}
      {type === "noise_overlay" && (
        <>
          <rect
            width="320"
            height="150"
            rx="12"
            fill="#c6d5ec"
            opacity=".18"
            filter={`url(#thumb-noise-${type})`}
          />
          <circle
            cx="160"
            cy="75"
            r="36"
            fill="none"
            stroke="#e0d6ff"
            strokeOpacity=".6"
            strokeWidth="2"
          />
        </>
      )}
      {type === "light_streak" && (
        <g transform="rotate(-18 160 75)">
          <rect
            x="42"
            y="38"
            width="236"
            height="3"
            rx="2"
            fill={`url(#thumb-streak-${type})`}
          />
          <rect
            x="15"
            y="77"
            width="200"
            height="2"
            rx="1"
            fill={`url(#thumb-streak-${type})`}
            opacity=".7"
          />
          <rect
            x="126"
            y="111"
            width="180"
            height="4"
            rx="2"
            fill={`url(#thumb-streak-${type})`}
            opacity=".62"
          />
        </g>
      )}
      {type === "ripple_layer" && (
        <g fill="none" stroke="#b6d6fa" strokeWidth="2">
          <circle cx="160" cy="75" r="17" />
          <circle cx="160" cy="75" r="39" opacity=".68" />
          <circle cx="160" cy="75" r="62" opacity=".4" />
          <circle cx="160" cy="75" r="84" opacity=".2" />
        </g>
      )}
      {type === "paint_splash" && (
        <g style={{ mixBlendMode: "screen" }}>
          <path
            d="M84 116C111 73 125 42 159 57S201 93 238 32"
            fill="none"
            stroke="#ff5b47"
            strokeWidth="18"
            strokeLinecap="round"
            opacity=".7"
          />
          <path
            d="M92 30C128 66 152 107 209 115"
            fill="none"
            stroke="#37d5c4"
            strokeWidth="24"
            strokeLinecap="round"
            opacity=".65"
          />
          <circle cx="142" cy="71" r="30" fill="#ffd34f" opacity=".78" />
          <circle cx="226" cy="81" r="9" fill="#a886ff" />
          <circle cx="67" cy="81" r="6" fill="#ff8b32" />
          <circle cx="181" cy="31" r="5" fill="#f4f5ff" />
        </g>
      )}
      {type === "audio_visualizer" && (
        <g>
          <path
            d="M42 80V70M61 80V45M80 80V58M99 80V30M118 80V50M137 80V39M156 80V24M175 80V46M194 80V34M213 80V55M232 80V42M251 80V64M270 80V49M289 80V69"
            stroke="#9cc7ff"
            strokeWidth="7"
            strokeLinecap="round"
            opacity=".8"
          />
          <path d="M38 85H294" stroke="#dfb8ff" strokeWidth="2" opacity=".45" />
        </g>
      )}
    </svg>
  );
}

/** 展示模板库当前能力、限制和可继续接入的 Remotion 功能。 */
function RemotionCapabilitiesBoard() {
  const elements = capabilityCatalog.elements;
  const implementedExtensions = [
    {
      title: "更多形状与路径",
      label: "已接入",
      description:
        "已增加 SVG 路径原语，以及三角形、菱形、五边形、六边形、星形、拱门和十字等形状；模型只能使用经过校验的路径参数。",
      docsPath: "/docs/shapes/circle",
    },
    {
      title: "图片与视频素材",
      label: "已接入",
      description:
        "已接入本地资源库、图片层和静音视频层。视频素材需要先导入；Remotion 会在输出尾部淡化回视频开头，闭合循环接缝。",
      docsPath: "/docs/img",
    },
    {
      title: "图片生成服务",
      label: "可配置",
      description:
        "可在模型设置工作区同时配置多组 OpenAI 和 Cloudflare 服务，设置优先级与单项最大尝试次数。服务按顺序故障切换，生成的图片会自动保存到资源库。",
      docsPath: "/docs/img",
    },
    {
      title: "音频可视化",
      label: "已接入",
      description:
        "已接入本机音频分析驱动的柱状、波形和环形可视化，使用能量曲线、16 段频谱、BPM 与节拍响应；原始音频不会发送给模型。",
      docsPath: "/docs/audio/visualization",
    },
  ];
  const futureExtensions = [
    {
      title: "画面效果",
      label: "后续扩展",
      description:
        "可评估接入模糊、辉光、颗粒、色彩调整等效果包；需要限制效果数量并重新验证渲染速度和循环接缝。",
      docsPath: "/docs/effects",
    },
    {
      title: "分镜与转场",
      label: "多场景",
      description:
        "可将视频拆成多个镜头，按时间线切换场景并加入转场；当前只有一个循环背景合成，没有镜头编排。",
      docsPath: "/docs/transitions",
    },
    {
      title: "3D 与动画资产",
      label: "额外集成",
      description:
        "Three.js、Lottie 或 Rive 可以作为扩展方向，但需额外依赖、素材工作流和性能验证；当前项目没有接入。",
      docsPath: "/docs/three",
    },
    {
      title: "文字与歌词字幕",
      label: "本产品禁用",
      description:
        "Remotion 可以绘制文字、标题和字幕；但本工作台的视频背景明确禁止可见文字，因此不会作为背景模板生成。",
      docsPath: "/docs/captions",
    },
  ];

  return (
    <section className="capability-page">
      <div className="capability-hero">
        <div className="capability-hero-copy">
          <span className="capability-kicker">
            <Sparkles size={14} /> REMOTION 能力总览
          </span>
          <h1>现在能生成什么画面？</h1>
          <p>
            看板区分模板库已经接入的功能和 Remotion
            可以继续扩展的能力。下方缩略图是静态示意，真实动画由本地模板按参数循环绘制。
          </p>
        </div>
        <div className="capability-stats">
          <div>
            <strong>{elements.length}</strong>
            <span>已接入原语</span>
          </div>
          <div>
            <strong>8</strong>
            <span>每方案最多图层</span>
          </div>
          <div>
            <strong>5–60 秒</strong>
            <span>当前导出范围</span>
          </div>
        </div>
      </div>

      <div className="capability-spec-strip" aria-label="当前导出与循环规格">
        <div>
          <strong>1920 × 1080</strong>
          <span>画面分辨率</span>
        </div>
        <div>
          <strong>30 fps</strong>
          <span>帧率</span>
        </div>
        <div>
          <strong>H.264 MP4</strong>
          <span>导出格式</span>
        </div>
        <div>
          <strong>LoopBackground</strong>
          <span>单一循环合成</span>
        </div>
        <div>
          <strong>首末帧检查</strong>
          <span>循环接缝校验</span>
        </div>
      </div>
      <p className="capability-loop-note">
        导出前会比较首帧与末帧：平均 RGB 像素差需低于
        2/255，显著变化像素比例需不超过 16%，未通过则停止导出。
      </p>

      <div className="capability-reality-note">
        <strong>为什么目前的成片容易显得抽象？</strong>
        <span>
          模型现在可以组合更多 SVG
          形状，也可以声明图片或视频素材计划。具体场景仍需要资源库文件，缺失的图片只有在配置图片生成服务后才会自动补齐。
        </span>
      </div>

      <div className="capability-section-heading">
        <div>
          <span>已接入</span>
          <h2>当前可以直接组合的模板原语</h2>
        </div>
        <small>最多 8 层 · 媒体最多 3 层 · 参数受校验 · 背景不含文字</small>
      </div>
      <div className="primitive-grid">
        {elements.map((element) => {
          const detail = primitiveDetails[element.type];
          return (
            <article className="primitive-card" key={element.type}>
              <div className="primitive-card-preview">
                <PrimitiveThumbnail type={element.type} />
                <span>{element.type}</span>
              </div>
              <div className="primitive-card-copy">
                <div className="primitive-title-row">
                  <h3>{detail.name}</h3>
                  <span>已接入</span>
                </div>
                <p>{detail.summary}</p>
                <div className="primitive-detail">
                  <strong>可调参数</strong>
                  <span>{detail.parameters}</span>
                </div>
                <div className="primitive-detail">
                  <strong>适合表达</strong>
                  <span>{detail.example}</span>
                </div>
                <div className="motion-tags">
                  {element.motion_patterns.map((pattern) => (
                    <span key={pattern}>
                      {motionPatternLabels[pattern] ?? pattern}
                    </span>
                  ))}
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <div className="capability-section-heading capability-extension-heading">
        <div>
          <span>已实现</span>
          <h2>当前工作流已接入的 Remotion 能力</h2>
        </div>
        <small>这些能力已经接入规格校验、渲染和循环检查</small>
      </div>
      <div className="extension-grid">
        {implementedExtensions.map((idea) => (
          <article className="extension-card" key={idea.title}>
            <div>
              <span>{idea.label}</span>
              <h3>{idea.title}</h3>
            </div>
            <p>{idea.description}</p>
            <button
              type="button"
              onClick={() =>
                void window.songApp.openRemotionDocs(idea.docsPath)
              }
            >
              查看 Remotion 官方文档 ↗
            </button>
          </article>
        ))}
      </div>
      <div className="capability-section-heading capability-extension-heading capability-future-heading">
        <div>
          <span>后续扩展</span>
          <h2>可以继续接入的 Remotion 能力</h2>
        </div>
        <small>这些方向暂不影响当前生成链路</small>
      </div>
      <div className="extension-grid">
        {futureExtensions.map((idea) => (
          <article
            className="extension-card extension-card--future"
            key={idea.title}
          >
            <div>
              <span>{idea.label}</span>
              <h3>{idea.title}</h3>
            </div>
            <p>{idea.description}</p>
            <button
              type="button"
              onClick={() =>
                void window.songApp.openRemotionDocs(idea.docsPath)
              }
            >
              查看 Remotion 官方文档 ↗
            </button>
          </article>
        ))}
      </div>
      <div className="capability-roadmap-note">
        <strong>对“有意义的歌曲画面”的建议方向</strong>
        <p>
          现在模型可以为歌曲规划具体图片素材，缺失时由配置的图片模型补齐；用户导入的视频和导出成片会统一保存在本地资源库。仍由固定
          Remotion 组件组合图片、视频、路径和动画参数，模型不会生成组件代码。
        </p>
      </div>
    </section>
  );
}

/** 把本地音乐骨架中的能量采样显示为工作台曲线。 */
function AudioAnalysisPanel({ audiomap }: { audiomap: AudioMap }) {
  const energyCurve = audiomap.energy_curve;
  const chartPoints = energyCurve
    .map((sample, index) => {
      const x = (sample.time / Math.max(1, audiomap.duration_seconds)) * 320;
      const y = 58 - Math.max(0, Math.min(1, sample.energy)) * 48;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const energyArcLabels: Record<string, string> = {
    steady_low: "低位平稳",
    steady_mid: "中位平稳",
    steady_high: "高位平稳",
    low_build_high_release_low: "逐步增强后回落",
    high_drop_low: "由强转弱",
    wave_like: "起伏变化",
    unknown: "暂无法判断",
  };

  return (
    <section className="audio-analysis-panel" aria-label="本地音频分析结果">
      <div className="audio-analysis-heading">
        <strong>本地音频分析</strong>
        <span>原始音频未发送给模型</span>
      </div>
      <div className="audio-analysis-metrics">
        <div>
          <strong>{audioTempoLabel(audiomap)}</strong>
          <span>节拍分析</span>
        </div>
        <div>
          <strong>{audiomap.duration_seconds.toFixed(1)} 秒</strong>
          <span>音频时长</span>
        </div>
        <div>
          <strong>
            {audiomap.summary_for_llm.recommended_loop_seconds} 秒
          </strong>
          <span>循环建议</span>
        </div>
        <div>
          <strong>{audiomap.beat_status ? audiomap.beats.length : "—"}</strong>
          <span>节拍点</span>
        </div>
      </div>
      <div className="audio-energy-chart">
        <div className="audio-energy-chart-title">
          <span>整体能量变化</span>
          <strong>
            {energyArcLabels[audiomap.summary_for_llm.energy_arc] ?? "起伏变化"}
          </strong>
        </div>
        <svg viewBox="0 0 320 64" role="img" aria-label="音频能量曲线">
          <path
            d="M0 10H320 M0 34H320 M0 58H320"
            className="audio-energy-grid"
          />
          {chartPoints && (
            <path d={chartPoints} className="audio-energy-line" />
          )}
        </svg>
        <div className="audio-energy-axis">
          <span>0 秒</span>
          <span>{audiomap.duration_seconds.toFixed(1)} 秒</span>
        </div>
      </div>
      <small className="audio-analysis-confidence">
        {audiomap.beat_status && audiomap.bpm_confidence !== null
          ? `BPM 估计置信度 ${Math.round(audiomap.bpm_confidence * 100)}% · `
          : ""}
        起音点 {audiomap.onsets.length} · 频谱{" "}
        {audiomap.spectrum_curve?.[0]?.bands.length ?? 0} 段
      </small>
    </section>
  );
}

/** Keep detailed beat and energy metrics available without crowding the song form. */
function audioTempoLabel(audiomap: AudioMap) {
  if (!audiomap.beat_status) return "节拍待重新分析";
  if (audiomap.bpm !== null) return `${audiomap.bpm} BPM`;
  return audiomap.beat_status === "tracked" ? "已追踪局部节拍" : "节拍未知";
}

function AudioAnalysisDisclosure({ audiomap }: { audiomap: AudioMap }) {
  return (
    <details className="audio-analysis-disclosure">
      <summary>
        <span>查看本地音频分析</span>
        <span className="audio-analysis-disclosure-meta">
          {audioTempoLabel(audiomap)} ·{" "}
          {audiomap.beat_status ? audiomap.beats.length : 0} 个节拍 · 建议循环{" "}
          {audiomap.summary_for_llm.recommended_loop_seconds} 秒
        </span>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <AudioAnalysisPanel audiomap={audiomap} />
    </details>
  );
}

/** 展示本地生成、导入的图片素材和已渲染视频，并支持导入或删除素材。 */
function ResourceLibraryPage({
  assets,
  onState,
  onError,
}: {
  assets: ResourceAsset[];
  onState: (state: WorkspaceState) => void;
  onError: (message: string | null) => void;
}) {
  const [filter, setFilter] = useState<"all" | "image" | "video">("all");
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const assetIds = assets.map((asset) => asset.id).join("|");
  useEffect(() => {
    let active = true;
    void Promise.all(
      assets.map(
        async (asset) =>
          [asset.id, await window.songApp.getResourceUrl(asset.id)] as const,
      ),
    )
      .then((entries) => {
        if (active) setUrls(Object.fromEntries(entries));
      })
      .catch((error: unknown) =>
        onError(error instanceof Error ? error.message : "读取资源预览失败"),
      );
    return () => {
      active = false;
    };
  }, [assetIds, onError]);
  const visibleAssets = assets.filter(
    (asset) => filter === "all" || asset.kind === filter,
  );

  /** 通过系统文件选择器导入图片或视频并更新资源库。 */
  async function importAssets() {
    setBusy(true);
    onError(null);
    try {
      const result = await window.songApp.importResources();
      onState(result.state);
      if (result.rejected.length)
        onError(
          result.rejected
            .map((item) => `${item.name}：${item.reason}`)
            .join("；"),
        );
    } catch (error) {
      onError(error instanceof Error ? error.message : "导入资源失败");
    } finally {
      setBusy(false);
    }
  }

  /** 删除资源库素材及其本地文件。 */
  async function removeAsset(asset: ResourceAsset) {
    if (!window.confirm(`确定从资源库删除“${asset.name}”吗？`)) return;
    setBusy(true);
    onError(null);
    try {
      onState(await window.songApp.removeResource(asset.id));
    } catch (error) {
      onError(error instanceof Error ? error.message : "删除资源失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="resource-page">
      <div className="resource-page-heading">
        <div>
          <span>本地媒体资产</span>
          <h1>资源库</h1>
          <p>
            图片可被风格方案复用；缺失的计划图片会在配置生成服务后自动创建。导出视频也会收录在这里。
          </p>
        </div>
        <button
          className="primary-button"
          onClick={() => void importAssets()}
          disabled={busy}
        >
          <Images size={15} />
          {busy ? "处理中…" : "导入图片或视频"}
        </button>
      </div>
      <div className="resource-toolbar">
        <div>
          <strong>{assets.length}</strong>
          <span>个本地资源</span>
        </div>
        <div className="resource-filters" aria-label="筛选资源类型">
          {(
            [
              ["all", "全部"],
              ["image", "图片"],
              ["video", "视频"],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              key={value}
              className={filter === value ? "active" : ""}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {visibleAssets.length ? (
        <div className="resource-grid">
          {visibleAssets.map((asset) => (
            <article className="resource-card" key={asset.id}>
              <div className="resource-preview">
                {urls[asset.id] ? (
                  asset.kind === "image" ? (
                    <img src={urls[asset.id]} alt={asset.name} />
                  ) : (
                    <video
                      src={urls[asset.id]}
                      controls
                      muted
                      playsInline
                      preload="metadata"
                    />
                  )
                ) : (
                  <div className="resource-preview-pending">正在读取预览…</div>
                )}
                <span className={`resource-kind resource-kind--${asset.kind}`}>
                  {asset.kind === "image" ? (
                    <FileImage size={12} />
                  ) : (
                    <Film size={12} />
                  )}{" "}
                  {asset.kind === "image" ? "图片" : "视频"}
                </span>
              </div>
              <div className="resource-card-copy">
                <div className="resource-card-title">
                  <strong title={asset.name}>{asset.name}</strong>
                  <button
                    type="button"
                    className="resource-delete"
                    onClick={() => void removeAsset(asset)}
                    disabled={busy}
                    aria-label={`删除 ${asset.name}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <small>
                  {asset.source === "generated"
                    ? "模型生成"
                    : asset.source === "rendered"
                      ? "视频导出"
                      : "本地导入"}{" "}
                  · {(asset.size / 1024 / 1024).toFixed(1)} MB
                  {asset.width && asset.height
                    ? ` · ${asset.width} × ${asset.height}`
                    : ""}
                  {asset.durationSeconds
                    ? ` · ${asset.durationSeconds.toFixed(1)} 秒`
                    : ""}
                </small>
                {asset.prompt && (
                  <details>
                    <summary>
                      {asset.kind === "video"
                        ? "视频生成提示词"
                        : "图片生成描述"}
                    </summary>
                    <p>{asset.prompt}</p>
                  </details>
                )}
                {asset.tags.length > 0 && (
                  <div className="resource-tags">
                    {asset.tags.slice(0, 5).map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="resource-empty">
          <FolderOpen size={26} />
          <strong>
            {assets.length ? "没有符合筛选条件的资源" : "资源库还没有素材"}
          </strong>
          <span>
            导入图片或视频，或配置图片生成服务后创建歌曲风格所需的画面素材。
          </span>
        </div>
      )}
    </section>
  );
}

function PromptVideoPage({
  jobs,
  resources,
  onState,
  onError,
  onOpenSettings,
}: {
  jobs: PromptVideoJob[];
  resources: ResourceAsset[];
  onState: (state: WorkspaceState) => void;
  onError: (message: string | null) => void;
  onOpenSettings: () => void;
}) {
  const defaultPrompt =
    "我想要的画面是类似于一个很多色彩的调色盘，多个颜色互相冲击，动态效果就是有新的颜色仿佛被笔甩在这个画面上一样，做一个可循环播放的视频";
  const [prompt, setPrompt] = useState(
    () => readPromptPlanDraft()?.prompt ?? defaultPrompt,
  );
  const [durationSeconds, setDurationSeconds] = useState(() => {
    const draft = readPromptPlanDraft();
    const selected = draft?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId === draft.candidates.selectedCandidateId,
    )?.plan;
    if (selected?.status === "approved") {
      const compiledDuration =
        draft?.renderPlan?.visualContentPlanId === selected.id
          ? draft.renderPlan.compilerSnapshot?.durationSeconds
          : undefined;
      return (
        compiledDuration ?? getSuggestedContentPlanDurationSeconds(selected)
      );
    }
    return DEFAULT_RENDER_DURATION_SECONDS;
  });
  const [useConfiguredModel, setUseConfiguredModel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [planningBusy, setPlanningBusy] = useState(false);
  const [contentPlanDraft, setContentPlanDraft] =
    useState<PromptPlanDraftSnapshot | null>(() => readPromptPlanDraft());
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const selectedJob =
    jobs.find((job) => job.id === selectedJobId) ?? jobs[0] ?? null;
  const selectedResource = selectedJob?.resourceId
    ? resources.find((resource) => resource.id === selectedJob.resourceId)
    : undefined;
  const active = Boolean(
    selectedJob &&
    ["queued", "planning", "rendering", "validating"].includes(
      selectedJob.status,
    ),
  );
  const promptPlanSelected = contentPlanDraft?.candidates.candidates.find(
    (candidate) =>
      candidate.candidateId === contentPlanDraft.candidates.selectedCandidateId,
  );
  const promptPlanApprovalMissing = Boolean(
    contentPlanDraft && promptPlanSelected?.plan.status !== "approved",
  );
  const promptRenderBlocked = Boolean(contentPlanDraft);
  useEffect(() => {
    let mounted = true;
    setPreviewUrl(null);
    if (selectedResource?.id)
      void window.songApp
        .getResourceUrl(selectedResource.id)
        .then((url) => {
          if (mounted) setPreviewUrl(url);
        })
        .catch((error: unknown) =>
          onError(error instanceof Error ? error.message : "读取视频预览失败"),
        );
    return () => {
      mounted = false;
    };
  }, [selectedResource?.id, onError]);
  useEffect(() => {
    setContentPlanDraft(readPromptPlanDraft(prompt));
  }, [prompt]);
  async function generate() {
    setBusy(true);
    onError(null);
    try {
      const state = await window.songApp.startPromptVideo(
        prompt,
        durationSeconds,
        useConfiguredModel,
      );
      onState(state);
      setSelectedJobId(state.promptVideoJobs[0]?.id ?? null);
    } catch (error) {
      onError(error instanceof Error ? error.message : "创建提示词视频失败");
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (!selectedJob) return;
    try {
      onState(await window.songApp.cancelPromptVideo(selectedJob.id));
    } catch (error) {
      onError(error instanceof Error ? error.message : "取消视频生成失败");
    }
  }
  async function planPrompt() {
    if (!useConfiguredModel) {
      onError(
        "规划内容方案前，请先勾选“使用已配置模型理解提示词”，确认提示词会发送到所选服务。",
      );
      return;
    }
    setPlanningBusy(true);
    onError(null);
    try {
      const result = await window.songApp.createPromptVisualContentDrafts(
        prompt,
        true,
      );
      const next = { prompt: prompt.trim(), ...result };
      const storageKey = promptPlanStorageKeyFor(next.prompt);
      localStorage.setItem(storageKey, JSON.stringify(next));
      localStorage.setItem(promptPlanLatestKey, storageKey);
      setContentPlanDraft(next);
    } catch (error) {
      onError(error instanceof Error ? error.message : "规划画面内容失败");
    } finally {
      setPlanningBusy(false);
    }
  }
  async function savePromptPlan(candidates: VisualPlanCandidates) {
    if (!contentPlanDraft) return;
    const next = { ...contentPlanDraft, candidates, renderPlan: undefined };
    const storageKey = promptPlanStorageKeyFor(next.prompt);
    localStorage.setItem(storageKey, JSON.stringify(next));
    localStorage.setItem(promptPlanLatestKey, storageKey);
    setContentPlanDraft(next);
  }
  async function savePromptRenderPlan(renderPlan: RenderPlan) {
    const current = readPromptPlanDraft(prompt);
    const selected = current?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId === current.candidates.selectedCandidateId,
    )?.plan;
    if (
      !current ||
      current.prompt !== prompt.trim() ||
      selected?.status !== "approved" ||
      selected.id !== renderPlan.visualContentPlanId ||
      selected.sourceFingerprint !== renderPlan.sourceFingerprint
    ) {
      throw new Error(
        "提示词或已确认内容方案已变化，请重新规划后再保存编译结果",
      );
    }
    const compilerSnapshot = renderPlan.compilerSnapshot;
    if (!compilerSnapshot) throw new Error("VisualSpec 编译缺少来源快照");
    if (current.renderPlan?.id !== renderPlan.id)
      throw new Error("技术路线在编译期间变化，请重新编译");
    const material = visualSpecCompilationMaterial(
      selected,
      current.renderPlan,
      compilerSnapshot.durationSeconds,
    );
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(material),
    );
    const inputFingerprint = Array.from(new Uint8Array(digest), (value) =>
      value.toString(16).padStart(2, "0"),
    ).join("");
    if (inputFingerprint !== compilerSnapshot.inputFingerprint)
      throw new Error("提示词内容或技术路线在编译期间变化，请重新编译");
    const next = { ...current, renderPlan };
    const storageKey = promptPlanStorageKeyFor(next.prompt);
    localStorage.setItem(storageKey, JSON.stringify(next));
    localStorage.setItem(promptPlanLatestKey, storageKey);
    setContentPlanDraft(next);
  }
  async function startApprovedPromptPlanRender() {
    const selectedPlan = contentPlanDraft?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
        contentPlanDraft.candidates.selectedCandidateId,
    )?.plan;
    const renderPlan = contentPlanDraft?.renderPlan;
    const timing = renderPlan?.compilerSnapshot?.frozenRender?.timing;
    if (
      !selectedPlan ||
      !renderPlan ||
      selectedPlan.status !== "approved" ||
      !timing
    )
      return;
    if (
      !window.confirm(
        `将使用已批准的 ${renderPlan.compiledVisualSpec?.elements.length ?? 0} 个画面图层生成 ${durationSeconds} 秒视频，画面周期为 ${timing.loopFrames} 帧。素材使用已确认的本地资源库文件。继续吗？`,
      )
    )
      return;
    setBusy(true);
    onError(null);
    try {
      const state = await window.songApp.startApprovedPromptPlanRender({
        prompt,
        durationSeconds,
        contentPlan: selectedPlan,
        renderPlan,
      });
      onState(state);
      setSelectedJobId(state.promptVideoJobs[0]?.id ?? null);
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "创建已确认方案渲染作业失败",
      );
    } finally {
      setBusy(false);
    }
  }
  const selectedPromptPlan: VisualContentPlan | undefined =
    contentPlanDraft?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
        contentPlanDraft.candidates.selectedCandidateId,
    )?.plan;
  useEffect(() => {
    if (!selectedPromptPlan || selectedPromptPlan.status !== "approved") return;
    setDurationSeconds(
      contentPlanDraft?.renderPlan?.visualContentPlanId ===
        selectedPromptPlan.id
        ? (contentPlanDraft.renderPlan.compilerSnapshot?.durationSeconds ??
            getSuggestedContentPlanDurationSeconds(selectedPromptPlan))
        : getSuggestedContentPlanDurationSeconds(selectedPromptPlan),
    );
  }, [
    prompt,
    selectedPromptPlan?.id,
    selectedPromptPlan?.updatedAt,
    selectedPromptPlan?.status,
  ]);
  const promptContentApproved = selectedPromptPlan?.status === "approved";
  const promptRouteApproved = Boolean(
    contentPlanDraft?.renderPlan &&
    contentPlanDraft.renderPlan.status === "approved" &&
    contentPlanDraft.renderPlan.visualContentPlanId === selectedPromptPlan?.id,
  );
  const promptSpecCompiled = Boolean(
    contentPlanDraft?.renderPlan?.compilerStatus === "ready" &&
    contentPlanDraft.renderPlan.compilerSnapshot?.frozenRender &&
    contentPlanDraft.renderPlan.compiledVisualSpec,
  );
  const statusLabels: Record<PromptVideoJob["status"], string> = {
    queued: "排队中",
    planning: "理解画面",
    rendering: "渲染中",
    validating: "检查视频",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
  };
  return (
    <section className="prompt-video-page">
      <header className="prompt-video-hero">
        <div>
          <span>直接生成 · 本地循环视频</span>
          <h1>把画面想法，直接变成视频</h1>
          <p>
            输入描述并生成一段独立背景。画面保持单一构图，不随歌曲段落切换；生成结果为
            1920 × 1080、30 fps 的循环 MP4。
          </p>
        </div>
        <div className="prompt-video-spec">
          <strong>5–60 秒</strong>
          <span>时长可调</span>
          <strong>H.264 MP4</strong>
          <span>自动检查循环接缝</span>
        </div>
      </header>
      <div className="prompt-video-layout">
        <section className="prompt-video-editor">
          <label className="generation-prompt-field">
            <span>
              <strong>描述你想要的画面</strong>
              <small>
                描述颜色、质感和动态；画面里不会自动添加歌词或文字。
              </small>
            </span>
            <textarea
              value={prompt}
              maxLength={1200}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="例如：多种鲜艳颜料像被画笔甩进画布，互相撞开并留下细小飞点，动作可以自然循环。"
            />
            <small className="prompt-char-count">{prompt.length} / 1200</small>
          </label>
          <div className="prompt-video-options">
            <label className="settings-field">
              视频时长（秒）
              <input
                className="text-input"
                type="number"
                min={MIN_RENDER_DURATION_SECONDS}
                max={MAX_RENDER_DURATION_SECONDS}
                step="1"
                value={durationSeconds}
                onChange={(event) =>
                  setDurationSeconds(Number(event.target.value))
                }
              />
            </label>
            <label className="prompt-model-option">
              <input
                type="checkbox"
                checked={useConfiguredModel}
                onChange={(event) =>
                  setUseConfiguredModel(event.target.checked)
                }
              />
              <span>
                <strong>使用已配置模型理解提示词</strong>
                <small>
                  适合非颜料飞溅主题；本地仍使用经过校验的 Remotion
                  图形模板绘制。
                </small>
              </span>
            </label>
          </div>
          <div
            className={`prompt-privacy-note${useConfiguredModel ? " prompt-privacy-note--external" : ""}`}
          >
            <strong>{useConfiguredModel ? "模型外发说明" : "本地生成"}</strong>
            <span>
              {useConfiguredModel
                ? "点击生成后，会向模型设置中的服务发送此处提示词和视频时长以规划视觉参数；不会发送歌曲资料或音频。"
                : "当前提示词由本机颜料飞溅模板直接转换为画面参数，提示词不会发送到外部服务。"}
            </span>
            {useConfiguredModel && (
              <button
                type="button"
                className="text-button"
                onClick={onOpenSettings}
              >
                查看模型设置
              </button>
            )}
          </div>
          <div className="prompt-video-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => void planPrompt()}
              disabled={planningBusy || busy || !prompt.trim()}
            >
              <Sparkles size={15} />
              {planningBusy ? "正在规划…" : "先规划并审阅内容"}
            </button>
            <button
              type="button"
              className="primary-button large"
              onClick={() => void generate()}
              disabled={
                busy ||
                promptRenderBlocked ||
                !prompt.trim() ||
                !Number.isInteger(durationSeconds) ||
                durationSeconds < MIN_RENDER_DURATION_SECONDS ||
                durationSeconds > MAX_RENDER_DURATION_SECONDS
              }
            >
              <Sparkles size={16} />
              {busy ? "创建作业…" : "生成视频"}
            </button>
            {selectedJob && active && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => void cancel()}
              >
                取消当前生成
              </button>
            )}
          </div>
          {promptRenderBlocked && (
            <p className="export-block-note">
              {promptPlanApprovalMissing
                ? "先选择并确认一个内容方案。"
                : !promptRouteApproved
                  ? "先为每个画面元素选择并确认当前可用的技术路线。"
                  : promptSpecCompiled
                    ? "VisualSpec 已编译并校验；可从编译面板确认并启动本机渲染。"
                    : "内容与技术路线已确认；完成必需素材准备并编译 VisualSpec 后即可继续。"}
            </p>
          )}
        </section>
        <section className="prompt-video-preview">
          <div className="prompt-preview-heading">
            <div>
              <span>成片预览</span>
              <strong>
                {selectedJob ? statusLabels[selectedJob.status] : "等待生成"}
              </strong>
            </div>
            {selectedJob && (
              <small>
                {selectedJob.durationSeconds} 秒 · {selectedJob.planner}
              </small>
            )}
          </div>
          {previewUrl && selectedJob?.status === "completed" ? (
            <video
              className="prompt-preview-video"
              src={previewUrl}
              controls
              autoPlay
              loop
              muted
              playsInline
            />
          ) : (
            <div className="prompt-preview-empty">
              {active && selectedJob ? (
                <>
                  <div className="prompt-progress">
                    <span style={{ width: `${selectedJob.progress}%` }} />
                  </div>
                  <strong>
                    {statusLabels[selectedJob.status]} · {selectedJob.progress}%
                  </strong>
                  <span>渲染完成并通过循环检查后会在这里播放。</span>
                </>
              ) : selectedJob?.status === "failed" ? (
                <>
                  <strong>生成失败</strong>
                  <span>{selectedJob.error}</span>
                  {selectedJob.sourceRenderPlanId && promptSpecCompiled && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void startApprovedPromptPlanRender()}
                      disabled={busy}
                    >
                      使用已批准规格重试
                    </button>
                  )}
                </>
              ) : selectedJob?.status === "cancelled" ? (
                <>
                  <strong>生成已取消</strong>
                  <span>可以调整描述后重新生成。</span>
                  {selectedJob.sourceRenderPlanId && promptSpecCompiled && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void startApprovedPromptPlanRender()}
                      disabled={busy}
                    >
                      使用已批准规格重新开始
                    </button>
                  )}
                </>
              ) : selectedJob?.status === "completed" && !selectedResource ? (
                <strong>
                  {selectedJob.libraryStatus === "skipped_size_limit"
                    ? "已导出，文件超过 300 MiB，成片可从文件夹打开"
                    : "已导出，可打开文件夹查看成片"}
                </strong>
              ) : (
                <>
                  <Sparkles size={24} />
                  <strong>你的循环视频会显示在这里</strong>
                  <span>默认提示词已经填好，点击“生成视频”即可开始。</span>
                </>
              )}
            </div>
          )}
          {selectedJob?.status === "completed" &&
            selectedResource &&
            !previewUrl && (
              <div className="prompt-preview-loading">
                正在读取本地视频预览…
              </div>
            )}
          {selectedJob?.status === "completed" && selectedJob.outputPath && (
            <button
              type="button"
              className="secondary-button"
              onClick={() =>
                void window.songApp
                  .showPromptVideoOutput(selectedJob.id)
                  .catch((error: unknown) =>
                    onError(
                      error instanceof Error
                        ? error.message
                        : "无法打开导出文件",
                    ),
                  )
              }
            >
              <FolderOpen size={14} />
              打开文件夹
            </button>
          )}
        </section>
      </div>
      {contentPlanDraft && (
        <VisualPlanReviewEditor
          candidates={contentPlanDraft.candidates}
          onSave={savePromptPlan}
          onError={onError}
          saving={planningBusy}
        />
      )}
      {contentPlanDraft && selectedPromptPlan && promptContentApproved && (
        <RenderPlanReviewEditor
          key={selectedPromptPlan.id}
          contentPlan={selectedPromptPlan}
          renderPlan={contentPlanDraft.renderPlan}
          onSave={savePromptRenderPlan}
          onError={onError}
          resources={resources}
          sourcePrompt={contentPlanDraft.prompt}
          durationSeconds={durationSeconds}
          onDurationChange={setDurationSeconds}
          onStartRender={startApprovedPromptPlanRender}
          disabled={busy || contentPlanDraft.prompt !== prompt.trim()}
          onWorkspaceChanged={onState}
        />
      )}
      <section className="prompt-job-history">
        <div className="prompt-history-heading">
          <div>
            <span>本机保存</span>
            <h2>生成记录</h2>
          </div>
          <small>{jobs.length} 个作业</small>
        </div>
        {jobs.length ? (
          <div className="prompt-job-list">
            {jobs.map((job) => (
              <button
                type="button"
                key={job.id}
                className={`prompt-job-row${selectedJob?.id === job.id ? " active" : ""}`}
                onClick={() => setSelectedJobId(job.id)}
              >
                <span
                  className={`prompt-job-status prompt-job-status--${job.status}`}
                >
                  {statusLabels[job.status]}
                </span>
                <span className="prompt-job-copy">
                  <strong>{job.prompt}</strong>
                  <small>
                    {job.durationSeconds} 秒 · {job.planner} ·{" "}
                    {formatUpdatedAt(job.updatedAt)}
                  </small>
                  {job.status === "failed" && (
                    <small className="prompt-job-error">{job.error}</small>
                  )}
                </span>
                <span className="prompt-job-progress">
                  {job.status === "completed"
                    ? "播放"
                    : active && selectedJob?.id === job.id
                      ? `${job.progress}%`
                      : "查看"}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="prompt-history-empty">
            生成的视频会保存在本机“视频 / Loop Studio / Prompt
            Videos”目录，并收录到资源库。
          </div>
        )}
      </section>
    </section>
  );
}

/** 应用根界面：加载本地工作区并管理歌曲任务列表与全局设置。 */
export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [activePage, setActivePage] = useState<
    "songs" | "prompt" | "capabilities" | "resources" | "models"
  >("songs");
  const [query, setQuery] = useState("");
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadingTaskId, setUploadingTaskId] = useState<string | null>(null);
  const [contentPlanningTaskIds, setContentPlanningTaskIds] = useState<
    string[]
  >([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<SongTask | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SongTask | null>(null);
  const [deleteMedia, setDeleteMedia] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renderRecoveryIssues, setRenderRecoveryIssues] = useState<
    RenderRecoveryIssue[]
  >([]);
  const [retryingRecovery, setRetryingRecovery] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let receivedUpdate = false;
    let mounted = true;
    const unsubscribe = window.songApp.onRenderRecoveryChanged((issues) => {
      receivedUpdate = true;
      setRenderRecoveryIssues(issues);
    });
    void window.songApp
      .getRenderRecoveryIssues()
      .then((issues) => {
        if (mounted && !receivedUpdate) setRenderRecoveryIssues(issues);
      })
      .catch((error: unknown) => {
        if (mounted)
          setError(
            error instanceof Error ? error.message : "读取视频恢复状态失败",
          );
      });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  async function retryExportRecovery(jobId: string | null) {
    setRetryingRecovery(true);
    try {
      await window.songApp.retryRenderRecovery(jobId);
    } catch (error) {
      setError(error instanceof Error ? error.message : "重试视频恢复失败");
    } finally {
      setRetryingRecovery(false);
    }
  }

  useEffect(() => {
    const unsubscribe = window.songApp.onWorkspaceChanged((state) =>
      setWorkspace(state),
    );
    void window.songApp
      .loadWorkspace()
      .then((state) => {
        setWorkspace((current) =>
          !current ||
          Date.parse(state.updatedAt) >= Date.parse(current.updatedAt)
            ? state
            : current,
        );
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : "读取工作区失败");
      });
    return unsubscribe;
  }, []);

  useEffect(() => {
    /** 提供与 Windows 界面提示一致的 Ctrl+K 搜索快捷键。 */
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  const tasks = useMemo(() => {
    const all = workspace?.tasks ?? [];
    const normalized = query.trim().toLocaleLowerCase();
    return normalized
      ? all.filter((task) =>
          `${task.profile?.songTitle.value ?? ""} ${task.title}`
            .toLocaleLowerCase()
            .includes(normalized),
        )
      : all;
  }, [workspace, query]);

  const selectedTask =
    workspace?.tasks.find((task) => task.id === workspace.selectedTaskId) ??
    null;

  /** 创建新歌曲任务并关闭创建对话框。 */
  async function createTask() {
    setBusy(true);
    setError(null);
    try {
      await window.songApp.createSongTask(newTitle);
      setNewTitle("");
      setNewTaskOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建歌曲任务失败");
    } finally {
      setBusy(false);
    }
  }

  /** 执行工作区修改并统一更新界面或显示错误。 */
  async function updateWorkspace(
    action: () => Promise<WorkspaceState>,
    fallback: string,
  ) {
    try {
      setWorkspace(await action());
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
    }
  }

  /** 打开重命名对话框，避免通过不明显的右键菜单编辑歌曲名称。 */
  function beginRename(task: SongTask) {
    setRenameTarget(task);
    setRenameDraft(task.title);
  }

  /** 保存用户在歌曲任务重命名对话框中的修改。 */
  async function confirmRenameTask() {
    if (!renameTarget) return;
    await updateWorkspace(
      () => window.songApp.renameSongTask(renameTarget.id, renameDraft),
      "重命名失败",
    );
    setRenameTarget(null);
  }

  /** 按明确选项删除歌曲任务及用户选择清理的媒体文件。 */
  async function confirmDeleteTask() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    await updateWorkspace(
      () => window.songApp.deleteSongTask(deleteTarget.id, deleteMedia),
      "删除失败",
    );
    setDeleteBusy(false);
    setDeleteTarget(null);
  }

  /** 导入指定歌曲的简谱图片并汇报未通过校验的文件。 */
  async function uploadScoreImages(taskId: string) {
    setUploadingTaskId(taskId);
    setError(null);
    try {
      const result = await window.songApp.importScoreImages(taskId);
      setWorkspace(result.state);
      if (result.rejected.length) {
        setError(
          result.rejected
            .map((file) => `${file.name}：${file.reason}`)
            .join("；"),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "简谱图片导入失败");
    } finally {
      setUploadingTaskId(null);
    }
  }

  /** 按扩展名拆分混合拖放文件，先导入简谱，再导入并本机分析音频。 */
  async function uploadDroppedSongFiles(taskId: string, files: File[]) {
    if (!files.length) return;
    setUploadingTaskId(taskId);
    setError(null);
    const rejected: string[] = [];
    const scoreFiles: File[] = [];
    const audioFiles: File[] = [];
    const imageExtensions = new Set(["png", "jpg", "jpeg", "webp"]);
    const audioExtensions = new Set(["mp3", "wav", "m4a", "flac", "ogg"]);
    for (const file of files) {
      const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
      if (imageExtensions.has(extension)) scoreFiles.push(file);
      else if (audioExtensions.has(extension)) audioFiles.push(file);
      else
        rejected.push(
          `${file.name}：仅支持 PNG、JPG、WebP 简谱和 MP3、WAV、M4A、FLAC、OGG 音频`,
        );
    }
    if (audioFiles.length > 1) {
      rejected.push(
        ...audioFiles
          .slice(1)
          .map((file) => `${file.name}：每个歌曲任务只能保存一个音频文件`),
      );
    }
    try {
      if (scoreFiles.length) {
        const result = await window.songApp.importDroppedScoreImages(
          taskId,
          scoreFiles,
        );
        setWorkspace(result.state);
        rejected.push(
          ...result.rejected.map((file) => `${file.name}：${file.reason}`),
        );
      }
      if (audioFiles.length) {
        const imported = await window.songApp.importDroppedAudioFile(
          taskId,
          audioFiles[0]!,
        );
        setWorkspace(imported.state);
        if (imported.rejected)
          rejected.push(`${audioFiles[0]!.name}：${imported.rejected}`);
        else if (!imported.cancelled) {
          try {
            const audioUrl = await window.songApp.getAudioUrl(
              taskId,
              imported.state.tasks.find((item) => item.id === taskId)
                ?.audioAsset?.id ?? "",
            );
            const audiomap = await analyzeAudioInWorker(audioUrl);
            setWorkspace(await window.songApp.saveAudioMap(taskId, audiomap));
          } catch (error) {
            rejected.push(
              `${audioFiles[0]!.name}：音频已导入，但本地分析失败：${error instanceof Error ? error.message : "未知错误"}`,
            );
          }
        }
      }
    } catch (error) {
      rejected.push(
        error instanceof Error ? error.message : "混合文件导入失败",
      );
    } finally {
      setUploadingTaskId(null);
    }
    if (rejected.length) setError(rejected.join("；"));
  }

  /** 导入音频后在本机浏览器解码并保存确定性 audiomap。 */
  async function uploadAudioFile(taskId: string): Promise<boolean> {
    setUploadingTaskId(taskId);
    setError(null);
    try {
      const imported = await window.songApp.importAudioFile(taskId);
      setWorkspace(imported.state);
      if (imported.cancelled) return false;
      if (imported.rejected) {
        setError(imported.rejected);
        return false;
      }
      const audioUrl = await window.songApp.getAudioUrl(
        taskId,
        imported.state.tasks.find((item) => item.id === taskId)?.audioAsset
          ?.id ?? "",
      );
      const audiomap = await analyzeAudioInWorker(audioUrl);
      setWorkspace(await window.songApp.saveAudioMap(taskId, audiomap));
      return true;
    } catch (error) {
      setError(
        error instanceof Error
          ? `音频已导入，但本地分析失败：${error.message}`
          : "音频已导入，但本地分析失败",
      );
      return false;
    } finally {
      setUploadingTaskId(null);
    }
  }

  /** 删除本地音频文件并使旧音乐骨架和风格方案过期。 */
  async function removeAudioFile(taskId: string) {
    await updateWorkspace(
      () => window.songApp.removeAudioFile(taskId),
      "删除音频失败",
    );
  }

  /** 确认删除歌曲任务，并让用户选择是否清理关联媒体。 */
  function deleteTask(task: SongTask) {
    const status = getSongTaskStatus(task);
    if (status === "recognizing" || status === "rendering") {
      setError("识谱或视频生成完成后才能删除此歌曲任务");
      return;
    }
    setDeleteTarget(task);
    setDeleteMedia(false);
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <AudioLines size={19} />
          </div>
          <div>
            <div className="brand-name">Loop Studio</div>
            <div className="brand-subtitle">歌曲背景循环视频生成器</div>
          </div>
        </div>
        <div className="workspace-switch" aria-label="当前本地工作区">
          <div className="workspace-icon">
            <Sparkles size={15} />
          </div>
          <div className="workspace-copy">
            <strong>我的工作区</strong>
            <span>本地数据，仅此设备</span>
          </div>
          <span className="muted">本地</span>
        </div>
        <div className="list-heading">
          <span>歌曲任务</span>
          <span className="count">{workspace?.tasks.length ?? 0}</span>
          <button
            className="new-task-icon"
            onClick={() => setNewTaskOpen(true)}
            aria-label="新建歌曲任务"
            title="新建歌曲任务"
          >
            <Plus size={16} />
          </button>
        </div>
        <label className="search-box">
          <Search size={15} />
          <input
            ref={searchInput}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索任务或歌曲"
          />
          <kbd>Ctrl K</kbd>
        </label>
        <div className="task-list">
          {tasks.map((task) => (
            <div
              className={
                "task-item" +
                (task.id === workspace?.selectedTaskId ? " active" : "")
              }
              key={task.id}
            >
              <button
                className="task-main"
                onClick={() => {
                  setActivePage("songs");
                  void updateWorkspace(
                    () => window.songApp.selectSongTask(task.id),
                    "打开歌曲任务失败",
                  );
                }}
                aria-current={
                  task.id === workspace?.selectedTaskId ? "page" : undefined
                }
              >
                <span className="task-dot" />
                <span className="task-item-copy">
                  <strong>{task.profile?.songTitle.value || task.title}</strong>
                  <small>
                    任务 {task.id.slice(0, 8)} ·{" "}
                    {task.scoreAssets.length
                      ? `${task.scoreAssets.length} 张简谱`
                      : task.audioAsset
                        ? "已上传音频"
                        : "尚未上传音频或简谱"}{" "}
                    · {task.styleOptions.filter((style) => !style.stale).length}{" "}
                    种有效风格
                  </small>
                  <small className="task-item-status">
                    {taskStatusLabel(getSongTaskStatus(task), task)}
                    {getLatestRenderJobs(task).length
                      ? ` · ${getLatestRenderJobs(task).filter((job) => job.status === "completed").length}/${getLatestRenderJobs(task).length} 个视频`
                      : ""}
                    {getLatestRenderJobs(task).some(
                      (job) => job.status === "failed",
                    )
                      ? ` · ${getLatestRenderJobs(task).filter((job) => job.status === "failed").length} 项失败`
                      : ""}{" "}
                    · {formatUpdatedAt(task.updatedAt)}
                  </small>
                </span>
              </button>
              <div className="task-actions">
                <button
                  className="task-action"
                  title="重命名任务"
                  aria-label={`重命名任务 ${task.id.slice(0, 8)}`}
                  onClick={() => beginRename(task)}
                >
                  <Pencil size={13} />
                </button>
                <button
                  className="task-action danger-action"
                  title="删除歌曲任务"
                  aria-label={`删除任务 ${task.id.slice(0, 8)}`}
                  onClick={() => deleteTask(task)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
          {(workspace?.tasks.length ?? 0) === 0 && (
            <div className="sidebar-empty">这里会显示每首歌的独立任务</div>
          )}
        </div>
        <div className="sidebar-bottom">
          <button
            className={`nav-button${activePage === "songs" ? " active" : ""}`}
            onClick={() => setActivePage("songs")}
          >
            <AudioLines size={16} />
            歌曲工作台
          </button>
          <button
            className={`nav-button${activePage === "prompt" ? " active" : ""}`}
            onClick={() => setActivePage("prompt")}
          >
            <Sparkles size={16} />
            提示词生成
          </button>
          <button
            className={`nav-button${activePage === "capabilities" ? " active" : ""}`}
            onClick={() => setActivePage("capabilities")}
          >
            <Sparkles size={16} />
            Remotion 能力看板
          </button>
          <button
            className={`nav-button${activePage === "resources" ? " active" : ""}`}
            onClick={() => setActivePage("resources")}
          >
            <Library size={16} />
            资源库
            <span className="nav-count">
              {workspace?.resources.length ?? 0}
            </span>
          </button>
          <button
            className={`nav-button${activePage === "models" ? " active" : ""}`}
            onClick={() => setActivePage("models")}
          >
            <Settings2 size={16} />
            模型设置
          </button>
          <button className="nav-button" onClick={() => setHelpOpen(true)}>
            <CircleHelp size={16} />
            使用帮助
          </button>
          <div className="user-chip">
            <div className="avatar">L</div>
            <div>
              <strong>本地用户</strong>
              <small>数据保存在此设备</small>
            </div>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs">
            <span>工作区</span>
            <span className="crumb-sep">/</span>
            <strong>
              {activePage === "capabilities"
                ? "Remotion 能力看板"
                : activePage === "prompt"
                  ? "提示词生成"
                  : activePage === "resources"
                    ? "资源库"
                    : activePage === "models"
                      ? "模型设置"
                      : selectedTask
                        ? `任务 ${selectedTask.id.slice(0, 8)} · ${selectedTask.profile?.songTitle.value || selectedTask.title}`
                        : "歌曲任务"}
            </strong>
          </div>
          <div className="topbar-actions">
            <span className="local-badge">
              <span />
              本地工作区
            </span>
          </div>
        </header>
        {error && (
          <div className="toast-error">
            <span>{error}</span>
            <button onClick={() => setError(null)}>
              <X size={15} />
            </button>
          </div>
        )}
        {renderRecoveryIssues.map(({ jobId, message }) => (
          <div
            className="style-planning-error"
            role="alert"
            key={jobId ?? "startup"}
          >
            <span>{message}</span>
            <button
              type="button"
              className="secondary-button"
              disabled={retryingRecovery}
              onClick={() => void retryExportRecovery(jobId)}
            >
              重试恢复
            </button>
          </div>
        ))}

        {activePage === "prompt" ? (
          <PromptVideoPage
            jobs={workspace?.promptVideoJobs ?? []}
            resources={workspace?.resources ?? []}
            onState={setWorkspace}
            onError={setError}
            onOpenSettings={() => setActivePage("models")}
          />
        ) : activePage === "capabilities" ? (
          <RemotionCapabilitiesBoard />
        ) : activePage === "resources" ? (
          <ResourceLibraryPage
            assets={workspace?.resources ?? []}
            onState={setWorkspace}
            onError={setError}
          />
        ) : activePage === "models" ? (
          <ModelSettingsPage onError={setError} />
        ) : !selectedTask ? (
          <section className="welcome">
            <div className="welcome-kicker">
              <span className="sparkle-dot" />
              为每首歌，生成独属于它的背景
            </div>
            <h1>
              让简谱，变成一段
              <br />
              <span>循环播放的画面。</span>
            </h1>
            <p>
              从歌曲任务开始。上传简谱，校对歌曲信息，选择视频风格，再导出 MP4。
            </p>
            <button
              className="primary-button large"
              onClick={() => setNewTaskOpen(true)}
            >
              <Plus size={18} />
              新建歌曲任务
            </button>
            <div className="welcome-features">
              <div>
                <span className="feature-icon">
                  <FileImage size={17} />
                </span>
                <strong>简谱识读</strong>
                <small>字段可校对，来源清晰</small>
              </div>
              <div>
                <span className="feature-icon">
                  <Sparkles size={17} />
                </span>
                <strong>多种风格</strong>
                <small>每首歌独立推荐与调整</small>
              </div>
              <div>
                <span className="feature-icon">
                  <AudioLines size={17} />
                </span>
                <strong>批量出片</strong>
                <small>单个或一次生成全部</small>
              </div>
            </div>
          </section>
        ) : (
          <SongTaskPanel
            task={selectedTask}
            resources={workspace?.resources ?? []}
            uploading={uploadingTaskId === selectedTask.id}
            contentPlanningBusy={contentPlanningTaskIds.includes(
              selectedTask.id,
            )}
            onContentPlanningBusyChange={(isBusy) =>
              setContentPlanningTaskIds((current) =>
                isBusy
                  ? current.includes(selectedTask.id)
                    ? current
                    : [...current, selectedTask.id]
                  : current.filter((taskId) => taskId !== selectedTask.id),
              )
            }
            onAudioUpload={() => uploadAudioFile(selectedTask.id)}
            onAudioRemove={() => void removeAudioFile(selectedTask.id)}
            onUpload={() => void uploadScoreImages(selectedTask.id)}
            onDropFiles={(files) =>
              void uploadDroppedSongFiles(selectedTask.id, files)
            }
            onState={setWorkspace}
            onError={setError}
            onOpenSettings={() => setActivePage("models")}
          />
        )}

        {newTaskOpen && (
          <div
            className="modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setNewTaskOpen(false);
            }}
          >
            <form
              className="modal"
              onSubmit={(event) => {
                event.preventDefault();
                void createTask();
              }}
            >
              <div className="modal-header">
                <div>
                  <span className="modal-kicker">新建项目</span>
                  <h2>新建歌曲任务</h2>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setNewTaskOpen(false)}
                >
                  <X size={17} />
                </button>
              </div>
              <label className="field-label" htmlFor="song-title">
                任务名称 <span>可与其他任务同名，歌曲资料单独保存</span>
              </label>
              <input
                id="song-title"
                className="text-input"
                autoFocus
                maxLength={120}
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
                placeholder="例如：月光下的歌"
              />
              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setNewTaskOpen(false)}
                >
                  取消
                </button>
                <button className="primary-button" disabled={busy}>
                  {busy ? "创建中…" : "创建任务"}
                  <span>→</span>
                </button>
              </div>
            </form>
          </div>
        )}
        {renameTarget && (
          <div
            className="modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setRenameTarget(null);
            }}
          >
            <form
              className="modal"
              onSubmit={(event) => {
                event.preventDefault();
                void confirmRenameTask();
              }}
            >
              <div className="modal-header">
                <div>
                  <span className="modal-kicker">
                    任务 {renameTarget.id.slice(0, 8)}
                  </span>
                  <h2>重命名任务</h2>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setRenameTarget(null)}
                  aria-label="关闭"
                >
                  <X size={17} />
                </button>
              </div>
              <label className="field-label" htmlFor="rename-song-title">
                任务名称 <span>允许与其他任务重复</span>
              </label>
              <input
                id="rename-song-title"
                className="text-input"
                maxLength={120}
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                autoFocus
              />
              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setRenameTarget(null)}
                >
                  取消
                </button>
                <button className="primary-button">保存名称</button>
              </div>
            </form>
          </div>
        )}
        {deleteTarget && (
          <div
            className="modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !deleteBusy)
                setDeleteTarget(null);
            }}
          >
            <div className="modal">
              <div className="modal-header">
                <div>
                  <span className="modal-kicker danger-kicker">
                    删除确认 · 任务 {deleteTarget.id.slice(0, 8)}
                  </span>
                  <h2>
                    删除“
                    {deleteTarget.profile?.songTitle.value ||
                      deleteTarget.title}
                    ”任务？
                  </h2>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleteBusy}
                  aria-label="关闭"
                >
                  <X size={17} />
                </button>
              </div>
              <p className="confirmation-copy">
                删除后，这个独立任务的歌曲资料、识谱信息、风格方案和结果记录会从工作区移除。
              </p>
              <label className="delete-media-option">
                <input
                  type="checkbox"
                  checked={deleteMedia}
                  onChange={(event) => setDeleteMedia(event.target.checked)}
                  disabled={deleteBusy}
                />
                <span>
                  <strong>同时永久删除简谱图片和已导出的视频</strong>
                  <small>
                    默认保留媒体文件；勾选后将删除应用管理目录内的关联文件。
                  </small>
                </span>
              </label>
              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleteBusy}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="danger-button"
                  onClick={() => void confirmDeleteTask()}
                  disabled={deleteBusy}
                >
                  {deleteBusy ? "正在删除…" : "删除歌曲任务"}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
    </div>
  );
}

/** 展示单首歌的图片、资料校对、风格选择和视频生成结果。 */
function SongTaskPanel({
  task,
  resources,
  uploading,
  contentPlanningBusy,
  onContentPlanningBusyChange,
  onAudioUpload,
  onAudioRemove,
  onUpload,
  onDropFiles,
  onState,
  onError,
  onOpenSettings,
}: {
  task: SongTask;
  resources: ResourceAsset[];
  uploading: boolean;
  contentPlanningBusy: boolean;
  onContentPlanningBusyChange: (busy: boolean) => void;
  onAudioUpload: () => Promise<boolean>;
  onAudioRemove: () => void;
  onUpload: () => void;
  onDropFiles: (files: File[]) => void;
  onState: (state: WorkspaceState) => void;
  onError: (message: string | null) => void;
  onOpenSettings: () => void;
}) {
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [profileDraft, setProfileDraft] = useState<SongProfile>(
    () => task.profile ?? emptySongProfile(),
  );
  const [showProfileEditor, setShowProfileEditor] = useState(
    Boolean(task.profile),
  );
  const [entryStage, setEntryStage] = useState<"choose" | "upload" | "profile">(
    () =>
      task.profile ? "profile" : task.scoreAssets.length ? "upload" : "choose",
  );
  const [profileCollapsed, setProfileCollapsed] = useState(() =>
    Boolean(task.profile && task.profileConfirmed),
  );
  const [review, setReview] = useState<RecognitionReview | null>(null);
  const [styleReview, setStyleReview] =
    useState<StyleRecommendationReview | null>(null);
  const styleReviewTaskIdRef = useRef<string | null>(null);
  const currentTaskIdRef = useRef(task.id);
  currentTaskIdRef.current = task.id;
  const [stylePlanningError, setStylePlanningError] = useState<string | null>(
    null,
  );
  const [recognitionBusy, setRecognitionBusy] = useState(false);
  const styleRecommendationBusy = contentPlanningBusy;
  const [contentPlanSaving, setContentPlanSaving] = useState(false);
  const [planRenderBusy, setPlanRenderBusy] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [intensityDrafts, setIntensityDrafts] = useState<
    Record<string, number>
  >({});
  const [renderConfirmation, setRenderConfirmation] = useState<string[] | null>(
    null,
  );
  const [planRenderConfirmationOpen, setPlanRenderConfirmationOpen] =
    useState(false);
  const [renderImageProviders, setRenderImageProviders] = useState<
    ImageProviderEntrySettings[]
  >([]);
  const [allowRemoteImageGeneration, setAllowRemoteImageGeneration] =
    useState(false);
  const [durationSeconds, setDurationSeconds] = useState(() => {
    const selectedPlan = task.visualContentDrafts?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
        task.visualContentDrafts?.candidates.selectedCandidateId,
    )?.plan;
    if (selectedPlan?.status === "approved") {
      const compiledDuration =
        task.renderPlan?.visualContentPlanId === selectedPlan.id &&
        task.renderPlan.status === "approved"
          ? task.renderPlan.compilerSnapshot?.durationSeconds
          : undefined;
      return (
        compiledDuration ?? getSuggestedContentPlanDurationSeconds(selectedPlan)
      );
    }
    return task.renderDurationSeconds ?? DEFAULT_RENDER_DURATION_SECONDS;
  });
  const [previewAssetId, setPreviewAssetId] = useState<string | null>(null);
  const [previewRegion, setPreviewRegion] = useState<[number, number, number, number] | null>(null);
  const [copiedJobId, setCopiedJobId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [assetToRemove, setAssetToRemove] = useState<string | null>(null);
  const [assetBusy, setAssetBusy] = useState(false);
  const [scoreRhythmDraft, setScoreRhythmDraft] = useState("");
  const [scoreRhythmError, setScoreRhythmError] = useState<string | null>(null);
  const [scoreRhythmSaving, setScoreRhythmSaving] = useState(false);

  const renderImagePlans = (renderConfirmation ?? []).flatMap((styleId) => {
    const style = task.styleOptions.find((item) => item.id === styleId);
    return (style?.visualSpec?.planned_assets ?? [])
      .filter(
        (asset) =>
          asset.kind === "image" &&
          style?.visualSpec?.elements.some(
            (element) =>
              element.type === "image_asset" &&
              element.params.asset_key === asset.asset_key,
          ),
      )
      .map((asset) => ({ styleName: style?.name ?? "视频风格", asset }));
  });
  const configuredRenderImageProviders = renderImageProviders
    .filter((provider) => provider.apiKeyConfigured)
    .sort((left, right) => left.priority - right.priority);
  const remoteImageGenerationMayOccur =
    renderImagePlans.length > 0 && configuredRenderImageProviders.length > 0;

  const profileFingerprint = JSON.stringify(task.profile);
  const scoreRhythmSnapshot = JSON.stringify(
    task.scoreRhythm ?? { version: 1, measures: [] },
    null,
    2,
  );
  const scoreRhythmDisabled =
    scoreRhythmSaving || task.status === "rendering" || task.status === "recognizing";
  const scoreAssetFingerprint = task.scoreAssets
    .map((asset) => asset.id)
    .join("|");

  useEffect(() => {
    setProfileDraft(task.profile ?? emptySongProfile());
    setShowProfileEditor(Boolean(task.profile));
    setEntryStage(
      task.profile ? "profile" : task.scoreAssets.length ? "upload" : "choose",
    );
    setProfileCollapsed(Boolean(task.profile && task.profileConfirmed));
  }, [task.id, profileFingerprint, task.profileConfirmed]);

  useEffect(() => {
    setScoreRhythmDraft(scoreRhythmSnapshot);
    setScoreRhythmError(null);
  }, [task.id, scoreRhythmSnapshot]);

  async function saveRhythm(input: unknown) {
    const result = scoreRhythmSchema.safeParse(input);
    if (!result.success) {
      setScoreRhythmError(result.error.issues.map(({ path, message }) =>
        `${path.join(".") || "简谱节奏"} · ${message}`,
      ).join("；"));
      return;
    }
    setScoreRhythmError(null);
    setScoreRhythmSaving(true);
    try {
      onState(await window.songApp.saveScoreRhythm(task.id, result.data));
    } catch (cause) {
      setScoreRhythmError(cause instanceof Error ? cause.message : "节奏保存失败");
    } finally {
      setScoreRhythmSaving(false);
    }
  }

  function addScoreMeasure() {
    try {
      const draft = scoreRhythmSchema.parse(JSON.parse(scoreRhythmDraft));
      const prior = draft.measures.at(-1);
      const measure: ScoreRhythm["measures"][number] = {
        id: crypto.randomUUID(),
        label: String(draft.measures.length + 1),
        timeSignature: prior?.timeSignature ?? profileDraft.timeSignature.value,
        tempoBpm: prior?.tempoBpm ?? profileDraft.tempoBpm.value,
        tempoUnit: prior?.tempoUnit ?? profileDraft.tempoUnit?.value ?? null,
        pickup: false,
        repeatStart: false,
        repeatEnd: false,
        ending: null,
        events: [],
        source: prior?.source ?? {
          assetId: task.scoreAssets[0]!.id,
          page: 1,
          region: [0, 0, 1, 1],
        },
        confirmed: false,
      };
      setScoreRhythmError(null);
      setScoreRhythmDraft(JSON.stringify({
        ...draft,
        measures: [...draft.measures, measure],
      }, null, 2));
    } catch {
      setScoreRhythmError("请先修正编辑器中现有的小节数据");
    }
  }

  useEffect(() => {
    setStyleReview(null);
    styleReviewTaskIdRef.current = null;
    setStylePlanningError(null);
  }, [task.id]);

  useEffect(() => {
    if (!task.profile && task.scoreAssets.length && entryStage === "choose") {
      setEntryStage("upload");
    }
  }, [task.id, profileFingerprint, scoreAssetFingerprint, entryStage]);

  useEffect(() => {
    let active = true;
    void Promise.all(
      task.scoreAssets.map(
        async (asset) =>
          [
            asset.id,
            await window.songApp.readScoreImage(task.id, asset.id),
          ] as const,
      ),
    )
      .then((entries) => {
        if (active) setPreviews(Object.fromEntries(entries));
      })
      .catch(() => {
        if (active) setPreviews({});
      });
    return () => {
      active = false;
    };
  }, [task.id, scoreAssetFingerprint]);

  /** 更新字段草稿；内容改变后撤销该字段原有的确认。 */
  function updateProfileField<K extends keyof SongProfile>(
    key: K,
    value: NonNullable<SongProfile[K]>["value"],
  ) {
    setProfileDraft((current) => ({
      ...current,
      [key]: {
        ...current[key],
        value,
        source: "user",
        confidence: value === null || value === "" ? "unknown" : "high",
        editedByUser: true,
        confirmed: false,
        recognitionIssue: undefined,
        reviewedByUser: undefined,
      },
    }));
  }

  /** 标记单个歌曲资料字段已由用户核对或重新设为待核对。 */
  function confirmProfileField<K extends keyof SongProfile>(
    key: K,
    confirmed: boolean,
  ) {
    setProfileDraft((current) => ({
      ...current,
      [key]: {
        ...current[key],
        confirmed,
        ...(confirmed &&
        (key === "tempoBpm" || key === "timeSignature" || key === "tempoUnit")
          ? { reviewedByUser: true as const }
          : {}),
      },
    }));
  }

  const profileComplete = areFocusedProfileFieldsReviewed(profileDraft);
  const taskProfileConfirmed = Boolean(
    task.profileConfirmed &&
    task.profile &&
    areFocusedProfileFieldsReviewed(task.profile),
  );
  const profileFieldsReviewed = Boolean(
    task.profile && areFocusedProfileFieldsReviewed(task.profile),
  );
  const profileStatus = taskProfileConfirmed
    ? "信息已确认"
    : task.profile
      ? profileFieldsReviewed
        ? "待整体确认"
        : "待校对"
      : "等待识谱";
  const taskHasStyles = task.styleOptions.some((style) => !style.stale);
  const selectedContentPlan =
    task.visualContentDrafts?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
        task.visualContentDrafts?.candidates.selectedCandidateId,
    )?.plan;
  useEffect(() => {
    if (selectedContentPlan?.status === "approved") {
      const compiledDuration =
        task.renderPlan?.visualContentPlanId === selectedContentPlan.id &&
        task.renderPlan.status === "approved"
          ? task.renderPlan.compilerSnapshot?.durationSeconds
          : undefined;
      setDurationSeconds(
        compiledDuration ??
          getSuggestedContentPlanDurationSeconds(selectedContentPlan),
      );
      return;
    }
    setDurationSeconds(
      task.renderDurationSeconds ?? DEFAULT_RENDER_DURATION_SECONDS,
    );
  }, [
    task.id,
    task.renderDurationSeconds,
    selectedContentPlan?.id,
    selectedContentPlan?.updatedAt,
    selectedContentPlan?.status,
    task.renderPlan?.visualContentPlanId,
    task.renderPlan?.status,
    task.renderPlan?.compilerSnapshot?.durationSeconds,
  ]);
  const contentPlanApprovalMissing = Boolean(
    task.visualContentDrafts && selectedContentPlan?.status !== "approved",
  );
  const routePlanCatalogNeedsReview = Boolean(
    task.renderPlan &&
    validateRenderPlanAgainstCatalog(task.renderPlan).length > 0,
  );
  const routePlanApprovalMissing = Boolean(
    task.visualContentDrafts &&
    selectedContentPlan?.status === "approved" &&
    (task.renderPlan?.status !== "approved" ||
      task.renderPlan.visualContentPlanId !== selectedContentPlan.id ||
      routePlanCatalogNeedsReview),
  );
  const routePlanCompilationPending = Boolean(
    !routePlanApprovalMissing &&
    task.renderPlan?.status === "approved" &&
    (task.renderPlan.compilerStatus !== "ready" ||
      !task.renderPlan.compilerSnapshot?.frozenRender ||
      task.renderPlan.compilerSnapshot?.durationSeconds !== durationSeconds),
  );
  const routePlanRenderPending = Boolean(
    !routePlanApprovalMissing &&
    task.visualContentDrafts &&
    task.renderPlan?.status === "approved" &&
    task.renderPlan.compilerStatus === "ready" &&
    task.renderPlan.compilerSnapshot?.frozenRender &&
    task.renderPlan.compilerSnapshot?.durationSeconds === durationSeconds,
  );
  const taskHasResults = task.renderJobs.some(
    (job) => job.status === "completed",
  );
  const songVisualWorkflowStep = taskHasResults
    ? 4
    : !taskProfileConfirmed
      ? 0
      : !task.visualContentDrafts || contentPlanApprovalMissing
        ? 1
        : routePlanApprovalMissing
          ? 2
          : routePlanCompilationPending
            ? 3
            : routePlanRenderPending
              ? 4
              : 1;
  const currentTaskStatus = getSongTaskStatus(task);
  const selectedStyleIds = task.styleOptions
    .filter((style) => style.selected && !style.stale)
    .map((style) => style.id);
  const profileDraftChanged = Boolean(
    task.profile &&
    JSON.stringify(profileDraft) !== JSON.stringify(task.profile),
  );
  const profileHasValues = Object.values(profileDraft).some(
    (field) => field.value !== null && field.value !== "",
  );
  const profileActionVisible =
    showProfileEditor && (!taskProfileConfirmed || profileDraftChanged);
  const focusedReviewCount = Object.values(profileDraft).filter(
    (field) => profileFieldNeedsFocusedReview(field) && !field.confirmed,
  ).length;
  const profileSummaryItems = (
    [
      [
        "速度",
        profileDraft.tempoBpm.value ? `${profileDraft.tempoBpm.value} BPM` : "",
      ],
      ["拍号", profileDraft.timeSignature.value ?? ""],
      ["调性", profileDraft.keySignature.value ?? ""],
      ["情绪", profileDraft.mood.value ?? ""],
    ] as Array<[string, string]>
  ).filter(([, value]) => Boolean(value));
  const hasUncommittedIntensity = Object.keys(intensityDrafts).length > 0;
  const exportBlocked =
    !taskProfileConfirmed ||
    profileDraftChanged ||
    hasUncommittedIntensity ||
    contentPlanApprovalMissing ||
    routePlanApprovalMissing ||
    routePlanCompilationPending ||
    routePlanRenderPending ||
    task.status === "rendering";
  const highlightPlanningAction =
    taskProfileConfirmed &&
    !task.visualContentDrafts &&
    selectedStyleIds.length === 0;
  const highlightRenderAction = routePlanRenderPending
    ? taskProfileConfirmed &&
      !profileDraftChanged &&
      !hasUncommittedIntensity &&
      task.status !== "rendering"
    : selectedStyleIds.length > 0 && !exportBlocked;
  const renderActionLabel = routePlanRenderPending
    ? "生成已确认方案"
    : !taskProfileConfirmed
      ? "先确认歌曲信息"
      : profileDraftChanged || hasUncommittedIntensity
        ? "先保存资料修改"
        : contentPlanApprovalMissing
          ? "先确认画面方案"
          : routePlanApprovalMissing
            ? "先确认技术路线"
            : routePlanCompilationPending
              ? "先准备素材与规格"
              : selectedStyleIds.length
                ? `导出已选（${selectedStyleIds.length}）`
                : "选择方案后导出";
  const workflowHint = !taskProfileConfirmed
    ? "先检查并确认歌曲信息；确认后即可规划画面方案。"
    : !task.visualContentDrafts
      ? "规划画面方案会结合歌曲资料与音乐骨架，给出 3 个方向供你比较；规划阶段不会生成图片或视频。"
      : contentPlanApprovalMissing
        ? "比较 3 个画面方向，选定并确认一个方案后，再审阅实现路线和素材准备。"
        : routePlanApprovalMissing
          ? "逐项确认画面元素的实现方式；保存并确认路线后，再准备素材和输出规格。"
          : routePlanCompilationPending
            ? "按方案导入或选择所需素材，确认时长后编译画面规格。"
            : routePlanRenderPending
              ? "方案、路线和画面规格均已确认，可以开始本机渲染循环视频。"
              : taskHasResults
                ? "视频生成记录会保留在下方；需要时可以调整方案后再次导出。"
                : "确认画面方案和实现路线后，即可准备素材并生成视频。";

  /** 保存歌曲资料；可选择提交全部字段的人工核对结果。 */
  async function saveProfile(confirmed: boolean) {
    setProfileBusy(true);
    onError(null);
    try {
      onState(
        await window.songApp.saveSongProfile(task.id, profileDraft, confirmed),
      );
      if (confirmed) onError(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存歌曲资料失败");
    } finally {
      setProfileBusy(false);
    }
  }

  /** 创建识谱外发确认单；图片仅在用户确认后发送。 */
  async function beginRecognition() {
    onError(null);
    try {
      setReview(await window.songApp.prepareScoreRecognition(task.id));
    } catch (error) {
      onError(error instanceof Error ? error.message : "无法准备识谱");
      onOpenSettings();
    }
  }

  /** 使用确认单启动识谱，并将识别结果载入待校对资料。 */
  async function confirmRecognition() {
    if (!review) return;
    setRecognitionBusy(true);
    onError(null);
    try {
      onState(await window.songApp.recognizeSongTask(task.id, review.token));
      setReview(null);
      setEntryStage("profile");
      setShowProfileEditor(true);
      setProfileCollapsed(false);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "识谱失败，图片已保留，可稍后重试或手动录入",
      );
      setReview(null);
    } finally {
      setRecognitionBusy(false);
    }
  }

  /** 先展示外发范围，让用户明确确认后再请求模型。 */
  async function recommendStyles() {
    if (styleRecommendationBusy) return;
    onContentPlanningBusyChange(true);
    onError(null);
    setStylePlanningError(null);
    try {
      let audiomap = task.audiomap;
      if (
        task.audioAsset &&
        (audiomap?.source !== "audio" || !audiomap.beat_status)
      ) {
        const audioUrl = await window.songApp.getAudioUrl(
          task.id,
          task.audioAsset.id,
        );
        audiomap = await analyzeAudioInWorker(audioUrl);
        onState(await window.songApp.saveAudioMap(task.id, audiomap));
      }
      setStyleReview(await window.songApp.prepareStyleRecommendation(task.id));
      styleReviewTaskIdRef.current = task.id;
    } catch (error) {
      onError(error instanceof Error ? error.message : "风格推荐失败");
      setStylePlanningError(
        error instanceof Error ? error.message : "无法准备内容规划请求",
      );
      onOpenSettings();
    } finally {
      onContentPlanningBusyChange(false);
    }
  }

  /** 用用户确认的歌曲资料生成歌曲专属创意方向。 */
  async function confirmStyleRecommendation() {
    if (
      !styleReview ||
      styleRecommendationBusy ||
      styleReviewTaskIdRef.current !== task.id
    )
      return;
    onContentPlanningBusyChange(true);
    setStylePlanningError(null);
    onError(null);
    try {
      onState(
        await window.songApp.planSongVisualContent(task.id, styleReview.token),
      );
      if (styleReviewTaskIdRef.current === task.id) {
        setStyleReview(null);
        styleReviewTaskIdRef.current = null;
        setStylePlanningError(null);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "内容方案生成失败";
      if (currentTaskIdRef.current === task.id) setStylePlanningError(message);
      if (styleReviewTaskIdRef.current === task.id) {
        try {
          const renewedReview = await window.songApp.prepareStyleRecommendation(
            task.id,
          );
          if (styleReviewTaskIdRef.current === task.id)
            setStyleReview(renewedReview);
        } catch (renewError) {
          if (styleReviewTaskIdRef.current === task.id) {
            setStyleReview(null);
            styleReviewTaskIdRef.current = null;
          }
          const renewMessage =
            renewError instanceof Error
              ? renewError.message
              : "无法重新准备外发确认";
          if (currentTaskIdRef.current === task.id)
            setStylePlanningError(`${message}；${renewMessage}`);
        }
      }
    } finally {
      onContentPlanningBusyChange(false);
    }
  }

  /** 将用户选中的内容方案和审阅修改保存到歌曲工作区。 */
  async function saveContentPlan(
    candidates: SongVisualContentDrafts["candidates"],
  ) {
    if (!task.visualContentDrafts) throw new Error("没有可保存的内容计划");
    setContentPlanSaving(true);
    try {
      onState(
        await window.songApp.updateSongVisualContentDrafts(task.id, {
          ...task.visualContentDrafts,
          candidates,
        }),
      );
    } finally {
      setContentPlanSaving(false);
    }
  }

  async function saveRenderPlan(renderPlan: RenderPlan) {
    setContentPlanSaving(true);
    try {
      onState(await window.songApp.updateSongRenderPlan(task.id, renderPlan));
    } finally {
      setContentPlanSaving(false);
    }
  }

  /** 更新一个风格的选择状态，并保留其余有效选择。 */
  async function setStyleSelected(styleId: string, selected: boolean) {
    const ids = selected ? [styleId] : [];
    try {
      onState(await window.songApp.selectSongStyles(task.id, ids));
    } catch (error) {
      onError(error instanceof Error ? error.message : "更新风格选择失败");
    }
  }

  /** 保存当前风格的动效强度调整。 */
  async function updateStyleIntensity(styleId: string, intensity: number) {
    try {
      onState(
        await window.songApp.updateSongStyleIntensity(
          task.id,
          styleId,
          intensity,
        ),
      );
      setIntensityDrafts((drafts) => {
        const next = { ...drafts };
        delete next[styleId];
        return next;
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存风格参数失败");
    }
  }

  /** 为指定风格创建视频导出作业。 */
  async function startRender(styleIds: string[]) {
    if (!task.profileConfirmed) {
      onError("请先确认整首歌曲信息后再导出");
      return;
    }
    if (task.visualContentDrafts && contentPlanApprovalMissing) {
      onError("请先选择并确认一个内容方案，再进入后续渲染规划。");
      return;
    }
    if (task.visualContentDrafts && routePlanApprovalMissing) {
      onError("请先为当前确认的内容方案选择并确认技术路线。");
      return;
    }
    if (routePlanCompilationPending) {
      onError(
        "技术路线已确认；请先完成素材准备并编译当前输出时长的 VisualSpec。",
      );
      return;
    }
    if (routePlanRenderPending) {
      onError("此计划已编译，正在通过固定 Remotion 队列生成视频。");
      return;
    }
    if (profileDraftChanged || hasUncommittedIntensity) {
      onError("请先保存歌曲资料和风格强度，再开始导出");
      return;
    }
    if (!styleIds.length) return;
    const duration =
      task.renderDurationSeconds ?? DEFAULT_RENDER_DURATION_SECONDS;
    if (!task.profile) {
      onError("找不到已确认的歌曲资料");
      return;
    }
    const hasPlannedImages = styleIds.some((styleId) =>
      task.styleOptions
        .find((style) => style.id === styleId)
        ?.visualSpec?.elements.some(
          (element) => element.type === "image_asset",
        ),
    );
    if (hasPlannedImages) {
      try {
        const settings = await window.songApp.getImageProviderSettings();
        setRenderImageProviders(
          settings.providers.filter((provider) => provider.apiKeyConfigured),
        );
      } catch (error) {
        onError(
          error instanceof Error ? error.message : "无法读取图片生成服务设置",
        );
        return;
      }
    } else {
      setRenderImageProviders([]);
    }
    setAllowRemoteImageGeneration(false);
    setDurationSeconds(duration);
    setRenderConfirmation(styleIds);
  }

  /** 提交用户确认的导出计划，并将作业加入当前歌曲队列。 */
  async function createRenderJobs(
    styleIds: string[],
    requestedDurationSeconds: number,
    allowExternalImages: boolean,
  ) {
    onError(null);
    try {
      onState(
        await window.songApp.startRender(
          task.id,
          styleIds,
          requestedDurationSeconds,
          allowExternalImages,
        ),
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : "创建视频作业失败");
    }
  }

  /** 按当前已编译并批准的 VisualSpec 启动歌曲渲染作业。 */
  async function startApprovedPlanRender() {
    if (
      profileDraftChanged ||
      hasUncommittedIntensity ||
      !taskProfileConfirmed
    ) {
      onError("请先保存并确认歌曲资料，再生成已确认方案。");
      return;
    }
    setPlanRenderConfirmationOpen(true);
  }

  async function confirmApprovedPlanRender() {
    setPlanRenderBusy(true);
    onError(null);
    try {
      onState(
        await window.songApp.startVisualPlanRender(task.id, durationSeconds),
      );
      setPlanRenderConfirmationOpen(false);
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "创建已确认方案渲染作业失败",
      );
    } finally {
      setPlanRenderBusy(false);
    }
  }

  /** 清除全部风格选择，避免误触时批量启动多个导出。 */
  async function clearStyleSelection() {
    try {
      onState(await window.songApp.selectSongStyles(task.id, []));
    } catch (error) {
      onError(error instanceof Error ? error.message : "更新风格选择失败");
    }
  }

  /** 复制已导出 MP4 的完整路径，便于粘贴到用户自己的播放器或工具中。 */
  async function copyOutputPath(jobId: string) {
    try {
      await window.songApp.copyRenderOutputPath(task.id, jobId);
      setCopiedJobId(jobId);
      window.setTimeout(
        () => setCopiedJobId((current) => (current === jobId ? null : current)),
        1800,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : "复制文件路径失败");
    }
  }

  /** 取消当前歌曲的指定视频导出作业。 */
  async function cancelRender(jobId: string) {
    try {
      onState(await window.songApp.cancelRender(task.id, jobId));
    } catch (error) {
      onError(error instanceof Error ? error.message : "取消视频作业失败");
    }
  }

  /** 替换当前任务的一张简谱图片。 */
  async function replaceScoreImage(assetId: string) {
    setAssetBusy(true);
    onError(null);
    try {
      const result = await window.songApp.replaceScoreImage(task.id, assetId);
      if (!result.cancelled) onState(result.state);
      if (result.rejected.length)
        onError(
          result.rejected
            .map((file) => `${file.name}：${file.reason}`)
            .join("；"),
        );
    } catch (error) {
      onError(error instanceof Error ? error.message : "替换简谱图片失败");
    } finally {
      setAssetBusy(false);
    }
  }

  /** 确认后删除指定简谱图片，并更新当前歌曲资料状态。 */
  async function confirmRemoveScoreImage() {
    if (!assetToRemove) return;
    setAssetBusy(true);
    try {
      onState(await window.songApp.removeScoreImage(task.id, assetToRemove));
      setAssetToRemove(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : "删除简谱图片失败");
    } finally {
      setAssetBusy(false);
    }
  }

  return (
    <div className="song-view">
      <div className="song-heading">
        <div>
          <div className="section-eyebrow">
            任务 {task.id.slice(0, 8)} ·{" "}
            {taskStatusLabel(getSongTaskStatus(task), task)}
          </div>
          <h1>{task.profile?.songTitle.value || task.title}</h1>
          <p>
            {taskProfileConfirmed
              ? "歌曲资料已确认。可以继续规划画面方案、确认素材或生成视频。"
              : task.profile
                ? "检查并确认歌曲资料，之后即可规划画面方案。"
                : "添加简谱、歌曲音频或手动填写资料，开始创建循环视频。"}
          </p>
        </div>
      </div>
      <section
        className={`panel intake-panel${dragActive ? " is-file-dragging" : ""}`}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(event) => {
          const nextTarget = event.relatedTarget;
          if (
            nextTarget instanceof Node &&
            event.currentTarget.contains(nextTarget)
          )
            return;
          setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          const files = Array.from(event.dataTransfer.files);
          if (files.length) onDropFiles(files);
        }}
      >
        {entryStage === "choose" && (
          <div className="intake-choice">
            <div className="panel-heading">
              <div>
                <h2>先添加歌曲信息</h2>
                <p>选择一种方式开始，之后仍可补充或修改资料。</p>
              </div>
            </div>
            <div className="intake-choice-grid">
              <button
                type="button"
                className="intake-choice-card"
                onClick={() =>
                  void onAudioUpload().then((imported) => {
                    if (imported) {
                      setShowProfileEditor(true);
                      setEntryStage("profile");
                    }
                  })
                }
                disabled={uploading}
              >
                <span className="intake-choice-icon">
                  <AudioLines size={22} />
                </span>
                <strong>
                  {uploading ? "正在本地分析音频…" : "上传歌曲音频"}
                </strong>
                <small>音频保留在本机，并提取节奏和能量骨架</small>
              </button>
              <button
                type="button"
                className="intake-choice-card"
                onClick={() => setEntryStage("upload")}
              >
                <span className="intake-choice-icon">
                  <FileImage size={22} />
                </span>
                <strong>上传简谱图片</strong>
                <small>预览图片后，可识别歌曲信息与谱面摘要</small>
              </button>
              <button
                type="button"
                className="intake-choice-card"
                onClick={() => {
                  setShowProfileEditor(true);
                  setProfileCollapsed(false);
                  setEntryStage("profile");
                }}
              >
                <span className="intake-choice-icon">
                  <Pencil size={21} />
                </span>
                <strong>手动填写歌曲信息</strong>
                <small>直接打开歌曲资料表单，自行输入内容</small>
              </button>
            </div>
          </div>
        )}
        {entryStage === "upload" && (
          <section className="panel score-panel">
            <div className="panel-heading">
              <div>
                <h2>上传简谱图片</h2>
                <p>每个歌曲任务只允许一张图片。上传后可先预览，再开始识别。</p>
              </div>
              <button
                className="text-button"
                onClick={() => {
                  setShowProfileEditor(true);
                  setProfileCollapsed(false);
                  setEntryStage("profile");
                }}
              >
                手动填写
              </button>
            </div>
            <div className="audio-source-card">
              <div>
                <strong>歌曲音频（可选，优先用于音乐骨架分析）</strong>
                <span>
                  {task.audioAsset
                    ? `${task.audioAsset.name} · ${(task.audioAsset.size / 1024 / 1024).toFixed(1)} MB${task.audiomap ? ` · ${audioTempoLabel(task.audiomap)} · ${task.audiomap.duration_seconds.toFixed(1)} 秒` : " · 待分析"}`
                    : "支持 MP3、WAV、M4A、FLAC、OGG，最大 50 MB"}
                </span>
                {task.audioAsset && task.audiomap && (
                  <small>
                    分析来源：本地音频 · 循环建议{" "}
                    {task.audiomap.summary_for_llm.recommended_loop_seconds} 秒
                  </small>
                )}
              </div>
              {task.audioAsset ? (
                <button
                  className="text-action"
                  onClick={onAudioRemove}
                  disabled={uploading || task.status === "rendering"}
                >
                  删除音频
                </button>
              ) : (
                <button
                  className="secondary-button"
                  onClick={() => void onAudioUpload()}
                  disabled={uploading || task.status === "rendering"}
                >
                  {uploading ? "本地分析中…" : "选择音频"}
                </button>
              )}
            </div>
            {task.audioAsset && task.audiomap?.source === "audio" && (
              <AudioAnalysisDisclosure audiomap={task.audiomap} />
            )}
            {task.audioAsset && !task.audiomap && (
              <p className="audio-analysis-pending">
                音频已保存在本机，分析结果尚未生成；点击“推荐视频风格”时会先尝试分析。
              </p>
            )}
            {task.scoreAssets.length === 0 && (
              <button
                className="upload-dropzone"
                onClick={onUpload}
                disabled={
                  uploading ||
                  assetBusy ||
                  task.status === "recognizing" ||
                  task.status === "rendering"
                }
              >
                <span className="upload-icon">
                  <FileImage size={22} />
                </span>
                <strong>{uploading ? "正在导入图片…" : "上传简谱图片"}</strong>
                <small>
                  PNG、JPG 或 WebP，单张不超过 25 MB；也可将简谱和音频拖到此面板
                </small>
                <span className="upload-button">选择文件或拖放</span>
              </button>
            )}
            {task.scoreAssets.length > 0 && (
              <div className="score-gallery">
                {task.scoreAssets.map((asset, index) => (
                  <figure className="score-card" key={asset.id}>
                    {previews[asset.id] ? (
                      <button
                        type="button"
                        className="score-preview-button"
                        onClick={() => setPreviewAssetId(asset.id)}
                        aria-label={`放大查看简谱图片 ${index + 1}`}
                      >
                        <img
                          src={previews[asset.id]}
                          alt={`简谱图片 ${index + 1}`}
                        />
                      </button>
                    ) : (
                      <div className="score-preview-pending">加载预览…</div>
                    )}
                    <figcaption>
                      <strong title={asset.name}>
                        {task.scoreAssets.length > 1 ? `${index + 1}. ` : ""}
                        {asset.name}
                      </strong>
                      <span>
                        {asset.width} × {asset.height}
                      </span>
                      <div className="score-page-actions">
                        <button
                          className="icon-button"
                          title="替换简谱图片"
                          aria-label="替换简谱图片"
                          disabled={
                            assetBusy ||
                            uploading ||
                            task.status === "recognizing" ||
                            task.status === "rendering"
                          }
                          onClick={() => void replaceScoreImage(asset.id)}
                        >
                          <RefreshCw size={13} />
                        </button>
                        <button
                          className="icon-button danger-page-action"
                          title="删除简谱图片"
                          aria-label="删除简谱图片"
                          disabled={
                            assetBusy ||
                            uploading ||
                            task.status === "recognizing" ||
                            task.status === "rendering"
                          }
                          onClick={() => setAssetToRemove(asset.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
            <div className="intake-actions">
              {task.scoreAssets.length > 1 && (
                <button
                  className="secondary-button"
                  onClick={() => setEntryStage("profile")}
                >
                  手动填写歌曲信息
                </button>
              )}
              {task.scoreAssets.length === 1 && (
                <button
                  className="primary-button"
                  onClick={() => void beginRecognition()}
                  disabled={
                    recognitionBusy ||
                    assetBusy ||
                    task.status === "recognizing" ||
                    task.status === "rendering"
                  }
                >
                  <Sparkles size={15} />
                  {task.status === "recognizing" || recognitionBusy
                    ? "识谱中…"
                    : "识别歌曲信息"}
                </button>
              )}
              {task.scoreAssets.length === 0 && (
                <button
                  className="secondary-button"
                  onClick={() => setEntryStage("choose")}
                >
                  返回选择方式
                </button>
              )}
            </div>
          </section>
        )}
        {entryStage === "profile" && (
          <section className="panel profile-panel">
            <div className="panel-heading">
              <div>
                <h2>歌曲信息</h2>
                <p>
                  {task.profileConfirmed
                    ? "识别结果已自动保存，可继续编辑。"
                    : "填写或检查歌曲资料，保存后用于生成专属视频风格。"}
                </p>
              </div>
              <div className="profile-panel-actions">
                <span className="status-pill muted-pill">{profileStatus}</span>
                <button
                  className="secondary-button collapse-profile-button"
                  onClick={() => setProfileCollapsed((collapsed) => !collapsed)}
                  aria-expanded={!profileCollapsed}
                >
                  {profileCollapsed ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronUp size={14} />
                  )}
                  {profileCollapsed ? "展开" : "收起"}
                </button>
              </div>
            </div>
            {profileCollapsed && profileSummaryItems.length > 0 && (
              <div className="profile-summary" aria-label="歌曲资料摘要">
                {profileSummaryItems.map(([label, value]) => (
                  <span key={label}>
                    <small>{label}</small>
                    {value}
                  </span>
                ))}
              </div>
            )}
            {profileCollapsed && task.scoreRhythm?.measures.some((measure) => !measure.confirmed) && (
              <p className="score-rhythm-pending" role="status">
                简谱有 {task.scoreRhythm.measures.filter((measure) => !measure.confirmed).length} 个小节待复核。展开歌曲信息可查看谱面定位并完成校对。
              </p>
            )}
            {!profileCollapsed && (
              <>
                <div className="audio-source-card">
                  <div>
                    <strong>歌曲音频（可选，优先用于音乐骨架分析）</strong>
                    <span>
                      {task.audioAsset
                        ? `${task.audioAsset.name} · ${(task.audioAsset.size / 1024 / 1024).toFixed(1)} MB${task.audiomap ? ` · ${audioTempoLabel(task.audiomap)} · ${task.audiomap.duration_seconds.toFixed(1)} 秒` : " · 待分析"}`
                        : "支持 MP3、WAV、M4A、FLAC、OGG，最大 50 MB"}
                    </span>
                    {task.audioAsset && task.audiomap && (
                      <small>
                        本机分析 · {task.audiomap.summary_for_llm.energy_arc} ·
                        循环建议{" "}
                        {task.audiomap.summary_for_llm.recommended_loop_seconds}{" "}
                        秒
                      </small>
                    )}
                  </div>
                  {task.audioAsset ? (
                    <button
                      className="text-action"
                      onClick={onAudioRemove}
                      disabled={uploading || task.status === "rendering"}
                    >
                      删除音频
                    </button>
                  ) : (
                    <button
                      className="secondary-button"
                      onClick={() => void onAudioUpload()}
                      disabled={uploading || task.status === "rendering"}
                    >
                      {uploading ? "本地分析中…" : "选择音频"}
                    </button>
                  )}
                </div>
                {task.audioAsset && task.audiomap?.source === "audio" && (
                  <AudioAnalysisDisclosure audiomap={task.audiomap} />
                )}
                {task.audioAsset && !task.audiomap && (
                  <p className="audio-analysis-pending">
                    音频已保存在本机，分析结果尚未生成；点击“推荐视频风格”时会先尝试分析。
                  </p>
                )}
              </>
            )}
            {!profileCollapsed && task.scoreAssets.length > 0 && (
              <div className="score-attached-preview">
                {previews[task.scoreAssets[0].id] ? (
                  <button
                    type="button"
                    className="score-attached-image"
                    onClick={() => setPreviewAssetId(task.scoreAssets[0].id)}
                    aria-label="预览简谱图片"
                  >
                    <img
                      src={previews[task.scoreAssets[0].id]}
                      alt="已上传的简谱"
                    />
                  </button>
                ) : (
                  <div className="score-attached-image score-preview-pending">
                    加载预览…
                  </div>
                )}
                <div className="score-attached-copy">
                  <strong>{task.scoreAssets[0].name}</strong>
                  <span>
                    {task.scoreAssets[0].width} × {task.scoreAssets[0].height}
                  </span>
                </div>
                <div className="score-attached-actions">
                  <button
                    className="secondary-button"
                    onClick={() =>
                      void replaceScoreImage(task.scoreAssets[0].id)
                    }
                    disabled={
                      assetBusy ||
                      uploading ||
                      task.status === "recognizing" ||
                      task.status === "rendering"
                    }
                  >
                    <RefreshCw size={14} />
                    替换简谱
                  </button>
                  <button
                    className="text-button"
                    onClick={() => setEntryStage("upload")}
                    disabled={
                      task.status === "recognizing" ||
                      task.status === "rendering"
                    }
                  >
                    返回图片
                  </button>
                </div>
              </div>
            )}
            {!profileCollapsed && task.scoreAssets.length > 0 && (
              <section className="score-rhythm-review">
                <h3>逐小节节奏复核</h3>
                <p>
                  {task.scoreRhythm?.measures.length
                    ? `已复核 ${task.scoreRhythm.measures.filter(({ confirmed }) => confirmed).length} / ${task.scoreRhythm.measures.length} 小节。全部复核后，简谱节拍可用于无录音的内容规划。`
                    : "尚无结构化小节候选。识谱模型未能可靠输出时，可在下方补录。来源区域使用 0–1 归一化坐标。"}
                </p>
                {task.scoreRhythm?.measures.map((measure, index) => {
                  const source = measure.source;
                  const sourceAsset = task.scoreAssets.find((asset) => asset.id === source.assetId);
                  return (
                    <div key={measure.id}>
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => {
                        if (sourceAsset) {
                          setPreviewRegion(source.region);
                          setPreviewAssetId(sourceAsset.id);
                        }
                      }}
                    >
                      第 {index + 1} 小节 · 第 {source.page} 页 · 查看谱面
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={scoreRhythmDisabled || scoreRhythmDraft !== scoreRhythmSnapshot}
                      onClick={() => {
                        const rhythm = task.scoreRhythm!;
                        void saveRhythm({
                          ...rhythm,
                          measures: rhythm.measures.map((item) =>
                            item.id === measure.id ? { ...item, confirmed: !item.confirmed } : item,
                          ),
                        });
                      }}
                    >
                      {measure.confirmed ? "撤销复核" : "确认小节"}
                    </button>
                    </div>
                  );
                })}
                <textarea
                  aria-label="结构化简谱节奏 JSON"
                  className="score-rhythm-editor"
                  value={scoreRhythmDraft}
                  onChange={(event) => setScoreRhythmDraft(event.target.value)}
                  disabled={scoreRhythmDisabled}
                  spellCheck={false}
                />
                {scoreRhythmError && <p role="alert">{scoreRhythmError}</p>}
                <div>
                <button className="secondary-button" type="button" onClick={addScoreMeasure} disabled={scoreRhythmDisabled}>
                  添加小节
                </button>
                <button
                  className="primary-button"
                  type="button"
                  disabled={scoreRhythmDisabled || scoreRhythmDraft === scoreRhythmSnapshot}
                  onClick={() => {
                    try {
                      void saveRhythm(JSON.parse(scoreRhythmDraft));
                    } catch (cause) {
                      setScoreRhythmError(cause instanceof Error ? cause.message : "JSON 格式无效");
                    }
                  }}
                >
                  保存节奏
                </button>
                </div>
              </section>
            )}
            {!profileCollapsed && !task.scoreAssets.length && (
              <div className="profile-no-score">
                <span>没有简谱图片；可通过歌曲音频和手动歌曲资料继续。</span>
                <button
                  className="text-button"
                  onClick={() => setEntryStage("upload")}
                >
                  上传并识读
                </button>
              </div>
            )}
            {showProfileEditor && !profileCollapsed ? (
              <div className="profile-fields">
                <ProfileField
                  label="曲名"
                  value={profileDraft.songTitle.value ?? ""}
                  source={profileDraft.songTitle.source}
                  confidence={profileDraft.songTitle.confidence}
                  recognitionIssue={profileDraft.songTitle.recognitionIssue}
                  confirmed={profileDraft.songTitle.confirmed}
                  needsFocusedReview={profileFieldNeedsFocusedReview(
                    profileDraft.songTitle,
                  )}
                  disabled={
                    task.status === "rendering" || task.status === "recognizing"
                  }
                  onConfirm={(v) => confirmProfileField("songTitle", v)}
                  onChange={(v) => updateProfileField("songTitle", v)}
                />
                <ProfileField
                  label="歌词"
                  multiline
                  multilineSize="lyrics"
                  value={profileDraft.lyrics.value ?? ""}
                  source={profileDraft.lyrics.source}
                  confidence={profileDraft.lyrics.confidence}
                  recognitionIssue={profileDraft.lyrics.recognitionIssue}
                  confirmed={profileDraft.lyrics.confirmed}
                  needsFocusedReview={profileFieldNeedsFocusedReview(
                    profileDraft.lyrics,
                  )}
                  disabled={
                    task.status === "rendering" || task.status === "recognizing"
                  }
                  onConfirm={(v) => confirmProfileField("lyrics", v)}
                  onChange={(v) => updateProfileField("lyrics", v)}
                />
                <div className="profile-inline">
                  <ProfileField
                    label="速度 BPM"
                    value={profileDraft.tempoBpm.value?.toString() ?? ""}
                    source={profileDraft.tempoBpm.source}
                    confidence={profileDraft.tempoBpm.confidence}
                    recognitionIssue={profileDraft.tempoBpm.recognitionIssue}
                    confirmed={profileDraft.tempoBpm.confirmed}
                    needsFocusedReview={profileFieldNeedsFocusedReview(
                      profileDraft.tempoBpm,
                    )}
                    disabled={
                      task.status === "rendering" ||
                      task.status === "recognizing"
                    }
                    onConfirm={(v) => confirmProfileField("tempoBpm", v)}
                    onChange={(v) =>
                      updateProfileField(
                        "tempoBpm",
                        v === "" ? null : Number(v),
                      )
                    }
                    numeric
                  />
                  <ProfileField
                    label="拍号"
                    value={profileDraft.timeSignature.value ?? ""}
                    source={profileDraft.timeSignature.source}
                    confidence={profileDraft.timeSignature.confidence}
                    recognitionIssue={
                      profileDraft.timeSignature.recognitionIssue
                    }
                    confirmed={profileDraft.timeSignature.confirmed}
                    needsFocusedReview={profileFieldNeedsFocusedReview(
                      profileDraft.timeSignature,
                    )}
                    disabled={
                      task.status === "rendering" ||
                      task.status === "recognizing"
                    }
                    onConfirm={(v) => confirmProfileField("timeSignature", v)}
                    onChange={(v) =>
                      updateProfileField("timeSignature", v.trim() ? v : null)
                    }
                  />
                </div>
                <ProfileField
                  label="速度单位"
                  value={profileDraft.tempoUnit?.value ?? ""}
                  source={profileDraft.tempoUnit?.source ?? "unknown"}
                  confidence={profileDraft.tempoUnit?.confidence ?? "unknown"}
                  recognitionIssue={profileDraft.tempoUnit?.recognitionIssue}
                  confirmed={profileDraft.tempoUnit?.confirmed ?? false}
                  needsFocusedReview={Boolean(
                    profileDraft.tempoUnit &&
                    profileFieldNeedsFocusedReview(profileDraft.tempoUnit),
                  )}
                  disabled={
                    task.status === "rendering" || task.status === "recognizing"
                  }
                  onConfirm={(value) => confirmProfileField("tempoUnit", value)}
                  onChange={(value) =>
                    updateProfileField(
                      "tempoUnit",
                      value === "" ? null : tempoUnitSchema.parse(value),
                    )
                  }
                  choices={tempoUnits.map((value) => ({
                    value,
                    label: tempoUnitLabels[value],
                  }))}
                />
                <div className="profile-inline">
                  <ProfileField
                    label="调号 / 调性"
                    value={profileDraft.keySignature.value ?? ""}
                    source={profileDraft.keySignature.source}
                    confidence={profileDraft.keySignature.confidence}
                    recognitionIssue={
                      profileDraft.keySignature.recognitionIssue
                    }
                    confirmed={profileDraft.keySignature.confirmed}
                    needsFocusedReview={profileFieldNeedsFocusedReview(
                      profileDraft.keySignature,
                    )}
                    disabled={
                      task.status === "rendering" ||
                      task.status === "recognizing"
                    }
                    onConfirm={(v) => confirmProfileField("keySignature", v)}
                    onChange={(v) => updateProfileField("keySignature", v)}
                  />
                  <ProfileField
                    label="情绪标记"
                    value={profileDraft.mood.value ?? ""}
                    source={profileDraft.mood.source}
                    confidence={profileDraft.mood.confidence}
                    recognitionIssue={profileDraft.mood.recognitionIssue}
                    confirmed={profileDraft.mood.confirmed}
                    needsFocusedReview={profileFieldNeedsFocusedReview(
                      profileDraft.mood,
                    )}
                    disabled={
                      task.status === "rendering" ||
                      task.status === "recognizing"
                    }
                    onConfirm={(v) => confirmProfileField("mood", v)}
                    onChange={(v) => updateProfileField("mood", v)}
                  />
                </div>
                <ProfileField
                  label="识谱摘要"
                  multiline
                  multilineSize="summary"
                  value={profileDraft.notesSummary.value ?? ""}
                  source={profileDraft.notesSummary.source}
                  confidence={profileDraft.notesSummary.confidence}
                  recognitionIssue={profileDraft.notesSummary.recognitionIssue}
                  confirmed={profileDraft.notesSummary.confirmed}
                  needsFocusedReview={profileFieldNeedsFocusedReview(
                    profileDraft.notesSummary,
                  )}
                  disabled={
                    task.status === "rendering" || task.status === "recognizing"
                  }
                  onConfirm={(v) => confirmProfileField("notesSummary", v)}
                  onChange={(v) => updateProfileField("notesSummary", v)}
                />
              </div>
            ) : !profileCollapsed ? (
              <div className="profile-placeholder">
                <div className="placeholder-icon">
                  <AudioLines size={21} />
                </div>
                <strong>还没有歌曲资料</strong>
                <span>
                  {task.scoreAssets.length
                    ? "点击“识读歌曲信息”开始提取，发送前会再次确认图片和接收地址。"
                    : "上传简谱后，识谱结果会与这首歌的任务绑定。"}
                </span>
                <button
                  className="secondary-button"
                  onClick={() => setShowProfileEditor(true)}
                >
                  手动录入歌曲资料
                </button>
              </div>
            ) : null}
          </section>
        )}
      </section>
      <section className="panel lower-panel">
        <div className="panel-heading">
          <div>
            <h2>画面方案与视频</h2>
            <p>按步骤确认方案、素材和导出规格，生成循环视频。</p>
          </div>
          <div className="style-toolbar">
            <button
              className={
                highlightPlanningAction ? "primary-button" : "secondary-button"
              }
              onClick={() => void recommendStyles()}
              disabled={
                !taskProfileConfirmed ||
                task.status === "rendering" ||
                styleRecommendationBusy
              }
            >
              {styleRecommendationBusy && (
                <LoaderCircle className="loading-spin" size={15} />
              )}
              {styleRecommendationBusy
                ? "正在规划…"
                : task.visualContentDrafts?.candidates.candidates.length
                  ? "重新规划方案"
                  : "规划画面方案"}
            </button>
            <button
              className={
                highlightRenderAction ? "primary-button" : "secondary-button"
              }
              onClick={() =>
                void (routePlanRenderPending
                  ? startApprovedPlanRender()
                  : startRender(selectedStyleIds))
              }
              disabled={
                routePlanRenderPending
                  ? !taskProfileConfirmed ||
                    profileDraftChanged ||
                    hasUncommittedIntensity ||
                    task.status === "rendering" ||
                    styleRecommendationBusy
                  : !selectedStyleIds.length ||
                    exportBlocked ||
                    styleRecommendationBusy
              }
            >
              {renderActionLabel}
            </button>
          </div>
        </div>
        <div className="song-visual-workflow" aria-label="歌曲视觉内容制作流程">
          <div className="song-visual-workflow-track">
            {[
              "确认歌曲资料",
              "规划画面方案",
              "确认技术路线",
              "准备素材与规格",
              "生成循环视频",
            ].map((step, index) => (
              <span
                className={
                  index === songVisualWorkflowStep
                    ? "is-current"
                    : index < songVisualWorkflowStep
                      ? "is-done"
                      : ""
                }
                aria-current={
                  index === songVisualWorkflowStep ? "step" : undefined
                }
                key={step}
              >
                <span className="workflow-step-number">
                  {index < songVisualWorkflowStep ? (
                    <Check size={12} />
                  ) : (
                    index + 1
                  )}
                </span>
                {step}
              </span>
            ))}
          </div>
          <p>{workflowHint}</p>
        </div>
        {stylePlanningError && !styleReview && (
          <div className="style-planning-error" role="alert" aria-live="polite">
            <span>
              内容方案未能生成：{stylePlanningError}
              。检查模型服务状态后，可以重新确认并重试；重试前会再次显示外发范围。
            </span>
            <button
              className="secondary-button"
              onClick={() => void recommendStyles()}
              disabled={styleRecommendationBusy}
            >
              重新准备请求
            </button>
          </div>
        )}
        {styleRecommendationBusy && !styleReview && (
          <div
            className="style-planning-progress"
            role="status"
            aria-live="polite"
          >
            <LoaderCircle className="loading-spin" size={15} />
            <span>
              正在为这首歌生成画面方案。你可以继续浏览其他页面；本任务的“规划画面方案”按钮会在完成后恢复。
            </span>
          </div>
        )}
        {profileDraftChanged || hasUncommittedIntensity ? (
          <p className="export-block-note">
            请先保存歌曲资料和风格强度；导出只会使用已保存的参数。
          </p>
        ) : contentPlanApprovalMissing ? (
          <p className="export-block-note">
            先选择并确认一个内容方案，未确认内容不能进入渲染流程。
          </p>
        ) : routePlanApprovalMissing ? (
          <p className="export-block-note">
            先为当前确认的内容方案选择并确认全部启用元素的技术路线。
          </p>
        ) : routePlanCompilationPending ? (
          <p className="export-block-note">
            技术路线已批准；先完成必需素材准备并编译当前输出时长的 VisualSpec。
          </p>
        ) : routePlanRenderPending ? (
          <p className="export-block-note">
            VisualSpec 已编译并校验；可从编译面板确认并启动固定 Remotion 渲染。
          </p>
        ) : !task.profileConfirmed && task.profile ? (
          <p className="export-block-note">
            请先确认整首歌曲信息，再开始导出。
          </p>
        ) : null}
        <details className="export-info-disclosure">
          <summary>
            <span>导出规格与保存位置</span>
            <span>H.264 MP4 · 1920 × 1080 · 30 fps · 5–60 秒</span>
            <ChevronDown size={15} />
          </summary>
          <div className="export-info">
            <div>
              <strong>导出规格</strong>
              <span>MP4 · H.264 · 1920 × 1080 · 30 fps · 5–60 秒</span>
            </div>
            <div>
              <strong>保存位置</strong>
              <span>
                系统“视频”文件夹 / Loop Studio / 歌曲名称 / 独立任务目录
              </span>
            </div>
          </div>
        </details>
        {task.visualContentDrafts && (
          <>
            <VisualPlanReviewEditor
              candidates={task.visualContentDrafts.candidates}
              onSave={saveContentPlan}
              onError={onError}
              saving={contentPlanSaving}
              disabled={task.status === "rendering"}
              availableSectionIds={
                task.audiomap?.sections.map((section) => section.id) ?? []
              }
            />
            {selectedContentPlan?.status === "approved" && (
              <RenderPlanReviewEditor
                key={selectedContentPlan.id}
                contentPlan={selectedContentPlan}
                renderPlan={task.renderPlan}
                onSave={saveRenderPlan}
                onError={onError}
                saving={contentPlanSaving}
                disabled={
                  task.status === "rendering" ||
                  planRenderConfirmationOpen ||
                  profileDraftChanged ||
                  hasUncommittedIntensity
                }
                resources={resources}
                taskId={task.id}
                durationSeconds={durationSeconds}
                onDurationChange={setDurationSeconds}
                onStartRender={startApprovedPlanRender}
                onWorkspaceChanged={onState}
              />
            )}
            <details className="content-plan-emotion-details">
              <summary>
                <span>情绪判断依据</span>
                <span>
                  可信度：
                  {emotionConfidenceLabel(
                    task.visualContentDrafts.emotionProfile.confidence,
                  )}
                </span>
              </summary>
              <div className="content-plan-emotion-body">
                {task.visualContentDrafts.emotionProfile.summary && (
                  <div className="content-plan-emotion-summary">
                    <strong>情绪概括</strong>
                    <p>{task.visualContentDrafts.emotionProfile.summary}</p>
                  </div>
                )}
                <div className="content-plan-emotion-source-row">
                  <strong>参考来源</strong>
                  <div>
                    {[
                      ...new Set(
                        task.visualContentDrafts.emotionProfile.evidence.map(
                          (item) =>
                            emotionEvidenceSourceLabel(
                              item.sourceRef,
                              task.audiomap?.source ?? "score-reference",
                            ),
                        ),
                      ),
                    ].map((source) => (
                      <span
                        className="content-plan-emotion-source"
                        key={source}
                      >
                        {source}
                      </span>
                    ))}
                  </div>
                </div>
                {task.visualContentDrafts.emotionProfile.abstainReason && (
                  <p className="content-plan-emotion-caveat">
                    判断保留：
                    {task.visualContentDrafts.emotionProfile.abstainReason}
                  </p>
                )}
              </div>
            </details>
          </>
        )}
        {taskHasStyles && (
          <div className="recommendation-note">
            <Sparkles size={14} />
            <span>
              推荐方案由歌曲资料生成结构化视觉参数，再由本地 Remotion
              模板库绘制；模板目前不显示任何文字。
            </span>
            <button
              className="text-action"
              onClick={() => void clearStyleSelection()}
            >
              清空选择
            </button>
          </div>
        )}
        {!task.styleOptions.length && !task.visualContentDrafts ? (
          <div className="empty-strip">
            {taskProfileConfirmed
              ? "还没有画面方案。规划后可选择画面方向，再继续确认素材与导出规格。"
              : "先确认歌曲资料，再开始规划专属画面方案。"}
          </div>
        ) : (
          <div className="style-grid">
            {task.styleOptions.map((style) => (
              <article
                className={
                  "style-card" +
                  (style.selected && !style.stale ? " chosen" : "") +
                  (style.stale ? " stale" : "")
                }
                key={style.id}
              >
                <button
                  className="style-select"
                  onClick={() =>
                    !style.stale &&
                    void setStyleSelected(style.id, !style.selected)
                  }
                  aria-pressed={style.selected}
                  disabled={Boolean(style.stale)}
                >
                  <span
                    className="style-swatch"
                    style={{
                      background: `radial-gradient(circle at 35% 35%, ${style.palette[0]}, transparent 50%), radial-gradient(circle at 70% 65%, ${style.palette[1]}, transparent 55%), ${style.palette[2] ?? "#12172a"}`,
                    }}
                  />
                  <span className="style-copy">
                    <strong>{style.name}</strong>
                    <small>
                      {style.stale
                        ? "歌曲资料已更新，请重新推荐"
                        : style.description}
                    </small>
                    {!style.stale && style.concept && (
                      <>
                        <small className="style-reason">
                          {style.concept.rationale}
                        </small>
                        <small>
                          {style.concept.visualStyle} ·{" "}
                          {style.concept.visualElements.join(" / ")}
                        </small>
                        <small>{style.concept.motionDescription}</small>
                        <small>循环：{style.concept.loopPlan}</small>
                      </>
                    )}
                    {!style.stale &&
                    style.visualSpec?.planned_assets?.length ? (
                      <small>
                        素材计划（缺失图片会在渲染前生成）：
                        {style.visualSpec.planned_assets
                          .map((asset) => asset.description)
                          .join("、")}
                      </small>
                    ) : null}
                    {!style.stale && style.fallbackUsed && (
                      <small className="style-reason">
                        此方案使用默认规格回退：
                        {style.fallbackReason || "模型方案未通过校验"}
                      </small>
                    )}
                    {!style.stale && style.emotionProfile && (
                      <small>
                        情绪画像：
                        {style.emotionProfile.dominant_emotions.join("、")} ·
                        情绪效价 {style.emotionProfile.valence.toFixed(2)} ·
                        能量 {style.emotionProfile.energy_arc}
                      </small>
                    )}
                  </span>
                  <span className="style-checkbox">
                    {style.selected && !style.stale ? "✓" : ""}
                  </span>
                </button>
                {!style.stale && style.visualSpec && (
                  <details className="generation-prompt-details">
                    <summary>查看结构化视觉规格</summary>
                    <pre>{JSON.stringify(style.visualSpec, null, 2)}</pre>
                  </details>
                )}
                <div className="style-card-footer">
                  <label className="intensity-control">
                    强度{" "}
                    <input
                      type="range"
                      min="0"
                      max="150"
                      step="1"
                      value={Math.round(
                        (intensityDrafts[style.id] ?? style.intensity) * 100,
                      )}
                      disabled={
                        Boolean(style.stale) || task.status === "rendering"
                      }
                      onChange={(event) =>
                        setIntensityDrafts((drafts) => ({
                          ...drafts,
                          [style.id]: Number(event.target.value) / 100,
                        }))
                      }
                    />
                    <span>
                      {Math.round(
                        (intensityDrafts[style.id] ?? style.intensity) * 100,
                      )}
                      %
                    </span>
                  </label>
                  {intensityDrafts[style.id] !== undefined && (
                    <button
                      className="text-action"
                      onClick={() =>
                        void updateStyleIntensity(
                          style.id,
                          intensityDrafts[style.id],
                        )
                      }
                    >
                      保存
                    </button>
                  )}
                  <button
                    className="text-action"
                    onClick={() => void startRender([style.id])}
                    disabled={Boolean(style.stale) || exportBlocked}
                  >
                    单独生成
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
        {task.renderJobs.length > 0 && (
          <div className="render-results">
            <div className="result-heading">
              <strong>生成结果</strong>
              <small>按歌曲任务归档</small>
            </div>
            {task.renderJobs
              .slice()
              .reverse()
              .map((job) => {
                const style = task.styleOptions.find(
                  (item) => item.id === job.styleOptionId,
                );
                const stateLabel = {
                  planning: "准备模板参数",
                  queued: "排队中",
                  rendering: "渲染中",
                  validating: "校验文件",
                  completed: "已完成",
                  failed: "失败",
                  cancelled: "已取消",
                }[job.status];
                return (
                  <div className="render-result" key={job.id}>
                    <div className="result-icon">
                      <FileImage size={15} />
                    </div>
                    <div className="result-meta">
                      <strong>
                        {task.profile?.songTitle.value || task.title} ·{" "}
                        {style?.name ?? job.styleSnapshot?.name ?? "风格"}
                      </strong>
                      <small title={job.outputPath}>
                        {stateLabel}
                        {job.error
                          ? ` · ${job.error}`
                          : job.outputPath
                            ? ` · ${fileNameFromPath(job.outputPath)}`
                            : ""}
                      </small>
                      {job.visualSpec && (
                        <details className="generation-prompt-details">
                          <summary>查看本次渲染规格</summary>
                          <pre>{JSON.stringify(job.visualSpec, null, 2)}</pre>
                        </details>
                      )}
                      {job.fallbackUsed && (
                        <small className="style-reason">
                          使用默认视觉规格：
                          {job.fallbackReason || "模型方案未通过校验"}
                        </small>
                      )}
                      {job.logs && job.logs.length > 0 && (
                        <details className="generation-prompt-details">
                          <summary>查看执行日志（{job.logs.length}）</summary>
                          <ol className="execution-log">
                            {job.logs.map((entry, index) => (
                              <li key={`${entry.at}-${index}`}>
                                <time>
                                  {new Date(entry.at).toLocaleTimeString()}
                                </time>
                                <span>{entry.message}</span>
                              </li>
                            ))}
                          </ol>
                        </details>
                      )}
                      {job.status === "completed" && (
                        <small className="output-spec">
                          H.264 · {job.visualSpec?.resolution.width ?? 1920} ×{" "}
                          {job.visualSpec?.resolution.height ?? 1080} ·{" "}
                          {job.visualSpec?.fps ?? 30} fps ·{" "}
                          {job.durationSeconds} 秒
                          {job.libraryStatus === "skipped_size_limit" &&
                            " · 超过 300 MiB，未加入资源库"}
                        </small>
                      )}
                      {(job.status === "planning" ||
                        job.status === "rendering" ||
                        job.status === "validating") && (
                        <div className="render-progress">
                          <span style={{ width: `${job.progress}%` }} />
                        </div>
                      )}
                    </div>
                    {job.status === "completed" ? (
                      <div className="result-actions">
                        <button
                          className="secondary-button"
                          onClick={() =>
                            void window.songApp.showRenderOutput(
                              task.id,
                              job.id,
                            )
                          }
                        >
                          <FolderOpen size={13} />
                          打开文件夹
                        </button>
                        <button
                          className="icon-button"
                          title="复制完整路径"
                          aria-label="复制完整路径"
                          onClick={() => void copyOutputPath(job.id)}
                        >
                          {copiedJobId === job.id ? (
                            <Check size={14} />
                          ) : (
                            <Copy size={14} />
                          )}
                        </button>
                      </div>
                    ) : job.status === "planning" ||
                      job.status === "queued" ||
                      job.status === "rendering" ? (
                      <button
                        className="text-action"
                        onClick={() => void cancelRender(job.id)}
                      >
                        取消
                      </button>
                    ) : job.status === "failed" ||
                      job.status === "cancelled" ? (
                      <button
                        className="text-action"
                        onClick={() =>
                          void (job.sourceRenderPlanId
                            ? startApprovedPlanRender()
                            : startRender([job.styleOptionId]))
                        }
                      >
                        重试
                      </button>
                    ) : null}
                  </div>
                );
              })}
          </div>
        )}
      </section>
      {planRenderConfirmationOpen &&
        selectedContentPlan &&
        task.renderPlan?.compiledVisualSpec &&
        task.renderPlan.compilerSnapshot && (
          <div
            className="modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !planRenderBusy)
                setPlanRenderConfirmationOpen(false);
            }}
          >
            <div className="modal">
              <div className="modal-header">
                <div>
                  <span className="modal-kicker">已确认方案导出</span>
                  <h2>生成已编译的视觉计划</h2>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setPlanRenderConfirmationOpen(false)}
                  disabled={planRenderBusy}
                  aria-label="关闭"
                >
                  <X size={17} />
                </button>
              </div>
              <p className="confirmation-copy">
                将按已确认的 VisualSpec 生成一个
                MP4；使用当前本地素材绑定，不会在渲染阶段发送模型或图片生成请求。
              </p>
              <div className="consent-file-list">
                <span>{selectedContentPlan.overallConcept}</span>
                <span>
                  {task.renderPlan.compiledVisualSpec.elements.length}{" "}
                  个已映射图层
                </span>
                <span>
                  编译模型：{task.renderPlan.compilerSnapshot.compilerModel}
                </span>
              </div>
              <div className="export-confirm-spec">
                <strong>
                  H.264 MP4 · 1920 × 1080 · 30 fps · {durationSeconds} 秒
                </strong>
                <span>
                  循环周期 {task.renderPlan.compiledVisualSpec.loop.loop_frames}{" "}
                  帧，使用已审阅的音频映射与素材接缝。
                </span>
              </div>
              <div className="modal-footer">
                <button
                  className="secondary-button"
                  onClick={() => setPlanRenderConfirmationOpen(false)}
                  disabled={planRenderBusy}
                >
                  返回审阅
                </button>
                <button
                  className="primary-button"
                  onClick={() => void confirmApprovedPlanRender()}
                  disabled={planRenderBusy}
                >
                  {planRenderBusy ? "正在创建作业…" : "确认并开始渲染"}
                </button>
              </div>
            </div>
          </div>
        )}
      {renderConfirmation && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget)
              setRenderConfirmation(null);
          }}
        >
          <div className="modal">
            <div className="modal-header">
              <div>
                <span className="modal-kicker">导出确认</span>
                <h2>即将生成 {renderConfirmation.length} 个视频</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setRenderConfirmation(null)}
                aria-label="关闭"
              >
                <X size={17} />
              </button>
            </div>
            <p className="confirmation-copy">
              每种风格会生成一份独立 MP4。请确认选择和导出规格：
            </p>
            <div className="consent-file-list">
              {renderConfirmation.map((id) => (
                <span key={id}>
                  {task.styleOptions.find((style) => style.id === id)?.name ??
                    "视频风格"}
                </span>
              ))}
            </div>
            <label className="duration-control">
              <span>
                <strong>导出时长</strong>
                <b>{durationSeconds} 秒</b>
              </span>
              <input
                type="range"
                min={MIN_RENDER_DURATION_SECONDS}
                max={MAX_RENDER_DURATION_SECONDS}
                step="1"
                value={durationSeconds}
                onChange={(event) => {
                  const nextDuration = Number(event.target.value);
                  setDurationSeconds(nextDuration);
                }}
              />
              <small>
                自定义 {MIN_RENDER_DURATION_SECONDS}–
                {MAX_RENDER_DURATION_SECONDS} 秒；默认{" "}
                {DEFAULT_RENDER_DURATION_SECONDS} 秒。
              </small>
            </label>
            {remoteImageGenerationMayOccur ? (
              <div className="consent-note">
                <strong>图片素材外发选项</strong>
                <p>
                  所选方案包含图片素材。渲染前会先从本地资源库匹配；只有本地找不到图片、且你允许时，才会向已配置的图片生成服务发送下方图片提示词和固定画面要求。本次请求不会附带简谱图片、原始音频或完整歌曲资料。
                </p>
                <div className="consent-file-list">
                  {configuredRenderImageProviders.map((provider) => (
                    <span key={provider.id}>
                      优先级 {provider.priority} ·{" "}
                      {provider.provider === "openai"
                        ? "OpenAI"
                        : "Cloudflare Workers AI"}{" "}
                      · {provider.model} · {provider.baseUrl}
                    </span>
                  ))}
                </div>
                <details className="generation-prompt-details">
                  <summary>查看可能发送的图片提示词</summary>
                  {renderImagePlans.map(({ styleName, asset }) => (
                    <div key={`${styleName}-${asset.asset_key}`}>
                      <strong>
                        {styleName} · {asset.description}
                      </strong>
                      <p>{asset.prompt}</p>
                      <small>请求还会附加固定的 16:9、无文字画面要求。</small>
                    </div>
                  ))}
                </details>
                <label className="delete-media-option">
                  <input
                    type="checkbox"
                    checked={allowRemoteImageGeneration}
                    onChange={(event) =>
                      setAllowRemoteImageGeneration(event.target.checked)
                    }
                  />
                  <span>
                    <strong>允许为缺失图片调用图片生成服务</strong>
                    <small>
                      {configuredRenderImageProviders
                        .map((provider) =>
                          provider.provider === "openai"
                            ? "OpenAI"
                            : "Cloudflare Workers AI",
                        )
                        .join("、")}
                    </small>
                  </span>
                </label>
                {!allowRemoteImageGeneration && (
                  <small>
                    未允许外发时只使用本地素材；缺失的必需图片会导致该作业失败。
                  </small>
                )}
              </div>
            ) : renderImagePlans.length > 0 ? (
              <p className="consent-note">
                所选方案包含图片素材。渲染会先从本地资源库匹配；当前未配置图片生成服务，缺失的必需图片会使作业失败。此导出不会向模型服务发送数据。
              </p>
            ) : (
              <p className="consent-note">
                确认后将使用所选方案的结构化参数，由本地 Remotion
                模板库生成画面；本次导出不会向模型服务发送数据。
              </p>
            )}
            <div className="export-confirm-spec">
              <strong>
                H.264 MP4 ·{" "}
                {task.styleOptions.find(
                  (style) => style.id === renderConfirmation[0],
                )?.visualSpec?.resolution.width ?? 1920}{" "}
                ×{" "}
                {task.styleOptions.find(
                  (style) => style.id === renderConfirmation[0],
                )?.visualSpec?.resolution.height ?? 1080}{" "}
                ·{" "}
                {task.styleOptions.find(
                  (style) => style.id === renderConfirmation[0],
                )?.visualSpec?.fps ?? 30}{" "}
                fps · {durationSeconds} 秒
              </strong>
              <span>
                保存至系统“视频”文件夹 / Loop Studio /{" "}
                {task.profile?.songTitle.value || task.title} / 任务{" "}
                {task.id.slice(0, 8)}
              </span>
            </div>
            <div className="modal-footer">
              <button
                className="secondary-button"
                onClick={() => setRenderConfirmation(null)}
              >
                返回修改
              </button>
              <button
                className="primary-button"
                onClick={() => {
                  const ids = renderConfirmation;
                  const duration = durationSeconds;
                  setRenderConfirmation(null);
                  void createRenderJobs(
                    ids,
                    duration,
                    allowRemoteImageGeneration,
                  );
                }}
              >
                {remoteImageGenerationMayOccur
                  ? allowRemoteImageGeneration
                    ? "允许图片外发并导出"
                    : "仅使用本地素材并导出"
                  : "确认导出"}{" "}
                {renderConfirmation.length} 个
              </button>
            </div>
          </div>
        </div>
      )}
      {assetToRemove && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !assetBusy)
              setAssetToRemove(null);
          }}
        >
          <div className="modal">
            <div className="modal-header">
              <div>
                <span className="modal-kicker danger-kicker">删除简谱图片</span>
                <h2>确认删除这张简谱图片？</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setAssetToRemove(null)}
                disabled={assetBusy}
                aria-label="关闭"
              >
                <X size={17} />
              </button>
            </div>
            <p className="confirmation-copy">
              图片会从这个歌曲任务中移除；歌曲资料和风格会在图片变更后重新确认。
            </p>
            <div className="modal-footer">
              <button
                className="secondary-button"
                onClick={() => setAssetToRemove(null)}
                disabled={assetBusy}
              >
                取消
              </button>
              <button
                className="danger-button"
                onClick={() => void confirmRemoveScoreImage()}
                disabled={assetBusy}
              >
                {assetBusy ? "正在删除…" : "删除图片"}
              </button>
            </div>
          </div>
        </div>
      )}
      {previewAssetId && previews[previewAssetId] && (
        <div
          className="modal-backdrop score-preview-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setPreviewAssetId(null);
              setPreviewRegion(null);
            }
          }}
        >
          <div className="score-preview-modal">
            <div className="score-preview-toolbar">
              <strong>
                {task.scoreAssets.find((asset) => asset.id === previewAssetId)
                  ?.name ?? "简谱图片"}
              </strong>
              <button
                className="icon-button"
                onClick={() => {
                  setPreviewAssetId(null);
                  setPreviewRegion(null);
                }}
                aria-label="关闭图片预览"
              >
                <X size={17} />
              </button>
            </div>
            <div className="score-preview-image-wrap">
              <img src={previews[previewAssetId]} alt="简谱放大预览" />
              {previewRegion && (
                <span
                  className="score-preview-region"
                  style={{
                    left: `${previewRegion[0] * 100}%`,
                    top: `${previewRegion[1] * 100}%`,
                    width: `${(previewRegion[2] - previewRegion[0]) * 100}%`,
                    height: `${(previewRegion[3] - previewRegion[1]) * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}
      {review && (
        <div className="modal-backdrop">
          <div className="modal consent-modal">
            <div className="modal-header">
              <div>
                <span className="modal-kicker">外发确认</span>
                <h2>即将发送简谱图片进行识读</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setReview(null)}
              >
                <X size={17} />
              </button>
            </div>
            <div className="consent-endpoint">
              <span>接收地址</span>
              <strong>{review.endpoint}</strong>
              <small>模型：{review.model}</small>
            </div>
            <div className="consent-file-list">
              <strong>将发送 {review.files.length} 个文件</strong>
              {review.files.map((file) => (
                <span key={file.id}>
                  {file.name} · {(file.size / 1024 / 1024).toFixed(2)} MB
                </span>
              ))}
            </div>
            <p className="consent-note">
              仅在你确认后才会发送这些图片。识谱失败时，原图和歌曲任务会保留。
            </p>
            <div className="modal-footer">
              <button
                className="secondary-button"
                onClick={() => setReview(null)}
              >
                取消
              </button>
              <button
                className="primary-button"
                onClick={() => void confirmRecognition()}
                disabled={recognitionBusy}
              >
                {recognitionBusy ? "识谱中…" : "确认并发送"}
              </button>
            </div>
          </div>
        </div>
      )}
      {styleReview && styleReviewTaskIdRef.current === task.id && (
        <div className="modal-backdrop">
          <div className="modal consent-modal">
            <div className="modal-header">
              <div>
                <span className="modal-kicker">外发确认</span>
                <h2>为「{styleReview.songTitle}」规划并审阅视觉内容</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => {
                  styleReviewTaskIdRef.current = null;
                  setStyleReview(null);
                }}
                aria-label="关闭"
              >
                <X size={17} />
              </button>
            </div>
            <div className="consent-endpoint">
              <span>接收地址</span>
              <strong>{styleReview.endpoint}</strong>
              <small>模型：{styleReview.model}</small>
            </div>
            <div className="consent-file-list">
              <strong>将发送已确认的歌曲文字资料与音乐骨架</strong>
              {styleReview.includedFields.map((field) => (
                <span key={field}>{field}</span>
              ))}
            </div>
            <p className="consent-note">
              只发送上方列出的已确认文字资料与
              {styleReview.audiomapSource === "audio"
                ? "本机分析的音乐骨架摘要"
                : "由简谱资料生成的参考骨架（不是录音测量）"}
              ，不发送简谱图片或原始音频。模型会先生成带来源依据的情绪画像，再提出
              3
              个可编辑的视觉方向；你确认方案后，才会继续选择元素技术路线、准备素材和编译渲染规格。这一步不会生成图片或视频。
            </p>
            {styleRecommendationBusy && (
              <div
                className="style-planning-progress"
                role="status"
                aria-live="polite"
              >
                <LoaderCircle className="loading-spin" size={15} />
                <span>
                  正在依次请求情绪画像和 3
                  个视觉方案。模型响应可能需要数分钟；可以关闭此窗口并继续使用其他页面。
                </span>
              </div>
            )}
            {stylePlanningError && (
              <div
                className="style-planning-error style-planning-error--modal"
                role="alert"
                aria-live="polite"
              >
                <span>
                  上次请求未完成：{stylePlanningError}
                  。可检查模型服务状态后重试；再次提交前会重新确认发送内容。
                </span>
              </div>
            )}
            <div className="modal-footer">
              <button
                className="secondary-button"
                onClick={() => {
                  styleReviewTaskIdRef.current = null;
                  setStyleReview(null);
                }}
              >
                {styleRecommendationBusy ? "后台继续，关闭窗口" : "取消"}
              </button>
              <button
                className="primary-button"
                onClick={() => void confirmStyleRecommendation()}
                disabled={styleRecommendationBusy}
              >
                {styleRecommendationBusy
                  ? "正在生成内容方案…"
                  : stylePlanningError
                    ? "重试生成内容方案"
                    : "确认并生成内容方案"}
              </button>
            </div>
          </div>
        </div>
      )}
      {profileActionVisible &&
        createPortal(
          <div className="profile-review-dock">
            <div className="profile-dock-copy">
              <strong>
                {taskProfileConfirmed
                  ? "歌曲信息有未保存的修改"
                  : focusedReviewCount
                    ? `还有 ${focusedReviewCount} 项需要重点复核`
                    : "歌曲资料已就绪，完成最后确认"}
              </strong>
              <span>
                {focusedReviewCount
                  ? "请确认低置信或暂未识别字段后，统一确认歌曲信息。"
                  : "点击一次即可保存并确认整首歌曲，不需要逐项确认普通置信度字段。"}
              </span>
            </div>
            <button
              className="primary-button"
              onClick={() => void saveProfile(true)}
              disabled={
                profileBusy ||
                !profileComplete ||
                !profileHasValues ||
                task.status === "recognizing" ||
                task.status === "rendering"
              }
            >
              {profileBusy
                ? "确认中…"
                : taskProfileConfirmed
                  ? "保存并更新确认"
                  : "确认歌曲信息"}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 带来源、置信度和人工确认状态的歌曲资料编辑控件。 */
function ProfileField({
  label,
  value,
  source,
  confidence,
  recognitionIssue,
  confirmed,
  needsFocusedReview,
  onConfirm,
  onChange,
  multiline = false,
  multilineSize,
  numeric = false,
  choices,
  disabled = false,
}: {
  label: string;
  value: string;
  source: string;
  confidence: string;
  recognitionIssue?: string;
  confirmed: boolean;
  needsFocusedReview: boolean;
  onConfirm: (confirmed: boolean) => void;
  onChange: (value: string) => void;
  multiline?: boolean;
  multilineSize?: "lyrics" | "summary";
  numeric?: boolean;
  choices?: ReadonlyArray<{ value: string; label: string }>;
  disabled?: boolean;
}) {
  const labelBySource: Record<string, string> = {
    user: "手动",
    "score-image": "简谱识读",
    model: "模型",
    unknown: "未知",
  };
  const isUnknown = value.trim().length === 0;
  const confidenceLabel =
    recognitionIssue && !confirmed
      ? "需修正"
      : confidence === "unknown"
        ? "未识别"
        : confidence === "high"
          ? "高置信"
          : confidence === "medium"
            ? "中置信"
            : "低置信";
  const reviewStatus = needsFocusedReview
    ? confirmed
      ? isUnknown
        ? "已确认暂未识别"
        : "已重点复核"
      : isUnknown
        ? "待确认暂未识别"
        : "需重点复核"
    : "随整首资料确认";
  const checkboxLabel = isUnknown
    ? confirmed
      ? "已确认暂未识别"
      : "确认暂未识别"
    : confirmed
      ? "已重点复核"
      : "重点复核完成";
  return (
    <label
      className={
        "profile-field" +
        (needsFocusedReview && !confirmed ? " needs-review" : "")
      }
    >
      <span className="profile-field-label">
        {label}
        <small>
          {labelBySource[source] ?? "未知"} · {confidenceLabel} · {reviewStatus}
        </small>
      </span>
      {recognitionIssue && !confirmed && (
        <small role="status">{recognitionIssue}</small>
      )}
      {choices ? (
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        >
          <option value="">未知</option>
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      ) : multiline ? (
        <textarea
          className={
            multilineSize
              ? `profile-textarea profile-textarea--${multilineSize}`
              : "profile-textarea"
          }
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={
            multilineSize === "lyrics" ? 8 : multilineSize === "summary" ? 6 : 3
          }
          disabled={disabled}
        />
      ) : (
        <input
          type={numeric ? "number" : "text"}
          min={numeric ? MIN_TEMPO_BPM : undefined}
          max={numeric ? MAX_TEMPO_BPM : undefined}
          step={numeric ? "any" : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      )}
      {needsFocusedReview ? (
        <span className="profile-confirm">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => onConfirm(event.target.checked)}
            disabled={disabled}
          />
          {checkboxLabel}
        </span>
      ) : (
        <span className="profile-confirm-hint">无需逐项勾选</span>
      )}
    </label>
  );
}

/** 将任务最后更新时间转换为便于快速浏览的相对时间。 */
function formatUpdatedAt(value: string): string {
  const updatedAt = Date.parse(value);
  if (!Number.isFinite(updatedAt)) return "时间未知";
  const minutes = Math.max(0, Math.floor((Date.now() - updatedAt) / 60_000));
  if (minutes < 1) return "刚刚更新";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(updatedAt);
}

/** 为任务列表统计每个风格最近一次作业，重试成功后不再显示旧失败。 */
function getLatestRenderJobs(task: SongTask) {
  const latestJobs = new Map<string, SongTask["renderJobs"][number]>();
  for (const job of task.renderJobs) {
    const previous = latestJobs.get(job.styleOptionId);
    if (
      !previous ||
      Date.parse(job.createdAt) >= Date.parse(previous.createdAt)
    )
      latestJobs.set(job.styleOptionId, job);
  }
  return [...latestJobs.values()];
}

/** 从平台文件路径中提取结果文件名供列表展示。 */
function fileNameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).pop() ?? filePath;
}

/** 将内部歌曲任务状态转换为界面可读的中文名称。 */
function taskStatusLabel(status: SongTask["status"], task?: SongTask) {
  const labels: Record<SongTask["status"], string> = {
    created: "待开始",
    "images-added":
      task?.audioAsset && !task.scoreAssets.length
        ? "音频已上传"
        : task?.audioAsset
          ? "输入已上传"
          : "简谱已上传",
    recognizing: "正在识谱",
    "review-required": "待校对",
    "profile-confirmed": "歌曲资料已确认",
    "styles-ready": "风格已就绪",
    rendering: "生成中",
    completed: "已完成",
    failed: "有失败作业",
  };
  if (
    status === "review-required" &&
    task?.profile &&
    areFocusedProfileFieldsReviewed(task.profile)
  )
    return "待整体确认";
  return labels[status];
}

type ModelProviderDraft = ImageProviderEntrySettings &
  Pick<ImageProviderConfigInput, "apiKey" | "clearApiKey">;

/** 在工作区管理识谱服务和多个图片生成服务。 */
function ModelSettingsPage({
  onError,
}: {
  onError: (message: string | null) => void;
}) {
  const [endpoint, setEndpoint] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [savedVisionSettings, setSavedVisionSettings] =
    useState<VisionProviderSettings | null>(null);
  const [providers, setProviders] = useState<ModelProviderDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [testMessage, setTestMessage] = useState<string | null>(null);
  const [testState, setTestState] = useState<"success" | "warning" | "failed">(
    "success",
  );
  const draftEndpoint = URL.canParse(endpoint) ? new URL(endpoint) : null;
  const visionOriginChanged =
    savedVisionSettings &&
    draftEndpoint &&
    draftEndpoint.origin !== new URL(savedVisionSettings.endpoint).origin;
  const canReuseVisionKey =
    savedVisionSettings?.apiKeyStatus === "configured" &&
    draftEndpoint !== null &&
    !visionOriginChanged;
  const visionKeyRequiredMessage =
    savedVisionSettings?.apiKeyStatus === "requires-reentry"
      ? "已保存的 API Key 缺少有效的服务绑定，请重新输入并保存"
      : savedVisionSettings?.apiKeyStatus === "configured" &&
          visionOriginChanged
        ? "服务地址已切换，请为新服务输入 API Key"
        : null;

  useEffect(() => {
    void Promise.all([
      window.songApp.getVisionProviderSettings(),
      window.songApp.getImageProviderSettings(),
    ])
      .then(([visionSettings, imageSettings]) => {
        setEndpoint(visionSettings.endpoint);
        setModel(visionSettings.model);
        setSavedVisionSettings(visionSettings);
        const imageProviders = Array.isArray(imageSettings?.providers)
          ? imageSettings.providers
          : [];
        setProviders(
          imageProviders.map((provider) => ({
            ...provider,
            apiKey: "",
            clearApiKey: false,
          })),
        );
        setLoaded(true);
      })
      .catch((error: unknown) =>
        onError(error instanceof Error ? error.message : "读取模型设置失败"),
      );
  }, [onError]);

  /** 新增一条 OpenAI 或 Cloudflare 图片生成配置。 */
  function addProvider(kind: ImageProviderKind) {
    setSaveMessage(null);
    setProviders((current) => {
      let priority = 1;
      while (current.some((provider) => provider.priority === priority))
        priority += 1;
      return [
        ...current,
        {
          id: crypto.randomUUID().replaceAll("-", ""),
          provider: kind,
          baseUrl: kind === "openai" ? "https://api.openai.com/v1" : "",
          model:
            kind === "openai"
              ? "gpt-image-1"
              : "@cf/black-forest-labs/flux-1-schnell",
          priority,
          maxAttempts: 3,
          apiKeyConfigured: false,
          apiKey: "",
          clearApiKey: false,
        },
      ];
    });
  }

  /** 更新指定图片服务卡片中的一个或多个字段。 */
  function updateProvider(id: string, patch: Partial<ModelProviderDraft>) {
    setSaveMessage(null);
    setProviders((current) =>
      current.map((provider) =>
        provider.id === id ? { ...provider, ...patch } : provider,
      ),
    );
  }

  /** 只检查识谱模型列表端点，不上传歌曲或简谱图片。 */
  async function testConnection() {
    setTesting(true);
    setTestMessage(null);
    try {
      const result = await window.songApp.testVisionProviderConnection({
        endpoint,
        model,
        apiKey: apiKey || undefined,
      });
      setTestMessage(result.message);
      setTestState(
        result.modelAvailable === null
          ? "warning"
          : result.modelAvailable
            ? "success"
            : "failed",
      );
    } catch (error) {
      setTestMessage(error instanceof Error ? error.message : "连接测试失败");
      setTestState("failed");
    } finally {
      setTesting(false);
    }
  }

  /** 保存识谱配置和所有图片服务配置，并清空界面中的临时密钥。 */
  async function save() {
    setSaveMessage(null);
    if (visionKeyRequiredMessage && !apiKey.trim()) {
      onError(visionKeyRequiredMessage);
      return;
    }
    setSaving(true);
    onError(null);
    try {
      const imageSettings = await window.songApp.updateImageProviderSettings(
        providers.map(({ apiKeyConfigured: _configured, ...provider }) => ({
          ...provider,
          apiKey: provider.apiKey || undefined,
        })),
      );
      const imageProviders = Array.isArray(imageSettings?.providers)
        ? imageSettings.providers
        : [];
      setProviders(
        imageProviders.map((provider) => ({
          ...provider,
          apiKey: "",
          clearApiKey: false,
        })),
      );
      const visionSettings: VisionProviderSettings =
        await window.songApp.updateVisionProviderSettings({
          endpoint,
          model,
          apiKey: apiKey || undefined,
        });
      setEndpoint(visionSettings.endpoint);
      setModel(visionSettings.model);
      setSavedVisionSettings(visionSettings);
      setApiKey("");
      setSaveMessage("模型设置已保存");
      onError(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存模型设置失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="model-settings-page">
      <header className="model-settings-heading">
        <div>
          <span>服务与优先级</span>
          <h1>模型设置</h1>
          <p>
            配置歌曲识别与图片生成服务。图片服务会按照优先级依次调用，达到单项失败上限后自动切换到下一项。
          </p>
        </div>
      </header>

      <section className="model-settings-section">
        <div className="model-settings-section-heading">
          <div>
            <span>歌曲理解</span>
            <h2>识谱与创意分析</h2>
          </div>
          <small>使用兼容 OpenAI Chat Completions 的接口</small>
        </div>
        <div className="model-settings-form">
          <label className="settings-field">
            服务地址
            <input
              className="text-input"
              value={endpoint}
              onChange={(event) => {
                setEndpoint(event.target.value);
                setTestMessage(null);
                setSaveMessage(null);
              }}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <label className="settings-field">
            模型名称
            <input
              className="text-input"
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
                setTestMessage(null);
                setSaveMessage(null);
              }}
            />
          </label>
          <label className="settings-field model-settings-key">
            API Key{" "}
            {canReuseVisionKey && <small>（已保存，留空继续使用）</small>}
            {visionKeyRequiredMessage && (
              <small>{visionKeyRequiredMessage}</small>
            )}
            <input
              className="text-input"
              type="password"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value);
                setTestMessage(null);
                setSaveMessage(null);
              }}
              placeholder={canReuseVisionKey ? "已配置" : "输入 API Key"}
            />
          </label>
        </div>
        {testMessage && (
          <p className={`connection-result ${testState}`} role="status">
            {testMessage}
          </p>
        )}
        {saveMessage && (
          <p className="model-settings-saved" role="status">
            {saveMessage}
          </p>
        )}
        <p className="model-settings-note">
          识谱模型用于简谱识读、情绪画像和视频风格推荐。歌曲资料按确认范围发送；API
          Key 使用系统安全存储。
        </p>
      </section>

      <section className="model-settings-section">
        <div className="model-settings-section-heading">
          <div>
            <span>自动故障切换</span>
            <h2>图片生成服务</h2>
          </div>
          <small>仅当计划素材在本地资源库中不存在时生成</small>
        </div>
        <p className="model-settings-note">
          优先级数字越小越先调用。每个服务独立设置最大尝试次数，连续失败后会切换到下一优先级；所有服务均失败后，当前渲染任务会显示失败原因。
        </p>
        {!loaded ? (
          <div className="model-provider-empty">正在读取配置…</div>
        ) : providers.length === 0 ? (
          <div className="model-provider-empty">
            尚未添加图片生成服务。可以同时配置 OpenAI 和
            Cloudflare，也可以为同一服务添加多个模型作为备用。
          </div>
        ) : (
          <div className="model-provider-list">
            {providers.map((provider) => (
              <article className="model-provider-card" key={provider.id}>
                <div className="model-provider-card-heading">
                  <div>
                    <span
                      className={`model-provider-badge model-provider-badge--${provider.provider}`}
                    >
                      {provider.provider === "openai"
                        ? "OpenAI"
                        : "Cloudflare Workers AI"}
                    </span>
                    <strong>优先级 {provider.priority}</strong>
                  </div>
                  <button
                    className="text-button danger-text-button"
                    onClick={() => {
                      setSaveMessage(null);
                      setProviders((current) =>
                        current.filter((item) => item.id !== provider.id),
                      );
                    }}
                  >
                    删除配置
                  </button>
                </div>
                <div className="model-provider-form">
                  <label className="settings-field">
                    优先级
                    <input
                      className="text-input"
                      type="number"
                      min="1"
                      max="1000"
                      step="1"
                      value={provider.priority}
                      onChange={(event) =>
                        updateProvider(provider.id, {
                          priority: Number(event.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="settings-field">
                    最大尝试次数
                    <input
                      className="text-input"
                      type="number"
                      min="1"
                      max="10"
                      step="1"
                      value={provider.maxAttempts}
                      onChange={(event) =>
                        updateProvider(provider.id, {
                          maxAttempts: Number(event.target.value),
                        })
                      }
                    />
                    <small>包含首次请求，范围 1–10 次</small>
                  </label>
                  <label className="settings-field model-provider-wide">
                    Base URL
                    <input
                      className="text-input"
                      value={provider.baseUrl}
                      onChange={(event) =>
                        updateProvider(provider.id, {
                          baseUrl: event.target.value,
                        })
                      }
                      placeholder={
                        provider.provider === "openai"
                          ? "https://api.openai.com/v1"
                          : "https://api.cloudflare.com/client/v4/accounts/账号ID/ai/run"
                      }
                    />
                    {provider.provider === "cloudflare" && (
                      <small>
                        填写到 /ai/run；请求时会自动追加模型路径，例如
                        @cf/black-forest-labs/flux-1-schnell。
                      </small>
                    )}
                  </label>
                  <label className="settings-field model-provider-wide">
                    图片模型
                    <input
                      className="text-input"
                      value={provider.model}
                      onChange={(event) =>
                        updateProvider(provider.id, {
                          model: event.target.value,
                        })
                      }
                      placeholder={
                        provider.provider === "openai"
                          ? "gpt-image-1"
                          : "@cf/black-forest-labs/flux-1-schnell"
                      }
                    />
                  </label>
                  <label className="settings-field model-provider-wide">
                    API Key{" "}
                    {provider.apiKeyConfigured && !provider.clearApiKey && (
                      <small>（已安全保存，留空则保持不变）</small>
                    )}
                    <input
                      className="text-input"
                      type="password"
                      value={provider.apiKey ?? ""}
                      onChange={(event) =>
                        updateProvider(provider.id, {
                          apiKey: event.target.value,
                          clearApiKey: false,
                        })
                      }
                      placeholder={
                        provider.apiKeyConfigured && !provider.clearApiKey
                          ? "已配置"
                          : "输入 API Key"
                      }
                    />
                  </label>
                </div>
                {provider.apiKeyConfigured && (
                  <button
                    className="text-button danger-text-button model-provider-clear-key"
                    onClick={() =>
                      updateProvider(provider.id, {
                        apiKey: "",
                        clearApiKey: !provider.clearApiKey,
                      })
                    }
                  >
                    {provider.clearApiKey
                      ? "保留已保存的 API Key"
                      : "移除已保存的 API Key"}
                  </button>
                )}
              </article>
            ))}
          </div>
        )}
        <div className="model-provider-add-actions">
          <button
            className="secondary-button"
            onClick={() => addProvider("openai")}
            disabled={providers.length >= 10}
          >
            <Plus size={14} />
            添加 OpenAI
          </button>
          <button
            className="secondary-button"
            onClick={() => addProvider("cloudflare")}
            disabled={providers.length >= 10}
          >
            <Plus size={14} />
            添加 Cloudflare
          </button>
        </div>
        <p className="model-settings-note">
          图片模型只会接收素材描述和画面要求，不会收到歌曲音频或简谱。生成的图片会保存到本地资源库。API
          Key 采用系统安全存储，密钥不会返回到界面或写入渲染日志。
        </p>
      </section>

      <div className="model-settings-footer">
        <button
          className="secondary-button"
          onClick={() => void testConnection()}
          disabled={
            !loaded ||
            testing ||
            saving ||
            !draftEndpoint ||
            (!canReuseVisionKey && !apiKey.trim())
          }
        >
          {testing ? "测试中…" : "测试识谱连接"}
        </button>
        <button
          className="primary-button"
          onClick={() => void save()}
          disabled={saving || testing || !loaded}
        >
          {saving ? "保存中…" : "保存设置"}
        </button>
      </div>
    </section>
  );
}

/** 展示本地工作流程、文件位置和数据外发说明。 */
function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal help-modal">
        <div className="modal-header">
          <div>
            <span className="modal-kicker">Loop Studio</span>
            <h2>快速上手与常见问题</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={17} />
          </button>
        </div>
        <ol className="help-steps">
          <li>
            在歌曲任务列表上方点“＋”，每个任务只处理一首歌；任务名称允许重复。
          </li>
          <li>
            每个任务上传一张 PNG、JPG 或 WebP
            简谱；需要换图时使用“替换简谱图片”。
          </li>
          <li>识谱结果优先复核低置信或暂未识别字段，再统一确认歌曲资料。</li>
          <li>选择风格后，可单独导出；多个风格可一起设置时长并批量导出。</li>
        </ol>
        <div className="help-facts">
          <p>
            <strong>默认导出：</strong>H.264 MP4，1920 × 1080，30 fps，20
            秒；批量时长可设置为 5–60 秒。
          </p>
          <p>
            <strong>音乐分析：</strong>
            音频骨架在本地提取，模型只接收经你确认的摘要；当前视频不混入歌曲音轨。
          </p>
          <p>
            <strong>保存位置：</strong>系统“视频”文件夹下的 Loop Studio
            目录；不同任务分别归档。
          </p>
          <p>
            <strong>数据与外发：</strong>
            任务资料保存在此设备；简谱图片只有在确认识谱外发时才会发送。导出时若明确允许补齐缺失图片，图片生成服务只会收到导出确认中列出的图片提示词和画面要求，不会收到原始简谱图片、原始音频或完整歌曲资料。
          </p>
          <p>
            <strong>反馈：</strong>本地版本尚未配置线上反馈通道。
          </p>
        </div>
        <div className="modal-footer">
          <button className="primary-button" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
