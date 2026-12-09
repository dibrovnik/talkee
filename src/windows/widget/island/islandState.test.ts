import { expect, test } from "bun:test";
import {
  ISLAND_COPY_VISIBLE_MS,
  islandNoticeIsInteractive,
  islandShowsCopyButton,
  islandShowsNoticeCopy,
  mapIslandState,
} from "./islandState";

const base = {
  widgetState: "idle" as const,
  callActive: false,
  notice: null,
  done: false,
};

test("island state prefers a notice, then dictation, then a call", () => {
  expect(mapIslandState(base)).toBe("idle");
  expect(mapIslandState({ ...base, done: true })).toBe("done");
  expect(mapIslandState({ ...base, callActive: true })).toBe("call");
  expect(mapIslandState({ ...base, widgetState: "recording", callActive: true })).toBe("recording");
  expect(mapIslandState({ ...base, widgetState: "processing" })).toBe("processing");
  expect(
    mapIslandState({
      ...base,
      widgetState: "recording",
      notice: { message: "Сеть", tone: "error", actionLabel: "Открыть" },
    }),
  ).toBe("notice");
});

test("the copy button stays for three seconds after processing", () => {
  expect(ISLAND_COPY_VISIBLE_MS).toBe(3000);
  expect(islandShowsCopyButton("done", "Привет")).toBe(true);
  expect(islandShowsCopyButton("done", "  ")).toBe(false);
  expect(islandShowsCopyButton("idle", "Привет")).toBe(false);
});

test("error and action notices accept clicks, quiet info notices pass through", () => {
  expect(islandNoticeIsInteractive(null)).toBe(false);
  expect(islandNoticeIsInteractive({ message: "Готово", tone: "info" })).toBe(false);
  expect(islandNoticeIsInteractive({ message: "Сеть", tone: "error" })).toBe(true);
  expect(
    islandNoticeIsInteractive({ message: "Модель", tone: "info", actionLabel: "Настройки" }),
  ).toBe(true);
});

test("the expanded notice offers a copy fallback while text is available", () => {
  const failure = { message: "Не удалось вставить текст", tone: "error" as const };
  const info = { message: "Модель скачана", tone: "info" as const };
  const action = { ...info, actionLabel: "Настройки" };
  expect(islandShowsNoticeCopy("notice", failure, "Привет")).toBe(true);
  expect(islandShowsNoticeCopy("notice", action, "Привет")).toBe(true);
  expect(islandShowsNoticeCopy("notice", info, "Привет")).toBe(false);
  expect(islandShowsNoticeCopy("notice", failure, "  ")).toBe(false);
  expect(islandShowsNoticeCopy("notice", failure, null)).toBe(false);
  expect(islandShowsNoticeCopy("done", failure, "Привет")).toBe(false);
  expect(islandShowsNoticeCopy("notice", null, "Привет")).toBe(false);
});
