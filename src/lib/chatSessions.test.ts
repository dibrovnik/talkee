import { describe, expect, it } from "bun:test";

import {
  CHAT_ATTACHMENT_TEXT_CHARS,
  CHAT_CONTEXT_TOKEN_BUDGET,
  CHAT_MAX_ATTACHMENTS,
  type ChatRecordAttachment,
  type ChatSession,
  type ChatSessionMessage,
  createChatSession,
  deriveChatSessionTitle,
  estimateChatContextUsage,
  estimateChatTokens,
  formatChatTokenCount,
  legacyMessagesToChatSession,
  normalizeChatSession,
  sortChatSessions,
  truncateChatAttachmentText,
  upsertChatSession,
} from "./chatSessions";

function message(role: ChatSessionMessage["role"], text: string, createdAt: number) {
  return { id: `${role}-${createdAt}`, role, text, createdAt };
}

function attachment(entryId: string, text: string): ChatRecordAttachment {
  return {
    entryId,
    timestamp: "2026-07-05T10:00:00.000Z",
    durationSec: 62,
    source: "voice",
    text,
  };
}

function session(id: string, updatedAt: number, title = ""): ChatSession {
  return {
    id,
    title,
    createdAt: updatedAt,
    updatedAt,
    messages: [],
    attachments: [],
  };
}

describe("chat session titles", () => {
  it("derives a one-line title from the first user message", () => {
    expect(deriveChatSessionTitle("  Созвон   по   продукту \n и задачи ")).toBe(
      "Созвон по продукту и задачи",
    );
  });

  it("strips markdown markers and code fences", () => {
    expect(deriveChatSessionTitle("## Итоги\n```ts\nconst x = 1;\n```")).toBe("Итоги");
  });

  it("cuts long titles on a word boundary with an ellipsis", () => {
    const title = deriveChatSessionTitle(
      "Проанализируй записи транскрибации за сегодня и выдели основные темы, решения и задачи",
      32,
    );
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(32);
    expect(title).not.toContain("  ");
  });

  it("returns an empty title for empty input", () => {
    expect(deriveChatSessionTitle("   \n ")).toBe("");
  });
});

describe("chat context usage", () => {
  it("estimates tokens as characters over four", () => {
    expect(estimateChatTokens("")).toBe(0);
    expect(estimateChatTokens("1234")).toBe(1);
    expect(estimateChatTokens("12345")).toBe(2);
  });

  it("formats token counts for the meter", () => {
    expect(formatChatTokenCount(0)).toBe("0");
    expect(formatChatTokenCount(950)).toBe("950");
    expect(formatChatTokenCount(2900)).toBe("2.9k");
    expect(formatChatTokenCount(16_000)).toBe("16k");
  });

  it("counts attachments, the system prompt and only the recent window of messages", () => {
    const messages = Array.from({ length: 30 }, (_, index) =>
      message("user", "x".repeat(400), index),
    );
    const usage = estimateChatContextUsage({
      messages,
      attachments: [attachment("one", "y".repeat(1600))],
      extraText: "z".repeat(400),
    });

    expect(usage.budget).toBe(CHAT_CONTEXT_TOKEN_BUDGET);
    // 12 recent messages (400 chars each) + attachment + prompt, divided by four.
    expect(usage.tokens).toBe(Math.ceil((12 * 416 + 1600 + 80 + 400) / 4));
    expect(usage.percent).toBeLessThan(100);
  });

  it("reports over-budget context above 100 percent", () => {
    const usage = estimateChatContextUsage({
      messages: [message("user", "x".repeat(CHAT_CONTEXT_TOKEN_BUDGET * 4 * 2), 0)],
      attachments: [],
    });
    expect(usage.percent).toBeGreaterThan(100);
  });
});

describe("chat session normalisation", () => {
  it("keeps valid messages and drops malformed ones", () => {
    const normalized = normalizeChatSession({
      id: "chat-1",
      title: "  Тема  ",
      createdAt: 10,
      updatedAt: 20,
      messages: [
        { id: "m1", role: "user", text: "Привет", createdAt: 11 },
        { id: "m2", role: "assistant", text: "Ответ", durationMs: 1200 },
        { role: "system", text: "skip" },
        "garbage",
      ],
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.title).toBe("Тема");
    expect(normalized?.messages).toHaveLength(2);
    expect(normalized?.messages[1]?.durationMs).toBe(1200);
    expect(normalized?.messages[1]?.createdAt).toBe(20);
  });

  it("clamps attachments to the limit and truncates their text", () => {
    const normalized = normalizeChatSession({
      id: "chat-1",
      messages: [],
      attachments: Array.from({ length: 6 }, (_, index) =>
        attachment(`entry-${index}`, "word ".repeat(1000)),
      ),
    });

    expect(normalized?.attachments).toHaveLength(CHAT_MAX_ATTACHMENTS);
    expect(normalized?.attachments[0]?.text.length).toBeLessThanOrEqual(
      CHAT_ATTACHMENT_TEXT_CHARS + 1,
    );
  });

  it("rejects values without an id", () => {
    expect(normalizeChatSession({ messages: [] })).toBeNull();
    expect(normalizeChatSession(null)).toBeNull();
    expect(normalizeChatSession("chat")).toBeNull();
  });

  it("truncates long attachment snapshots", () => {
    const text = truncateChatAttachmentText("a".repeat(CHAT_ATTACHMENT_TEXT_CHARS + 10));
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBe(CHAT_ATTACHMENT_TEXT_CHARS + 1);
  });
});

describe("chat session ordering", () => {
  it("sorts newest updates first", () => {
    const sorted = sortChatSessions([session("a", 10), session("c", 30), session("b", 20)]);
    expect(sorted.map((item) => item.id)).toEqual(["c", "b", "a"]);
  });

  it("upserts an existing session without duplicating it", () => {
    const existing = [session("a", 10, "Старое"), session("b", 20)];
    const next = upsertChatSession(existing, { ...session("a", 40, "Новое") });
    expect(next.map((item) => item.id)).toEqual(["a", "b"]);
    expect(next[0]?.title).toBe("Новое");
  });

  it("creates an untitled empty session", () => {
    const created = createChatSession(1234);
    expect(created.title).toBe("");
    expect(created.createdAt).toBe(1234);
    expect(created.messages).toEqual([]);
    expect(created.attachments).toEqual([]);
  });
});

describe("legacy chat migration", () => {
  it("imports the old message list into a titled session", () => {
    const migrated = legacyMessagesToChatSession(
      [
        { id: "old-1", role: "user", text: "Что обсуждали на созвоне?" },
        { id: "old-2", role: "assistant", text: "Обсуждали релиз.", durationMs: 900 },
      ],
      1_000,
    );

    expect(migrated?.id.startsWith("legacy-")).toBe(true);
    expect(migrated?.title).toBe("Что обсуждали на созвоне?");
    expect(migrated?.messages).toHaveLength(2);
    expect(migrated?.messages[0]?.createdAt).toBe(1_000);
    expect(migrated?.messages[1]?.createdAt).toBe(1_001);
    expect(migrated?.attachments).toEqual([]);
  });

  it("keeps stored sources on migrated assistant messages", () => {
    const migrated = legacyMessagesToChatSession(
      [
        { id: "old-1", role: "user", text: "Последняя запись" },
        {
          id: "old-2",
          role: "assistant",
          text: "Вот запись.",
          sources: [
            {
              entryId: "entry-1",
              index: 1,
              title: "[1] 05.07.2026, 10:00",
              meta: "источник: голос",
              preview: "Текст",
            },
          ],
        },
      ],
      5_000,
    );

    expect(migrated?.messages[1]?.sources).toHaveLength(1);
    expect(migrated?.messages[1]?.sources?.[0]?.entryId).toBe("entry-1");
  });

  it("ignores empty or malformed legacy values", () => {
    expect(legacyMessagesToChatSession([], 1)).toBeNull();
    expect(legacyMessagesToChatSession(null, 1)).toBeNull();
    expect(legacyMessagesToChatSession([{ role: "system", text: "x" }], 1)).toBeNull();
  });
});
