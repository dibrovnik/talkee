import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { isStreamingLocalSttModel } from "../windows/widget/services/dictationStreamOverlay";
import { resolveBatchTranscriptionModel } from "../windows/widget/services/transcriptionModel";
import { saveAutomaticCallBrief } from "./callBrief";
import {
  CALL_QUALITY_BASE_MODEL,
  CALL_QUALITY_DONOR_MODEL,
  listenCallQualityProgress,
  type QualityCallResult,
  transcribeCallQuality,
} from "./callQuality";
import {
  type FileTranscriptionProgress,
  type FileTranscriptionResult,
  type FileTranscriptionStatus,
  getFileTranscriptionPercent,
  toFileTranscriptionErrorMessage,
  transcribeFileOnly,
  transcribeFilePathOnly,
} from "./fileTranscription";
import { HISTORY_UPDATED_EVENT } from "./hotkeyEvents";
import { tn } from "./i18n";
import { logError, logInfo } from "./logger";
import {
  beginProcessing,
  clearNativeFileRequest,
  finishProcessing,
  registerNativeFileRequest,
} from "./processingControl";
import { withStatsCompletionMetadata } from "./stats";
import {
  type AppSettings,
  addHistoryEntry,
  getHistory,
  type HistoryEntry,
  isLocalSttEndpoint,
  type SpeakerTranscriptSegment,
  updateHistoryEntry,
} from "./store";

const callInterruptedMessage = (): string => tn("callCapture.interrupted");

/**
 * Live call preview needs a streaming model. When the user selected the
 * streaming Nemotron and a stronger batch Russian model is installed, use the
 * batch model for the authoritative call transcript while Nemotron keeps the
 * realtime preview. The same model already powers ordinary dictation, so this
 * never downloads anything or changes the saved choice.
 */
const CALL_FINAL_BATCH_MODELS = [
  { catalogId: "gigaam-v3-e2e-rnnt", model: "ai-sage/GigaAM-v3" },
  { catalogId: "whisper-large-v3-turbo", model: "whisper-large-v3-turbo" },
] as const;

export function resolveCallFinalSettings(settings: AppSettings): AppSettings {
  if (!isLocalSttEndpoint(settings.whisperEndpoint || "")) {
    return settings;
  }
  if (!isStreamingLocalSttModel(settings.whisperModel)) {
    return settings;
  }
  if ((settings.language || "").trim().toLowerCase() !== "ru") {
    return settings;
  }

  const installed = settings.localModels || {};
  const candidate = CALL_FINAL_BATCH_MODELS.find(
    (model) => installed[model.catalogId]?.status === "downloaded",
  );
  if (!candidate) {
    return settings;
  }

  void logInfo(
    "CALL_CAPTURE",
    `Using ${candidate.model} for the final call transcript; live preview keeps ${settings.whisperModel}`,
  );
  return { ...settings, whisperModel: candidate.model };
}

export type CaptureTargetKind = "systemOutput" | "process" | "window";
export type CallCaptureStatus = "starting" | "recording" | "stopped" | "failed";
export type CallCaptureTrackKind = "mic" | "system";

export interface CaptureTarget {
  id: string;
  label: string;
  kind: CaptureTargetKind;
  platform: string;
}

export interface StartCallCaptureRequest {
  targetId?: string | null;
  includeMic?: boolean;
  includeSystem?: boolean;
  micDeviceId?: string | null;
  micDeviceLabel?: string | null;
  sampleRate?: number | null;
  storageDir?: string | null;
  nativeMicCapture?: boolean;
  liveTranscription?: CallLiveTranscriptionRequest | null;
}

export interface CallLiveTranscriptionOptions {
  requestId: string;
  model: string;
  language: string;
  endpoint: string;
  streamingEnabled: boolean;
  provider?: string;
  apiKey?: string;
}

export interface CallLiveTranscriptionRequest {
  mic?: CallLiveTranscriptionOptions | null;
  system?: CallLiveTranscriptionOptions | null;
}

export interface CallLiveTranscriptionState {
  micRequestId?: string | null;
  systemRequestId?: string | null;
  micText?: string | null;
  systemText?: string | null;
  errors: string[];
}

export interface CallCaptureTrack {
  kind: CallCaptureTrackKind;
  label: string;
  path: string;
  channels: number;
  sampleRate: number;
}

export interface CallCaptureSession {
  id: string;
  platform: string;
  status: CallCaptureStatus;
  startedAt: string;
  endedAt?: string | null;
  directory: string;
  tracks: CallCaptureTrack[];
  nativeMicActive: boolean;
  liveTranscription?: CallLiveTranscriptionState | null;
}

export async function listCallCaptureTargets(): Promise<CaptureTarget[]> {
  return invoke<CaptureTarget[]>("list_call_capture_targets");
}

export async function startCallCapture(req: StartCallCaptureRequest): Promise<CallCaptureSession> {
  return invoke<CallCaptureSession>("start_call_capture", { req });
}

export async function stopCallCapture(sessionId: string): Promise<CallCaptureSession> {
  return invoke<CallCaptureSession>("stop_call_capture", { sessionId });
}

export async function pauseCallCaptureMic(sessionId: string): Promise<boolean> {
  return invoke<boolean>("pause_call_capture_mic", { sessionId });
}

export async function resumeCallCaptureMic(sessionId: string): Promise<boolean> {
  return invoke<boolean>("resume_call_capture_mic", { sessionId });
}

export async function checkpointCallTranscription({
  sessionId,
  channel,
  status,
  text,
  startedAtMs,
  message,
}: {
  sessionId: string;
  channel: "mic" | "system";
  status: "draft" | "final" | "error";
  text: string;
  startedAtMs: number;
  message?: string;
}): Promise<void> {
  return invoke<void>("checkpoint_call_transcription", {
    sessionId,
    channel,
    status,
    text,
    startedAtMs,
    message: message || null,
  });
}

export async function recoverCallCaptureSessions(): Promise<CallCaptureSession[]> {
  return invoke<CallCaptureSession[]>("recover_call_capture_sessions");
}

export function formatCallLiveTranscript(
  micText?: string | null,
  systemText?: string | null,
): string {
  const guestLabel = tn("callCapture.speakerGuestN", { index: 1 });
  return [
    micText?.trim() ? `${tn("callCapture.speakerYou")}:\n${micText.trim()}` : "",
    systemText?.trim() ? `${guestLabel}:\n${systemText.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface CallLiveSpeakerTranscriptOptions {
  micText?: string | null;
  systemText?: string | null;
  micStartedAt?: number | null;
  systemStartedAt?: number | null;
  duration?: number;
}

export function buildCallLiveSpeakerTranscript({
  micText,
  systemText,
  micStartedAt = 0,
  systemStartedAt = 0,
  duration = 0,
}: CallLiveSpeakerTranscriptOptions): Pick<HistoryEntry, "mode" | "speakers" | "segments"> {
  const you = {
    id: "call_live_you",
    label: tn("callCapture.speakerYou"),
  };
  const guest = {
    id: "call_live_guest_1",
    label: tn("callCapture.speakerGuestN", { index: 1 }),
  };
  const safeDuration = Math.max(0, duration);
  const segments: SpeakerTranscriptSegment[] = [];
  const micTranscript = micText?.trim();
  const systemTranscript = systemText?.trim();

  if (micTranscript) {
    const start = Math.max(0, micStartedAt || 0);
    segments.push({
      start,
      end: Math.max(start, safeDuration),
      speakerId: you.id,
      speakerLabel: you.label,
      text: micTranscript,
    });
  }
  if (systemTranscript) {
    const start = Math.max(0, systemStartedAt || 0);
    segments.push({
      start,
      end: Math.max(start, safeDuration),
      speakerId: guest.id,
      speakerLabel: guest.label,
      text: systemTranscript,
    });
  }

  return {
    mode: "speakers",
    speakers: [you, guest],
    segments,
  };
}

export async function restoreInterruptedCallCaptureHistory(): Promise<HistoryEntry[]> {
  const sessions = await recoverCallCaptureSessions();
  if (sessions.length === 0) {
    return [];
  }
  const history = await getHistory();
  const restored: HistoryEntry[] = [];

  for (const session of sessions) {
    const existing = history.find((entry) => entry.callSessionId === session.id);
    const sessionDuration = Math.round(
      (Date.parse(session.endedAt || new Date().toISOString()) - Date.parse(session.startedAt)) /
        1000,
    );
    const liveText = formatCallLiveTranscript(
      session.liveTranscription?.micText,
      session.liveTranscription?.systemText,
    );
    const entry: HistoryEntry = {
      id: existing?.id || crypto.randomUUID(),
      timestamp: existing?.timestamp || session.startedAt,
      duration: Math.max(
        existing?.duration || 0,
        Number.isFinite(sessionDuration) ? sessionDuration : 0,
      ),
      raw: liveText || existing?.raw || "",
      cleaned: liveText || existing?.cleaned || "",
      source: "call",
      fileName: tn("callCapture.fileName"),
      status: "interrupted",
      callCapturePhase: "recovered",
      errorMessage: tn("callCapture.recovered"),
      callSessionId: session.id,
      ...buildCallLiveSpeakerTranscript({
        micText: session.liveTranscription?.micText,
        systemText: session.liveTranscription?.systemText,
        duration: Math.max(
          existing?.duration || 0,
          Number.isFinite(sessionDuration) ? sessionDuration : 0,
        ),
      }),
      callTracks: session.tracks.map((track) => ({
        kind: track.kind,
        label: track.label,
        path: track.path,
      })),
    };

    if (existing) {
      await updateHistoryEntry(entry);
    } else {
      await addHistoryEntry(entry);
    }
    await emit(HISTORY_UPDATED_EVENT, entry);
    restored.push(entry);
  }

  return restored;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

export async function saveCallCaptureMicTrack(
  sessionId: string,
  blob: Blob,
): Promise<CallCaptureTrack> {
  const audioBase64 = arrayBufferToBase64(await blob.arrayBuffer());
  return invoke<CallCaptureTrack>("save_call_capture_mic_track", {
    sessionId,
    audioBase64,
    mimeType: blob.type || null,
  });
}

export async function getCallCaptureStatus(sessionId: string): Promise<CallCaptureSession> {
  return invoke<CallCaptureSession>("get_call_capture_status", { sessionId });
}

export async function getCallCaptureDurationMs(sessionId: string): Promise<number> {
  return invoke<number>("get_call_capture_duration_ms", { sessionId });
}

export async function saveFailedCallCaptureEntry({
  session,
  errorMessage,
  startedAt,
}: {
  session: CallCaptureSession;
  errorMessage: string;
  startedAt?: number;
}): Promise<HistoryEntry> {
  const entry: HistoryEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    duration: startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0,
    raw: "",
    cleaned: "",
    source: "call",
    fileName: tn("callCapture.fileName"),
    status: "failed",
    errorMessage,
    processingTime: startedAt ? Date.now() - startedAt : undefined,
    callSessionId: session.id,
    callTracks: session.tracks.map((track) => ({
      kind: track.kind,
      label: track.label,
      path: track.path,
    })),
  };

  await addHistoryEntry(entry);
  await emit(HISTORY_UPDATED_EVENT, entry);
  return entry;
}

function callTrackTitle(track: CallCaptureTrack): string {
  return track.kind === "mic"
    ? tn("callCapture.speakerYou")
    : tn("callCapture.speakerGuestN", { index: 1 });
}

function formatTrackTranscript(track: CallCaptureTrack, text: string): string {
  return `${callTrackTitle(track)}:\n${text.trim()}`;
}

function micPlainText(part: string): string {
  const label = tn("callCapture.speakerYou").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return part.replace(new RegExp(`^${label}:\\s*`, "i"), "").trim();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function formatSpeakerTranscript(
  segments: NonNullable<FileTranscriptionResult["segments"]>,
): string {
  return segments
    .map(
      (segment) =>
        `[${formatTimestamp(segment.start)}] ${segment.speakerLabel}: ${segment.text.trim()}`,
    )
    .join("\n");
}

function orderedSpeakerIds(result: FileTranscriptionResult): string[] {
  const orderedIds: string[] = [];
  const seen = new Set<string>();

  result.speakers?.forEach((speaker) => {
    if (seen.has(speaker.id)) return;
    seen.add(speaker.id);
    orderedIds.push(speaker.id);
  });

  result.segments?.forEach((segment) => {
    if (seen.has(segment.speakerId)) return;
    seen.add(segment.speakerId);
    orderedIds.push(segment.speakerId);
  });

  return orderedIds;
}

function normalizeCallSpeakerResult(
  result: FileTranscriptionResult,
  source: "system" | "micFallback",
): FileTranscriptionResult {
  if (!result.segments?.length) {
    return result;
  }

  const firstMicSpeakerId = source === "micFallback" ? result.segments[0]?.speakerId : null;
  const labelsById = new Map<string, string>();
  let guestIndex = 1;

  orderedSpeakerIds(result).forEach((speakerId) => {
    if (speakerId === firstMicSpeakerId) {
      labelsById.set(speakerId, tn("callCapture.speakerYou"));
      return;
    }

    labelsById.set(speakerId, tn("callCapture.speakerGuestN", { index: guestIndex }));
    guestIndex += 1;
  });

  const speakers = orderedSpeakerIds(result).map((speakerId) => ({
    id: speakerId,
    label: labelsById.get(speakerId) || tn("callCapture.speakerGuestN", { index: 1 }),
  }));
  const segments = result.segments.map((segment) => ({
    ...segment,
    speakerLabel:
      labelsById.get(segment.speakerId) ||
      segment.speakerLabel ||
      tn("callCapture.speakerGuestN", { index: 1 }),
  }));

  return {
    ...result,
    text: formatSpeakerTranscript(segments),
    speakers,
    segments,
  };
}

function addSpeakerResultToHistoryDraft(
  result: FileTranscriptionResult,
  speakersById: Map<string, NonNullable<HistoryEntry["speakers"]>[number]>,
  speakerSegments: NonNullable<HistoryEntry["segments"]>,
  source: "system" | "micFallback",
): string | null {
  if (!result.segments?.length) {
    return null;
  }

  const normalized = normalizeCallSpeakerResult(result, source);

  normalized.speakers?.forEach((speaker) => {
    speakersById.set(speaker.id, speaker);
  });
  speakerSegments.push(...(normalized.segments || []));
  return normalized.text;
}

interface TranscribeCallCaptureSessionParams {
  session: CallCaptureSession;
  settings: AppSettings;
  startedAt?: number;
  micFile?: File | null;
  entryId?: string;
  baseEntry?: HistoryEntry;
  onStatus?: (status: FileTranscriptionStatus) => void;
  onProgress?: (progress: FileTranscriptionProgress) => void;
  /** Fires with the new entry id once the "processing" row exists. */
  onStarted?: (entryId: string) => void;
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
          `[${formatTimestamp(segment.start)}] ${segment.speakerLabel}: ${segment.text.trim()}`,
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

async function buildQualityCallCaptureHistoryEntry(
  {
    session,
    settings,
    startedAt,
    micFile,
    onStatus,
    onProgress,
  }: TranscribeCallCaptureSessionParams,
  overrides?: {
    id?: string;
    timestamp?: string;
    duration?: number;
  },
): Promise<HistoryEntry> {
  if (!isLocalSttEndpoint(settings.whisperEndpoint || "")) {
    throw new Error(tn("callQuality.error.localOnly"));
  }
  const tracks = session.tracks.filter((track) => track.path?.trim());
  if (tracks.length === 0) {
    throw new Error(tn("callCapture.errNoSavedTracks"));
  }
  if (micFile) {
    void logInfo(
      "CALL_CAPTURE",
      "Quality call has an unsaved WebView mic file; processing the saved tracks only",
    );
  }

  const id = overrides?.id ?? crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const timestamp = overrides?.timestamp ?? new Date().toISOString();
  const duration = overrides?.duration ?? 0;
  const processingTime = startedAt ? Date.now() - startedAt : undefined;

  registerNativeFileRequest(id, requestId);
  const unlisten = await listenCallQualityProgress(requestId, (progress) => {
    onStatus?.(progress.status);
    onProgress?.(progress);
  });

  try {
    onStatus?.("preparing");
    onProgress?.({
      status: "preparing",
      currentChunk: 0,
      totalChunks: 0,
      message: tn("callQuality.progress.preparing"),
    });
    void logInfo(
      "CALL_CAPTURE",
      `Quality call finalization started, tracks=${tracks.map((track) => track.kind).join("+")}`,
    );

    const result = await transcribeCallQuality({
      requestId,
      language: settings.language,
      tracks: tracks.map((track) => ({
        kind: track.kind,
        path: track.path,
      })),
      localModelsDir: settings.localModelsDir || null,
      baseModel: CALL_QUALITY_BASE_MODEL,
      donorModel: CALL_QUALITY_DONOR_MODEL,
      useVoiceProfile: true,
      micSpeakerMode: settings.callMicSpeakerMode,
    });

    const localized = localizeQualityCallResult(result);
    const text = localized.text.trim();
    if (!text) {
      throw new Error(tn("callCapture.errNoSpeech"));
    }

    onStatus?.("assembling");
    onProgress?.({
      status: "assembling",
      currentChunk: 0,
      totalChunks: 0,
      message: tn("callQuality.progress.assembling"),
    });

    const replacements = localized.tracks.reduce((total, track) => total + track.replacements, 0);
    const entry: HistoryEntry = withStatsCompletionMetadata(
      {
        id,
        timestamp,
        duration,
        raw: text,
        cleaned: text,
        source: "call",
        fileName: tn("callCapture.fileName"),
        status: "completed",
        processingTime,
        ...qualityCallHistoryFields(localized),
        callSessionId: session.id,
        callTracks: session.tracks.map((track) => ({
          kind: track.kind,
          label: track.label,
          path: track.path,
        })),
      },
      {
        sttModel: result.models.base,
        processingTime,
      },
    );

    onStatus?.("done");
    onProgress?.({
      status: "done",
      currentChunk: 0,
      totalChunks: 0,
      message: tn("callQuality.progress.done"),
    });
    void logInfo(
      "CALL_CAPTURE",
      `Quality call finalization completed, replacements=${replacements}, voiceprint=${result.voiceprint.matched}`,
    );
    return entry;
  } finally {
    unlisten();
    clearNativeFileRequest(id);
  }
}

async function buildCallCaptureHistoryEntry(
  {
    session,
    settings,
    startedAt,
    micFile,
    onStatus,
    onProgress,
  }: TranscribeCallCaptureSessionParams,
  overrides?: {
    id?: string;
    timestamp?: string;
    duration?: number;
  },
): Promise<HistoryEntry> {
  if (settings.callQualityMode) {
    return buildQualityCallCaptureHistoryEntry(
      { session, settings, startedAt, micFile, onStatus, onProgress },
      overrides,
    );
  }

  const orderedTracks = [...session.tracks].sort((left, right) => {
    if (left.kind === right.kind) return 0;
    return left.kind === "mic" ? -1 : 1;
  });
  // Prefer the installed Russian batch model for the authoritative transcript
  // while the streaming model remains responsible for the live preview.
  const transcriptionSettings = resolveCallFinalSettings(settings);

  const parts: string[] = [];
  const speakerSegments: NonNullable<HistoryEntry["segments"]> = [];
  const speakersById = new Map<string, NonNullable<HistoryEntry["speakers"]>[number]>();
  let mode: HistoryEntry["mode"] = "plain";
  let requiredSystemDiarizationFailed = false;
  let micPlainPart: string | null = null;
  let micPathTrack: CallCaptureTrack | null = null;
  let usedMicDiarizationFallback = false;

  const failedTracks: string[] = [];

  type TrackJob = { kind: "micFile"; file: File } | { kind: "track"; track: CallCaptureTrack };
  type TrackOutcome =
    | { kind: "plainMic"; text: string }
    | { kind: "plainSystem"; text: string }
    | { kind: "diarized"; result: FileTranscriptionResult }
    | {
        kind: "failure";
        label: string;
        message: string;
        diarizationRequired: boolean;
      };

  const jobs: TrackJob[] = [];
  if (micFile) {
    jobs.push({ kind: "micFile", file: micFile });
  }
  for (const track of orderedTracks) {
    if (track.kind === "mic" && micFile) {
      continue;
    }
    if (track.kind === "mic") {
      micPathTrack = track;
    }
    jobs.push({ kind: "track", track });
  }

  // The mic and system tracks are independent files. Transcribing them in
  // parallel roughly halves call finalization time; the runtime now keeps a
  // small model pool so concurrent streams do not collide. Progress is
  // forwarded only when the overall measured percentage moves forward.
  let highestProgressPercent = 0;
  const reportProgress = (progress: FileTranscriptionProgress): void => {
    const percent = getFileTranscriptionPercent(progress.status, progress);
    if (percent < highestProgressPercent) {
      return;
    }
    highestProgressPercent = percent;
    onProgress?.(progress);
  };

  const outcomes = await Promise.all(
    jobs.map(async (job): Promise<TrackOutcome> => {
      if (job.kind === "micFile") {
        try {
          const micResult = await transcribeFileOnly({
            file: job.file,
            settings: transcriptionSettings,
            onStatus,
          });
          return {
            kind: "plainMic",
            text: `${tn("callCapture.speakerYou")}:\n${micResult.text.trim()}`,
          };
        } catch (error) {
          const message = toFileTranscriptionErrorMessage(error, {
            settings: transcriptionSettings,
          });
          void logError("CALL_CAPTURE", `Mic track transcription failed: ${errorMessage(error)}`);
          return {
            kind: "failure",
            label: tn("callCapture.trackMic"),
            message,
            diarizationRequired: false,
          };
        }
      }

      const track = job.track;
      const shouldDiarizeSystemTrack =
        track.kind === "system" && settings.callSpeakerDiarization === true;
      const startedAtMs = Date.now();

      try {
        const result = await transcribeFilePathOnly({
          filePath: track.path,
          settings: transcriptionSettings,
          onStatus,
          onProgress: reportProgress,
          speakerDiarization: shouldDiarizeSystemTrack,
        });

        if (shouldDiarizeSystemTrack && result.segments?.length) {
          void logInfo(
            "CALL_CAPTURE",
            `Transcribed ${track.kind} track in ${Date.now() - startedAtMs}ms with diarization`,
          );
          return { kind: "diarized", result };
        }

        let plainText = result.text;
        if (shouldDiarizeSystemTrack) {
          // Diarization is an enhancement, not a prerequisite: a missing or
          // unsupported local component must still leave a complete transcript.
          void logInfo(
            "CALL_CAPTURE",
            "System track diarization returned no segments; retrying plain transcription.",
          );
          const plain = await transcribeFilePathOnly({
            filePath: track.path,
            settings: transcriptionSettings,
            onStatus,
            onProgress: reportProgress,
            speakerDiarization: false,
          });
          plainText = plain.text;
        }

        void logInfo(
          "CALL_CAPTURE",
          `Transcribed ${track.kind} track in ${Date.now() - startedAtMs}ms`,
        );
        return track.kind === "mic"
          ? { kind: "plainMic", text: formatTrackTranscript(track, plainText) }
          : { kind: "plainSystem", text: formatTrackTranscript(track, plainText) };
      } catch (error) {
        if (shouldDiarizeSystemTrack) {
          void logError(
            "CALL_CAPTURE",
            `System track diarization failed; retrying without speaker labels: ${errorMessage(error)}`,
          );
          try {
            const plain = await transcribeFilePathOnly({
              filePath: track.path,
              settings: transcriptionSettings,
              onStatus,
              onProgress: reportProgress,
              speakerDiarization: false,
            });
            return {
              kind: "plainSystem",
              text: formatTrackTranscript(track, plain.text),
            };
          } catch (fallbackError) {
            void logError(
              "CALL_CAPTURE",
              `System track plain fallback failed: ${errorMessage(fallbackError)}`,
            );
          }
        }

        const message = toFileTranscriptionErrorMessage(error, {
          settings: transcriptionSettings,
        });
        void logError(
          "CALL_CAPTURE",
          `${track.kind} track transcription failed: ${errorMessage(error)}`,
        );
        return {
          kind: "failure",
          label: callTrackTitle(track).toLowerCase(),
          message,
          diarizationRequired: shouldDiarizeSystemTrack,
        };
      }
    }),
  );

  for (const outcome of outcomes) {
    if (outcome.kind === "plainMic") {
      micPlainPart = outcome.text;
      continue;
    }
    if (outcome.kind === "plainSystem") {
      parts.push(outcome.text);
      continue;
    }
    if (outcome.kind === "diarized") {
      const speakerText = addSpeakerResultToHistoryDraft(
        outcome.result,
        speakersById,
        speakerSegments,
        "system",
      );
      if (speakerText) {
        mode = "speakers";
        parts.push(speakerText);
      }
      continue;
    }

    failedTracks.push(`${outcome.label}: ${outcome.message}`);
    requiredSystemDiarizationFailed =
      requiredSystemDiarizationFailed || outcome.diarizationRequired;
  }

  if (requiredSystemDiarizationFailed) {
    if (micPathTrack && settings.callSpeakerDiarization === true) {
      try {
        const micSpeakerResult = await transcribeFilePathOnly({
          filePath: micPathTrack.path,
          settings: transcriptionSettings,
          onStatus,
          onProgress,
          speakerDiarization: true,
        });

        const speakerText = addSpeakerResultToHistoryDraft(
          micSpeakerResult,
          speakersById,
          speakerSegments,
          "micFallback",
        );
        if (speakerText) {
          mode = "speakers";
          parts.push(speakerText);
          usedMicDiarizationFallback = true;
          requiredSystemDiarizationFailed = false;
          void logInfo(
            "CALL_CAPTURE",
            "System track had no diarizable speech; used mic track diarization fallback.",
          );
        }
      } catch (error) {
        const message = toFileTranscriptionErrorMessage(error, {
          settings: transcriptionSettings,
        });
        failedTracks.push(`${tn("callCapture.trackMic")}: ${message}`);
        void logError(
          "CALL_CAPTURE",
          `Mic track diarization fallback failed: ${errorMessage(error)}`,
        );
      }
    }

    if (requiredSystemDiarizationFailed) {
      throw new Error(failedTracks.join("; "));
    }
  }

  if (micPlainPart && !usedMicDiarizationFallback) {
    parts.unshift(micPlainPart);

    if (speakerSegments.length > 0) {
      const selfSpeakerId = "call_self";
      speakersById.set(selfSpeakerId, {
        id: selfSpeakerId,
        label: tn("callCapture.speakerYou"),
      });
      speakerSegments.unshift({
        start: 0,
        end: 0,
        speakerId: selfSpeakerId,
        speakerLabel: tn("callCapture.speakerYou"),
        text: micPlainText(micPlainPart),
      });
    }
  }

  const text = parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!text) {
    throw new Error(
      failedTracks.length > 0 ? failedTracks.join("; ") : tn("callCapture.errNoSpeech"),
    );
  }

  const entry: HistoryEntry = withStatsCompletionMetadata(
    {
      id: overrides?.id ?? crypto.randomUUID(),
      timestamp: overrides?.timestamp ?? new Date().toISOString(),
      duration: overrides?.duration ?? 0,
      raw: text,
      cleaned: text,
      source: "call",
      fileName: tn("callCapture.fileName"),
      status: "completed",
      processingTime: startedAt ? Date.now() - startedAt : undefined,
      mode,
      speakers:
        speakersById.size > 0
          ? Array.from(speakersById.values()).sort((left, right) => {
              const youLabel = tn("callCapture.speakerYou");
              if (left.label === youLabel) return -1;
              if (right.label === youLabel) return 1;
              return 0;
            })
          : undefined,
      segments: speakerSegments.length > 0 ? speakerSegments : undefined,
      callSessionId: session.id,
      callTracks: session.tracks.map((track) => ({
        kind: track.kind,
        label: track.label,
        path: track.path,
      })),
    },
    {
      sttModel: resolveBatchTranscriptionModel(transcriptionSettings),
      processingTime: startedAt ? Date.now() - startedAt : undefined,
    },
  );

  return entry;
}

export async function transcribeCallCaptureSession(
  params: TranscribeCallCaptureSessionParams,
): Promise<HistoryEntry> {
  const id = params.entryId || params.baseEntry?.id || crypto.randomUUID();
  const timestamp = params.baseEntry?.timestamp || params.session.startedAt;
  const duration = params.startedAt
    ? Math.max(
        0,
        Math.round(
          ((params.session.endedAt ? Date.parse(params.session.endedAt) : Date.now()) -
            params.startedAt) /
            1000,
        ),
      )
    : params.baseEntry?.duration || 0;

  // Show the call as a live "processing" row (with a stop button) while its
  // tracks transcribe — call/file STT can take a long time.
  const baseEntry: HistoryEntry = {
    ...params.baseEntry,
    id,
    timestamp,
    duration,
    raw: params.baseEntry?.raw || "",
    cleaned: params.baseEntry?.cleaned || "",
    source: "call",
    fileName: tn("callCapture.fileName"),
    status: "processing",
    callCapturePhase: "finalizing",
    callSessionId: params.session.id,
    callTracks: params.session.tracks.map((track) => ({
      kind: track.kind,
      label: track.label,
      path: track.path,
    })),
  };

  const interruptedEntry = (): HistoryEntry => ({
    ...baseEntry,
    status: "interrupted",
    callCapturePhase: undefined,
    errorMessage: callInterruptedMessage(),
  });

  const shouldReuseEntry = Boolean(params.baseEntry || params.entryId);
  const entryAlreadyPersisted =
    shouldReuseEntry && (await getHistory()).some((entry) => entry.id === baseEntry.id);
  const handle = await beginProcessing(baseEntry, entryAlreadyPersisted ? "update" : "add");
  params.onStarted?.(id);

  const finalizationStartedAt = Date.now();
  void logInfo(
    "CALL_CAPTURE",
    `Finalizing call session=${params.session.id}, tracks=${params.session.tracks
      .map((track) => track.kind)
      .join(
        "+",
      )}, diarization=${params.settings.callSpeakerDiarization === true}, quality=${params.settings.callQualityMode === true}`,
  );

  try {
    const built = await buildCallCaptureHistoryEntry(params, {
      id,
      timestamp,
      duration,
    });

    // STT via `invoke` can't be aborted mid-flight; if the user stopped while it
    // ran, discard the late result and mark the row interrupted.
    if (handle.isCancelled()) {
      const interrupted = interruptedEntry();
      await finishProcessing(interrupted);
      return interrupted;
    }

    await finishProcessing(built);
    void saveAutomaticCallBrief(built, params.settings);
    void logInfo(
      "CALL_CAPTURE",
      `Call finalization completed in ${Date.now() - finalizationStartedAt}ms, chars=${built.cleaned.length}, mode=${built.mode}`,
    );
    return built;
  } catch (error) {
    if (handle.isCancelled()) {
      const interrupted = interruptedEntry();
      await finishProcessing(interrupted);
      return interrupted;
    }

    void logError(
      "CALL_CAPTURE",
      `Call transcription failed after ${Date.now() - finalizationStartedAt}ms: ${errorMessage(error)}`,
    );
    const failed: HistoryEntry = {
      ...baseEntry,
      status: "failed",
      callCapturePhase: undefined,
      errorMessage: params.settings.callQualityMode
        ? errorMessage(error)
        : tn("callCapture.errProcessRetry"),
    };
    await finishProcessing(failed);
    return failed;
  } finally {
    handle.finish();
  }
}

function sessionFromHistoryEntry(entry: HistoryEntry): CallCaptureSession {
  return {
    id: entry.callSessionId || entry.id,
    platform: "macos",
    status: "stopped",
    startedAt: entry.timestamp,
    endedAt: null,
    directory: "",
    tracks: (entry.callTracks || []).map((track) => ({
      kind: track.kind,
      label: track.label,
      path: track.path,
      channels: 1,
      sampleRate: 16_000,
    })),
    nativeMicActive: false,
  };
}

export async function retryCallCaptureHistoryEntry(
  entry: HistoryEntry,
  settings: AppSettings,
): Promise<HistoryEntry> {
  if (!entry.callTracks?.length) {
    throw new Error(tn("callCapture.errNoSavedTracks"));
  }

  const session = sessionFromHistoryEntry(entry);
  const handle = await beginProcessing(entry, "update");

  try {
    const updatedEntry = await buildCallCaptureHistoryEntry(
      {
        session,
        settings,
        startedAt: Date.now(),
      },
      {
        id: entry.id,
        timestamp: entry.timestamp,
        duration: entry.duration,
      },
    );

    if (handle.isCancelled()) {
      const interrupted: HistoryEntry = {
        ...entry,
        status: "interrupted",
        errorMessage: callInterruptedMessage(),
      };
      await finishProcessing(interrupted);
      return interrupted;
    }

    await finishProcessing(updatedEntry);
    void saveAutomaticCallBrief(updatedEntry, settings);
    return updatedEntry;
  } catch (error) {
    if (handle.isCancelled()) {
      const interrupted: HistoryEntry = {
        ...entry,
        status: "interrupted",
        errorMessage: callInterruptedMessage(),
      };
      await finishProcessing(interrupted);
      return interrupted;
    }

    const userFacingMessage = toFileTranscriptionErrorMessage(error, {
      settings,
    });
    const failedEntry: HistoryEntry = {
      ...entry,
      status: "failed",
      errorMessage: userFacingMessage,
    };

    await finishProcessing(failedEntry);
    void logError("CALL_CAPTURE", `Retry call capture failed: ${errorMessage(error)}`);
    throw new Error(userFacingMessage);
  } finally {
    handle.finish();
  }
}
