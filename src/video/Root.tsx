import {Composition} from 'remotion';
import {z} from 'zod';
import {BackgroundLoop} from './BackgroundLoop';

const loopSchema = z.object({
  templateId: z.enum(['gradient-flow', 'particle-drift', 'geometric-pulse']),
  palette: z.array(z.string()),
  intensity: z.number().min(0).max(1.5),
});

const defaultProps = {templateId: 'gradient-flow' as const, palette: ['#75a7ff', '#7ae0d0', '#111d3b'], intensity: 0.7};

/** 注册导出规格固定为 1080p、30fps、20 秒的 Remotion 合成。 */
export const RemotionRoot: React.FC = () => <Composition
  id="SongBackgroundLoop"
  component={BackgroundLoop}
  durationInFrames={600}
  fps={30}
  width={1920}
  height={1080}
  defaultProps={defaultProps}
  schema={loopSchema}
/>;
