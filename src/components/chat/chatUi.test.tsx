import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DevChatTab } from "../../windows/settings/tabs/DevChatTab";
import { ChatContextMeter } from "./ChatContextMeter";
import { ChatSessionDrawer } from "./ChatSessionDrawer";
import { ChatThinking } from "./ChatThinking";
import { AIMessage } from "./smoothui/ai-message";
import { AISources } from "./smoothui/ai-sources";
import { AISuggestions } from "./smoothui/ai-suggestions";

describe("chat surface smoke render", () => {
  it("renders an assistant turn with its action row", () => {
    const markup = renderToStaticMarkup(
      <AIMessage
        copyLabel="Скопировать"
        copyText="Ответ"
        from="assistant"
        meta="1,2 с"
        onRetry={() => {}}
        retryLabel="Повторить"
      >
        <p>Ответ модели</p>
      </AIMessage>,
    );

    expect(markup).toContain("Ответ модели");
    expect(markup).toContain("Скопировать");
    expect(markup).toContain("Повторить");
    expect(markup).toContain("chat-message--assistant");
  });

  it("renders source rows with citation badges when expanded", () => {
    const markup = renderToStaticMarkup(
      <AISources
        defaultOpen
        label="Источники"
        sources={[
          {
            id: "one",
            index: 1,
            title: "[1] 05.07, 10:00",
            meta: "источник: голос",
            preview: "Текст записи",
          },
        ]}
      />,
    );

    expect(markup).toContain("Источники");
    expect(markup).toContain("05.07, 10:00");
    expect(markup).toContain("Текст записи");
  });

  it("renders suggestion chips", () => {
    const markup = renderToStaticMarkup(
      <AISuggestions
        onSelect={() => {}}
        suggestions={[{ id: "tasks", label: "Найди задачи", prompt: "Найди задачи" }]}
      />,
    );
    expect(markup).toContain("Найди задачи");
  });

  it("renders the context meter with percentage and estimate", () => {
    const markup = renderToStaticMarkup(
      <ChatContextMeter
        label="Контекст"
        usage={{ tokens: 2900, budget: 16_000, percent: 18 }}
        valueLabel="Использование контекста"
      />,
    );
    expect(markup).toContain("Контекст");
    expect(markup).toContain("18%");
    expect(markup).toContain("2.9k");
    expect(markup).toContain("16k");
  });

  it("renders the thinking indicator", () => {
    const markup = renderToStaticMarkup(<ChatThinking label="Думаю…" />);
    expect(markup).toContain('role="status"');
    expect(markup).toContain("Думаю…");
  });

  it("renders the session rail with flat session rows", () => {
    const markup = renderToStaticMarkup(
      <ChatSessionDrawer
        activeSessionId="two"
        onClose={() => {}}
        onCreate={() => {}}
        onDelete={() => {}}
        onRename={() => {}}
        onSelect={() => {}}
        open
        sessions={[
          {
            id: "one",
            title: "Первая сессия",
            createdAt: 1,
            updatedAt: 1,
            messages: [],
            attachments: [],
          },
          {
            id: "two",
            title: "",
            createdAt: 2,
            updatedAt: 2,
            messages: [],
            attachments: [],
          },
        ]}
      />,
    );

    expect(markup).toContain("chat-rail");
    expect(markup).toContain("Первая сессия");
    expect(markup).toContain("Новая сессия");
    expect(markup).toContain("chat-session--active");
    expect(markup).toContain('aria-current="true"');
  });

  it("renders the chat tab shell before sessions load", () => {
    const markup = renderToStaticMarkup(<DevChatTab isActive />);
    expect(markup).toContain("chat-header");
    expect(markup).toContain("chat-thread-scroll");
    expect(markup).toContain("chat-composer");
    expect(markup).toContain("chat-meter");
  });

  it("exposes the record picker from both the empty state and the composer", () => {
    const markup = renderToStaticMarkup(<DevChatTab isActive />);
    const triggers = markup.match(/aria-haspopup="dialog"/g) ?? [];
    expect(triggers).toHaveLength(2);
    expect(markup).toContain("Добавить запись");
  });
});
