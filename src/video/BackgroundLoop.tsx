import {AbsoluteFill, useCurrentFrame} from 'remotion';

export type BackgroundLoopProps = {
  templateId: 'gradient-flow' | 'particle-drift' | 'geometric-pulse';
  palette: string[];
  intensity: number;
};

const durationInFrames = 600;

/** Remotion 动态背景合成；三种模板都以整周期运动保证首尾连续。 */
export const BackgroundLoop: React.FC<BackgroundLoopProps> = ({templateId, palette, intensity}) => {
  const frame = useCurrentFrame();
  const phase = (frame / durationInFrames) * Math.PI * 2;
  const [primary = '#75a7ff', secondary = '#7ae0d0', dark = '#111d3b'] = palette;
  const driftX = Math.cos(phase) * 240 * intensity;
  const driftY = Math.sin(phase) * 100 * intensity;

  return <AbsoluteFill style={{overflow: 'hidden', background: `radial-gradient(ellipse at 50% 45%, ${dark} 0%, #080b16 76%)`}}>
    {templateId === 'gradient-flow' && <>
      <div style={{position: 'absolute', width: 1300, height: 1300, borderRadius: '50%', left: '50%', top: '50%', background: `radial-gradient(circle, ${primary}bb 0%, ${primary}44 42%, transparent 72%)`, filter: 'blur(38px)', translate: `calc(-50% + ${driftX}px) calc(-50% + ${driftY}px)`}} />
      <div style={{position: 'absolute', width: 860, height: 860, borderRadius: '50%', left: '52%', top: '52%', background: `radial-gradient(circle, ${secondary}99 0%, ${secondary}22 48%, transparent 74%)`, filter: 'blur(32px)', translate: `calc(-50% - ${driftX * 0.72}px) calc(-50% - ${driftY * 0.72}px)`}} />
      <div style={{position: 'absolute', inset: 0, background: `linear-gradient(${110 + Math.sin(phase) * 12}deg, transparent 26%, ${primary}12 49%, ${secondary}16 62%, transparent 78%)`}} />
    </>}
    {templateId === 'particle-drift' && <>
      <div style={{position: 'absolute', inset: 0, background: `radial-gradient(ellipse at ${50 + Math.cos(phase) * 6}% ${50 + Math.sin(phase) * 6}%, ${primary}66 0%, transparent 62%)`}} />
      {Array.from({length: 84}, (_, index) => {
        const angle = (index / 84) * Math.PI * 2;
        const ring = 130 + (index % 7) * 118;
        const speed = (index % 2 ? 1 : -1) * (1 + (index % 3));
        const x = 50 + Math.cos(angle + phase * speed) * (ring / 19.2);
        const y = 50 + Math.sin(angle + phase * speed) * (ring / 10.8);
        const size = 3 + (index % 4) * 2.5;
        return <div key={index} style={{position: 'absolute', left: `${x}%`, top: `${y}%`, width: size, height: size, borderRadius: '50%', background: index % 3 ? primary : secondary, opacity: 0.26 + ((index % 5) * 0.08) * intensity, boxShadow: `0 0 18px ${index % 3 ? primary : secondary}`}} />;
      })}
      <div style={{position: 'absolute', width: 720, height: 720, left: '50%', top: '50%', borderRadius: '50%', border: `2px solid ${primary}22`, scale: 0.95 + Math.sin(phase) * 0.06 * intensity, translate: '-50% -50%'}} />
      <div style={{position: 'absolute', width: 1080, height: 1080, left: '50%', top: '50%', borderRadius: '50%', border: `1px solid ${secondary}18`, scale: 0.94 + Math.cos(phase) * 0.04 * intensity, translate: '-50% -50%'}} />
    </>}
    {templateId === 'geometric-pulse' && <>
      <div style={{position: 'absolute', width: 700, height: 700, left: '50%', top: '50%', border: `2px solid ${primary}66`, borderRadius: 100, rotate: `${(frame / durationInFrames) * 360}deg`, scale: 0.82 + Math.sin(phase) * 0.06 * intensity, translate: '-50% -50%', boxShadow: `0 0 80px ${primary}22 inset`}} />
      <div style={{position: 'absolute', width: 500, height: 500, left: '50%', top: '50%', border: `2px solid ${secondary}66`, borderRadius: 70, rotate: `${-(frame / durationInFrames) * 360}deg`, scale: 0.88 + Math.cos(phase) * 0.07 * intensity, translate: '-50% -50%', boxShadow: `0 0 80px ${secondary}22 inset`}} />
      <div style={{position: 'absolute', width: 210, height: 210, left: '50%', top: '50%', background: `radial-gradient(circle, ${primary}55, ${secondary}10 70%, transparent)`, filter: 'blur(24px)', translate: `calc(-50% + ${driftX * 0.3}px) calc(-50% + ${driftY * 0.3}px)`}} />
      {Array.from({length: 12}, (_, index) => <div key={index} style={{position: 'absolute', width: 2, height: 150, left: '50%', top: '50%', background: `linear-gradient(transparent, ${index % 2 ? primary : secondary}55, transparent)`, rotate: `${index * 30}deg`, translate: '-50% -50%', opacity: 0.38 * intensity}} />)}
    </>}
  </AbsoluteFill>;
};
