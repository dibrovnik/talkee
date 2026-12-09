/**
 * Chat workspace sessions.
 *
 * A session is one conversation: its messages, the records the user attached as
 * context and a title derived from the first user message. Sessions live in
 * IndexedDB (`talkee-chat-sessions`); when IndexedDB is unavailable — or a
 * write fails — the module falls back to localStorage with the same shape.
 *
 * The previous chat kept a single message list in the `talkee-dev-chat`
 * database. `migrateLegacyChatMessages` imports that list into the first
 * session once, so nothing written before the workspace existed is lost.
 */

import type { DevChatHistorySource } from "./devChatHistoryContext";

export type ChatMessageRole = "user" | "assistant";
export type ChatRecordSource = "voice" | "file" | "call" | "liveTranslation";

export interface ChatSessionMessage {
  id: string;
  role: ChatMessageRole;
  text: string;
  /** Epoch milliseconds; used for ordering and the message timestamp. */
  createdAt: number;
  durationMs?: number;
  sources?: DevChatHistorySource[];
}

/** A transcription record attached to the session as prompt context. */
export interface ChatRecordAttachment {
  entryId: string;
  timestamp: string;
  durationSec: number;
  source: ChatRecordSource;
  fileName?: string;
  /** Snapshot of the record text (truncated), so the context survives deletion. */
  text: string;
}

export interface ChatSession {
  id: string;
  /** Empty until the first user message; the UI shows a placeholder. */
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatSessionMessage[];
  attachments: ChatRecordAttachment[];
}

export interface ChatSessionsSnapshot {
  sessions: ChatSession[];
  activeSessionId: string | null;
}

export interface ChatContextUsage {
  tokens: number;
  budget: number;
  /** Rounded percentage of the budget; may exceed 100 when over budget. */
  percent: number;
}

export const CHAT_MAX_ATTACHMENTS = 3;
export const CHAT_ATTACHMENT_TEXT_CHARS = 1600;
/** Display budget for the meter; the engine map-reduces long input on its own. */
export const CHAT_CONTEXT_TOKEN_BUDGET = 16_000;
export const CHAT_CONTEXT_WINDOW_MESSAGES = 12;
export const CHAT_SESSION_TITLE_CHARS = 52;

const SESSIONS_DB_NAME = "talkee-chat-sessions";
const SESSIONS_DB_VERSION = 1;
const SESSIONS_STORE_NAME = "sessions";
const SESSIONS_FALLBACK_KEY = "talkee-chat-sessions-v1";
const ACTIVE_SESSION_KEY = "talkee-chat-active-session";
const LEGACY_DB_NAME = "talkee-dev-chat";
const LEGACY_DB_VERSION = 1;
const LEGACY_STORE_NAME = "state";
const LEGACY_MESSAGES_KEY = "messages";
const LEGACY_MIGRATION_KEY = "talkee-chat-legacy-migrated";

function newChatId(prefix: string): string {
  const uuid =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  return `${prefix}-${uuid}`;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Collapses whitespace/markdown noise and cuts on a word boundary. */
export function deriveChatSessionTitle(
  text: string,
  maxChars: number = CHAT_SESSION_TITLE_CHARS,
): string {
  const normalized = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  if (normalized.length <= maxChars) return normalized;

  const head = normalized.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = head.lastIndexOf(" ");
  const cut = (lastSpace > maxChars * 0.5 ? head.slice(0, lastSpace) : head).trimEnd();
  return `${cut}…`;
}

/** Rough token estimate: four characters per token, the usual Latin/Russian mix. */
export function estimateChatTokens(text: string): number {
  const length = text.trim().length;
  return length === 0 ? 0 : Math.ceil(length / 4);
}

export function formatChatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1000) return String(Math.round(value));
  if (value < 10_000) return `${(value / 1000).toFixed(1)}k`;
  return `${Math.round(value / 1000)}k`;
}

/**
 * Mirror of what actually reaches the model: the system prompt, the attached
 * record snapshots and the last {@link CHAT_CONTEXT_WINDOW_MESSAGES} messages.
 */
export function estimateChatContextUsage(input: {
  messages: ChatSessionMessage[];
  attachments: ChatRecordAttachment[];
  extraText?: string;
}): ChatContextUsage {
  const recent = input.messages.slice(-CHAT_CONTEXT_WINDOW_MESSAGES);
  const chars =
    recent.reduce((sum, message) => sum + message.text.length + 16, 0) +
    input.attachments.reduce((sum, attachment) => sum + attachment.text.length + 80, 0) +
    (input.extraText?.length ?? 0);
  const tokens = Math.ceil(chars / 4);

  return {
    tokens,
    budget: CHAT_CONTEXT_TOKEN_BUDGET,
    percent: Math.round((tokens / CHAT_CONTEXT_TOKEN_BUDGET) * 100),
  };
}

export function createChatSession(now: number = Date.now()): ChatSession {
  return {
    id: newChatId("chat"),
    title: "",
    createdAt: now,
    updatedAt: now,
    messages: [],
    attachments: [],
  };
}

export function truncateChatAttachmentText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= CHAT_ATTACHMENT_TEXT_CHARS) return trimmed;
  return `${trimmed.slice(0, CHAT_ATTACHMENT_TEXT_CHARS).trimEnd()}…`;
}

export function sortChatSessions(sessions: ChatSession[]): ChatSession[] {
  return [...sessions].sort(
    (first, second) => second.updatedAt - first.updatedAt || second.createdAt - first.createdAt,
  );
}

export function upsertChatSession(sessions: ChatSession[], session: ChatSession): ChatSession[] {
  const next = sessions.filter((item) => item.id !== session.id);
  next.push(session);
  return sortChatSessions(next);
}

function normalizeSource(value: unknown): DevChatHistorySource | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Partial<DevChatHistorySource>;
  if (
    typeof source.entryId !== "string" ||
    typeof source.title !== "string" ||
    typeof source.meta !== "string" ||
    typeof source.preview !== "string"
  ) {
    return null;
  }

  return {
    entryId: source.entryId,
    index:
      typeof source.index === "number" && Number.isFinite(source.index) && source.index > 0
        ? source.index
        : 1,
    title: source.title,
    meta: source.meta,
    preview: source.preview,
  };
}

function normalizeMessage(value: unknown, fallbackCreatedAt: number): ChatSessionMessage | null {
  if (!value || typeof value !== "object") return null;
  const message = value as Partial<ChatSessionMessage>;
  if (
    (message.role !== "user" && message.role !== "assistant") ||
    typeof message.text !== "string"
  ) {
    return null;
  }

  const durationMs = finiteNumber(message.durationMs);
  const sources = Array.isArray(message.sources)
    ? message.sources.flatMap((source) => {
        const normalized = normalizeSource(source);
        return normalized ? [normalized] : [];
      })
    : undefined;

  return {
    id: typeof message.id === "string" && message.id.length > 0 ? message.id : newChatId("msg"),
    role: message.role,
    text: message.text,
    createdAt: finiteNumber(message.createdAt) ?? fallbackCreatedAt,
    durationMs: durationMs != null && durationMs >= 0 ? durationMs : undefined,
    sources: sources && sources.length > 0 ? sources : undefined,
  };
}

function normalizeAttachment(value: unknown): ChatRecordAttachment | null {
  if (!value || typeof value !== "object") return null;
  const attachment = value as Partial<ChatRecordAttachment>;
  if (
    typeof attachment.entryId !== "string" ||
    attachment.entryId.length === 0 ||
    typeof attachment.timestamp !== "string" ||
    typeof attachment.text !== "string" ||
    !(
      attachment.source === "voice" ||
      attachment.source === "file" ||
      attachment.source === "call" ||
      attachment.source === "liveTranslation"
    )
  ) {
    return null;
  }

  return {
    entryId: attachment.entryId,
    timestamp: attachment.timestamp,
    durationSec: Math.max(0, finiteNumber(attachment.durationSec) ?? 0),
    source: attachment.source,
    fileName:
      typeof attachment.fileName === "string" && attachment.fileName.trim().length > 0
        ? attachment.fileName.trim()
        : undefined,
    text: truncateChatAttachmentText(attachment.text),
  };
}

export function normalizeChatSession(
  value: unknown,
  fallbackCreatedAt: number = Date.now(),
): ChatSession | null {
  if (!value || typeof value !== "object") return null;
  const session = value as Partial<ChatSession>;
  if (typeof session.id !== "string" || session.id.length === 0) return null;

  const createdAt = finiteNumber(session.createdAt) ?? fallbackCreatedAt;
  const updatedAt = finiteNumber(session.updatedAt) ?? createdAt;
  const messages = Array.isArray(session.messages)
    ? session.messages.flatMap((message) => {
        const normalized = normalizeMessage(message, updatedAt);
        return normalized ? [normalized] : [];
      })
    : [];

  const attachments = Array.isArray(session.attachments)
    ? session.attachments
        .flatMap((attachment) => {
          const normalized = normalizeAttachment(attachment);
          return normalized ? [normalized] : [];
        })
        .slice(0, CHAT_MAX_ATTACHMENTS)
    : [];

  return {
    id: session.id,
    title: typeof session.title === "string" ? session.title.trim() : "",
    createdAt,
    updatedAt,
    messages,
    attachments,
  };
}

/**
 * Imports the old single message list into a session. Legacy messages carry no
 * timestamps, so the array order is preserved with one millisecond steps.
 */
export function legacyMessagesToChatSession(
  value: unknown,
  now: number = Date.now(),
): ChatSession | null {
  if (!Array.isArray(value)) return null;

  const messages = value.flatMap((message, index) => {
    const normalized = normalizeMessage(message, now + index);
    return normalized ? [normalized] : [];
  });
  if (messages.length === 0) return null;

  const firstUserMessage = messages.find((message) => message.role === "user");
  return {
    id: newChatId("legacy"),
    title: deriveChatSessionTitle(firstUserMessage?.text ?? messages[0]?.text ?? ""),
    createdAt: messages[0]?.createdAt ?? now,
    updatedAt: messages[messages.length - 1]?.createdAt ?? now,
    messages,
    attachments: [],
  };
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionToPromise(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openSessionsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SESSIONS_DB_NAME, SESSIONS_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SESSIONS_STORE_NAME)) {
        db.createObjectStore(SESSIONS_STORE_NAME, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(new Error("IndexedDB is blocked by another window"));
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
}

async function readIndexedDbSessions(): Promise<unknown[]> {
  const db = await openSessionsDb();
  try {
    const transaction = db.transaction(SESSIONS_STORE_NAME, "readonly");
    return await requestToPromise<unknown[]>(transaction.objectStore(SESSIONS_STORE_NAME).getAll());
  } finally {
    db.close();
  }
}

async function writeIndexedDbSession(session: ChatSession): Promise<void> {
  const db = await openSessionsDb();
  try {
    const transaction = db.transaction(SESSIONS_STORE_NAME, "readwrite");
    transaction.objectStore(SESSIONS_STORE_NAME).put(session);
    await transactionToPromise(transaction);
  } finally {
    db.close();
  }
}

async function deleteIndexedDbSession(id: string): Promise<void> {
  const db = await openSessionsDb();
  try {
    const transaction = db.transaction(SESSIONS_STORE_NAME, "readwrite");
    transaction.objectStore(SESSIONS_STORE_NAME).delete(id);
    await transactionToPromise(transaction);
  } finally {
    db.close();
  }
}

function readFallbackSessions(): unknown[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SESSIONS_FALLBACK_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeFallbackSessions(sessions: ChatSession[]): void {
  try {
    localStorage.setItem(SESSIONS_FALLBACK_KEY, JSON.stringify(sessions));
  } catch {
    // Storage full or unavailable; the in-memory session still renders.
  }
}

function writeFallbackSession(session: ChatSession): void {
  const normalized = normalizeChatSession(session);
  if (!normalized) return;
  const sessions = readFallbackSessions().flatMap((value) => {
    const existing = normalizeChatSession(value);
    return existing ? [existing] : [];
  });
  writeFallbackSessions(upsertChatSession(sessions, normalized));
}

function deleteFallbackSession(id: string): void {
  const remaining = readFallbackSessions().flatMap((value) => {
    const existing = normalizeChatSession(value);
    return existing && existing.id !== id ? [existing] : [];
  });
  writeFallbackSessions(remaining);
}

function normalizeSessionList(values: unknown[]): ChatSession[] {
  return sortChatSessions(
    values.flatMap((value) => {
      const session = normalizeChatSession(value);
      return session ? [session] : [];
    }),
  );
}

async function readAllChatSessions(): Promise<ChatSession[]> {
  try {
    return normalizeSessionList(await readIndexedDbSessions());
  } catch {
    return normalizeSessionList(readFallbackSessions());
  }
}

export async function saveChatSession(session: ChatSession): Promise<void> {
  const normalized = normalizeChatSession(session);
  if (!normalized) return;

  try {
    await writeIndexedDbSession(normalized);
  } catch {
    writeFallbackSession(normalized);
  }
}

export async function deleteChatSession(id: string): Promise<void> {
  try {
    await deleteIndexedDbSession(id);
  } catch {
    deleteFallbackSession(id);
  }
}

function readStoredActiveSessionId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_SESSION_KEY);
  } catch {
    return null;
  }
}

export async function saveActiveChatSessionId(id: string | null): Promise<void> {
  try {
    if (id) {
      localStorage.setItem(ACTIVE_SESSION_KEY, id);
    } else {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
    }
  } catch {
    // Active selection is a convenience; losing it only reopens the latest chat.
  }
}

async function legacyDatabaseExists(): Promise<boolean | null> {
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>;
  };
  if (typeof factory.databases !== "function") return null;

  try {
    const databases = await factory.databases();
    return databases.some((database) => database.name === LEGACY_DB_NAME);
  } catch {
    return null;
  }
}

async function readLegacyMessages(): Promise<unknown> {
  if (typeof indexedDB === "undefined") return undefined;

  const exists = await legacyDatabaseExists();
  if (exists === false) return undefined;

  return new Promise<unknown>((resolve) => {
    const request = indexedDB.open(LEGACY_DB_NAME, LEGACY_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LEGACY_STORE_NAME)) {
        db.createObjectStore(LEGACY_STORE_NAME);
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      try {
        if (!db.objectStoreNames.contains(LEGACY_STORE_NAME)) {
          resolve(undefined);
          return;
        }
        const transaction = db.transaction(LEGACY_STORE_NAME, "readonly");
        const messagesRequest = transaction.objectStore(LEGACY_STORE_NAME).get(LEGACY_MESSAGES_KEY);
        messagesRequest.onsuccess = () => resolve(messagesRequest.result);
        messagesRequest.onerror = () => resolve(undefined);
      } finally {
        db.close();
      }
    };

    request.onblocked = () => resolve(undefined);
    request.onerror = () => resolve(undefined);
  });
}

function markLegacyMigrationDone(): void {
  try {
    localStorage.setItem(LEGACY_MIGRATION_KEY, "1");
  } catch {
    // Without the flag the migration simply checks the (now empty) legacy key again.
  }
}

async function migrateLegacyChatMessages(): Promise<ChatSession[]> {
  try {
    if (localStorage.getItem(LEGACY_MIGRATION_KEY) === "1") return [];
  } catch {
    // Treat an unreadable flag as "not migrated yet".
  }

  let session: ChatSession | null = null;
  try {
    session = legacyMessagesToChatSession(await readLegacyMessages());
  } catch {
    session = null;
  }

  markLegacyMigrationDone();
  if (!session) return [];

  await saveChatSession(session);
  return [session];
}

/**
 * Loads every session, imports the legacy message list on first run and picks
 * the last active session (falling back to the most recently updated one).
 */
export async function loadChatSessions(): Promise<ChatSessionsSnapshot> {
  let sessions = await readAllChatSessions();
  if (sessions.length === 0) {
    sessions = await migrateLegacyChatMessages();
  }

  const sorted = sortChatSessions(sessions);
  const storedActiveId = readStoredActiveSessionId();
  const activeSessionId = sorted.some((session) => session.id === storedActiveId)
    ? storedActiveId
    : (sorted[0]?.id ?? null);

  return { sessions: sorted, activeSessionId };
}
