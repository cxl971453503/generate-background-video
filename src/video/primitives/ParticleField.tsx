import {useMemo} from 'react';
import {useLoopFrame, loopProgress, sineLoop} from '../lib/loop';
import {createSeededRandom} from '../lib/seededRandom';
import {resolveColor} from '../lib/palette';
import type {PrimitiveProps} from '../lib/types';

type Particle = {x: number; y: number; size: number; phase: number; alpha: number};

/** 使用固定种子绘制可循环的粒子场，避免每帧随机导致首尾跳变。 */
export function ParticleField({element, spec}: PrimitiveProps) {
  const {width, height} = spec.resolution;
  const params = element.params;
  const count = Math.max(20, Math.min(500, Math.round(Number(params.count ?? 120))));
  const sizeRange = Array.isArray(params.size_range) ? params.size_range as number[] : [1, 3];
  const particles = useMemo<Particle[]>(() => {
    const random = createSeededRandom(`${spec.composition_id}-particles`);
    return Array.from({length: count}, () => ({x: random() * width, y: random() * height, size: sizeRange[0]! + random() * (sizeRange[1]! - sizeRange[0]!), phase: random() * Math.PI * 2, alpha: 0.35 + random() * 0.65}));
  }, [count, sizeRange[0], sizeRange[1], spec.composition_id, width, height]);
  const localFrame = useLoopFrame(spec.loop.loop_frames);
  const progress = loopProgress(localFrame, spec.loop.loop_frames);
  const speed = Math.max(0, Math.min(1, Number(params.speed ?? 0.3)));
  const pattern = element.motion_pattern;
  const color = resolveColor(spec.global_palette, String(params.color_slot ?? 'primary'));
  return <svg style={{position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: element.opacity}} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
    {particles.map((particle, index) => {
      const cycles = Math.max(1, Math.round(speed * 2));
      const cycle = progress * Math.PI * 2 * cycles;
      const x = pattern === 'vortex_loop' ? width / 2 + (particle.x - width / 2) * Math.cos(cycle + particle.phase) - (particle.y - height / 2) * Math.sin(cycle + particle.phase) : particle.x + sineLoop(localFrame, spec.loop.loop_frames, 1) * 10;
      const y = pattern === 'linear_loop' || pattern === 'drift_loop' ? ((particle.y - progress * height * cycles) % height + height) % height : particle.y + Math.cos(cycle + particle.phase) * 18;
      return <circle key={index} cx={x} cy={y} r={particle.size} fill={color} opacity={particle.alpha} />;
    })}
  </svg>;
}

