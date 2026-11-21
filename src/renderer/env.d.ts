import type {
  AudioImportResult,
  ImageProviderConfigInput,
  ImageProviderSettings,
  RecognitionReview,
  ResourceImportResult,
  ScoreImportResult,
  SongProfile,
  StyleRecommendationReview,
  VisionConnectionTestResult,
  VisionProviderSettings,
  WorkspaceState,
} from "../shared/domain";
import type {AudioMap} from "../shared/visual-spec";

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
      importDroppedAudioFile: (taskId: string, file: File) => Promise<AudioImportResult>;
      readAudioData: (taskId: string) => Promise<{mimeType: string; base64: string}>;
      removeAudioFile: (taskId: string) => Promise<WorkspaceState>;
      saveAudioMap: (taskId: string, audiomap: AudioMap) => Promise<WorkspaceState>;
      importResources: () => Promise<ResourceImportResult>;
      removeResource: (resourceId: string) => Promise<WorkspaceState>;
      getResourceUrl: (resourceId: string) => Promise<string>;
      importScoreImages: (taskId: string) => Promise<ScoreImportResult>;
      importDroppedScoreImages: (taskId: string, files: File[]) => Promise<ScoreImportResult>;
      replaceScoreImage: (taskId: string, assetId: string) => Promise<ScoreImportResult>;
      removeScoreImage: (taskId: string, assetId: string) => Promise<WorkspaceState>;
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
      updateImageProviderSettings: (
        input: ImageProviderConfigInput[],
      ) => Promise<ImageProviderSettings>;
      prepareScoreRecognition: (taskId: string) => Promise<RecognitionReview>;
      prepareStyleRecommendation: (taskId: string, audiomap?: AudioMap) => Promise<StyleRecommendationReview>;
      recognizeSongTask: (
        taskId: string,
        token: string,
      ) => Promise<WorkspaceState>;
      saveSongProfile: (
        taskId: string,
        profile: SongProfile,
        confirmed: boolean,
      ) => Promise<WorkspaceState>;
      recommendSongStyles: (taskId: string, token: string) => Promise<WorkspaceState>;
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
      cancelRender: (taskId: string, jobId: string) => Promise<WorkspaceState>;
      showRenderOutput: (taskId: string, jobId: string) => Promise<void>;
      copyRenderOutputPath: (taskId: string, jobId: string) => Promise<void>;
      startPromptVideo: (prompt: string, durationSeconds: number, useConfiguredModel: boolean) => Promise<WorkspaceState>;
      cancelPromptVideo: (jobId: string) => Promise<WorkspaceState>;
      openRemotionDocs: (docsPath: string) => Promise<void>;
      onWorkspaceChanged: (
        callback: (state: WorkspaceState) => void,
      ) => () => void;
    };
  }
}
export {};
