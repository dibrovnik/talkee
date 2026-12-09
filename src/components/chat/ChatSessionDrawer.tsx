import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from "react";

import type { ChatSession } from "../../lib/chatSessions";
import { useI18n } from "../../lib/i18n";
import { IconPencil, IconPlus, IconTrash, IconX } from "../../lib/icons";
import { Button } from "../../ui/Button";
import { Tooltip } from "../../ui/Tooltip";

export interface ChatSessionDrawerProps {
  open: boolean;
  sessions: ChatSession[];
  activeSessionId: string | null;
  onClose: () => void;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

/**
 * Session rail: one flat list with hairline separators.
 *
 * It is a real column in the chat body, not an overlay: opening it shrinks the
 * thread and composer into the remaining width, so no text ever sits half
 * hidden under a panel. Escape closes it; opening focuses the active session.
 */
export function ChatSessionDrawer({
  open,
  sessions,
  activeSessionId,
  onClose,
  onCreate,
  onSelect,
  onRename,
  onDelete,
}: ChatSessionDrawerProps): ReactElement | null {
  const { t } = useI18n();
  const shouldReduceMotion = useReducedMotion();
  const panelRef = useRef<HTMLElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRenameRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onCloseRef.current();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const frame = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel || panel.contains(document.activeElement)) return;
      const target =
        panel.querySelector<HTMLElement>('[aria-current="true"]') ??
        panel.querySelector<HTMLElement>("button");
      target?.focus();
    });

    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) {
      setRenamingId(null);
      setRenameDraft("");
    }
  }, [open]);

  useEffect(() => {
    if (!renamingId) return;
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renamingId]);

  const startRename = (session: ChatSession): void => {
    cancelRenameRef.current = false;
    setRenamingId(session.id);
    setRenameDraft(session.title);
  };

  const commitRename = (id: string): void => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setRenamingId(null);
      return;
    }
    const title = renameDraft.trim();
    setRenamingId(null);
    if (title) onRename(id, title);
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>, id: string): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename(id);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRenameRef.current = true;
      setRenamingId(null);
    }
  };

  if (!open) return null;

  return (
    <motion.aside
      animate={{ opacity: 1 }}
      aria-label={t("chat.sessionsTitle")}
      className="chat-rail"
      initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0 }}
      ref={panelRef}
      transition={
        shouldReduceMotion ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] }
      }
    >
      <div className="chat-rail__head">
        <span className="chat-rail__title">{t("chatExtra.sessions")}</span>
        <div className="chat-rail__head-actions">
          <Tooltip content={t("chat.newSession")}>
            <Button
              aria-label={t("chat.newSession")}
              className="chat-icon-button"
              onClick={onCreate}
            >
              <IconPlus size={15} stroke={2.1} aria-hidden="true" />
            </Button>
          </Tooltip>
          <Tooltip content={t("chat.close")}>
            <Button aria-label={t("chat.close")} className="chat-icon-button" onClick={onClose}>
              <IconX size={15} stroke={2.1} aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
      </div>

      <ul className="chat-rail__list">
        {sessions.map((session) => {
          const isActive = session.id === activeSessionId;
          const isRenaming = renamingId === session.id;

          return (
            <li className="chat-session-row" key={session.id}>
              <div
                className={[
                  "chat-session",
                  isActive ? "chat-session--active" : "",
                  isRenaming ? "chat-session--renaming" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {isRenaming ? (
                  <input
                    aria-label={t("chat.renameSession")}
                    className="chat-session__rename"
                    onBlur={() => commitRename(session.id)}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onKeyDown={(event) => handleRenameKeyDown(event, session.id)}
                    placeholder={t("chat.newSession")}
                    ref={renameInputRef}
                    value={renameDraft}
                  />
                ) : (
                  <button
                    aria-current={isActive ? "true" : undefined}
                    className="chat-session__main"
                    onClick={() => onSelect(session.id)}
                    type="button"
                  >
                    <span className="chat-session__title">
                      {session.title || t("chat.newSession")}
                    </span>
                    <span className="chat-session__meta">
                      {t("chat.messageCount", { count: String(session.messages.length) })}
                    </span>
                  </button>
                )}

                {!isRenaming ? (
                  <div className="chat-session__actions">
                    <Tooltip content={t("chat.renameSession")}>
                      <Button
                        aria-label={t("chat.renameSession")}
                        className="chat-icon-button"
                        onClick={() => startRename(session)}
                      >
                        <IconPencil size={13} stroke={2} aria-hidden="true" />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t("chat.deleteSession")}>
                      <Button
                        aria-label={t("chat.deleteSession")}
                        className="chat-icon-button chat-icon-button--danger"
                        onClick={() => onDelete(session.id)}
                      >
                        <IconTrash size={13} stroke={2} aria-hidden="true" />
                      </Button>
                    </Tooltip>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </motion.aside>
  );
}
