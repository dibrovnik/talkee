import { expect, test } from "bun:test";
import { mockIPC } from "@tauri-apps/api/mocks";
import { formatCallBrief, saveAutomaticCallBrief } from "./callBrief";
import { DEFAULT_SETTINGS, type HistoryEntry, toHistoryListEntry } from "./store";

test("the call brief uses recording time, and the history index selects the automatic brief", () => {
  const timestamp = "2026-12-09T12:30:00Z";
  const body = "### Повестка\nПлан релиза";
  const date = new Intl.DateTimeFormat("ru", {
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date(timestamp));
  const brief = formatCallBrief(timestamp, body, "ru");
  expect(brief).toBe(`**Начало** — ${date}\n\n${body}`);

  const summary = {
    id: "s1",
    createdAt: "2026-12-09T13:00:00Z",
    durationMs: 2000,
    promptName: "Итог",
    text: brief,
  };
  const entry = toHistoryListEntry({
    id: "c1",
    timestamp,
    duration: 60,
    raw: "Исходный текст",
    cleaned: "Исходный текст",
    source: "call",
    summaries: [
      { ...summary, id: "s2", text: "Ручной итог", promptId: "manual" },
      { ...summary, promptId: "automatic-call-brief" },
    ],
  });
  expect(entry.callBrief).toBe(brief);
  expect(entry.textPreview).toBe("Исходный текст");
  expect(entry.summaryCount).toBe(2);
});

test("automatically persists a brief and keeps the transcript when the model fails", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  const timestamp = "2026-12-09T12:30:00Z";
  const entry: HistoryEntry = {
    id: "call-test",
    timestamp,
    duration: 60,
    raw: "В пятницу демонстрируем запись.",
    cleaned: "В пятницу демонстрируем запись.",
    source: "call",
    status: "completed",
  };
  let history = [entry];
  let failed = false;
  mockIPC((command, args) => {
    switch (command) {
      case "read_history_file":
        return structuredClone(history);
      case "write_history_file":
        history = structuredClone((args as { history: HistoryEntry[] }).history);
        return;
      case "process_text":
        if (failed) throw new Error("Offline");
        expect((args as { req: { prompt: string } }).req.prompt).toContain("Предложено");
        return { result: "### Решения\nДемонстрация в пятницу." };
    }
  });

  const settings = {
    ...DEFAULT_SETTINGS,
    llmModel: "fixture",
    llmEndpoint: "http://localhost:9000",
    uiLanguage: "ru" as const,
  };
  try {
    await saveAutomaticCallBrief(entry, settings);
    expect(history[0]?.cleaned).toBe(entry.cleaned);
    expect(history[0]?.summaries?.[0]?.text).toContain("Демонстрация в пятницу.");
    failed = true;
    await saveAutomaticCallBrief(entry, settings);
    expect(history[0]?.summaries).toHaveLength(1);
    expect(history[0]?.status).toBe("completed");
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
