import { describe, expect, it } from "bun:test";
import type { HistoryEntry } from "../../lib/store";
import {
  buildRecordAttachmentsContext,
  formatChatAttachmentMeta,
  formatChatAttachmentTitle,
  historyEntryToAttachment,
} from "./chatContext";

function historyEntry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: "entry-1",
    timestamp: "2026-07-05T10:00:00.000Z",
    duration: 62,
    raw: "сырой текст",
    cleaned: "Очищенный текст записи",
    source: "voice",
    status: "completed",
    ...overrides,
  };
}

describe("record attachments", () => {
  it("turns a history entry into a truncated attachment", () => {
    const attachment = historyEntryToAttachment(historyEntry({ fileName: "call.m4a" }));
    expect(attachment?.entryId).toBe("entry-1");
    expect(attachment?.durationSec).toBe(62);
    expect(attachment?.source).toBe("voice");
    expect(attachment?.fileName).toBe("call.m4a");
    expect(attachment?.text).toBe("Очищенный текст записи");
  });

  it("joins speaker segments", () => {
    const attachment = historyEntryToAttachment(
      historyEntry({
        mode: "speakers",
        segments: [
          { speakerId: "a", start: 0, end: 1, speakerLabel: "Анна", text: "Привет" },
          { speakerId: "b", start: 1, end: 2, speakerLabel: "Борис", text: "Здравствуй" },
        ],
      }),
    );
    expect(attachment?.text).toBe("Анна: Привет\nБорис: Здравствуй");
  });

  it("returns null for an entry without text", () => {
    expect(historyEntryToAttachment(historyEntry({ cleaned: "", raw: "" }))).toBeNull();
  });

  it("formats the chip label and meta with time, duration and source", () => {
    const attachment = historyEntryToAttachment(historyEntry());
    expect(attachment).not.toBeNull();
    if (!attachment) return;

    expect(formatChatAttachmentTitle(attachment, "ru")).toContain("05.07");
    expect(formatChatAttachmentMeta(attachment, "ru")).toContain("1 мин 2 с");
    expect(formatChatAttachmentMeta(attachment, "ru")).toContain("голос");
    expect(formatChatAttachmentMeta(attachment, "en")).toContain("voice");
  });

  it("puts the file name into the chip meta", () => {
    const attachment = historyEntryToAttachment(historyEntry({ fileName: "call.m4a" }));
    expect(attachment).not.toBeNull();
    if (!attachment) return;

    const meta = formatChatAttachmentMeta(attachment, "ru");
    expect(meta.startsWith("call.m4a · ")).toBe(true);
    expect(formatChatAttachmentTitle(attachment, "ru")).not.toContain("call.m4a");
  });
});

describe("attached record context", () => {
  it("builds a citation block that continues after history sources", () => {
    const attachment = historyEntryToAttachment(historyEntry());
    expect(attachment).not.toBeNull();
    if (!attachment) return;

    const context = buildRecordAttachmentsContext([attachment], "ru", 2);
    expect(context.contextText).toContain("[3]");
    expect(context.contextText).toContain("Очищенный текст записи");
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0]?.index).toBe(3);
    expect(context.sources[0]?.title.startsWith("[3]")).toBe(true);
  });

  it("returns no context for an empty list", () => {
    expect(buildRecordAttachmentsContext([], "ru")).toEqual({ sources: [] });
  });
});
