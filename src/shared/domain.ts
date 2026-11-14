export type Confidence = 'high' | 'medium' | 'low' | 'unknown';
export type FieldSource = 'user' | 'score-image' | 'model' | 'unknown';

export interface SongField<T> {
  value: T | null;
  source: FieldSource;
  confidence: Confidence;
  confirmed: boolean;
  editedByUser: boolean;
}

export interface ScoreAsset {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  relativePath: string;
  addedAt: string;
}

export interface ScoreImportResult {
  state: WorkspaceState;
  rejected: Array<{name: string; reason: string}>;
  cancelled: boolean;
}

export interface VisionProviderSettings {
  endpoint: string;
  model: string;
  apiKeyConfigured: boolean;
}

export interface RecognitionReview {
  token: string;
  endpoint: string;
  model: string;
  files: Array<{id: string; name: string; size: number}>;
}

export interface SongProfile {
  songTitle: SongField<string>;
  lyrics: SongField<string>;
  tempoBpm: SongField<number>;
  timeSignature: SongField<string>;
  keySignature: SongField<string>;
  mood: SongField<string>;
  notesSummary: SongField<string>;
}

export type SongTaskStatus =
  | 'created'
  | 'images-added'
  | 'recognizing'
  | 'review-required'
  | 'profile-confirmed'
  | 'styles-ready'
  | 'rendering'
  | 'completed'
  | 'failed';

export interface StyleOption {
  id: string;
  songTaskId: string;
  templateId: 'gradient-flow' | 'particle-drift' | 'geometric-pulse';
  name: string;
  description: string;
  palette: string[];
  intensity: number;
  selected: boolean;
  stale?: boolean;
  createdAt: string;
}

export type RenderJobStatus = 'queued' | 'rendering' | 'validating' | 'completed' | 'failed' | 'cancelled';

export interface RenderJob {
  id: string;
  songTaskId: string;
  styleOptionId: string;
  styleSnapshot: Pick<StyleOption, 'templateId' | 'palette' | 'intensity' | 'name'>;
  status: RenderJobStatus;
  progress: number;
  outputPath?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SongTask {
  id: string;
  title: string;
  status: SongTaskStatus;
  scoreAssets: ScoreAsset[];
  profile: SongProfile | null;
  styleOptions: StyleOption[];
  renderJobs: RenderJob[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceState {
  schemaVersion: 1;
  workspaceId: string;
  tasks: SongTask[];
  selectedTaskId: string | null;
  updatedAt: string;
}

/** 创建一份字段完整但全部待填写的歌曲资料草稿。 */
export const emptySongProfile = (): SongProfile => ({
  songTitle: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
  lyrics: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
  tempoBpm: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
  timeSignature: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
  keySignature: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
  mood: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
  notesSummary: {value: null, source: 'unknown', confidence: 'unknown', confirmed: false, editedByUser: false},
});
