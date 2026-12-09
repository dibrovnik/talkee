/**
 * Translation intent detection for the chat.
 *
 * A user message like «переведи на английский: ...» is answered by the
 * translation flow instead of the general chat model, so the configured
 * translation adapter and target language are honoured.
 */

import { LANGUAGES } from "../../config/languages";

export interface ChatTranslationRequest {
  text: string;
  targetLanguage?: string;
}

/** The shape translation helpers need; kept structural to avoid a UI import. */
export interface ChatTranslationMessage {
  role: "user" | "assistant";
  text: string;
}

const TRANSLATION_INTENT_PATTERN =
  /^\s*(?:(?:привет|здравствуй|здравствуйте|добрый\s+день|доброе\s+утро|добрый\s+вечер|hi|hello|hey)[,!.]?\s*)?(?:(?:пожалуйста|please)[,.]?\s*)?(?:(?:можешь|можно|надо|нужно|помоги)\s+)?(?:мне\s+)?(?:переведи|перевести|сделай\s+перевод|translate)(?:$|[\s:,.!?'"»”])/i;
const TRANSLATION_REFERENCE_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:этот текст|последнее сообщение|предыдущее сообщение|прошлое сообщение|последний ответ|предыдущий ответ|last message|previous message|last response|previous response|это|этот|его|this|it|that)(?=$|[^\p{L}\p{N}])/iu;
const COMMON_LANGUAGE_ALIASES: Record<string, string[]> = {
  en: ["английский", "английскии", "англ", "english"],
  ru: ["русский", "русскии", "рус", "russian"],
  es: ["испанский", "испанскии", "испан", "spanish", "espanol"],
  fr: ["французский", "французскии", "франц", "french", "francais"],
  de: ["немецкий", "немецкии", "нем", "german", "deutsch"],
  it: ["итальянский", "итальянскии", "итал", "italian", "italiano"],
  pt: ["португальский", "португальскии", "portuguese", "portugues"],
  zh: ["китайский", "китайскии", "chinese", "中文"],
  ja: ["японский", "японскии", "japanese"],
  ko: ["корейский", "корейскии", "korean"],
  uk: ["украинский", "украинскии", "ukrainian"],
  kk: ["казахский", "казахскии", "қазақша", "kazakh"],
  tr: ["турецкий", "турецкии", "turkish", "turkce"],
};

function normalizeTextToken(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ё/g, "е")
    .toLocaleLowerCase("ru-RU")
    .replace(/[^a-zа-я0-9]+/g, " ")
    .trim();
}

function textContainsLanguageAlias(text: string, alias: string): boolean {
  if (alias.length <= 2) {
    return text.split(/\s+/).includes(alias);
  }

  return text.includes(alias);
}

function resolveLanguageCodeFromText(text: string): string | null {
  const normalized = normalizeTextToken(text);
  if (!normalized) return null;

  for (const [code, aliases] of Object.entries(COMMON_LANGUAGE_ALIASES)) {
    if (aliases.some((alias) => textContainsLanguageAlias(normalized, normalizeTextToken(alias)))) {
      return code;
    }
  }

  for (const language of LANGUAGES) {
    if (language.code === "auto") continue;
    const aliases = [language.code, language.name, language.native]
      .map(normalizeTextToken)
      .filter(Boolean);
    if (aliases.some((alias) => textContainsLanguageAlias(normalized, alias))) {
      return language.code;
    }
  }

  return null;
}

function resolveRequestedTargetLanguage(commandText: string): string | null {
  const normalized = normalizeTextToken(commandText);
  const match = normalized.match(/(?:^|\s)(?:на|в|to|into|in)\s+(.{2,80})/);
  if (match?.[1]) {
    return resolveLanguageCodeFromText(match[1]);
  }

  return null;
}

function stripWrappedText(text: string): string {
  return text
    .trim()
    .replace(/^```[^\n]*\n?/, "")
    .replace(/```$/, "")
    .replace(/^["'«“]+/, "")
    .replace(/["'»”]+$/, "")
    .trim();
}

function stripLeadingTargetPhrase(text: string): string {
  return text.replace(/^(?:на|в|to|into|in)\s+\S+(?:\s+язык)?\s*/i, "").trim();
}

function stripTrailingTargetPhrase(text: string): string {
  return text.replace(/\s+(?:на|в|to|into|in)\s+\S+(?:\s+язык)?\s*$/i, "").trim();
}

function stripTranslationCommandPrefix(text: string): string {
  return text
    .replace(
      /^\s*(?:(?:привет|здравствуй|здравствуйте|добрый\s+день|доброе\s+утро|добрый\s+вечер|hi|hello|hey)[,!.]?\s*)?(?:(?:пожалуйста|please)[,.]?\s*)?(?:(?:можешь|можно|надо|нужно|помоги)\s+)?(?:мне\s+)?(?:переведи|перевести|сделай\s+перевод|translate)(?:\s+(?:этот|следующий|данный|this|the following)?\s*(?:текст|сообщение|фразу|предложение|message|text|phrase|sentence))?/i,
      "",
    )
    .trim();
}

function extractExplicitTranslationText(text: string): string | null {
  const trimmed = text.trim();
  const fenceMatch = /```[^\n]*\n([\s\S]*?)```/.exec(trimmed);
  if (fenceMatch?.[1]) {
    return stripWrappedText(fenceMatch[1]);
  }

  const separatorIndex = trimmed.search(/[:：]/);
  if (separatorIndex >= 0 && separatorIndex < 280) {
    const sourceText = stripWrappedText(trimmed.slice(separatorIndex + 1));
    return sourceText || null;
  }

  const lines = trimmed.split(/\r?\n/);
  if (lines.length > 1 && TRANSLATION_INTENT_PATTERN.test(lines[0] ?? "")) {
    const sourceText = stripWrappedText(lines.slice(1).join("\n"));
    if (sourceText) return sourceText;
  }

  const candidate = stripWrappedText(
    stripTrailingTargetPhrase(
      stripLeadingTargetPhrase(stripTranslationCommandPrefix(trimmed)),
    ).replace(/^[:：,.;—-]+/, ""),
  );
  if (!candidate || TRANSLATION_REFERENCE_PATTERN.test(candidate)) {
    return null;
  }

  return candidate;
}

function lastMessageText(messages: ChatTranslationMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = messages[index]?.text.trim();
    if (text) return text;
  }

  return null;
}

export function detectChatTranslationRequest(
  latestUserText: string,
  previousMessages: ChatTranslationMessage[],
): ChatTranslationRequest | null {
  const trimmed = latestUserText.trim();
  if (!TRANSLATION_INTENT_PATTERN.test(trimmed)) {
    return null;
  }

  const instructionSegment = trimmed.split(/[:：\n]/, 1)[0] ?? trimmed;
  const targetLanguage = resolveRequestedTargetLanguage(instructionSegment) ?? undefined;
  const explicitText = extractExplicitTranslationText(trimmed);
  if (explicitText) {
    return { text: explicitText, targetLanguage };
  }

  if (TRANSLATION_REFERENCE_PATTERN.test(trimmed)) {
    const previousText = lastMessageText(previousMessages);
    if (previousText) {
      return { text: previousText, targetLanguage };
    }
  }

  return null;
}
