// Shared LoRA types. Kept in a dedicated module so repo + trainer + trigger
// task can share shape without circular imports.

export type LoraTrainingInput = {
  video_id: string;
  video_url: string;
  duration_s: number;
  subject_description: string;
  trigger_word?: string;
  keyframe_count?: number;
  steps?: number;
  destination: `${string}/${string}`; // "owner/name" on Replicate
};

export type LoraTrainingResult = {
  status: "ready" | "failed";
  replicate_training_id: string;
  replicate_model_version: string | null; // "owner/name:hash" Flux LoRA ref
  training_seconds: number;
  error?: string;
};

// Trigger.dev payload for the long-running training task.
export type TrainLoraPayload = {
  job_id: string;
  video_id: string;
  video_url: string;
  duration_s: number;
  subject_description: string;
  destination: `${string}/${string}`;
  trigger_word?: string;
  keyframe_count?: number;
  steps?: number;
};
