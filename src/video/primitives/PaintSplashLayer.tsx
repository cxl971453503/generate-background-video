import { useMemo } from "react";
import { useLoopFrame, loopProgress } from "../lib/loop";
import { createSeededRandom } from "../lib/seededRandom";
import type { PrimitiveProps } from "../lib/types";

type Drop = {
  angle: number;
  speed: number;
  radius: number;
  stretch: number;
  gravity: number;
  delay: number;
  origin: number;
};
type PaintShape = {
  x: number;
  y: number;
  radiusX: number;
  radiusY: number;
  rotation: number;
  color: string;
  opacity: number;
  points: number[];
  roughness: number;
  lobeCount: number;
  lobePhase: number;
};
type CanvasDrop = {
  angle: number;
  distance: number;
  radius: number;
  stretch: number;
  rotation: number;
};
type Finger = { angle: number; length: number; width: number };
type CanvasPaint = PaintShape & {
  satellites: CanvasDrop[];
  fingers: Finger[];
  path: string;
};
type Splash = PaintShape & {
  startX: number;
  startY: number;
  phase: number;
  flightSeconds: number;
  gravity: number;
  impactAngle: number;
  fingers: Finger[];
  drops: Drop[];
};

function clamp(value: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}
function wrap(value: number) {
  return ((value % 1) + 1) % 1;
}

/** Create a seeded, smoothed contour with a distinct silhouette for each pool. */
function makeContour(random: () => number, count = 32) {
  const raw = Array.from({ length: count }, () => random());
  return raw.map(
    (value, index) =>
      (raw[(index - 1 + count) % count]! +
        value * 2 +
        raw[(index + 1) % count]!) /
      4,
  );
}

/** Draw a closed organic paint pool with smoothly curved edges. */
function paintPath(
  shape: Pick<
    PaintShape,
    | "x"
    | "y"
    | "radiusX"
    | "radiusY"
    | "rotation"
    | "points"
    | "roughness"
    | "lobeCount"
    | "lobePhase"
  >,
  expansion = 1,
) {
  const rotation = (shape.rotation * Math.PI) / 180;
  const vertices = shape.points.map((point, index) => {
    const angle = (index / shape.points.length) * Math.PI * 2;
    const radius =
      1 +
      (point - 0.5) * shape.roughness +
      Math.sin(angle * shape.lobeCount + shape.lobePhase) *
        shape.roughness *
        0.045;
    const localX = Math.cos(angle) * shape.radiusX * expansion * radius;
    const localY = Math.sin(angle) * shape.radiusY * expansion * radius;
    return {
      x: shape.x + localX * Math.cos(rotation) - localY * Math.sin(rotation),
      y: shape.y + localX * Math.sin(rotation) + localY * Math.cos(rotation),
    };
  });
  const first = vertices[0]!;
  let path = `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let index = 0; index < vertices.length; index += 1) {
    const previous = vertices[(index - 1 + vertices.length) % vertices.length]!;
    const current = vertices[index]!;
    const next = vertices[(index + 1) % vertices.length]!;
    const afterNext = vertices[(index + 2) % vertices.length]!;
    const controlOne = {
      x: current.x + (next.x - previous.x) / 6,
      y: current.y + (next.y - previous.y) / 6,
    };
    const controlTwo = {
      x: next.x - (afterNext.x - current.x) / 6,
      y: next.y - (afterNext.y - current.y) / 6,
    };
    path += ` C${controlOne.x.toFixed(1)} ${controlOne.y.toFixed(1)} ${controlTwo.x.toFixed(1)} ${controlTwo.y.toFixed(1)} ${next.x.toFixed(1)} ${next.y.toFixed(1)}`;
  }
  return `${path} Z`;
}

/** Randomly overlap individually shaped pools to create a dense, irregular paint field. */
function makeCanvasPaint(
  width: number,
  height: number,
  colors: string[],
  seed: string,
): CanvasPaint[] {
  const random = createSeededRandom(`${seed}-canvas-paint`);
  const count = 64;
  const scale = Math.min(width, height) / 1080;
  return Array.from({ length: count }, () => {
    const radius = (44 + Math.pow(random(), 0.76) * 310) * scale;
    const shape: PaintShape & { satellites: CanvasDrop[] } = {
      x: random() * width,
      y: random() * height,
      radiusX: radius * (0.62 + random() * 0.8),
      radiusY: radius * (0.52 + random() * 0.72),
      rotation: random() * 180,
      color: colors[Math.floor(random() * colors.length)]!,
      opacity: 0.9 + random() * 0.1,
      points: makeContour(random, 36),
      roughness: 0.34 + random() * 0.58,
      lobeCount: 3 + Math.floor(random() * 10),
      lobePhase: random() * Math.PI * 2,
      satellites: [],
    };
    shape.satellites = Array.from(
      { length: 5 + Math.floor(random() * 11) },
      () => ({
        angle: random() * Math.PI * 2,
        distance:
          Math.sqrt(random()) * Math.max(shape.radiusX, shape.radiusY) * 1.46,
        radius: (2 + random() * 14) * scale,
        stretch: 0.72 + random() * 1.18,
        rotation: random() * 180,
      }),
    );
    const fingers = Array.from(
      { length: 2 + Math.floor(random() * 5) },
      () => ({
        angle: random() * Math.PI * 2,
        length: radius * (0.14 + random() * 0.42),
        width: radius * (0.08 + random() * 0.15),
      }),
    );
    return { ...shape, fingers, path: paintPath(shape) };
  });
}

function insidePaint(shape: PaintShape, x: number, y: number) {
  const rotation = (shape.rotation * Math.PI) / 180;
  const dx = x - shape.x;
  const dy = y - shape.y;
  const localX = dx * Math.cos(rotation) + dy * Math.sin(rotation);
  const localY = -dx * Math.sin(rotation) + dy * Math.cos(rotation);
  return (
    localX ** 2 / shape.radiusX ** 2 + localY ** 2 / shape.radiusY ** 2 <= 1
  );
}

function contrastingColor(
  colors: string[],
  background: string,
  random: () => number,
) {
  const rgb = (hex: string) =>
    [1, 3, 5].map((offset) =>
      Number.parseInt(hex.slice(offset, offset + 2), 16),
    );
  const backgroundRgb = rgb(background);
  const ranked = colors
    .map((color) => ({
      color,
      distance: rgb(color).reduce(
        (sum, channel, index) => sum + (channel - backgroundRgb[index]!) ** 2,
        0,
      ),
    }))
    .sort((left, right) => right.distance - left.distance);
  return (
    ranked[Math.floor(random() * Math.min(3, ranked.length))]?.color ??
    colors[0] ??
    background
  );
}

/** Select an off-canvas launch point on a randomized edge. */
function launchPoint(
  random: () => number,
  width: number,
  height: number,
  margin: number,
) {
  const edge = Math.floor(random() * 4);
  if (edge === 0) return { x: -margin, y: random() * height };
  if (edge === 1) return { x: width + margin, y: random() * height };
  if (edge === 2) return { x: random() * width, y: -margin };
  return { x: random() * width, y: height + margin };
}

/** Dense full-frame paint field plus fast thrown paint, impact expansion and gravity-driven droplets. */
export function PaintSplashLayer({
  element,
  spec,
  audioClock,
}: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const params = element.params;
  const colors = Array.isArray(params.colors)
    ? params.colors.map(String)
    : [
        "#FF315A",
        "#FF762E",
        "#FFD83D",
        "#8DE34A",
        "#00D5C5",
        "#218CFF",
        "#6858F4",
        "#D34FE8",
      ];
  const strokeCount = Math.max(
    4,
    Math.min(24, Math.round(Number(params.stroke_count ?? 16))),
  );
  const dropsPerStroke = Math.max(
    6,
    Math.min(48, Math.round(Number(params.droplets_per_stroke ?? 22))),
  );
  const minRadius = Math.max(12, Number(params.min_radius ?? 42));
  const maxRadius = Math.max(minRadius, Number(params.max_radius ?? 260));
  const velocity = clamp(Number(params.velocity ?? 0.78), 0.1, 1);
  const spread = clamp(Number(params.spread ?? 0.82), 0.1, 1);
  const texture = clamp(Number(params.texture ?? 0.8));
  const { canvasPaint, splashes } = useMemo(() => {
    const random = createSeededRandom(`${spec.composition_id}-paint-impact`);
    const canvasPaint = makeCanvasPaint(
      width,
      height,
      colors,
      spec.composition_id,
    );
    const cellColumns = Math.ceil(Math.sqrt((strokeCount * width) / height));
    const cellRows = Math.ceil(strokeCount / cellColumns);
    const cellWidth = width / cellColumns;
    const cellHeight = height / cellRows;
    const targetCells = Array.from(
      { length: strokeCount },
      (_, index) => index,
    );
    for (let index = targetCells.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(random() * (index + 1));
      [targetCells[index], targetCells[swapIndex]] = [
        targetCells[swapIndex]!,
        targetCells[index]!,
      ];
    }
    const { beats, period: loopSeconds } = audioClock;
    const impactsPerBeat = beats.length ? strokeCount / beats.length : 1;
    const subdivisionsPerBeat =
      impactsPerBeat >= 1.5 ? Math.min(4, Math.ceil(impactsPerBeat)) : 1;
    const beatSlots = beats.length * subdivisionsPerBeat;
    const paintSplashes = Array.from({ length: strokeCount }, (_, index) => {
      const cell = targetCells[index]!;
      const row = Math.floor(cell / cellColumns);
      const column = cell % cellColumns;
      const targetX = (column + 0.5 + (random() - 0.5) * 0.82) * cellWidth;
      const targetY = (row + 0.5 + (random() - 0.5) * 0.82) * cellHeight;
      const start = launchPoint(
        random,
        width,
        height,
        Math.max(width, height) * 0.14,
      );
      const radius = minRadius + random() * (maxRadius - minRadius);
      const impactAngle = Math.atan2(targetY - start.y, targetX - start.x);
      const travelDistance = Math.hypot(targetX - start.x, targetY - start.y);
      const launchSpeed = 5000 + velocity * 5000 + random() * 1000;
      const flightSeconds = travelDistance / launchSpeed;
      const gravity = 700 + random() * 600;
      const beatSlot = Math.floor((index * beatSlots) / strokeCount);
      const beatIndex = Math.floor(beatSlot / subdivisionsPerBeat);
      const beat = beats[beatIndex] ?? 0;
      const nextBeat = beats[beatIndex + 1] ?? (beats[0] ?? 0) + loopSeconds;
      const subdivision =
        (beatSlot % subdivisionsPerBeat) / subdivisionsPerBeat;
      const impactPhase = beats.length
        ? wrap((beat + (nextBeat - beat) * subdivision) / loopSeconds)
        : index / strokeCount;
      let backgroundColor = colors[7] ?? colors[0] ?? "#6858F4";
      for (
        let canvasIndex = canvasPaint.length - 1;
        canvasIndex >= 0;
        canvasIndex -= 1
      ) {
        const pool = canvasPaint[canvasIndex]!;
        if (insidePaint(pool, targetX, targetY)) {
          backgroundColor = pool.color;
          break;
        }
      }
      const fingers = Array.from(
        { length: 3 + Math.floor(random() * 4) },
        () => ({
          angle: impactAngle + (random() - 0.5) * Math.PI * 1.9,
          length: radius * (0.18 + random() * 0.52),
          width: 10 + random() * Math.max(12, radius * 0.2),
        }),
      );
      const drops = Array.from({ length: dropsPerStroke }, () => ({
        angle: impactAngle + (random() - 0.5) * Math.PI * 1.95,
        speed: (420 + random() * 1280) * spread,
        radius: 1.6 + random() * Math.max(2.8, radius * 0.028),
        stretch: 0.78 + random() * 0.62,
        gravity: 1300 + random() * 1300,
        delay: random() * 0.025,
        origin: impactAngle + (random() - 0.5) * Math.PI * 1.95,
      }));
      return {
        x: targetX,
        y: targetY,
        startX: start.x,
        startY: start.y,
        radiusX: radius * (0.72 + random() * 0.72),
        radiusY: radius * (0.62 + random() * 0.7),
        rotation: random() * 180,
        color: contrastingColor(colors, backgroundColor, random),
        opacity: 0.92 + random() * 0.08,
        points: makeContour(random, 40),
        roughness: 0.18 + random() * 0.34,
        lobeCount: 4 + Math.floor(random() * 11),
        lobePhase: random() * Math.PI * 2,
        phase: wrap(impactPhase - flightSeconds / loopSeconds),
        flightSeconds,
        gravity,
        impactAngle,
        fingers,
        drops,
      };
    });
    return { canvasPaint, splashes: paintSplashes };
  }, [
    audioClock,
    colors.join(","),
    dropsPerStroke,
    height,
    maxRadius,
    minRadius,
    spec.composition_id,
    spec.fps,
    spec.loop.loop_frames,
    spread,
    strokeCount,
    velocity,
    width,
  ]);

  const loopFrames = spec.loop.loop_frames;
  const localFrame = useLoopFrame(loopFrames);
  const progress = loopProgress(localFrame, loopFrames);
  const loopSeconds = loopFrames / spec.fps;
  // Keep the impact animation short, but leave a permanent paint mark underneath
  // it. This gives the palette a real build-up: every thrown colour remains in
  // the composition while the next stroke lands on top of it.
  const impactLifetime = Math.min(loopSeconds * 0.28, 1.25);
  const drag = 2.3;
  const persistentOpacity = 0.72 + texture * 0.2;

  return (
    <svg
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        opacity: element.opacity,
      }}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
    >
      <g>
        <rect
          width={width}
          height={height}
          fill={colors[7] ?? colors[0] ?? "#6858F4"}
        />
        {canvasPaint.map((shape, index) => (
          <g key={`canvas-${index}`} fill={shape.color} opacity={shape.opacity}>
            <path d={shape.path} />
            {shape.fingers.map((finger, fingerIndex) => {
              const localAngle =
                finger.angle - (shape.rotation * Math.PI) / 180;
              const edgeRadius =
                1 /
                Math.sqrt(
                  Math.cos(localAngle) ** 2 / shape.radiusX ** 2 +
                    Math.sin(localAngle) ** 2 / shape.radiusY ** 2,
                );
              const distance = edgeRadius * 0.64 + finger.length * 0.22;
              const x = shape.x + Math.cos(finger.angle) * distance;
              const y = shape.y + Math.sin(finger.angle) * distance;
              return (
                <ellipse
                  key={`finger-${fingerIndex}`}
                  cx={x}
                  cy={y}
                  rx={finger.length * 0.46}
                  ry={finger.width * 0.64}
                  transform={`rotate(${(finger.angle * 180) / Math.PI} ${x} ${y})`}
                  opacity={0.9}
                />
              );
            })}
            {shape.satellites.map((drop, dropIndex) => {
              const x = shape.x + Math.cos(drop.angle) * drop.distance;
              const y = shape.y + Math.sin(drop.angle) * drop.distance;
              return (
                <ellipse
                  key={dropIndex}
                  cx={x}
                  cy={y}
                  rx={drop.radius * drop.stretch}
                  ry={drop.radius}
                  transform={`rotate(${drop.rotation} ${x} ${y})`}
                  opacity={0.78}
                />
              );
            })}
          </g>
        ))}
      </g>
      <g>
        {splashes.map((splash, index) => (
          <g
            key={`paint-mark-${index}`}
            fill={splash.color}
            opacity={persistentOpacity * splash.opacity}
          >
            <path d={paintPath(splash, 0.78)} />
            {splash.fingers.map((finger, fingerIndex) => {
              const localAngle =
                finger.angle - (splash.rotation * Math.PI) / 180;
              const edgeRadius =
                1 /
                Math.sqrt(
                  Math.cos(localAngle) ** 2 / splash.radiusX ** 2 +
                    Math.sin(localAngle) ** 2 / splash.radiusY ** 2,
                );
              const distance = edgeRadius * 0.62 + finger.length * 0.1;
              const x = splash.x + Math.cos(finger.angle) * distance * 0.78;
              const y = splash.y + Math.sin(finger.angle) * distance * 0.78;
              return (
                <ellipse
                  key={`mark-finger-${fingerIndex}`}
                  cx={x}
                  cy={y}
                  rx={finger.length * 0.34}
                  ry={finger.width * 0.52}
                  transform={`rotate(${(finger.angle * 180) / Math.PI} ${x} ${y})`}
                  opacity={0.82}
                />
              );
            })}
          </g>
        ))}
      </g>
      <g>
        {splashes.map((splash, index) => {
          // Each timed stroke repeats at an exact phase, so the first and last frames agree.
          const eventPhase = wrap(progress - splash.phase);
          const eventSeconds = eventPhase * loopSeconds;
          const launchGravity = splash.gravity * 0.42;
          const velocityX = (splash.x - splash.startX) / splash.flightSeconds;
          const velocityY =
            (splash.y -
              splash.startY -
              0.5 * launchGravity * splash.flightSeconds ** 2) /
            splash.flightSeconds;
          const projectileX =
            splash.startX +
            velocityX * Math.min(eventSeconds, splash.flightSeconds);
          const projectileY =
            splash.startY +
            velocityY * Math.min(eventSeconds, splash.flightSeconds) +
            0.5 *
              launchGravity *
              Math.min(eventSeconds, splash.flightSeconds) ** 2;
          const projectileVisible =
            eventSeconds >= 0 && eventSeconds < splash.flightSeconds;
          const impactSeconds = eventSeconds - splash.flightSeconds;
          const impactVisible =
            impactSeconds >= 0 && impactSeconds < impactLifetime;
          const expansion =
            1 - Math.exp(-Math.max(0, impactSeconds) * (14 + velocity * 12));
          const recoil =
            1 +
            0.16 *
              Math.sin(Math.max(0, impactSeconds) * 30) *
              Math.exp(-Math.max(0, impactSeconds) * 7);
          const splatScale = 0.025 + expansion * recoil;
          const splatFade =
            1 -
            clamp(
              (impactSeconds - 0.48) / Math.max(0.24, impactLifetime - 0.48),
            );
          const projectileRadius = Math.max(
            20,
            Math.min(38, Math.sqrt(splash.radiusX * splash.radiusY) * 0.1),
          );
          const projectileScale =
            projectileRadius / Math.max(splash.radiusX, splash.radiusY);
          const projectileRotation =
            (Math.atan2(velocityY, velocityX) * 180) / Math.PI;
          return (
            <g key={`impact-${index}`} fill={splash.color}>
              {projectileVisible && (
                <path
                  d={paintPath(
                    {
                      ...splash,
                      x: projectileX,
                      y: projectileY,
                      rotation: projectileRotation,
                    },
                    projectileScale,
                  )}
                  opacity={1}
                />
              )}
              {impactVisible && (
                <>
                  <path
                    d={paintPath(splash, splatScale)}
                    opacity={splatFade * splash.opacity}
                  />
                  {splash.fingers.map((finger, fingerIndex) => {
                    const localAngle =
                      finger.angle - (splash.rotation * Math.PI) / 180;
                    const edgeRadius =
                      1 /
                      Math.sqrt(
                        Math.cos(localAngle) ** 2 / splash.radiusX ** 2 +
                          Math.sin(localAngle) ** 2 / splash.radiusY ** 2,
                      );
                    const distance =
                      (edgeRadius * 0.62 + finger.length * 0.1) * splatScale;
                    const x = splash.x + Math.cos(finger.angle) * distance;
                    const y = splash.y + Math.sin(finger.angle) * distance;
                    return (
                      <ellipse
                        key={`finger-${fingerIndex}`}
                        cx={x}
                        cy={y}
                        rx={finger.length * 0.42 * splatScale}
                        ry={finger.width * 0.62 * splatScale}
                        transform={`rotate(${(finger.angle * 180) / Math.PI} ${x} ${y})`}
                        opacity={splatFade * splash.opacity}
                      />
                    );
                  })}
                  {splash.drops.map((drop, dropIndex) => {
                    const particleTime = Math.max(
                      0,
                      impactSeconds - drop.delay,
                    );
                    const travel = (1 - Math.exp(-drag * particleTime)) / drag;
                    const angle = drop.angle;
                    const startRadius =
                      Math.max(splash.radiusX, splash.radiusY) *
                      0.2 *
                      expansion;
                    const dropX =
                      splash.x +
                      Math.cos(drop.origin) * startRadius +
                      Math.cos(angle) * drop.speed * travel;
                    const dropY =
                      splash.y +
                      Math.sin(drop.origin) * startRadius +
                      Math.sin(angle) * drop.speed * travel +
                      0.5 * drop.gravity * particleTime ** 2;
                    if (particleTime <= 0) return null;
                    return (
                      <ellipse
                        key={dropIndex}
                        cx={dropX}
                        cy={dropY}
                        rx={drop.radius * drop.stretch}
                        ry={drop.radius}
                        transform={`rotate(${(angle * 180) / Math.PI} ${dropX} ${dropY})`}
                        opacity={splatFade * (0.78 + texture * 0.22)}
                      />
                    );
                  })}
                </>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
