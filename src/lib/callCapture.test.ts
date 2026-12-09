import { describe, expect, test } from "bun:test";

import {
  buildCallLiveSpeakerTranscript,
  formatCallLiveTranscript,
  resolveCallFinalSettings,
} from "./callCapture";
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
