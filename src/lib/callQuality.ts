import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  FileTranscriptionProgress,
  FileTranscriptionStatus,
  Speaker,
  SpeakerTranscriptSegment,
} from "./fileTranscription";
import { tn } from "./i18n";
import type { HistoryEntry } from "./store";

export const CALL_QUALITY_PROGRESS_EVENT = "call-quality-progress";
export const CALL_QUALITY_BASE_MODEL = "ai-sage/GigaAM-v3";
export const CALL_QUALITY_DONOR_MODEL = "nvidia/parakeet-tdt-0.6b-v3";

export type QualityCallTrackKind = "mic" | "system" | "file";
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

function formatQualityTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function localizeQualityCallResult(result: QualityCallResult): QualityCallResult {
  const labels = new Map<string, string>();
  for (const speaker of result.speakers) {
    labels.set(speaker.id, localizedQualitySpeakerLabel(speaker.id, speaker.label));
  }
  const segments = result.segments.map((segment) => {
    const label =
      labels.get(segment.speakerId) ||
      localizedQualitySpeakerLabel(segment.speakerId, segment.speakerLabel);
    labels.set(segment.speakerId, label);
    return { ...segment, speakerLabel: label };
  });
  const speakers = result.speakers.map((speaker) => ({
    ...speaker,
    label: labels.get(speaker.id) || speaker.label,
  }));
  return {
    ...result,
    speakers,
    segments,
    text: segments
      .map(
        (segment) =>
          `[${formatQualityTimestamp(segment.start)}] ${segment.speakerLabel}: ${segment.text.trim()}`,
      )
      .join("\n"),
  };
}

function localizedQualitySpeakerLabel(speakerId: string, fallback: string): string {
  if (speakerId === "call_user") {
    return tn("callCapture.speakerYou");
  }
  if (speakerId.startsWith("call_guest_")) {
    const index = Number.parseInt(speakerId.slice("call_guest_".length), 10);
    if (Number.isFinite(index) && index > 0) {
      return tn("callCapture.speakerGuestN", { index });
    }
  }
  return fallback;
}

export function qualityCallHistoryFields(
  result: QualityCallResult,
): Pick<HistoryEntry, "mode" | "speakers" | "segments" | "callQuality"> {
  const replacements = result.tracks.reduce((total, track) => total + track.replacements, 0);
  return {
    mode: "speakers",
    speakers: result.speakers,
    segments: result.segments,
    callQuality: {
      baseModel: result.models.base,
      donorModel: result.models.donor,
      replacements,
      voiceprint: {
        enabled: result.voiceprint.enabled,
        matched: result.voiceprint.matched,
        score: result.voiceprint.score ?? undefined,
      },
      tracks: result.tracks.map((track) => ({
        kind: track.kind,
        durationSeconds: track.durationSeconds,
        speechSeconds: track.speechSeconds,
        units: track.units,
        replacements: track.replacements,
      })),
      warnings: result.warnings.length > 0 ? result.warnings : undefined,
    },
  };
}
