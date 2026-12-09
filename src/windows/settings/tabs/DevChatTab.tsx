import { motion, useReducedMotion } from "motion/react";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { ChatContextMeter } from "../../../components/chat/ChatContextMeter";
import { ChatRecordPicker } from "../../../components/chat/ChatRecordPicker";
import { ChatSessionDrawer } from "../../../components/chat/ChatSessionDrawer";
import { ChatThinking } from "../../../components/chat/ChatThinking";
import {
  formatChatAttachmentMeta,
  formatChatAttachmentTitle,
  historyEntryToAttachment,
} from "../../../components/chat/chatContext";
import { type ChatRunStatus, generateChatAnswer } from "../../../components/chat/chatEngine";
import { AIConversation } from "../../../components/chat/smoothui/ai-conversation";
import { AIMessage } from "../../../components/chat/smoothui/ai-message";
import { AIPromptInput } from "../../../components/chat/smoothui/ai-prompt-input";
import { AISources } from "../../../components/chat/smoothui/ai-sources";
import { type AISuggestion, AISuggestions } from "../../../components/chat/smoothui/ai-suggestions";
import { MarkdownText } from "../../../components/MarkdownText";
import {
  CHAT_MAX_ATTACHMENTS,
  type ChatSession,
  type ChatSessionMessage,
  createChatSession,
  deleteChatSession,
  deriveChatSessionTitle,
  estimateChatContextUsage,
  loadChatSessions,
  saveActiveChatSessionId,
  saveChatSession,
  sortChatSessions,
} from "../../../lib/chatSessions";
import { DEV_CHAT_SYSTEM_PROMPT } from "../../../lib/devChatScope";
import { tn, useI18n } from "../../../lib/i18n";
import { IconMessage, IconPlus } from "../../../lib/icons";
import { getHistoryEntry, getSettings, type HistoryListEntry } from "../../../lib/store";
import { formatDurationMs, formatErrorMessage } from "../../../lib/utils";
import { Button } from "../../../ui/Button";
import { Tooltip } from "../../../ui/Tooltip";
import { toast } from "../../../ui/toast";
import { translateSelectedText } from "../../widget/services/selectionTranslation";
import "../../../styles/chat.css";

const DEV_CHAT_INITIAL_VISIBLE_MESSAGES = 40;
const DEV_CHAT_VISIBLE_INCREMENT = 40;
const DEV_CHAT_COLLAPSED_TEXT_CHARS = 6000;

function newMessageId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isEmptySession(session: ChatSession): boolean {
  return session.messages.length === 0 && session.attachments.length === 0 && !session.title.trim();
}

/**
 * Chat workspace: sessions on a flat rail, one wide thread, record context and
 * the composer. Answer generation lives in `components/chat/chatEngine` and
 * keeps the existing Talkee scope; this component owns UI state and persistence.
 */
export function DevChatTab({
  isActive = false,
  onOpenHistoryEntry,
}: {
  isActive?: boolean;
  onOpenHistoryEntry?: (entryId: string) => void;
}): ReactElement {
  const { lang, t } = useI18n();
  const shouldReduceMotion = useReducedMotion();

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [input, setInput] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachingEntryId, setAttachingEntryId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<ChatRunStatus | null>(null);
  const [runSessionId, setRunSessionId] = useState<string | null>(null);
  const [regeneratingMessageId, setRegeneratingMessageId] = useState<string | null>(null);
  const [translatingMessageId, setTranslatingMessageId] = useState<string | null>(null);
  const [visibleMessageCount, setVisibleMessageCount] = useState(DEV_CHAT_INITIAL_VISIBLE_MESSAGES);
  const [expandedMessageIds, setExpandedMessageIds] = useState<Set<string>>(() => new Set());

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const conversationRef = useRef<HTMLDivElement | null>(null);
  const sessionsRef = useRef<ChatSession[]>([]);
  const savedSessionsRef = useRef<Map<string, ChatSession>>(new Map());
  const runStatusRef = useRef<ChatRunStatus | null>(null);

  const running = runStatus !== null;
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId],
  );

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  // Keep a live selection when a session disappears (delete, undo of an empty
  // replacement) so the composer never writes into a session that is gone.
  useEffect(() => {
    if (!sessionsLoaded || sessions.length === 0) return;
    if (sessions.some((session) => session.id === activeSessionId)) return;
    setActiveSessionId(sessions[0]?.id ?? null);
  }, [sessions, activeSessionId, sessionsLoaded]);

  useEffect(() => {
    let cancelled = false;

    void loadChatSessions()
      .then((snapshot) => {
        if (cancelled) return;
        if (snapshot.sessions.length === 0) {
          const fresh = createChatSession();
          savedSessionsRef.current.set(fresh.id, fresh);
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
          void saveChatSession(fresh);
          return;
        }

        savedSessionsRef.current = new Map(
          snapshot.sessions.map((session) => [session.id, session]),
        );
        setSessions(snapshot.sessions);
        setActiveSessionId(snapshot.activeSessionId ?? snapshot.sessions[0]?.id ?? null);
      })
      .catch((error) => {
        if (cancelled) return;
        toast.error(`${tn("chat.loadFailed")}: ${formatErrorMessage(error)}`);
        // Keep the workspace usable when storage is unreadable: start a session
        // in memory and let the persistence effect try to save it.
        const fresh = createChatSession();
        savedSessionsRef.current.set(fresh.id, fresh);
        setSessions([fresh]);
        setActiveSessionId(fresh.id);
      })
      .finally(() => {
        if (!cancelled) setSessionsLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Persist only sessions whose object identity changed since the last write.
  useEffect(() => {
    if (!sessionsLoaded) return;

    const timeout = window.setTimeout(() => {
      const saved = savedSessionsRef.current;
      const liveIds = new Set(sessions.map((session) => session.id));

      for (const session of sessions) {
        if (saved.get(session.id) === session) continue;
        saved.set(session.id, session);
        void saveChatSession(session).catch(() => toast.error(tn("chat.saveFailed")));
      }

      for (const id of [...saved.keys()]) {
        if (!liveIds.has(id)) saved.delete(id);
      }
    }, 250);

    return () => window.clearTimeout(timeout);
  }, [sessions, sessionsLoaded]);

  useEffect(() => {
    if (!sessionsLoaded) return;
    void saveActiveChatSessionId(activeSessionId);
  }, [activeSessionId, sessionsLoaded]);

  useEffect(() => {
    if (!isActive || running) return;

    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isActive, running]);

  const suggestions = useMemo<AISuggestion[]>(
    () => [
      {
        id: "latest",
        label: t("devChat.suggestionLatest"),
        prompt:
          lang === "en"
            ? "Show the latest transcription record. Include date, source, duration, a concise but complete content summary, and cite the source."
            : "Покажи последнюю запись транскрибации. Укажи дату, источник, длительность, краткое, но полное содержание и источник.",
      },
      {
        id: "today",
        label: t("devChat.suggestionToday"),
        prompt:
          lang === "en"
            ? "Analyze today's transcription records. Give a structured answer: main topics, decisions, tasks, important details, and sources."
            : "Проанализируй записи транскрибации за сегодня. Дай структурированный ответ: основные темы, решения, задачи, важные детали и источники.",
      },
      {
        id: "tasks",
        label: t("devChat.suggestionTasks"),
        prompt:
          lang === "en"
            ? "Find tasks in the transcription records. Return a structured list with task, context, owner or participant if available, deadline if available, and source."
            : "Найди задачи в записях транскрибации. Верни структурированный список: задача, контекст, владелец или участник если есть, срок если есть, источник.",
      },
      {
        id: "call",
        label: t("devChat.suggestionLastCallSummary"),
        prompt:
          lang === "en"
            ? "Create a detailed structured summary of the latest call transcription. Include agenda/topics, key points, decisions, tasks, risks/questions, and cite the source."
            : "Сделай подробное структурированное саммари последнего созвона из транскрибации. Включи темы, ключевые тезисы, решения, задачи, риски или открытые вопросы и источник.",
      },
    ],
    [lang, t],
  );

  const contextUsage = useMemo(
    () =>
      estimateChatContextUsage({
        messages: activeSession?.messages ?? [],
        attachments: activeSession?.attachments ?? [],
        extraText: DEV_CHAT_SYSTEM_PROMPT,
      }),
    [activeSession],
  );

  const composerAttachments = useMemo(
    () =>
      (activeSession?.attachments ?? []).map((attachment) => ({
        id: attachment.entryId,
        title: formatChatAttachmentTitle(attachment, lang),
        meta: formatChatAttachmentMeta(attachment, lang),
      })),
    [activeSession, lang],
  );

  const messages = activeSession?.messages ?? [];
  const visibleMessages = useMemo(() => {
    const firstVisibleIndex = Math.max(0, messages.length - visibleMessageCount);
    return messages.slice(firstVisibleIndex);
  }, [messages, visibleMessageCount]);
  const hiddenMessageCount = messages.length - visibleMessages.length;

  const thinkingLabel =
    runStatus === "searching"
      ? t("devChat.searchingHistory")
      : runStatus === "translating"
        ? t("devChat.translating")
        : t("devChat.running");

  const updateSession = (
    sessionId: string,
    updater: (session: ChatSession) => ChatSession,
  ): void => {
    setSessions((current) =>
      current.map((session) => (session.id === sessionId ? updater(session) : session)),
    );
  };

  const handleStatus = (status: ChatRunStatus): void => {
    runStatusRef.current = status;
    setRunStatus(status);
  };

  const focusComposer = (): void => {
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const createSession = (): void => {
    const fresh = createChatSession();
    const removableIds = sessions.filter(isEmptySession).map((session) => session.id);

    setSessions((current) =>
      sortChatSessions([fresh, ...current.filter((s) => !isEmptySession(s))]),
    );
    setActiveSessionId(fresh.id);
    setPickerOpen(false);
    setInput("");
    setVisibleMessageCount(DEV_CHAT_INITIAL_VISIBLE_MESSAGES);
    setExpandedMessageIds(new Set());

    savedSessionsRef.current.set(fresh.id, fresh);
    void saveChatSession(fresh);
    for (const id of removableIds) {
      savedSessionsRef.current.delete(id);
      void deleteChatSession(id);
    }
    focusComposer();
  };

  const selectSession = (id: string): void => {
    setPickerOpen(false);
    setInput("");
    setVisibleMessageCount(DEV_CHAT_INITIAL_VISIBLE_MESSAGES);
    setExpandedMessageIds(new Set());
    setActiveSessionId(id);
    focusComposer();
  };

  const renameSession = (id: string, title: string): void => {
    const nextTitle = title.trim();
    if (!nextTitle) return;
    updateSession(id, (session) => ({ ...session, title: nextTitle, updatedAt: Date.now() }));
  };

  const deleteSession = (id: string): void => {
    const removed = sessionsRef.current.find((session) => session.id === id);
    if (!removed) return;

    const remaining = sessionsRef.current.filter((session) => session.id !== id);
    const replacement = remaining.length === 0 ? createChatSession() : null;
    const nextSessions = sortChatSessions(replacement ? [replacement] : remaining);

    savedSessionsRef.current.delete(id);
    setSessions(nextSessions);
    void deleteChatSession(id);

    if (replacement) {
      savedSessionsRef.current.set(replacement.id, replacement);
      setActiveSessionId(replacement.id);
      void saveChatSession(replacement);
    } else if (activeSessionId === id) {
      setActiveSessionId(nextSessions[0]?.id ?? null);
    }

    toast.success(tn("chat.sessionDeleted"), {
      action: {
        label: tn("chat.undo"),
        onClick: () => {
          setSessions((current) => {
            if (current.some((session) => session.id === removed.id)) return current;
            return sortChatSessions([removed, ...current.filter((s) => !isEmptySession(s))]);
          });
          savedSessionsRef.current.delete(removed.id);
          void saveChatSession(removed);
        },
      },
    });
  };

  const toggleAttachment = async (entry: HistoryListEntry): Promise<void> => {
    const session = activeSession;
    if (!session) return;
    const sessionId = session.id;
    const attached = session.attachments.find((item) => item.entryId === entry.id);

    if (attached) {
      updateSession(sessionId, (current) => ({
        ...current,
        attachments: current.attachments.filter((item) => item.entryId !== entry.id),
        updatedAt: Date.now(),
      }));
      toast(tn("chat.detached"));
      return;
    }

    if (session.attachments.length >= CHAT_MAX_ATTACHMENTS) {
      toast(tn("chat.attachLimit", { count: String(CHAT_MAX_ATTACHMENTS) }));
      return;
    }

    setAttachingEntryId(entry.id);
    try {
      const fullEntry = await getHistoryEntry(entry.id);
      const attachment = fullEntry ? historyEntryToAttachment(fullEntry) : null;
      if (!attachment) {
        toast.error(tn("chat.attachFailed"));
        return;
      }

      updateSession(sessionId, (current) =>
        current.attachments.some((item) => item.entryId === attachment.entryId)
          ? current
          : {
              ...current,
              attachments: [...current.attachments, attachment].slice(0, CHAT_MAX_ATTACHMENTS),
              updatedAt: Date.now(),
            },
      );
      toast.success(tn("chat.attached"));
    } catch (error) {
      toast.error(`${tn("chat.attachFailed")}: ${formatErrorMessage(error)}`);
    } finally {
      setAttachingEntryId(null);
    }
  };

  const removeAttachment = (entryId: string): void => {
    const session = activeSession;
    if (!session) return;
    updateSession(session.id, (current) => ({
      ...current,
      attachments: current.attachments.filter((item) => item.entryId !== entryId),
      updatedAt: Date.now(),
    }));
    toast(tn("chat.detached"));
  };

  const sendText = async (rawText: string): Promise<void> => {
    const text = rawText.trim();
    const session = activeSession;
    if (!text || !session || runStatusRef.current) return;

    const sessionId = session.id;
    const attachments = session.attachments;
    const userMessage: ChatSessionMessage = {
      id: newMessageId(),
      role: "user",
      text,
      createdAt: Date.now(),
    };
    const contextMessages = [...session.messages, userMessage];

    setInput("");
    updateSession(sessionId, (current) => ({
      ...current,
      title: current.title.trim() ? current.title : deriveChatSessionTitle(text),
      messages: contextMessages,
      updatedAt: Date.now(),
    }));
    runStatusRef.current = "searching";
    setRunStatus("searching");
    setRunSessionId(sessionId);

    try {
      const assistantMessage = await generateChatAnswer({
        messages: contextMessages,
        latestUserText: text,
        attachments,
        lang,
        t,
        onStatus: handleStatus,
      });
      updateSession(sessionId, (current) => ({
        ...current,
        messages: [...current.messages, assistantMessage],
        updatedAt: Date.now(),
      }));
    } catch (error) {
      toast.error(formatErrorMessage(error), {
        action: {
          label: tn("chat.retry"),
          onClick: () => void retryLastTurn(sessionId),
        },
      });
    } finally {
      runStatusRef.current = null;
      setRunStatus(null);
      setRunSessionId(null);
    }
  };

  const retryLastTurn = async (sessionId: string): Promise<void> => {
    if (runStatusRef.current) return;
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (!session) return;

    let userIndex = -1;
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      if (session.messages[index]?.role === "user") {
        userIndex = index;
        break;
      }
    }
    const userMessage = session.messages[userIndex];
    if (!userMessage) return;

    const contextMessages = session.messages.slice(0, userIndex + 1);
    runStatusRef.current = "searching";
    setRunStatus("searching");
    setRunSessionId(sessionId);

    try {
      const assistantMessage = await generateChatAnswer({
        messages: contextMessages,
        latestUserText: userMessage.text,
        attachments: session.attachments,
        lang,
        t,
        onStatus: handleStatus,
      });
      updateSession(sessionId, (current) => ({
        ...current,
        messages: [...current.messages.slice(0, userIndex + 1), assistantMessage],
        updatedAt: Date.now(),
      }));
    } catch (error) {
      toast.error(formatErrorMessage(error), {
        action: {
          label: tn("chat.retry"),
          onClick: () => void retryLastTurn(sessionId),
        },
      });
    } finally {
      runStatusRef.current = null;
      setRunStatus(null);
      setRunSessionId(null);
    }
  };

  const regenerateMessage = async (sessionId: string, messageId: string): Promise<void> => {
    if (runStatusRef.current) return;
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (!session) return;

    const assistantIndex = session.messages.findIndex((message) => message.id === messageId);
    if (assistantIndex < 0 || session.messages[assistantIndex]?.role !== "assistant") return;

    let userIndex = -1;
    for (let index = assistantIndex - 1; index >= 0; index -= 1) {
      if (session.messages[index]?.role === "user") {
        userIndex = index;
        break;
      }
    }
    const latestUserText = session.messages[userIndex]?.text;
    if (!latestUserText) return;

    const contextMessages = session.messages.slice(0, userIndex + 1);
    setRegeneratingMessageId(messageId);
    runStatusRef.current = "searching";
    setRunStatus("searching");
    setRunSessionId(sessionId);

    try {
      const assistantMessage = await generateChatAnswer({
        messages: contextMessages,
        latestUserText,
        attachments: session.attachments,
        lang,
        t,
        onStatus: handleStatus,
      });
      updateSession(sessionId, (current) => ({
        ...current,
        messages: current.messages.map((message) =>
          message.id === messageId ? { ...assistantMessage, id: messageId } : message,
        ),
        updatedAt: Date.now(),
      }));
    } catch (error) {
      toast.error(formatErrorMessage(error), {
        action: {
          label: tn("chat.retry"),
          onClick: () => void regenerateMessage(sessionId, messageId),
        },
      });
    } finally {
      runStatusRef.current = null;
      setRegeneratingMessageId(null);
      setRunStatus(null);
      setRunSessionId(null);
    }
  };

  const translateMessage = async (
    sessionId: string,
    message: ChatSessionMessage,
  ): Promise<void> => {
    if (runStatusRef.current || translatingMessageId || !message.text.trim()) return;

    setTranslatingMessageId(message.id);
    const startedAt = Date.now();

    try {
      const settings = await getSettings({ reload: true });
      const translated = await translateSelectedText({
        text: message.text,
        settings,
      });
      const translatedText = translated.trim();
      if (!translatedText) {
        throw new Error(t("widget.selectionTranslation.emptyResult"));
      }

      updateSession(sessionId, (current) => ({
        ...current,
        messages: current.messages.map((item) =>
          item.id === message.id
            ? { ...item, text: translatedText, durationMs: Date.now() - startedAt }
            : item,
        ),
        updatedAt: Date.now(),
      }));
      setExpandedMessageIds((current) => {
        if (!current.has(message.id)) return current;
        const next = new Set(current);
        next.delete(message.id);
        return next;
      });
    } catch (error) {
      toast.error(formatErrorMessage(error));
    } finally {
      setTranslatingMessageId((current) => (current === message.id ? null : current));
    }
  };

  const toggleMessageExpanded = (messageId: string): void => {
    setExpandedMessageIds((current) => {
      const next = new Set(current);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  };

  const revealEarlierMessages = (): void => {
    const scroller = conversationRef.current;
    const previousHeight = scroller?.scrollHeight ?? 0;

    setVisibleMessageCount((current) =>
      Math.min(messages.length, current + DEV_CHAT_VISIBLE_INCREMENT),
    );

    window.requestAnimationFrame(() => {
      if (!scroller) return;
      scroller.scrollTop += scroller.scrollHeight - previousHeight;
    });
  };

  return (
    <div className="chat">
      <header className="chat-header">
        <div className="chat-header__lead">
          <Tooltip content={t("chatExtra.sessions")}>
            <Button
              aria-expanded={drawerOpen}
              aria-label={t("chatExtra.sessions")}
              className="chat-icon-button"
              onClick={() => setDrawerOpen((current) => !current)}
            >
              <IconMessage size={16} stroke={2} aria-hidden="true" />
            </Button>
          </Tooltip>
          <div className="chat-header__titles">
            <h2 className="chat-header__title">{activeSession?.title || t("chat.newSession")}</h2>
            <p className="chat-header__subtitle">{t("chat.subtitle")}</p>
          </div>
        </div>

        <div className="chat-header__actions">
          <Button
            className="chat-new-session"
            disabled={!sessionsLoaded}
            onClick={createSession}
            title={t("chat.newSession")}
          >
            <IconPlus size={14} stroke={2.2} aria-hidden="true" />
            <span>{t("chat.newSession")}</span>
          </Button>
        </div>
      </header>

      <div className="chat-body" data-rail={drawerOpen ? "open" : "closed"}>
        <ChatSessionDrawer
          activeSessionId={activeSession?.id ?? null}
          onClose={() => setDrawerOpen(false)}
          onCreate={createSession}
          onDelete={deleteSession}
          onRename={renameSession}
          onSelect={selectSession}
          open={drawerOpen}
          sessions={sessions}
        />

        <div className="chat-thread-column">
          <AIConversation
            contentKey={`${activeSession?.id ?? "none"}:${activeSession?.updatedAt ?? 0}:${runStatus ?? "idle"}`}
            key={activeSession?.id ?? "none"}
            scrollLabel={t("devChat.scrollToLatest")}
            viewportRef={conversationRef}
          >
            <div className="chat-thread">
              {messages.length === 0 ? (
                <div className="chat-empty">
                  <span aria-hidden="true" className="chat-empty__mark">
                    <IconMessage size={18} stroke={1.8} />
                  </span>
                  <h3 className="chat-empty__title">{t("chat.emptyTitle")}</h3>
                  <p className="chat-empty__desc">{t("chat.emptyDesc")}</p>
                  <AISuggestions
                    disabled={!sessionsLoaded || running}
                    label={t("chat.suggestionLabel")}
                    onSelect={(suggestion) => void sendText(suggestion.prompt)}
                    suggestions={suggestions}
                  />
                  <Button
                    aria-expanded={pickerOpen}
                    aria-haspopup="dialog"
                    className="chat-empty__attach"
                    onClick={() => setPickerOpen(true)}
                  >
                    <IconPlus size={14} stroke={2.2} aria-hidden="true" />
                    <span>{t("chat.attachRecord")}</span>
                  </Button>
                </div>
              ) : (
                <>
                  {hiddenMessageCount > 0 ? (
                    <Button className="chat-load-earlier" onClick={revealEarlierMessages}>
                      {t("devChat.loadEarlier", {
                        count: String(Math.min(hiddenMessageCount, DEV_CHAT_VISIBLE_INCREMENT)),
                      })}
                    </Button>
                  ) : null}

                  {visibleMessages.map((message) => {
                    const isLongMessage = message.text.length > DEV_CHAT_COLLAPSED_TEXT_CHARS;
                    const isExpanded = expandedMessageIds.has(message.id);
                    const messageText =
                      isLongMessage && !isExpanded
                        ? `${message.text.slice(0, DEV_CHAT_COLLAPSED_TEXT_CHARS).trimEnd()}…`
                        : message.text;
                    const sources = message.sources ?? [];

                    return (
                      <motion.div
                        animate={{ opacity: 1, y: 0 }}
                        initial={shouldReduceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
                        key={message.id}
                        transition={
                          shouldReduceMotion
                            ? { duration: 0 }
                            : { duration: 0.18, ease: [0.23, 1, 0.32, 1] }
                        }
                      >
                        <AIMessage
                          actionsDisabled={running}
                          copiedLabel={t("devChat.copied")}
                          copyLabel={t("devChat.copyResponse")}
                          copyText={message.text}
                          from={message.role}
                          meta={
                            message.role === "assistant" && message.durationMs != null
                              ? formatDurationMs(message.durationMs, lang)
                              : undefined
                          }
                          onCopyError={() => toast.error(tn("chat.copyError"))}
                          onRetry={
                            message.role === "assistant"
                              ? () => void regenerateMessage(activeSession?.id ?? "", message.id)
                              : undefined
                          }
                          onTranslate={
                            message.role === "assistant"
                              ? () => void translateMessage(activeSession?.id ?? "", message)
                              : undefined
                          }
                          retryBusy={regeneratingMessageId === message.id}
                          retryLabel={t("devChat.regenerateResponse")}
                          translateBusy={translatingMessageId === message.id}
                          translateLabel={t("devChat.translateMessage")}
                        >
                          <MarkdownText text={messageText} />
                          {isLongMessage ? (
                            <Button
                              className="ui-link-button chat-message__expand"
                              onClick={() => toggleMessageExpanded(message.id)}
                            >
                              {isExpanded
                                ? t("devChat.collapseMessage")
                                : t("devChat.showFullMessage")}
                            </Button>
                          ) : null}
                          {sources.length > 0 ? (
                            <AISources
                              label={t("chat.sources")}
                              sources={sources.map((source) => ({
                                id: `${message.id}-${source.entryId}-${source.index}`,
                                index: source.index,
                                title: source.title,
                                meta: source.meta,
                                preview: source.preview,
                                onOpen: onOpenHistoryEntry
                                  ? () => onOpenHistoryEntry(source.entryId)
                                  : undefined,
                                openLabel: t("devChat.openSource", { title: source.title }),
                              }))}
                            />
                          ) : null}
                        </AIMessage>
                      </motion.div>
                    );
                  })}
                </>
              )}

              {running && !regeneratingMessageId && runSessionId === activeSession?.id ? (
                <ChatThinking label={thinkingLabel} />
              ) : null}

              <div className="chat-thread__end" />
            </div>
          </AIConversation>

          <AIPromptInput
            ariaLabel={t("devChat.input")}
            attachments={composerAttachments}
            busy={running}
            busyLabel={t("devChat.sending")}
            hint={t("chat.composerHint")}
            inputRef={textareaRef}
            onRemoveAttachment={removeAttachment}
            onSubmit={(value) => void sendText(value)}
            onValueChange={setInput}
            placeholder={t("chat.inputPlaceholder")}
            removeAttachmentLabel={(title) => t("chat.removeAttachment", { title })}
            sendLabel={t("devChat.send")}
            toolbarEnd={
              <ChatContextMeter
                label={t("chat.context")}
                usage={contextUsage}
                valueLabel={t("chat.contextValue")}
              />
            }
            toolbarStart={
              <>
                <ChatRecordPicker
                  attachedEntryIds={(activeSession?.attachments ?? []).map(
                    (attachment) => attachment.entryId,
                  )}
                  attachingEntryId={attachingEntryId}
                  onOpenChange={setPickerOpen}
                  onToggle={(entry) => void toggleAttachment(entry)}
                  open={pickerOpen}
                />
                {composerAttachments.length > 0 ? (
                  <span className="chat-tool-note">
                    {t("chat.attachedCount", {
                      count: String(composerAttachments.length),
                      limit: String(CHAT_MAX_ATTACHMENTS),
                    })}
                  </span>
                ) : null}
              </>
            }
            value={input}
          />
        </div>
      </div>
    </div>
  );
}
