import { type ReactElement, useEffect, useMemo, useState } from "react";

import { CHAT_MAX_ATTACHMENTS } from "../../lib/chatSessions";
import { useI18n } from "../../lib/i18n";
import { IconPlus, IconSearch } from "../../lib/icons";
import { getHistoryIndex, type HistoryListEntry } from "../../lib/store";
import { formatDurationMs, formatErrorMessage } from "../../lib/utils";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Spinner } from "../../ui/Spinner";
import { type ChatUiLanguage, chatRecordSourceLabel, formatChatRecordDate } from "./chatContext";

/** Number of rows rendered at once; search narrows the rest. */
const RECORD_LIST_LIMIT = 60;

export interface ChatRecordPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  attachedEntryIds: string[];
  attachingEntryId: string | null;
  onToggle: (entry: HistoryListEntry) => void;
}

function sortNewestFirst(entries: HistoryListEntry[]): HistoryListEntry[] {
  return [...entries].sort(
    (first, second) => new Date(second.timestamp).getTime() - new Date(first.timestamp).getTime(),
  );
}

/** Failed or empty records have no text to put into the prompt. */
function isAttachable(entry: HistoryListEntry): boolean {
  return entry.status !== "failed" && entry.status !== "interrupted" && entry.textLength > 0;
}

function entryMatches(entry: HistoryListEntry, query: string, lang: ChatUiLanguage): boolean {
  if (!query) return true;
  const haystack = [
    entry.textPreview,
    entry.fileName ?? "",
    chatRecordSourceLabel(entry.source, lang),
    formatChatRecordDate(entry.timestamp, lang),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

/**
 * Searchable list of recent history records. Selecting a row attaches it to the
 * session context; selecting an attached row removes it. The dialog contract
 * (focus trap, Escape) comes from the shared Animate UI dialog.
 */
export function ChatRecordPicker({
  open,
  onOpenChange,
  attachedEntryIds,
  attachingEntryId,
  onToggle,
}: ChatRecordPickerProps): ReactElement {
  const { lang, t } = useI18n();
  const [entries, setEntries] = useState<HistoryListEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    void getHistoryIndex()
      .then((history) => {
        if (cancelled) return;
        setEntries(sortNewestFirst(history.filter(isAttachable)));
      })
      .catch((caughtError) => {
        if (cancelled) return;
        setEntries([]);
        setLoadError(formatErrorMessage(caughtError));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const attachedIds = useMemo(() => new Set(attachedEntryIds), [attachedEntryIds]);
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      entries
        .filter((entry) => entryMatches(entry, normalizedQuery, lang))
        .slice(0, RECORD_LIST_LIMIT),
    [entries, normalizedQuery, lang],
  );

  return (
    <Dialog
      description={t("chat.attachRecordDesc", { count: String(CHAT_MAX_ATTACHMENTS) })}
      onOpenChange={onOpenChange}
      open={open}
      title={t("chat.attachRecord")}
      trigger={
        <Button className="chat-tool-button" title={t("chat.attachRecord")}>
          <IconPlus size={14} stroke={2.2} aria-hidden="true" />
          <span>{t("chat.attachRecord")}</span>
        </Button>
      }
    >
      <div className="chat-record-picker">
        <div className="chat-record-search">
          <IconSearch size={14} stroke={2} aria-hidden="true" />
          <input
            aria-label={t("chat.attachSearch")}
            className="chat-record-search__input"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("chat.attachSearchPlaceholder")}
            type="search"
            value={query}
          />
        </div>

        <p className="chat-record-picker__count">
          {t("chat.attachedCount", {
            count: String(attachedEntryIds.length),
            limit: String(CHAT_MAX_ATTACHMENTS),
          })}
        </p>

        <div className="chat-record-list">
          {loading && entries.length === 0 ? (
            <div className="chat-record-empty">
              <Spinner size={15} />
              <span>{t("chat.loadingRecords")}</span>
            </div>
          ) : null}

          {!loading && loadError ? (
            <div className="chat-record-empty chat-record-empty--error">{loadError}</div>
          ) : null}

          {!loading && !loadError && entries.length === 0 ? (
            <div className="chat-record-empty">{t("chat.attachEmptyHistory")}</div>
          ) : null}

          {!loadError && entries.length > 0 && filtered.length === 0 ? (
            <div className="chat-record-empty">{t("chat.attachNoResults")}</div>
          ) : null}

          {filtered.map((entry) => {
            const attached = attachedIds.has(entry.id);
            const attaching = attachingEntryId === entry.id;

            return (
              <button
                aria-pressed={attached}
                className={["chat-record", attached ? "chat-record--attached" : ""]
                  .filter(Boolean)
                  .join(" ")}
                disabled={attaching}
                key={entry.id}
                onClick={() => onToggle(entry)}
                type="button"
              >
                <span className="chat-record__main">
                  <span className="chat-record__head">
                    <span className="chat-record__time">
                      {formatChatRecordDate(entry.timestamp, lang)}
                    </span>
                    <span className="chat-record__meta">
                      {entry.duration > 0
                        ? `${formatDurationMs(entry.duration * 1000, lang)} · `
                        : ""}
                      {chatRecordSourceLabel(entry.source, lang)}
                    </span>
                  </span>
                  {entry.fileName ? (
                    <span className="chat-record__file">{entry.fileName}</span>
                  ) : null}
                  <span className="chat-record__preview">
                    {entry.textPreview || entry.errorMessage || t("chat.recordNoText")}
                  </span>
                </span>
                <span className="chat-record__state">
                  {attaching ? (
                    <Spinner size={13} />
                  ) : attached ? (
                    <span className="chat-record__badge">{t("chat.recordAttached")}</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
