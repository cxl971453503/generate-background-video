import type {
  AudioImportResult,
  GeneratedImageAssetResult,
  ImageAssetGenerationReview,
  VisualSpecCompilationReview,
  VisualSpecCompilationResult,
  ImageProviderConfigInput,
  ImageProviderSettings,
  RecognitionReview,
  RenderRecoveryIssue,
  ResourceImportResult,
  ScoreImportResult,
  SongProfile,
  StyleRecommendationReview,
  VisionConnectionTestResult,
  VisionProviderSettings,
  WorkspaceState,
} from "../shared/domain";
import type { AudioMap } from "../shared/visual-spec";
import type { ScoreRhythm } from "../shared/score-rhythm";
import type {
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";
import type {
  PlanningPromptSnapshot,
  SongVisualContentDrafts,
  VisualPlanCandidates,
} from "../shared/content-planning";

declare global {
  interface Window {
    songApp: {
      loadWorkspace: () => Promise<WorkspaceState>;
      createSongTask: (title: string) => Promise<WorkspaceState>;
      renameSongTask: (
        taskId: string,
        title: string,
      ) => Promise<WorkspaceState>;
      selectSongTask: (taskId: string | null) => Promise<WorkspaceState>;
      deleteSongTask: (
        taskId: string,
        deleteMedia: boolean,
      ) => Promise<WorkspaceState>;
      importAudioFile: (taskId: string) => Promise<AudioImportResult>;
      importDroppedAudioFile: (
        taskId: string,
        file: File,
      ) => Promise<AudioImportResult>;
      getAudioUrl: (taskId: string, audioAssetId: string) => Promise<string>;
      removeAudioFile: (taskId: string) => Promise<WorkspaceState>;
      saveAudioMap: (
        taskId: string,
        audiomap: AudioMap,
      ) => Promise<WorkspaceState>;
      importResources: () => Promise<ResourceImportResult>;
      removeResource: (resourceId: string) => Promise<WorkspaceState>;
      getResourceUrl: (resourceId: string) => Promise<string>;
      importScoreImages: (taskId: string) => Promise<ScoreImportResult>;
      importDroppedScoreImages: (
        taskId: string,
        files: File[],
      ) => Promise<ScoreImportResult>;
      replaceScoreImage: (
        taskId: string,
        assetId: string,
      ) => Promise<ScoreImportResult>;
      removeScoreImage: (
        taskId: string,
        assetId: string,
      ) => Promise<WorkspaceState>;
      readScoreImage: (taskId: string, assetId: string) => Promise<string>;
      getVisionProviderSettings: () => Promise<VisionProviderSettings>;
      updateVisionProviderSettings: (input: {
        endpoint: string;
        model: string;
        apiKey?: string;
      }) => Promise<VisionProviderSettings>;
      testVisionProviderConnection: (input: {
        endpoint: string;
        model: string;
        apiKey?: string;
      }) => Promise<VisionConnectionTestResult>;
      getImageProviderSettings: () => Promise<ImageProviderSettings>;
      prepareImageAssetGeneration: (input: {
        elementId: string;
        taskId?: string;
        contentPlan: VisualContentPlan;
        renderPlan: RenderPlan;
      }) => Promise<ImageAssetGenerationReview>;
      generateConfirmedImageAsset: (
        token: string,
      ) => Promise<GeneratedImageAssetResult>;
      updateImageProviderSettings: (
        input: ImageProviderConfigInput[],
      ) => Promise<ImageProviderSettings>;
      prepareScoreRecognition: (taskId: string) => Promise<RecognitionReview>;
      prepareStyleRecommendation: (
        taskId: string,
        audiomap?: AudioMap,
      ) => Promise<StyleRecommendationReview>;
      recognizeSongTask: (
        taskId: string,
        token: string,
      ) => Promise<WorkspaceState>;
      saveSongProfile: (
        taskId: string,
        profile: SongProfile,
        confirmed: boolean,
      ) => Promise<WorkspaceState>;
      saveScoreRhythm: (taskId: string, rhythm: ScoreRhythm) => Promise<WorkspaceState>;
      recommendSongStyles: (
        taskId: string,
        token: string,
      ) => Promise<WorkspaceState>;
      planSongVisualContent: (
        taskId: string,
        token: string,
      ) => Promise<WorkspaceState>;
      updateSongVisualContentDrafts: (
        taskId: string,
        drafts: SongVisualContentDrafts,
      ) => Promise<WorkspaceState>;
      updateSongRenderPlan: (
        taskId: string,
        renderPlan: RenderPlan,
      ) => Promise<WorkspaceState>;
      prepareVisualSpecCompilation: (input: {
        taskId?: string;
        sourcePrompt?: string;
        contentPlan: VisualContentPlan;
        renderPlan: RenderPlan;
        durationSeconds: number;
      }) => Promise<VisualSpecCompilationReview>;
      compileConfirmedVisualSpec: (
        token: string,
      ) => Promise<VisualSpecCompilationResult>;
      createPromptVisualContentDrafts: (
        prompt: string,
        useConfiguredModel: boolean,
      ) => Promise<{
        candidates: VisualPlanCandidates;
        promptSnapshot: PlanningPromptSnapshot;
      }>;
      selectSongStyles: (
        taskId: string,
        styleOptionIds: string[],
      ) => Promise<WorkspaceState>;
      updateSongStyleIntensity: (
        taskId: string,
        styleOptionId: string,
        intensity: number,
      ) => Promise<WorkspaceState>;
      startRender: (
        taskId: string,
        styleOptionIds: string[],
        durationSeconds: number,
        allowRemoteImageGeneration: boolean,
      ) => Promise<WorkspaceState>;
      startVisualPlanRender: (
        taskId: string,
        durationSeconds: number,
      ) => Promise<WorkspaceState>;
      startApprovedPromptPlanRender: (input: {
        prompt: string;
        durationSeconds: number;
        contentPlan: VisualContentPlan;
        renderPlan: RenderPlan;
      }) => Promise<WorkspaceState>;
      cancelRender: (taskId: string, jobId: string) => Promise<WorkspaceState>;
      showRenderOutput: (taskId: string, jobId: string) => Promise<void>;
      copyRenderOutputPath: (taskId: string, jobId: string) => Promise<void>;
      startPromptVideo: (
        prompt: string,
        durationSeconds: number,
        useConfiguredModel: boolean,
      ) => Promise<WorkspaceState>;
      cancelPromptVideo: (jobId: string) => Promise<WorkspaceState>;
      showPromptVideoOutput: (jobId: string) => Promise<void>;
      getRenderRecoveryIssues: () => Promise<RenderRecoveryIssue[]>;
      retryRenderRecovery: (jobId: string | null) => Promise<void>;
      onRenderRecoveryChanged: (
        callback: (issues: RenderRecoveryIssue[]) => void,
      ) => () => void;
      openRemotionDocs: (docsPath: string) => Promise<void>;
      onWorkspaceChanged: (
        callback: (state: WorkspaceState) => void,
      ) => () => void;
    };
  }
}
export {};
