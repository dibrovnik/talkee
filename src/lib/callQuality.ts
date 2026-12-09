import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type {
  FileTranscriptionProgress,
  FileTranscriptionStatus,
  Speaker,
  SpeakerTranscriptSegment,
} from "./fileTranscription";

export const CALL_QUALITY_PROGRESS_EVENT = "call-quality-progress";
export const CALL_QUALITY_BASE_MODEL = "ai-sage/GigaAM-v3";
export const CALL_QUALITY_DONOR_MODEL = "nvidia/parakeet-tdt-0.6b-v3";

export type QualityCallTrackKind = "mic" | "system";
export type CallMicSpeakerMode = "auto" | "onlyMe" | "several";

export interface QualityCallTrackRequest {
  kind: QualityCallTrackKind;
  path: string;
}

export interface QualityCallRequest {
  requestId: string;
  language: string;
  tracks: QualityCallTrackRequest[];
  localModelsDir?: string | null;
  baseModel?: string;
  donorModel?: string;
  useVoiceProfile: boolean;
  micSpeakerMode: CallMicSpeakerMode;
}

export interface QualityCallTrackResult {
  kind: QualityCallTrackKind;
  durationSeconds: number;
  speechSeconds: number;
  units: number;
  replacements: number;
  detectedSpeech: boolean;
}

export interface QualityCallVoiceprintResult {
  enabled: boolean;
  matched: boolean;
  score?: number | null;
  sampleCount: number;
}

export interface QualityCallResult {
  text: string;
  speakers: Speaker[];
  segments: SpeakerTranscriptSegment[];
  tracks: QualityCallTrackResult[];
  voiceprint: QualityCallVoiceprintResult;
  models: {
    base: string;
    donor: string;
  };
  warnings: string[];
}

interface CallQualityProgressPayload {
  request_id: string;
  status: string;
  current_chunk: number;
  total_chunks: number;
  message: string;
  completed_chunks?: number;
  completed_audio_seconds?: number;
  total_audio_seconds?: number;
}

export async function transcribeCallQuality(
  request: QualityCallRequest,
): Promise<QualityCallResult> {
  return invoke<QualityCallResult>("transcribe_call_quality", { req: request });
}

/**
 * Subscribes to native quality-call progress and maps it onto the shared file
 * transcription progress shape, so the widget pill and history row can reuse
 * their existing status labels and progress bar.
 */
export async function listenCallQualityProgress(
  requestId: string,
  onProgress: (progress: FileTranscriptionProgress) => void,
): Promise<UnlistenFn> {
  return listen<CallQualityProgressPayload>(CALL_QUALITY_PROGRESS_EVENT, ({ payload }) => {
    if (payload.request_id !== requestId) return;
    onProgress({
      status: payload.status as FileTranscriptionStatus,
      currentChunk: payload.current_chunk || 0,
      totalChunks: payload.total_chunks || 0,
      message: payload.message || "",
      completedChunks: payload.completed_chunks,
      completedAudioSeconds: payload.completed_audio_seconds,
      totalAudioSeconds: payload.total_audio_seconds,
    });
  });
}
