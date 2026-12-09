import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import {
  API_ADAPTERS,
  type ApiAdapterId,
  apiAdapterById,
  apiAdaptersForDisplay,
  CUSTOM_API_MODEL_VALUE,
  LEGACY_API_ADAPTERS,
  LEGACY_LOCAL_MODEL_OPTIONS,
  LOCAL_MODEL_OPTIONS,
  localModelOptionById,
  localModelOptionForModel,
  localSttOptionsForDisplay,
  TEXT_MODEL_OPTIONS,
  TEXT_MODEL_PRESETS,
} from "../windows/settings/tabs/settingsTabsTypes";
import { STREAMING_STT_ADAPTERS } from "./realtimeModels";

const CURATED_LOCAL_IDS = ["gigaam-v3-e2e-rnnt", "whisper-large-v3-turbo", "whisper-large-v3"];
const CURATED_API_IDS: ApiAdapterId[] = [
  "openai",
  "groq",
  "mistral",
  "deepgram",
  "elevenlabs",
  "assemblyai",
];

describe("curated local STT suggestions", () => {
  it("offers the Russian-first line-up, in order", () => {
    expect(LOCAL_MODEL_OPTIONS.map((model) => model.id)).toEqual(CURATED_LOCAL_IDS);
    expect(LOCAL_MODEL_OPTIONS.map((model) => model.model)).toEqual([
      "ai-sage/GigaAM-v3",
      "whisper-large-v3-turbo",
      "whisper-large-v3",
    ]);
  });

  it("recommends GigaAM for Russian and never fakes streaming", () => {
    const gigaam = LOCAL_MODEL_OPTIONS.find((model) => model.id === "gigaam-v3-e2e-rnnt");
    const whisperTurbo = LOCAL_MODEL_OPTIONS.find((model) => model.id === "whisper-large-v3-turbo");

    expect(gigaam?.recommended).toBe(true);
    expect(gigaam?.russian).toBe(true);
    // GigaAM and Whisper are batch models in the managed runtime; they must not
    // be advertised as native streaming suggestions.
    expect(gigaam?.supportsStreaming).toBeFalsy();
    expect(whisperTurbo?.supportsStreaming).toBeFalsy();
    expect(whisperTurbo?.russian).toBe(true);
    for (const model of LOCAL_MODEL_OPTIONS) {
      expect(model.runtimeReady).toBe(true);
      expect(model.purpose).not.toBe("diarization");
    }
  });

  it("keeps the English-only models out of the first screen but still listed", () => {
    expect(LOCAL_MODEL_OPTIONS.filter((model) => /English/i.test(model.languageLabel))).toEqual([]);
    expect(LEGACY_LOCAL_MODEL_OPTIONS.some((model) => /English/i.test(model.languageLabel))).toBe(
      true,
    );
    // The full runtime catalog is exposed in the "all local models" group.
    expect(LEGACY_LOCAL_MODEL_OPTIONS.map((model) => model.id).sort()).toEqual(
      [
        "moonshine-streaming-small",
        "moonshine-streaming-tiny",
        "nemotron-35-asr-streaming-06b",
        "nemotron-speech-streaming-en-06b",
        "parakeet-tdt-06b-v2",
        "parakeet-tdt-06b-v3",
        "qwen3-asr-06b",
        "whisper-base",
        "whisper-medium",
        "whisper-small",
        "whisper-tiny",
      ].sort(),
    );
    expect(
      LEGACY_LOCAL_MODEL_OPTIONS.find((model) => model.id === "nemotron-35-asr-streaming-06b")
        ?.recommended,
    ).toBeUndefined();
  });

  it("only lists local ids that the Rust runtime catalog can download", () => {
    const rustCatalogUrl = new URL("../../src-tauri/src/local_stt.rs", import.meta.url);
    const rustCatalog = readFileSync(rustCatalogUrl, "utf8");
    const supportedIds = new Set(
      [...rustCatalog.matchAll(/\bid:\s*"([^"]+)"/g)].map((match) => match[1]),
    );

    for (const model of [...LOCAL_MODEL_OPTIONS, ...LEGACY_LOCAL_MODEL_OPTIONS]) {
      expect(supportedIds.has(model.model)).toBe(true);
    }
  });
});

describe("curated API STT suggestions", () => {
  it("shows the Russian-first adapters plus the realtime providers", () => {
    expect(API_ADAPTERS.map((adapter) => adapter.id)).toEqual(CURATED_API_IDS);
    expect(API_ADAPTERS[0]?.recommended).toBe(true);
    expect(API_ADAPTERS[0]?.recommendedModel).toBe("gpt-4o-transcribe");
    expect(API_ADAPTERS.map((adapter) => adapter.id)).toContain("mistral");
    for (const adapter of API_ADAPTERS) {
      expect(adapter.models.length).toBeGreaterThan(0);
      expect(adapter.legacy).toBeFalsy();
    }
  });

  it("marks Russian models and keeps every suggested adapter on a wired path", () => {
    for (const adapter of API_ADAPTERS) {
      const realtime = STREAMING_STT_ADAPTERS.some((entry) => entry.id === adapter.id);
      // Batch `GET /v1/models` + `/v1/audio/transcriptions` or the Rust
      // realtime WebSocket — otherwise the adapter must not be a suggestion.
      expect(Boolean(adapter.testable || realtime)).toBe(true);
      expect(adapter.defaultEndpoint.length).toBeGreaterThan(0);
      if (adapter.realtimeOnly) {
        expect(realtime).toBe(true);
      }
    }

    const russianModels = API_ADAPTERS.flatMap((adapter) =>
      adapter.models.filter((model) => model.russian).map((model) => `${adapter.id}:${model.id}`),
    );
    // Only providers whose published language set includes Russian get the badge.
    expect(russianModels.sort()).toEqual(
      [
        "assemblyai:universal-3-6-pro",
        "elevenlabs:scribe_v2_realtime",
        "elevenlabs:scribe_v3_live",
        "groq:whisper-large-v3",
        "groq:whisper-large-v3-turbo",
        "openai:gpt-4o-mini-transcribe",
        "openai:gpt-4o-transcribe",
        "openai:gpt-realtime-whisper",
        "openai:whisper-1",
      ].sort(),
    );
    // Deepgram supports `ru` at the provider level, but the realtime socket does
    // not send a language yet: no RU badge until that follow-up lands.
    const deepgram = API_ADAPTERS.find((adapter) => adapter.id === "deepgram");
    expect(deepgram?.models.some((model) => model.russian)).toBe(false);
    // Voxtral does not list Russian: no badge, no claim.
    const mistral = API_ADAPTERS.find((adapter) => adapter.id === "mistral");
    expect(mistral?.models.some((model) => model.russian)).toBe(false);
  });

  it("keeps a manual endpoint and model available next to the suggestions", () => {
    expect(CUSTOM_API_MODEL_VALUE).toBeTruthy();
    expect(TEXT_MODEL_OPTIONS.length).toBeGreaterThan(0);
    // Every visible adapter still accepts a user host/model, so a custom endpoint
    // stays reachable without being part of the recommendation list.
    for (const adapter of API_ADAPTERS) {
      expect(adapter).toHaveProperty("defaultEndpoint");
    }
  });
});

describe("text-processing presets", () => {
  it("offers DeepSeek as the main API preset with non-thinking cleanup", () => {
    const deepseek = TEXT_MODEL_PRESETS.find((preset) => preset.id === "deepseek");

    expect(deepseek).toBeDefined();
    expect(deepseek?.recommended).toBe(true);
    expect(deepseek?.endpoint).toBe("https://api.deepseek.com");
    expect(deepseek?.model).toBe("deepseek-flash");
    expect(deepseek?.nonThinking).toBe(true);
    // The preset model stays selectable in the manual model list.
    expect(TEXT_MODEL_OPTIONS).toContain("deepseek-flash");
  });

  it("never carries credentials: the user's key stays untouched by a preset", () => {
    for (const preset of TEXT_MODEL_PRESETS) {
      expect(Object.keys(preset)).not.toContain("apiKey");
      expect(Object.keys(preset)).not.toContain("llmApiKey");
    }
    expect(TEXT_MODEL_OPTIONS).toContain("gpt-4o-mini");
  });
});

describe("previously configured models survive the catalog changes", () => {
  it("resolves old local model ids and runtime ids", () => {
    expect(localModelOptionById("whisper-small")?.legacy).toBe(true);
    expect(localModelOptionForModel("whisper-small")?.legacy).toBe(true);
    expect(localModelOptionForModel("ai-sage/GigaAM-v3")?.id).toBe("gigaam-v3-e2e-rnnt");
    expect(localModelOptionForModel("Qwen/Qwen3-ASR-0.6B")?.id).toBe("qwen3-asr-06b");
    expect(localModelOptionForModel("moonshine-streaming-tiny")?.legacy).toBe(true);
    expect(localModelOptionById("nvidia/nemotron-3.5-asr-streaming-0.6b")).toBeUndefined();
    expect(localModelOptionById("nemotron-35-asr-streaming-06b")?.legacy).toBe(true);
    expect(localModelOptionForModel("gpt-4o-transcribe")).toBeUndefined();
  });

  it("resolves previously configured API adapters", () => {
    expect(apiAdapterById("deepgram")?.name).toBe("Deepgram API");
    expect(apiAdapterById("xai")?.legacy).toBe(true);
    expect(apiAdapterById("not-a-provider")).toBeUndefined();
    expect(LEGACY_API_ADAPTERS.length).toBeGreaterThan(0);
  });

  it("keeps a saved legacy adapter visible without promoting it to a suggestion", () => {
    expect(apiAdaptersForDisplay("openai").map((adapter) => adapter.id)).toEqual(CURATED_API_IDS);
    expect(apiAdaptersForDisplay("deepgram").map((adapter) => adapter.id)).toEqual(CURATED_API_IDS);
    expect(apiAdaptersForDisplay("volcengine").map((adapter) => adapter.id)).toEqual([
      ...CURATED_API_IDS,
      "volcengine",
    ]);
    const withLegacy = apiAdaptersForDisplay("volcengine");
    expect(withLegacy[withLegacy.length - 1]?.legacy).toBe(true);
    expect(apiAdaptersForDisplay("").map((adapter) => adapter.id)).toEqual(CURATED_API_IDS);
    expect(apiAdaptersForDisplay("not-a-provider").map((adapter) => adapter.id)).toEqual(
      CURATED_API_IDS,
    );
  });

  it("shows an installed or selected legacy model next to the curated ones", () => {
    expect(localSttOptionsForDisplay().map((model) => model.id)).toEqual(CURATED_LOCAL_IDS);
    expect(
      localSttOptionsForDisplay({ selectedModel: "whisper-small" }).map((model) => model.id),
    ).toEqual([...CURATED_LOCAL_IDS, "whisper-small"]);
    expect(
      localSttOptionsForDisplay({ installedModelIds: ["whisper-small"] }).map((model) => model.id),
    ).toEqual([...CURATED_LOCAL_IDS, "whisper-small"]);
    expect(localSttOptionsForDisplay({ downloadedModelIds: ["whisper-tiny"] })[3]?.legacy).toBe(
      true,
    );
    // A curated model is never duplicated, and an API model never leaks in here.
    expect(
      localSttOptionsForDisplay({
        installedModelIds: ["ai-sage/GigaAM-v3", "gpt-4o-transcribe"],
      }).map((model) => model.id),
    ).toEqual(CURATED_LOCAL_IDS);
  });
});
