import { invoke } from "@tauri-apps/api/core";

/** Mirrors `VoiceProfileStatus` in `src-tauri/src/call_quality/voiceprint.rs`. */
export interface CallVoiceProfileStatus {
  enrolled: boolean;
  available: boolean;
  canDelete?: boolean;
  sampleCount: number;
  modelId?: string | null;
  updatedAt?: string | null;
  message?: string | null;
}

export interface VoiceProfileRecording {
  blob: Blob;
  durationMs: number;
}

export const VOICE_PROFILE_MIN_MS = 15_000;
export const VOICE_PROFILE_MAX_MS = 30_000;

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

function preferredMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  return (
    ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    ) || ""
  );
}

/**
 * Records one local voice-profile sample from the selected microphone.
 *
 * The audio never leaves this machine: the blob is sent to the Rust command
 * only, converted to 16 kHz WAV, reduced to an embedding, and discarded.
 */
export class VoiceProfileRecorder {
  private readonly stream: MediaStream;
  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly startedAt = Date.now();
  private stopped = false;
  private cancelled = false;
  private readonly stoppedPromise: Promise<VoiceProfileRecording>;
  private resolveStopped: ((recording: VoiceProfileRecording) => void) | null = null;
  private rejectStopped: ((error: Error) => void) | null = null;

  private constructor(stream: MediaStream, mimeType: string) {
    this.stream = stream;
    this.recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    this.recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    });
    this.recorder.addEventListener("stop", () => {
      const durationMs = Date.now() - this.startedAt;
      const blob = new Blob(this.chunks, {
        type: this.recorder.mimeType || "audio/webm",
      });
      this.releaseTracks();
      if (this.cancelled) {
        return;
      }
      if (this.stopped && blob.size > 0) {
        this.resolveStopped?.({ blob, durationMs });
      } else {
        this.rejectStopped?.(new Error("Голосовой образец не записан."));
      }
    });
    this.recorder.addEventListener("error", () => {
      this.releaseTracks();
      this.rejectStopped?.(new Error("Не удалось записать голосовой образец."));
    });
    this.stoppedPromise = new Promise((resolve, reject) => {
      this.resolveStopped = resolve;
      this.rejectStopped = reject;
    });
  }

  static async create(micId: string): Promise<VoiceProfileRecorder> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Микрофон недоступен в этом окне.");
    }
    const constraints: MediaStreamConstraints = {
      audio: micId ? { deviceId: { exact: micId } } : true,
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    const recorder = new VoiceProfileRecorder(stream, preferredMimeType());
    recorder.recorder.start(250);
    return recorder;
  }

  get elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  async stop(): Promise<VoiceProfileRecording> {
    if (this.stopped) return this.stoppedPromise;
    this.stopped = true;
    if (this.recorder.state !== "inactive") {
      this.recorder.stop();
    } else {
      this.releaseTracks();
      this.rejectStopped?.(new Error("Голосовой образец не записан."));
    }
    return this.stoppedPromise;
  }

  cancel(): void {
    this.cancelled = true;
    if (this.recorder.state !== "inactive") {
      this.recorder.stop();
    } else {
      this.releaseTracks();
    }
  }

  private releaseTracks(): void {
    for (const track of this.stream.getTracks()) {
      track.stop();
    }
  }
}

export async function getCallVoiceProfile(): Promise<CallVoiceProfileStatus> {
  return invoke<CallVoiceProfileStatus>("get_call_voice_profile");
}

export async function enrollCallVoiceProfile({
  blob,
  localModelsDir,
}: {
  blob: Blob;
  localModelsDir?: string;
}): Promise<CallVoiceProfileStatus> {
  const audioBase64 = arrayBufferToBase64(await blob.arrayBuffer());
  return invoke<CallVoiceProfileStatus>("enroll_call_voice_profile", {
    audioBase64,
    mimeType: blob.type || null,
    localModelsDir: localModelsDir?.trim() || null,
  });
}

export async function deleteCallVoiceProfile(): Promise<CallVoiceProfileStatus> {
  return invoke<CallVoiceProfileStatus>("delete_call_voice_profile");
}
