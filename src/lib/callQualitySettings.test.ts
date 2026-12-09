import { describe, expect, test } from "bun:test";

import {
  compactHistoryEntryForStorage,
  DEFAULT_SETTINGS,
  normalizeSavedSettings,
  parseCallMicSpeakerMode,
} from "./store";

describe("quality call settings", () => {
  test("are disabled and automatic on a clean install", () => {
    expect(DEFAULT_SETTINGS.callQualityMode).toBe(false);
    expect(DEFAULT_SETTINGS.fileQualityMode).toBe(false);
    expect(DEFAULT_SETTINGS.callMicSpeakerMode).toBe("auto");
  });

  test("read saved values without touching the dictation model", () => {
    const normalized = normalizeSavedSettings({
      callQualityMode: true,
      fileQualityMode: true,
      callMicSpeakerMode: "several",
      whisperModel: "ai-sage/GigaAM-v3",
    });

    expect(normalized.callQualityMode).toBe(true);
    expect(normalized.fileQualityMode).toBe(true);
    expect(normalized.callMicSpeakerMode).toBe("several");
    expect(normalized.whisperModel).toBe("ai-sage/GigaAM-v3");
  });

  test("reject unknown microphone modes and non-boolean switches", () => {
    expect(normalizeSavedSettings({ callQualityMode: "yes" }).callQualityMode).toBeUndefined();
    expect(normalizeSavedSettings({ fileQualityMode: "yes" }).fileQualityMode).toBeUndefined();
    expect(
      normalizeSavedSettings({ callMicSpeakerMode: "everyone" }).callMicSpeakerMode,
    ).toBeUndefined();
    expect(parseCallMicSpeakerMode("onlyMe")).toBe("onlyMe");
    expect(parseCallMicSpeakerMode(undefined)).toBeUndefined();
  });

  test("keep quality provenance in compact history storage", () => {
    const compacted = compactHistoryEntryForStorage({
      id: "entry",
      timestamp: "2026-12-09T10:00:00Z",
      duration: 60,
      raw: "Вы: привет",
      cleaned: "Вы: привет",
      source: "call",
      callQuality: {
        baseModel: "ai-sage/GigaAM-v3",
        donorModel: "nvidia/parakeet-tdt-0.6b-v3",
        replacements: 3,
        voiceprint: { enabled: true, matched: true, score: 0.81 },
        tracks: [
          {
            kind: "mic",
            durationSeconds: 60,
            speechSeconds: 20,
            units: 2,
            replacements: 3,
          },
        ],
      },
    });

    expect(compacted.callQuality?.replacements).toBe(3);
    expect(compacted.callQuality?.voiceprint.matched).toBe(true);
    expect(compacted.callQuality?.tracks[0]?.kind).toBe("mic");
  });

  test("keep the automatic file brief in compact history storage", () => {
    const compacted = compactHistoryEntryForStorage({
      id: "file-entry",
      timestamp: "2026-12-09T10:00:00Z",
      duration: 60,
      raw: "Гость 1: привет",
      cleaned: "Гость 1: привет",
      source: "file",
      fileName: "lecture.mp4",
      summaries: [
        {
          id: "s1",
          createdAt: "2026-12-09T10:01:00Z",
          durationMs: 1000,
          promptId: "automatic-file-brief",
          promptName: "Итог файла",
          text: "**Файл** — lecture.mp4\n\n### О чём файл\nЛекция",
        },
      ],
    });

    expect(compacted.summaries?.[0]?.promptId).toBe("automatic-file-brief");
  });
});
