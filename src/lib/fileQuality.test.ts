import { expect, test } from "bun:test";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import {
  CALL_QUALITY_BASE_MODEL,
  CALL_QUALITY_DONOR_MODEL,
  type QualityCallResult,
} from "./callQuality";
import { transcribeFileQuality } from "./fileQuality";
import {
  FILE_TRANSCRIPTION_PROGRESS_EVENT,
  type FileTranscriptionProgress,
} from "./fileTranscription";
import { DEFAULT_SETTINGS } from "./store";

const qualityResult: QualityCallResult = {
  text: "",
  speakers: [
    { id: "call_user", label: "Вы" },
    { id: "call_guest_1", label: "Гость 1" },
  ],
  segments: [
    { start: 0, end: 2, speakerId: "call_user", speakerLabel: "Вы", text: "Привет" },
    {
      start: 3,
      end: 5,
      speakerId: "call_guest_1",
      speakerLabel: "Гость 1",
      text: "Здравствуйте",
    },
  ],
  tracks: [
    {
      kind: "file",
      durationSeconds: 5,
      speechSeconds: 4,
      units: 2,
      replacements: 0,
      detectedSpeech: true,
    },
  ],
  voiceprint: { enabled: true, matched: false, sampleCount: 0 },
  models: { base: CALL_QUALITY_BASE_MODEL, donor: CALL_QUALITY_DONOR_MODEL },
  warnings: [],
};

test("quality file transcription reuses the file progress event and returns a file result", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { crypto: globalThis.crypto },
  });
  const statuses: string[] = [];
  const progress: FileTranscriptionProgress[] = [];
  let receivedRequest: Record<string, unknown> | undefined;

  mockIPC(
    async (command, args) => {
      if (command !== "transcribe_file_quality") throw new Error(`Unexpected command: ${command}`);
      const req = (args as { req: Record<string, unknown> }).req;
      receivedRequest = req;
      await emit(FILE_TRANSCRIPTION_PROGRESS_EVENT, {
        request_id: "another-request",
        status: "transcribing",
        current_chunk: 1,
        total_chunks: 10,
        message: "чужой прогресс",
      });
      await emit(FILE_TRANSCRIPTION_PROGRESS_EVENT, {
        request_id: req.requestId,
        status: "transcribing",
        current_chunk: 2,
        total_chunks: 4,
        message: "Распознаём файл",
        completed_chunks: 2,
        completed_audio_seconds: 30,
        total_audio_seconds: 60,
      });
      return structuredClone(qualityResult);
    },
    { shouldMockEvents: true },
  );

  try {
    const result = await transcribeFileQuality({
      filePath: "/tmp/lecture.mp4",
      settings: {
        ...DEFAULT_SETTINGS,
        language: "ru",
        localModelsDir: "/models",
      },
      requestId: "file-request",
      onStatus: (status) => statuses.push(status),
      onProgress: (item) => progress.push(item),
    });

    expect(receivedRequest).toMatchObject({
      requestId: "file-request",
      filePath: "/tmp/lecture.mp4",
      language: "ru",
      localModelsDir: "/models",
      baseModel: CALL_QUALITY_BASE_MODEL,
      donorModel: CALL_QUALITY_DONOR_MODEL,
      useVoiceProfile: true,
      identifyFirstSpeakerAsUser: true,
    });
    expect(progress.some((item) => item.message === "чужой прогресс")).toBe(false);
    expect(progress.map((item) => item.status)).toEqual(["preparing", "transcribing", "done"]);
    expect(progress[1]?.completedAudioSeconds).toBe(30);
    expect(statuses).toEqual(["preparing", "transcribing", "done"]);
    expect(result.transcription).toMatchObject({
      mode: "speakers",
      uploadedFileName: "lecture.mp4",
      speakers: qualityResult.speakers,
    });
    expect(result.transcription.text).toBe(
      "[00:00:00] Вы: Привет\n[00:00:03] Гость 1: Здравствуйте",
    );
    expect(result.quality.models.base).toBe(CALL_QUALITY_BASE_MODEL);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
