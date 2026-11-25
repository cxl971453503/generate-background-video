import { useMemo } from "react";
import { useLoopFrame, loopProgress } from "../lib/loop";
import { resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

type EnergySample = { time: number; energy: number };

function clamp(value: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}
function wrap(value: number, length: number) {
  return length <= 0 ? 0 : ((value % length) + length) % length;
}

function mixColor(first: string, second: string, amount: number) {
  const channel = (hex: string, start: number) =>
    Number.parseInt(hex.slice(start, start + 2), 16);
  const toHex = (value: number) =>
    Math.round(value).toString(16).padStart(2, "0");
  return `#${[1, 3, 5].map((start) => toHex(channel(first, start) + (channel(second, start) - channel(first, start)) * amount)).join("")}`;
}

function hexToHsl(hex: string) {
  const red = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const green = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const blue = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (!delta) return { hue: 0, saturation: 0, lightness };
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue =
    max === red
      ? 60 * (((green - blue) / delta) % 6)
      : max === green
        ? 60 * ((blue - red) / delta + 2)
        : 60 * ((red - green) / delta + 4);
  if (hue < 0) hue += 360;
  return { hue, saturation, lightness };
}

function hslToHex(hue: number, saturation: number, lightness: number) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const match = lightness - chroma / 2;
  const [red, green, blue] =
    hue < 60
      ? [chroma, x, 0]
      : hue < 120
        ? [x, chroma, 0]
        : hue < 180
          ? [0, chroma, x]
          : hue < 240
            ? [0, x, chroma]
            : hue < 300
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const toHex = (value: number) =>
    Math.round((value + match) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(red)}${toHex(green)}${toHex(blue)}`;
}

/** 保留原色相和饱和度，只在深色调色板上提高可读亮度。 */
function liftColor(hex: string, targetLightness: number) {
  const hsl = hexToHsl(hex);
  if (hsl.lightness >= targetLightness) return hex;
  return hslToHex(
    hsl.hue,
    Math.min(0.86, hsl.saturation + 0.08),
    targetLightness,
  );
}

function sampleEnergy(curve: EnergySample[], time: number, duration: number) {
  if (!curve.length) return 0.18;
  const normalizedTime = wrap(time, duration);
  if (curve.length === 1) return clamp(curve[0]!.energy);
  for (let index = 1; index < curve.length; index += 1) {
    const previous = curve[index - 1]!;
    const current = curve[index]!;
    if (normalizedTime <= current.time) {
      const span = Math.max(0.001, current.time - previous.time);
      const amount = clamp((normalizedTime - previous.time) / span);
      return clamp(
        previous.energy + (current.energy - previous.energy) * amount,
      );
    }
  }
  return clamp(curve[curve.length - 1]!.energy);
}

function sampleSpectrum(
  curve: Array<{ time: number; bands: number[] }>,
  time: number,
  duration: number,
  count: number,
  fallbackEnergy: number,
  progress: number,
) {
  if (!curve.length)
    return Array.from({ length: count }, (_, index) =>
      clamp(
        fallbackEnergy *
          (0.62 + 0.38 * Math.sin(progress * Math.PI * 2 + index * 0.71)),
      ),
    );
  const normalizedTime = wrap(time, duration);
  let low = 0;
  let high = curve.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (curve[middle]!.time < normalizedTime) low = middle + 1;
    else high = middle;
  }
  const upper = curve[low]!;
  const lower = curve[Math.max(0, low - 1)]!;
  const span = Math.max(0.001, upper.time - lower.time);
  const amount = clamp((normalizedTime - lower.time) / span);
  const seamWidth = Math.min(0.1, Math.max(0.015, 0.75 / duration));
  const edgePosition = clamp(Math.min(progress, 1 - progress) / seamWidth);
  const seamBlend = edgePosition * edgePosition * (3 - 2 * edgePosition);
  const firstBands = curve[0]!.bands;
  const lastBands = curve[curve.length - 1]!.bands;
  return Array.from({ length: count }, (_, index) => {
    const bandPosition =
      count <= 1
        ? 0
        : (index / (count - 1)) * Math.max(0, firstBands.length - 1);
    const bandIndex = Math.floor(bandPosition);
    const bandMix = bandPosition - bandIndex;
    const sampleBand = (bands: number[]) => {
      const first =
        bands[bandIndex] ?? bands[bands.length - 1] ?? fallbackEnergy;
      const second = bands[Math.min(bands.length - 1, bandIndex + 1)] ?? first;
      return first + (second - first) * bandMix;
    };
    const current =
      sampleBand(lower.bands) +
      (sampleBand(upper.bands) - sampleBand(lower.bands)) * amount;
    const seamValue = (sampleBand(firstBands) + sampleBand(lastBands)) / 2;
    return clamp(seamValue + (current - seamValue) * seamBlend);
  });
}

function nearestEventPulse(
  events: number[],
  time: number,
  duration: number,
  widthSeconds: number,
) {
  if (!events.length) return 0;
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (events[middle]! < time) low = middle + 1;
    else high = middle;
  }
  const candidates = [
    events[low],
    events[low - 1],
    events[0],
    events[events.length - 1],
  ].filter((event): event is number => event !== undefined);
  const closest = candidates.reduce((best, event) => {
    const direct = Math.abs(event - time);
    return Math.min(best, direct, duration - direct);
  }, duration);
  return clamp(1 - closest / widthSeconds);
}

function buildWavePath(
  width: number,
  centerY: number,
  amplitude: number,
  energy: number,
  phase: number,
  points: number,
) {
  return Array.from({ length: points }, (_, index) => {
    const x = (index / Math.max(1, points - 1)) * width;
    const wavePhase = (index / Math.max(1, points - 1)) * Math.PI * 8 + phase;
    const envelope =
      0.42 + 0.58 * Math.sin((index / Math.max(1, points - 1)) * Math.PI);
    const y =
      centerY +
      (Math.sin(wavePhase) * 0.72 +
        Math.sin(wavePhase * 2.1 + 0.7) * 0.18 +
        Math.sin(wavePhase * 3.6 + 1.2) * 0.1) *
        amplitude *
        (0.2 + energy * 0.8) *
        envelope;
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
}

/** 本机频谱驱动的柱状、波形和环形可视化；用色调渐变和克制的环境辉光建立层次。 */
export function AudioVisualizerLayer({
  element,
  spec,
  audioMap,
}: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const params = element.params;
  const mode =
    params.mode === "waveform" || params.mode === "radial"
      ? params.mode
      : "bars";
  const visualStyle =
    params.visual_style === "capsule" ||
    params.visual_style === "line" ||
    params.visual_style === "dots" ||
    params.visual_style === "satin"
      ? params.visual_style
      : "satin";
  const layout =
    params.layout === "bottom" || params.layout === "mirror"
      ? params.layout
      : "center";
  const barCount = Math.max(
    8,
    Math.min(64, Math.round(Number(params.bar_count ?? 32))),
  );
  const amplitude = clamp(Number(params.amplitude ?? 0.72), 0.1, 1);
  const smoothing = clamp(Number(params.smoothing ?? 0.55));
  const glow = clamp(Number(params.glow ?? 0.3));
  const primary = resolveColor(
    spec.global_palette,
    String(params.color_slot ?? "primary"),
  );
  const secondary = resolveColor(
    spec.global_palette,
    String(params.secondary_color_slot ?? "accent"),
  );
  const signalPrimary = liftColor(primary, 0.48);
  const signalSecondary = liftColor(mixColor(secondary, primary, 0.7), 0.42);
  const signalHighlight = liftColor(primary, 0.62);
  const signalShadow = mixColor(
    signalPrimary,
    spec.global_palette.background,
    0.46,
  );
  const localFrame = useLoopFrame(spec.loop.loop_frames);
  const progress = loopProgress(localFrame, spec.loop.loop_frames);
  const loopSeconds = spec.loop.loop_frames / spec.fps;
  const audioDuration = Math.max(
    0.1,
    audioMap?.duration_seconds ?? loopSeconds,
  );
  const time = progress * audioDuration;
  const energy = sampleEnergy(
    audioMap?.energy_curve ?? [],
    time,
    audioDuration,
  );
  const bpm = audioMap?.bpm ?? 96;
  const beatsPerLoop = Math.max(1, Math.round((loopSeconds * bpm) / 60));
  const beatPhase = progress * Math.PI * 2 * beatsPerLoop;
  const beatPulse = 0.5 + 0.5 * Math.sin(beatPhase - Math.PI / 2);
  const energyCurve = audioMap?.energy_curve ?? [];
  const seamEnergy =
    ((energyCurve[0]?.energy ?? energy) +
      (energyCurve[energyCurve.length - 1]?.energy ?? energy)) /
    2;
  const seamWidth = Math.min(0.1, Math.max(0.015, 0.75 / audioDuration));
  const edgePosition = clamp(Math.min(progress, 1 - progress) / seamWidth);
  const seamBlend = edgePosition * edgePosition * (3 - 2 * edgePosition);
  const smoothEnergy = seamEnergy + (energy - seamEnergy) * seamBlend;
  const onsetPulse = nearestEventPulse(
    audioMap?.onsets ?? [],
    time,
    audioDuration,
    0.14,
  );
  const seamOnset =
    (nearestEventPulse(audioMap?.onsets ?? [], 0, audioDuration, 0.14) +
      nearestEventPulse(
        audioMap?.onsets ?? [],
        audioDuration,
        audioDuration,
        0.14,
      )) /
    2;
  const smoothOnset = seamOnset + (onsetPulse - seamOnset) * seamBlend;
  const reactiveEnergy = clamp(
    smoothEnergy * (1 - smoothing * 0.3) +
      beatPulse * 0.18 +
      smoothOnset * 0.24,
  );
  const spectrum = sampleSpectrum(
    audioMap?.spectrum_curve ?? [],
    time,
    audioDuration,
    barCount,
    reactiveEnergy,
    progress,
  );
  const bars = useMemo(
    () => Array.from({ length: barCount }, (_, index) => index),
    [barCount],
  );
  const id = `${mode}-${primary.slice(1)}-${secondary.slice(1)}`;
  const gradientId = `audio-gradient-${id}`;
  const haloId = `audio-halo-${id}`;
  const atmosphereId = `audio-atmosphere-${id}`;
  const svgStyle = {
    position: "absolute" as const,
    inset: 0,
    width: "100%",
    height: "100%",
    opacity: element.opacity,
  };

  if (mode === "waveform") {
    const path = buildWavePath(
      width,
      height / 2,
      height * 0.28 * amplitude,
      reactiveEnergy,
      beatPhase,
      Math.max(48, barCount * 3),
    );
    return (
      <svg
        style={svgStyle}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <stop stopColor={signalSecondary} />
            <stop offset=".48" stopColor={signalHighlight} />
            <stop offset="1" stopColor={signalPrimary} />
          </linearGradient>
          <filter id={haloId} x="-25%" y="-100%" width="150%" height="300%">
            <feGaussianBlur stdDeviation={height * 0.01 * glow} />
          </filter>
        </defs>
        <path
          d={path}
          fill="none"
          stroke={signalPrimary}
          strokeWidth={height * 0.018}
          strokeLinecap="round"
          opacity={0.18 * glow}
          filter={`url(#${haloId})`}
        />
        <path
          d={path}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={height * 0.004}
          strokeLinecap="round"
          opacity={0.94}
        />
      </svg>
    );
  }

  if (mode === "radial") {
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(width, height) * (0.19 + reactiveEnergy * 0.04);
    return (
      <svg style={svgStyle} viewBox={`0 0 ${width} ${height}`}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop stopColor={signalSecondary} />
            <stop offset=".55" stopColor={signalHighlight} />
            <stop offset="1" stopColor={signalPrimary} />
          </linearGradient>
          <filter id={haloId} x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation={height * 0.01 * glow} />
          </filter>
        </defs>
        <circle
          cx={centerX}
          cy={centerY}
          r={radius * 0.63}
          fill="none"
          stroke={signalPrimary}
          strokeWidth={height * 0.02}
          opacity={0.16 * glow}
          filter={`url(#${haloId})`}
        />
        <circle
          cx={centerX}
          cy={centerY}
          r={radius * 0.63}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={height * 0.0035}
          opacity={0.62}
        />
        {bars.map((index) => {
          const angle = (index / barCount) * Math.PI * 2 - Math.PI / 2;
          const band = spectrum[index] ?? reactiveEnergy;
          const neighbor = spectrum[(index + barCount - 1) % barCount] ?? band;
          const smoothBand =
            band * (1 - smoothing * 0.35) + neighbor * smoothing * 0.35;
          const length = radius * (0.15 + smoothBand * amplitude * 0.72);
          const x1 = centerX + Math.cos(angle) * radius;
          const y1 = centerY + Math.sin(angle) * radius;
          const x2 = centerX + Math.cos(angle) * (radius + length);
          const y2 = centerY + Math.sin(angle) * (radius + length);
          return (
            <g key={index}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={signalPrimary}
                strokeWidth={height * 0.014}
                strokeLinecap="round"
                opacity={0.12 * glow}
                filter={`url(#${haloId})`}
              />
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={`url(#${gradientId})`}
                strokeWidth={height * 0.004}
                strokeLinecap="round"
                opacity={0.7 + reactiveEnergy * 0.24}
              />
            </g>
          );
        })}
      </svg>
    );
  }

  const barWidth = width / barCount;
  const baseline = layout === "bottom" ? height * 0.82 : height / 2;
  return (
    <svg
      style={svgStyle}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
    >
      <defs>
        <radialGradient id={atmosphereId} cx="50%" cy="50%" r="50%">
          <stop stopColor={signalPrimary} stopOpacity=".4" />
          <stop offset=".42" stopColor={signalSecondary} stopOpacity=".17" />
          <stop offset="1" stopColor={signalShadow} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={signalHighlight} />
          <stop offset=".26" stopColor={signalPrimary} />
          <stop offset=".66" stopColor={signalSecondary} stopOpacity=".96" />
          <stop offset="1" stopColor={signalShadow} stopOpacity=".88" />
        </linearGradient>
        <filter id={haloId} x="-120%" y="-80%" width="340%" height="260%">
          <feGaussianBlur stdDeviation={height * 0.012 * glow} />
        </filter>
      </defs>
      <ellipse
        cx={width / 2}
        cy={baseline}
        rx={width * 0.48}
        ry={height * 0.22}
        fill={`url(#${atmosphereId})`}
        opacity={0.18 + reactiveEnergy * 0.08}
      />
      {layout !== "mirror" && (
        <path
          d={`M${barWidth * 0.3} ${baseline} H${width - barWidth * 0.3}`}
          stroke={signalSecondary}
          strokeWidth={height * 0.0012}
          opacity={0.2}
        />
      )}
      {bars.map((index) => {
        const bandContour =
          0.84 +
          (1 - index / Math.max(1, barCount - 1)) * 0.22 +
          Math.sin(index * 0.9) * 0.035;
        const band = clamp((spectrum[index] ?? reactiveEnergy) * bandContour);
        const neighbor = spectrum[Math.min(barCount - 1, index + 1)] ?? band;
        const smoothedBand =
          band * (1 - smoothing * 0.35) + neighbor * smoothing * 0.35;
        const barHeight =
          height *
          (0.025 + (smoothedBand * amplitude * 0.68 + beatPulse * 0.06) * 0.78);
        const slotWidth = barWidth * 0.62;
        const x = index * barWidth + (barWidth - slotWidth) / 2;
        const radius =
          visualStyle === "line"
            ? slotWidth / 2
            : Math.min(
                slotWidth * (visualStyle === "capsule" ? 0.48 : 0.32),
                height * 0.012,
              );
        const drawBar = (
          y: number,
          barHeightForLayout: number,
          key: string,
        ) => {
          if (visualStyle === "dots") {
            const dotCount = Math.max(
              2,
              Math.floor(barHeightForLayout / (height * 0.025)),
            );
            return (
              <g key={key}>
                {Array.from({ length: dotCount }, (_, dot) => {
                  const dotY =
                    y +
                    barHeightForLayout -
                    ((dot + 0.5) * barHeightForLayout) / dotCount;
                  const dotRadius =
                    Math.min(slotWidth * 0.38, height * 0.005) *
                    (dot === dotCount - 1 ? 1.1 : 0.86);
                  return (
                    <circle
                      key={dot}
                      cx={x + slotWidth / 2}
                      cy={dotY}
                      r={dotRadius}
                      fill={dot % 3 === 0 ? signalSecondary : signalPrimary}
                      opacity={0.42 + (dot / dotCount) * 0.48}
                    />
                  );
                })}
              </g>
            );
          }
          if (visualStyle === "line")
            return (
              <line
                key={key}
                x1={x + slotWidth / 2}
                y1={y}
                x2={x + slotWidth / 2}
                y2={y + barHeightForLayout}
                stroke={`url(#${gradientId})`}
                strokeWidth={Math.max(2, slotWidth * 0.25)}
                strokeLinecap="round"
                opacity={0.82}
              />
            );
          return (
            <g key={key}>
              <rect
                x={x}
                y={y}
                width={slotWidth}
                height={barHeightForLayout}
                rx={radius}
                fill={signalPrimary}
                opacity={0.14 * glow}
                filter={`url(#${haloId})`}
              />
              <rect
                x={x}
                y={y}
                width={slotWidth}
                height={barHeightForLayout}
                rx={radius}
                fill={`url(#${gradientId})`}
                opacity={0.96}
              />
            </g>
          );
        };
        if (layout === "mirror") {
          const halfHeight = barHeight * 0.46;
          return (
            <g key={index}>
              {drawBar(
                baseline - halfHeight - height * 0.009,
                halfHeight,
                `${index}-upper`,
              )}
              {drawBar(baseline + height * 0.009, halfHeight, `${index}-lower`)}
            </g>
          );
        }
        const y =
          layout === "bottom" ? baseline - barHeight : baseline - barHeight / 2;
        return drawBar(y, barHeight, `${index}-bar`);
      })}
    </svg>
  );
}
