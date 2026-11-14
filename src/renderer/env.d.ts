import type {
  RecognitionReview,
  ScoreImportResult,
  SongProfile,
  VisionProviderSettings,
  WorkspaceState,
} from "../shared/domain";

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
      importScoreImages: (taskId: string) => Promise<ScoreImportResult>;
      readScoreImage: (taskId: string, assetId: string) => Promise<string>;
      getVisionProviderSettings: () => Promise<VisionProviderSettings>;
      updateVisionProviderSettings: (input: {
        endpoint: string;
        model: string;
        apiKey?: string;
      }) => Promise<VisionProviderSettings>;
      prepareScoreRecognition: (taskId: string) => Promise<RecognitionReview>;
      recognizeSongTask: (
        taskId: string,
        token: string,
      ) => Promise<WorkspaceState>;
      saveSongProfile: (
        taskId: string,
        profile: SongProfile,
        confirmed: boolean,
      ) => Promise<WorkspaceState>;
      recommendSongStyles: (taskId: string) => Promise<WorkspaceState>;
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
      ) => Promise<WorkspaceState>;
      cancelRender: (taskId: string, jobId: string) => Promise<WorkspaceState>;
      showRenderOutput: (taskId: string, jobId: string) => Promise<void>;
      onWorkspaceChanged: (
        callback: (state: WorkspaceState) => void,
      ) => () => void;
    };
  }
}
export {};
