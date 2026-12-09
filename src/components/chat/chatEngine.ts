/**
 * Chat answer generation.
 *
 * The allowed scope is unchanged: transcription records and the user's own
 * text. The engine first answers capability and code-refusal questions locally,
 * routes explicit translation commands through the translation adapter, and
 * otherwise grounds the answer in history search plus the records attached to
 * the session.
 */

import {
  CHAT_CONTEXT_WINDOW_MESSAGES,
  type ChatRecordAttachment,
  type ChatSessionMessage,
} from "../../lib/chatSessions";
import {
  buildDevChatHistoryContext,
  type DevChatHistoryContext,
  getCachedHistorySearchIndex,
  shouldUseDevChatHistory,
} from "../../lib/devChatHistoryContext";
import {
  DEV_CHAT_LONG_TEXT_PROMPT,
  DEV_CHAT_SYSTEM_PROMPT,
  devChatCapabilitiesAnswer,
  devChatCodeRefusal,
  isDevChatCapabilitiesQuestion,
  isDevChatCodeGenerationRequest,
} from "../../lib/devChatScope";
import { embedHistoryQuery, ensureHistorySearchEmbeddings } from "../../lib/historyEmbeddings";
import type { TFunc } from "../../lib/i18n";
import { type AppSettings, getHistory, getSettings } from "../../lib/store";
import { LOCAL_TEXT_PROCESSING_LIMITS, processLongTextWithPrompt } from "../../lib/summarize";
import { translateSelectedText } from "../../windows/widget/services/selectionTranslation";
import { buildRecordAttachmentsContext } from "./chatContext";
import { detectChatTranslationRequest } from "./chatTranslation";

export type ChatRunStatus = "searching" | "thinking" | "translating";

export interface ChatGenerationInput {
  /** Conversation including the latest user message. */
  messages: ChatSessionMessage[];
  latestUserText: string;
  attachments: ChatRecordAttachment[];
  lang: "ru" | "en";
  t: TFunc;
  onStatus: (status: ChatRunStatus) => void;
}

const CONTEXT_INSTRUCTION =
  "Если в пользовательском вопросе речь об истории транскрибаций или о прикреплённых записях, используй переданный контекст. Не выдумывай записи, которых нет в контексте. Когда опираешься на запись, указывай её номер в квадратных скобках, например [1].";

function nextMessageId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function chatPayload(messages: ChatSessionMessage[]): string {
  return messages
    .slice(-CHAT_CONTEXT_WINDOW_MESSAGES)
    .map((message) => `${message.role === "user" ? "Пользователь" : "Модель"}: ${message.text}`)
    .join("\n\n");
}

function splitEmbeddedInstruction(text: string): {
  sourceText: string;
  instruction: string | null;
} {
  const match = /(?:^|\n)\s*Роль модели\s*:/i.exec(text);
  if (!match || match.index < 1000) {
    return { sourceText: text, instruction: null };
  }

  const sourceText = text.slice(0, match.index).trim();
  const instruction = text.slice(match.index).trim();
  if (sourceText.length < 1000 || instruction.length < 40) {
    return { sourceText: text, instruction: null };
  }

  return { sourceText, instruction };
}

function assistantMessage(
  text: string,
  startedAt: number,
  sources?: ChatSessionMessage["sources"],
): ChatSessionMessage {
  return {
    id: nextMessageId(),
    role: "assistant",
    text,
    createdAt: Date.now(),
    durationMs: Date.now() - startedAt,
    sources: sources && sources.length > 0 ? sources : undefined,
  };
}

/**
 * Produces the assistant turn for `latestUserText`. Throws on transport or
 * configuration errors so the caller can surface a toast and offer a retry.
 */
export async function generateChatAnswer(input: ChatGenerationInput): Promise<ChatSessionMessage> {
  const { latestUserText, attachments, lang, t, onStatus } = input;
  const contextMessages = input.messages;
  const startedAt = Date.now();

  if (isDevChatCapabilitiesQuestion(latestUserText)) {
    return assistantMessage(devChatCapabilitiesAnswer(lang), startedAt);
  }

  if (isDevChatCodeGenerationRequest(latestUserText)) {
    return assistantMessage(devChatCodeRefusal(lang), startedAt);
  }

  const translationRequest = detectChatTranslationRequest(
    latestUserText,
    contextMessages.slice(0, -1),
  );
  if (translationRequest) {
    onStatus("translating");
    const settings = await getSettings({ reload: true });
    const translationSettings: AppSettings = {
      ...settings,
      translation: {
        ...settings.translation,
        selectionTargetLanguage:
          translationRequest.targetLanguage || settings.translation.selectionTargetLanguage,
      },
    };
    const translated = await translateSelectedText({
      text: translationRequest.text,
      settings: translationSettings,
    });

    return assistantMessage(
      translated.trim() || t("widget.selectionTranslation.emptyResult"),
      startedAt,
    );
  }

  const isLongText = latestUserText.length > LOCAL_TEXT_PROCESSING_LIMITS.directChars;
  const embedded = isLongText
    ? splitEmbeddedInstruction(latestUserText)
    : { sourceText: latestUserText, instruction: null };
  let historyContext: DevChatHistoryContext = {};
  let resolvedSettings: AppSettings | null = null;

  if (!isLongText && shouldUseDevChatHistory(latestUserText)) {
    try {
      onStatus("searching");
      const [history, settings] = await Promise.all([getHistory(), getSettings({ reload: true })]);
      resolvedSettings = settings;
      const searchIndex = await getCachedHistorySearchIndex(history);
      const [embeddedIndex, queryEmbedding] = await Promise.all([
        ensureHistorySearchEmbeddings(searchIndex, settings, { maxChunks: 32 }),
        embedHistoryQuery(latestUserText, settings),
      ]);
      historyContext = buildDevChatHistoryContext(
        latestUserText,
        history,
        lang,
        embeddedIndex,
        queryEmbedding,
      );
    } catch {
      historyContext = {};
    }
  }

  if (historyContext.directAnswer) {
    return assistantMessage(historyContext.directAnswer, startedAt, historyContext.sources);
  }

  const attachmentContext = isLongText
    ? undefined
    : buildRecordAttachmentsContext(attachments, lang, historyContext.sources?.length ?? 0);
  const contextText = [historyContext.contextText, attachmentContext?.contextText]
    .filter(Boolean)
    .join("\n\n");
  const sources = [...(historyContext.sources ?? []), ...(attachmentContext?.sources ?? [])];

  onStatus("thinking");
  const nextSettings = resolvedSettings ?? (await getSettings({ reload: true }));
  const promptText = isLongText
    ? [
        DEV_CHAT_LONG_TEXT_PROMPT,
        embedded.instruction
          ? `Инструкция пользователя к большому тексту:\n${embedded.instruction}`
          : null,
      ]
        .filter(Boolean)
        .join("\n\n")
    : [DEV_CHAT_SYSTEM_PROMPT, contextText ? CONTEXT_INSTRUCTION : null]
        .filter(Boolean)
        .join("\n\n");

  const result = await processLongTextWithPrompt({
    text: isLongText
      ? embedded.sourceText
      : [contextText, `Диалог:\n${chatPayload(contextMessages)}`].filter(Boolean).join("\n\n"),
    prompt: {
      prompt: promptText,
      temperature: 0.3,
    },
    settings: nextSettings,
    noModelError: t("devChat.noModel"),
  });

  return assistantMessage(result.trim() || t("devChat.emptyResponse"), startedAt, sources);
}
