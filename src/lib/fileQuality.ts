import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import {
  CALL_QUALITY_BASE_MODEL,
  CALL_QUALITY_DONOR_MODEL,
  localizeQualityCallResult,
  type QualityCallResult,
} from "./callQuality";
import {
  FILE_TRANSCRIPTION_PROGRESS_EVENT,
  type FileTranscriptionProgress,
  type FileTranscriptionResult,
  type FileTranscriptionStatus,
  fileNameFromPath,
} from "./fileTranscription";
import { tn } from "./i18n";
import type { AppSettings } from "./store";

interface FileQualityProgressPayload {
  request_id: string;
  status: FileTranscriptionStatus;
  current_chunk: number;
  total_chunks: number;
  message: string;
  completed_chunks?: number;
  completed_audio_seconds?: number;
  total_audio_seconds?: number;
}

export interface FileQualityResult {
  transcription: FileTranscriptionResult;
  quality: QualityCallResult;
}

/**
 * Runs the same local GigaAM + Parakeet cascade and diarization as quality call
 * transcription, but over one file. Progress deliberately reuses the regular
 * file-transcription event so the existing file job/cancel UI keeps working.
 */
export async function transcribeFileQuality({
  filePath,
  settings,
  requestId: requestedId,
  identifyFirstSpeakerAsUser = true,
  onStatus,
  onProgress,
}: {
  filePath: string;
  settings: AppSettings;
  requestId?: string;
  identifyFirstSpeakerAsUser?: boolean;
  onStatus?: (status: FileTranscriptionStatus) => void;
  onProgress?: (progress: FileTranscriptionProgress) => void;
}): Promise<FileQualityResult> {
  const requestId = requestedId?.trim() || crypto.randomUUID();
  const unlisten = await listen<FileQualityProgressPayload>(
    FILE_TRANSCRIPTION_PROGRESS_EVENT,
    ({ payload }) => {
      if (payload.request_id !== requestId) return;
      const progress: FileTranscriptionProgress = {
        status: payload.status,
        currentChunk: payload.current_chunk || 0,
        totalChunks: payload.total_chunks || 0,
        message: payload.message || "",
        completedChunks: payload.completed_chunks,
        completedAudioSeconds: payload.completed_audio_seconds,
        totalAudioSeconds: payload.total_audio_seconds,
      };
      onStatus?.(progress.status);
      onProgress?.(progress);
    },
  );

  try {
    onStatus?.("preparing");
    onProgress?.({
      status: "preparing",
      currentChunk: 0,
      totalChunks: 0,
      message: tn("callQuality.progress.preparing"),
    });
    const quality = await invoke<QualityCallResult>("transcribe_file_quality", {
      req: {
        requestId,
        filePath,
        language: settings.language,
        localModelsDir: settings.localModelsDir || null,
        baseModel: CALL_QUALITY_BASE_MODEL,
        donorModel: CALL_QUALITY_DONOR_MODEL,
        useVoiceProfile: true,
        identifyFirstSpeakerAsUser,
      },
    });
    const localized = localizeQualityCallResult(quality);
    const text = localized.text.trim();
    if (!text) {
      throw new Error(tn("fileTranscription.errNoSpeech"));
    }
    onStatus?.("done");
    onProgress?.({
      status: "done",
      currentChunk: 0,
      totalChunks: 0,
      message: tn("callQuality.progress.done"),
    });
    return {
      quality: localized,
      transcription: {
        text,
        converted: true,
        uploadedFileName: fileNameFromPath(filePath),
        uploadedSizeBytes: 0,
        mode: "speakers",
        speakers: localized.speakers,
        segments: localized.segments,
      },
    };
  } finally {
    unlisten();
  }
}
