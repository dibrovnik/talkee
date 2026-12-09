/**
 * Browser preview shim for the Vite dev server.
 *
 * The product UI normally runs inside Tauri, so `invoke`, the event bus and the
 * store plugin are provided by the native shell. When the dev server is opened
 * in a regular browser there is no Tauri IPC. This module installs a minimal
 * in-memory implementation so the interface can be reviewed and iterated on in
 * a browser tab: settings, a short seeded history, statistics and the most
 * common read commands.
 *
 * It is loaded only from `main.tsx` under `import.meta.env.DEV`, and it does
 * nothing when the app is running inside Tauri.
 */

import type { HistoryEntry, HistoryListEntry } from "./store";

interface MockHistoryEntry {
  id: string;
  timestamp: string;
  duration: number;
  raw: string;
  cleaned: string;
  source: "voice" | "file" | "call" | "liveTranslation";
  status: "completed";
  processingTime: number;
  audioPath?: string;
  audioBase64?: string;
  audioMimeType?: string;
  audioFileName?: string;
}

function silentWavBase64(): string {
  const sampleRate = 8000;
  const samples = sampleRate / 2;
  const buffer = new ArrayBuffer(44 + samples);
  const view = new DataView(buffer);
  const write = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  write(36, "data");
  view.setUint32(40, samples, true);
  for (let index = 0; index < samples; index += 1) {
    view.setUint8(44 + index, 128);
  }
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(binary);
}

const MOCK_HISTORY: MockHistoryEntry[] = [
  {
    id: "preview-dictation-1",
    timestamp: new Date(Date.now() - 18 * 60 * 1000).toISOString(),
    duration: 34,
    raw: "Привет! Это пример расшифровки диктовки. Я говорю текст, приложение слушает и вставляет его в активное окно. Границы тонкие, типографика чёткая. Такой текст занимает несколько строк и показывает, как история дышит, когда запись длиннее одного абзаца: сначала виден короткий фрагмент, затем по нажатию раскрывается полная расшифровка с плавной высотой и той же спокойной типографикой.",
    cleaned:
      "Привет! Это пример расшифровки диктовки. Я говорю текст, приложение слушает и вставляет его в активное окно. Границы тонкие, типографика чёткая. Такой текст занимает несколько строк и показывает, как история дышит, когда запись длиннее одного абзаца: сначала виден короткий фрагмент, затем по нажатию раскрывается полная расшифровка с плавной высотой и той же спокойной типографикой.",
    source: "voice",
    status: "completed",
    processingTime: 1420,
    audioBase64: silentWavBase64(),
    audioMimeType: "audio/wav",
    audioFileName: "preview.wav",
  },
  {
    id: "preview-dictation-2",
    timestamp: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    duration: 61,
    raw: "Короткая заметка для команды: завтра в одиннадцать разбираем интерфейс, покажем новый виджет и обсудим, как перейти на монохромную палитру без потери читаемости.",
    cleaned:
      "Короткая заметка для команды: завтра в 11:00 разбираем интерфейс, покажем новый виджет и обсудим, как перейти на монохромную палитру без потери читаемости.",
    source: "voice",
    status: "completed",
    processingTime: 980,
  },
  {
    id: "preview-file-1",
    timestamp: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
    duration: 1204,
    raw: "Созвон по продукту. Обсудили клавиатурные сокращения, историю диктовок и то, как показывать ошибки распознавания.",
    cleaned:
      "Созвон по продукту. Обсудили клавиатурные сокращения, историю диктовок и то, как показывать ошибки распознавания.",
    source: "file",
    status: "completed",
    processingTime: 18400,
  },
  {
    id: "preview-dictation-3",
    timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    duration: 12,
    raw: "Отправь мне доступ к папке с макетами, пожалуйста.",
    cleaned: "Отправь мне доступ к папке с макетами, пожалуйста.",
    source: "voice",
    status: "completed",
    processingTime: 760,
  },
];

const MOCK_ENTRY_BY_ID = new Map(MOCK_HISTORY.map((entry) => [entry.id, entry]));

function toListEntry(entry: MockHistoryEntry): HistoryListEntry {
  return {
    id: entry.id,
    timestamp: entry.timestamp,
    duration: entry.duration,
    source: entry.source,
    status: entry.status,
    processingTime: entry.processingTime,
    textPreview: entry.cleaned,
    textLength: entry.cleaned.length,
    hasAudio: Boolean(entry.audioBase64 || entry.audioPath),
    hasCallTracks: false,
    hasFilePath: false,
    summaryCount: 0,
  };
}

const now = new Date();
const localDayKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
const dailyWords: Record<string, number> = {};
const monthlyWords: Record<string, number> = {};
for (let index = 0; index < 140; index += 1) {
  const day = new Date(now);
  day.setDate(now.getDate() - index);
  const dayKey = localDayKey(day);
  const monthKey = dayKey.slice(0, 7);
  const words = (index * 37) % 13 === 0 ? 0 : 18 + ((index * 53) % 160);
  dailyWords[dayKey] = words;
  monthlyWords[monthKey] = (monthlyWords[monthKey] ?? 0) + words;
}

const breakdown = Object.fromEntries(
  Object.entries(dailyWords)
    .slice(0, 45)
    .map(([day, words]) => [
      day,
      {
        voice: {
          "whisper-large-v3-turbo": {
            words,
            completedCount: words > 0 ? 1 : 0,
            audioSec: Math.round(words / 2.4),
            processingSec: 1.2,
            audioSamples: words > 0 ? 1 : 0,
            processingSamples: words > 0 ? 1 : 0,
          },
        },
      },
    ]),
);

const MOCK_STATS = {
  version: 3,
  allTimeWords: 18420,
  dailyWords,
  monthlyWords,
  breakdown: breakdown,
  voiceWords: 16800,
  voiceDurationSec: 9200,
  countedIds: [],
  voiceCost: {
    voiceWords: 16800,
    voiceAudioSec: 9200,
    voiceProcessingSec: 460,
    voiceCompletedCount: 62,
    voiceIncompleteCount: 0,
  },
  updatedAt: now.toISOString(),
};

const MOCK_SETTINGS = {
  theme: "dark",
  uiLanguage: "ru",
  cleanupEnabled: true,
  typingWpm: 42,
  saveRecordingAudio: false,
  widgetPresentation: "pill",
  transcriptionStorageDir: "",
};

const callbackRegistry = new Map<number, (payload: unknown) => void>();
const eventListeners = new Map<string, Set<number>>();
let nextCallbackId = 1;

function transformCallback(callback?: (payload: unknown) => void, once = false): number {
  const id = nextCallbackId++;
  if (callback) {
    callbackRegistry.set(id, (payload) => {
      callback(payload);
      if (once) callbackRegistry.delete(id);
    });
  }
  return id;
}

interface MockStore {
  path: string;
  data: Record<string, unknown>;
}

const stores = new Map<number, MockStore>();
let nextStoreId = 1;

function readPersistedStore(path: string): Record<string, unknown> {
  try {
    return JSON.parse(window.localStorage.getItem(`talkee-preview:${path}`) ?? "{}");
  } catch {
    return {};
  }
}

function seedStore(path: string): Record<string, unknown> {
  const persisted = readPersistedStore(path);
  if (path === "talkee.json") {
    return {
      settings: { ...MOCK_SETTINGS, ...(persisted.settings as object | undefined) },
      stats: { ...MOCK_STATS, ...(persisted.stats as object | undefined) },
      ...persisted,
    };
  }
  return persisted;
}

function persistStore(store: MockStore): void {
  try {
    window.localStorage.setItem(`talkee-preview:${store.path}`, JSON.stringify(store.data));
  } catch {
    // The preview works without persistence.
  }
}

function mockInvoke(command: string, args?: Record<string, unknown>): unknown {
  switch (command) {
    case "plugin:store|load": {
      const rid = nextStoreId++;
      const path = String(args?.path ?? "talkee.json");
      stores.set(rid, { path, data: seedStore(path) });
      return rid;
    }
    case "plugin:store|get_store": {
      const store = [...stores.values()].find((candidate) => candidate.path === args?.path);
      return store
        ? ([...stores.entries()].find(([, value]) => value === store)?.[0] ?? null)
        : null;
    }
    case "plugin:store|get": {
      const store = stores.get(Number(args?.rid));
      const key = String(args?.key ?? "");
      return [store?.data[key], Boolean(store && key in store.data)];
    }
    case "plugin:store|has": {
      const store = stores.get(Number(args?.rid));
      return Boolean(store && String(args?.key ?? "") in store.data);
    }
    case "plugin:store|set": {
      const store = stores.get(Number(args?.rid));
      if (store) {
        store.data[String(args?.key ?? "")] = args?.value;
        persistStore(store);
      }
      return null;
    }
    case "plugin:store|delete": {
      const store = stores.get(Number(args?.rid));
      if (store) delete store.data[String(args?.key ?? "")];
      return null;
    }
    case "plugin:store|save":
    case "plugin:store|reload":
    case "plugin:store|reset":
    case "plugin:store|clear":
      return null;
    case "plugin:store|keys": {
      const store = stores.get(Number(args?.rid));
      return Object.keys(store?.data ?? {});
    }
    case "plugin:store|values": {
      const store = stores.get(Number(args?.rid));
      return Object.values(store?.data ?? {});
    }
    case "plugin:store|entries": {
      const store = stores.get(Number(args?.rid));
      return Object.entries(store?.data ?? {});
    }
    case "plugin:store|length": {
      const store = stores.get(Number(args?.rid));
      return Object.keys(store?.data ?? {}).length;
    }
    case "plugin:event|listen": {
      const event = String(args?.event ?? "");
      const id = Number(args?.handler ?? 0);
      const listeners = eventListeners.get(event) ?? new Set<number>();
      listeners.add(id);
      eventListeners.set(event, listeners);
      return id;
    }
    case "plugin:event|unlisten": {
      const event = String(args?.event ?? "");
      eventListeners.get(event)?.delete(Number(args?.eventId ?? 0));
      return null;
    }
    case "plugin:event|emit":
    case "plugin:event|emit_to": {
      const event = String(args?.event ?? "");
      for (const id of eventListeners.get(event) ?? []) {
        callbackRegistry.get(id)?.({ event, id, payload: args?.payload });
      }
      return null;
    }
    case "plugin:app|version":
      return "0.4.10";
    case "plugin:app|name":
      return "Talkee";
    case "plugin:app|tauri_version":
      return "2.0.0";
    case "plugin:window|set_theme":
    case "plugin:window|show":
    case "plugin:window|hide":
    case "plugin:window|set_focus":
    case "plugin:window|set_always_on_top":
    case "plugin:window|set_ignore_cursor_events":
    case "plugin:window|start_dragging":
      return null;
    case "plugin:clipboard-manager|write_text":
      return null;
    case "plugin:clipboard-manager|read_text":
      return "";
    case "plugin:autostart|is_enabled":
      return false;
    case "check_accessibility_permission":
      return true;
    case "check_microphone_permission":
      return "granted";
    case "check_reduce_transparency":
      return false;
    case "get_default_transcription_storage_dir":
      return "/tmp/talkee-preview";
    case "get_app_runtime_info":
      return {
        appVersion: "0.4.10",
        tauriVersion: "2.0.0",
        os: "macOS",
        arch: "arm64",
      };
    case "list_stt_models":
      return { success: false, models: [], message: "" };
    case "vocabulary_get_state": {
      const createdAt = Date.now() - 86_400_000;
      const term = (
        id: string,
        canonical: string,
        language: string,
        category: string,
        scope: "global" | "domain",
        sources: string[],
      ) => ({
        id,
        canonical,
        language,
        category,
        scope: scope === "global" ? { global: true } : { domain: "work" },
        enabled: true,
        useAsHint: true,
        provenance: "manual",
        variants: sources.map((source, index) => ({
          id: `${id}-v${index}`,
          source,
          enabled: true,
          caseSensitive: false,
          contextWords: [],
          provenance: "manual",
        })),
        createdAt,
        updatedAt: createdAt,
      });
      return {
        status: "ready",
        state: {
          schemaVersion: 1,
          revision: 3,
          lexiconRevision: 2,
          dataEpoch: 1,
          config: {
            enabled: true,
            activeDomain: null,
            analysisSchedule: "off",
            lastScheduledAttemptAt: null,
            learningClearedAt: null,
            manualApiConsent: null,
            periodicApiConsent: null,
          },
          terms: [
            term("preview-1", "Talkee", "en", "product", "global", ["talkie", "talki"]),
            term("preview-2", "Geist", "en", "product", "global", ["гайст", "geist"]),
            term("preview-3", "Vercel", "en", "service", "global", ["верцель"]),
            term("preview-4", "диктовка", "ru", "other", "global", ["диктовки"]),
          ],
          suggestions: [],
          evidence: [],
          dismissals: [],
          coverage: [],
          lastJob: null,
        },
      };
    }
    case "read_history_index_file":
      return MOCK_HISTORY.map(toListEntry);
    case "read_history_entry_file": {
      const entry = MOCK_ENTRY_BY_ID.get(String(args?.id ?? ""));
      if (!entry) return null;
      return {
        ...entry,
        raw: entry.raw,
        cleaned: entry.cleaned,
      } satisfies Partial<HistoryEntry>;
    }
    case "read_history_file":
      return MOCK_HISTORY;
    case "write_history_file":
      return null;
    case "delete_history_audio":
      return null;
    case "get_island_availability":
      return {
        hasNotchScreen: true,
        activeAnchor: {
          notchWidth: 180,
          notchHeight: 32,
          centerX: 0,
          topY: 32,
          screenId: 1,
          isRealNotch: true,
        },
      };
    case "get_call_capture_status":
      return { active: false, phase: "idle", durationMs: 0 };
    case "migrate_app_data_layout":
      return null;
    case "check_permissions":
      return { microphone: "granted", accessibility: "granted" };
    default:
      return null;
  }
}

function installPreview(): void {
  if (typeof window === "undefined" || "__TAURI_INTERNALS__" in window) {
    return;
  }

  const internals = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    convertFileSrc: (path: string) => path,
    transformCallback,
    unregisterCallback: (id: number) => callbackRegistry.delete(id),
    invoke: async (command: string, args?: Record<string, unknown>) => mockInvoke(command, args),
    plugins: {},
  };

  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: internals,
    configurable: true,
  });
  Object.defineProperty(window, "__TAURI_EVENT_PLUGIN_INTERNALS__", {
    value: { unregisterListener: () => {} },
    configurable: true,
  });

  // Seed the active window route so the preview opens the settings workspace.
  if (!window.location.search.includes("window=")) {
    const url = new URL(window.location.href);
    url.searchParams.set("window", "settings");
    window.history.replaceState(null, "", url);
  }

  console.info("[devPreview] Tauri IPC is mocked for the browser preview");
}

if (import.meta.env.DEV) {
  installPreview();
}
