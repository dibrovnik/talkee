import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IslandPresentation } from "./IslandPresentation";

const props = {
  anchor: { notchWidth: 199, notchHeight: 32 },
  cleanupEnabled: true,
  elapsedMs: 12_000,
  tickerText: "",
  tickerLive: false,
};

/** Rendering the island reads the reduced-motion preference once. */
function renderIsland(overrides: Record<string, unknown>): string {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { matchMedia: () => ({ matches: true }) },
    });
    return renderToStaticMarkup(
      createElement(IslandPresentation, { ...props, ...overrides } as never),
    );
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("a failed-paste notice shows the reason, the copy fallback and the action", () => {
  const html = renderIsland({
    state: "notice",
    notice: {
      message: "Не удалось вставить текст автоматически: нет доступа к активному окну.",
      tone: "error",
      actionLabel: "Настройки",
      actionTab: null,
    },
    copyText: "Привет! Это пример расшифровки Talkee.",
  });

  expect(html).toContain("Не удалось вставить текст автоматически");
  expect(html).toContain("Скопировать");
  expect(html).toContain("Настройки");
});

test("a notice without a transcript keeps its action but hides the copy fallback", () => {
  const html = renderIsland({
    state: "notice",
    notice: { message: "Модель ещё не скачана", tone: "info", actionLabel: "Настройки" },
    copyText: null,
  });

  expect(html).toContain("Модель ещё не скачана");
  expect(html).toContain("Настройки");
  expect(html).not.toContain("Скопировать");
});

test("the done state pairs the green check with a copy action when text exists", () => {
  const withCopy = renderIsland({ state: "done", notice: null, copyText: "Привет" });
  expect(withCopy).toContain('aria-label="Вставлено"');
  expect(withCopy).toContain("Скопировать");

  const withoutCopy = renderIsland({ state: "done", notice: null, copyText: "  " });
  expect(withoutCopy).toContain('aria-label="Вставлено"');
  expect(withoutCopy).not.toContain("Скопировать");
});
