/**
 * Context helpers for the chat workspace.
 *
 * Attached records are turned into the same `[n] date; source: ...` blocks the
 * history search already produces, so the model sees one citation format and
 * the answer can be checked against the record chips.
 */

import {
  CHAT_ATTACHMENT_TEXT_CHARS,
  type ChatRecordAttachment,
  type ChatRecordSource,
  truncateChatAttachmentText,
} from "../../lib/chatSessions";
import type { DevChatHistorySource } from "../../lib/devChatHistoryContext";
import type { HistoryEntry } from "../../lib/store";
import { formatDurationMs } from "../../lib/utils";

export type ChatUiLanguage = "ru" | "en";

export interface RecordContext {
  contextText?: string;
  sources: DevChatHistorySource[];
}

export function chatRecordSourceLabel(source: ChatRecordSource, lang: ChatUiLanguage): string {
  if (lang === "en") {
    if (source === "file") return "file";
    if (source === "call") return "call";
    if (source === "liveTranslation") return "translation";
    return "voice";
  }

  if (source === "file") return "файл";
  if (source === "call") return "созвон";
  if (source === "liveTranslation") return "перевод";
  return "голос";
}

export function formatChatRecordDate(timestamp: string, lang: ChatUiLanguage): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;

  return date.toLocaleString(lang === "en" ? "en-US" : "ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Chip title: the record time, so every chip carries when it was recorded. */
export function formatChatAttachmentTitle(
  attachment: ChatRecordAttachment,
  lang: ChatUiLanguage,
): string {
  return formatChatRecordDate(attachment.timestamp, lang);
}

/** Chip meta line: file name when there is one, then duration and source. */
export function formatChatAttachmentMeta(
  attachment: ChatRecordAttachment,
  lang: ChatUiLanguage,
): string {
  const parts: string[] = [];
  if (attachment.fileName) {
    parts.push(attachment.fileName);
  }
  if (attachment.durationSec > 0) {
    parts.push(formatDurationMs(attachment.durationSec * 1000, lang));
  }
  parts.push(chatRecordSourceLabel(attachment.source, lang));
  return parts.join(" · ");
}

export function historyEntryText(entry: HistoryEntry): string {
  if (entry.mode === "speakers" && entry.segments?.length) {
    return entry.segments
      .map((segment) => `${segment.speakerLabel}: ${segment.text}`)
      .join("\n")
      .trim();
  }

  return (entry.cleaned || entry.raw || "").trim();
}

export function historyEntryToAttachment(entry: HistoryEntry): ChatRecordAttachment | null {
  const text = historyEntryText(entry);
  if (!text) return null;

  const source: ChatRecordSource =
    entry.source === "file" || entry.source === "call" || entry.source === "liveTranslation"
      ? entry.source
      : "voice";

  return {
    entryId: entry.id,
    timestamp: entry.timestamp,
    durationSec: Math.max(0, entry.duration),
    source,
    fileName: entry.fileName?.trim() || undefined,
    text: truncateChatAttachmentText(text),
  };
}

export function attachmentToSource(
  attachment: ChatRecordAttachment,
  index: number,
  lang: ChatUiLanguage,
): DevChatHistorySource {
  const date = formatChatRecordDate(attachment.timestamp, lang);
  const source = chatRecordSourceLabel(attachment.source, lang);
  const duration =
    attachment.durationSec > 0
      ? `${lang === "en" ? "duration" : "длительность"}: ${formatDurationMs(
          attachment.durationSec * 1000,
          lang,
        )}`
      : "";
  const file = attachment.fileName ? `${attachment.fileName}; ` : "";
  const preview =
    attachment.text.length > 180
      ? `${attachment.text.slice(0, 180).trimEnd()}...`
      : attachment.text;

  return {
    entryId: attachment.entryId,
    index,
    title: `[${index}] ${date}`,
    meta: `${file}${lang === "en" ? "source" : "источник"}: ${source}${duration ? `; ${duration}` : ""}`,
    preview,
  };
}

/**
 * Builds the prompt block for the records the user attached. `startIndex` lets
 * the numbering continue after history-search sources so citations stay unique.
 */
export function buildRecordAttachmentsContext(
  attachments: ChatRecordAttachment[],
  lang: ChatUiLanguage,
  startIndex: number = 0,
): RecordContext {
  if (attachments.length === 0) return { sources: [] };

  const intro =
    lang === "en"
      ? "Context from records the user attached to this chat. Use them as the source for the answer and cite their numbers in square brackets."
      : "Контекст из записей, которые пользователь прикрепил к этому чату. Используй их как источник ответа и указывай их номера в квадратных скобках.";

  const blocks = attachments.map((attachment, offset) => {
    const index = startIndex + offset + 1;
    const date = formatChatRecordDate(attachment.timestamp, lang);
    const source = chatRecordSourceLabel(attachment.source, lang);
    const duration =
      attachment.durationSec > 0
        ? `; ${lang === "en" ? "duration" : "длительность"}: ${formatDurationMs(
            attachment.durationSec * 1000,
            lang,
          )}`
        : "";
    const text =
      attachment.text.length > CHAT_ATTACHMENT_TEXT_CHARS
        ? `${attachment.text.slice(0, CHAT_ATTACHMENT_TEXT_CHARS).trimEnd()}...`
        : attachment.text;

    return `\n[${index}] ${date}; ${lang === "en" ? "source" : "источник"}: ${source}${duration}\n${text}`;
  });

  return {
    contextText: [intro, ...blocks].join("\n"),
    sources: attachments.map((attachment, offset) =>
      attachmentToSource(attachment, startIndex + offset + 1, lang),
    ),
  };
}
