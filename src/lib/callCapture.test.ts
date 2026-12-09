import { describe, expect, test } from "bun:test";

import {
  buildCallLiveSpeakerTranscript,
  formatCallLiveTranscript,
  resolveCallFinalSettings,
} from "./callCapture";
import { localizeQualityCallResult, qualityCallHistoryFields } from "./callQuality";
import { DEFAULT_SETTINGS } from "./store";

describe("call live transcript", () => {
  test("keeps microphone and system speech in separate readable blocks", () => {
    const transcript = formatCallLiveTranscript("Проверяю микрофон", "Вас хорошо слышно");

    expect(transcript).toContain("Проверяю микрофон");
    expect(transcript).toContain("Вас хорошо слышно");
    expect(transcript).toContain("Гость 1");
    expect(transcript).not.toContain("Созвон:");
    expect(transcript).toContain("\n\n");
  });

  test("does not add an empty channel", () => {
    const transcript = formatCallLiveTranscript("Только микрофон", "   ");

    expect(transcript).toContain("Только микрофон");
    expect(transcript).not.toContain("\n\n");
  });

  test("builds the same speaker rows used by completed call transcripts", () => {
    const result = buildCallLiveSpeakerTranscript({
      micText: "Проверяю микрофон",
      systemText: "Вас хорошо слышно",
      micStartedAt: 2,
      systemStartedAt: 5,
      duration: 8,
    });

    expect(result.mode).toBe("speakers");
    expect(result.speakers?.map((speaker) => speaker.label)).toEqual(["Вы", "Гость 1"]);
    expect(result.segments).toEqual([
      {
        start: 2,
        end: 8,
        speakerId: "call_live_you",
        speakerLabel: "Вы",
        text: "Проверяю микрофон",
      },
      {
        start: 5,
        end: 8,
        speakerId: "call_live_guest_1",
        speakerLabel: "Гость 1",
        text: "Вас хорошо слышно",
      },
    ]);
  });
});

describe("call final model preference", () => {
  const localStreamingSettings = {
    ...DEFAULT_SETTINGS,
    provider: "custom" as const,
    whisperEndpoint: "http://127.0.0.1:8000",
    whisperModel: "nvidia/nemotron-3.5-asr-streaming-0.6b",
    language: "ru",
  };

  test("uses an installed Russian batch model for the final transcript", () => {
    const effective = resolveCallFinalSettings({
      ...localStreamingSettings,
      localModels: {
        "gigaam-v3-e2e-rnnt": { status: "downloaded" },
      },
    });

    expect(effective.whisperModel).toBe("ai-sage/GigaAM-v3");
  });

  test("keeps the selected streaming model when no stronger batch model is installed", () => {
    const effective = resolveCallFinalSettings(localStreamingSettings);

    expect(effective.whisperModel).toBe("nvidia/nemotron-3.5-asr-streaming-0.6b");
  });

  test("does not apply the Russian batch model to another recognition language", () => {
    const effective = resolveCallFinalSettings({
      ...localStreamingSettings,
      language: "en",
      localModels: {
        "gigaam-v3-e2e-rnnt": { status: "downloaded" },
      },
    });

    expect(effective.whisperModel).toBe("nvidia/nemotron-3.5-asr-streaming-0.6b");
  });

  test("respects an explicitly selected batch model", () => {
    const effective = resolveCallFinalSettings({
      ...localStreamingSettings,
      whisperModel: "ai-sage/GigaAM-v3",
      localModels: {
        "gigaam-v3-e2e-rnnt": { status: "downloaded" },
        "whisper-large-v3-turbo": { status: "downloaded" },
      },
    });

    expect(effective.whisperModel).toBe("ai-sage/GigaAM-v3");
  });
});

test("tray uses the shared call pipeline with synchronous duplicate guards", async () => {
  const { readFileSync } = await import("node:fs");
  const widget = readFileSync(new URL("../windows/widget/Widget.tsx", import.meta.url), "utf8");
  const pipeline = readFileSync(new URL("./callCapture.ts", import.meta.url), "utf8");
  expect(widget).toContain('listen<"start" | "stop">(TRAY_CALL_ACTION_EVENT');
  expect(widget).toContain("await startCallListeningRef.current()");
  expect(widget).toContain("await stopCallListeningRef.current()");
  expect(widget).toContain("callStateRef.current = next");
  expect(widget).toContain('callStateRef.current !== "idle"');
  expect(widget).toContain('callStateRef.current !== "recording"');
  // Call tracks are never gated by the voice-dictation retention setting.
  expect(pipeline).not.toContain("saveRecordingAudio");
  expect(pipeline).toContain("callTracks: session.tracks.map");
});

test("maps a quality call result to speaker history fields", () => {
  const fields = qualityCallHistoryFields({
    text: "[00:00:00] Вы: Привет\n[00:00:03] Гость 1: Здравствуйте",
    speakers: [
      { id: "call_user", label: "Вы" },
      { id: "call_guest_1", label: "Гость 1" },
    ],
    segments: [
      {
        start: 0,
        end: 2,
        speakerId: "call_user",
        speakerLabel: "Вы",
        text: "Привет",
      },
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
        kind: "mic",
        durationSeconds: 5,
        speechSeconds: 2,
        units: 1,
        replacements: 1,
        detectedSpeech: true,
      },
      {
        kind: "system",
        durationSeconds: 5,
        speechSeconds: 2,
        units: 1,
        replacements: 1,
        detectedSpeech: true,
      },
    ],
    voiceprint: { enabled: true, matched: true, score: 0.81, sampleCount: 2 },
    models: { base: "ai-sage/GigaAM-v3", donor: "nvidia/parakeet-tdt-0.6b-v3" },
    warnings: [],
  });

  expect(fields.mode).toBe("speakers");
  expect(fields.speakers?.map((speaker) => speaker.label)).toEqual(["Вы", "Гость 1"]);
  expect(fields.callQuality?.replacements).toBe(2);
  expect(fields.callQuality?.voiceprint).toEqual({
    enabled: true,
    matched: true,
    score: 0.81,
  });
  expect(fields.callQuality?.tracks.map((track) => track.kind)).toEqual(["mic", "system"]);
  expect(fields.callQuality?.warnings).toBeUndefined();
});

test("keeps quality warnings only when present", () => {
  const fields = qualityCallHistoryFields({
    text: "Вы: текст",
    speakers: [{ id: "call_user", label: "Вы" }],
    segments: [{ start: 0, end: 1, speakerId: "call_user", speakerLabel: "Вы", text: "текст" }],
    tracks: [
      {
        kind: "mic",
        durationSeconds: 1,
        speechSeconds: 1,
        units: 1,
        replacements: 0,
        detectedSpeech: true,
      },
    ],
    voiceprint: { enabled: true, matched: false, sampleCount: 0 },
    models: { base: "ai-sage/GigaAM-v3", donor: "nvidia/parakeet-tdt-0.6b-v3" },
    warnings: ["Голосовой профиль не записан"],
  });

  expect(fields.callQuality?.warnings).toEqual(["Голосовой профиль не записан"]);
});

test("localizes stable quality speaker ids for the transcript", () => {
  const result = localizeQualityCallResult({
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
    tracks: [],
    voiceprint: { enabled: true, matched: true, sampleCount: 1 },
    models: { base: "ai-sage/GigaAM-v3", donor: "nvidia/parakeet-tdt-0.6b-v3" },
    warnings: [],
  });

  expect(result.text).toBe("[00:00:00] Вы: Привет\n[00:00:03] Гость 1: Здравствуйте");
});
