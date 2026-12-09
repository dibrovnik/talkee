import { Collapsible } from "@animate-ui/react/primitives/radix-ui/collapsible";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ReactElement } from "react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  HistoryAudioTrack,
  HistoryAudioTrackPlaceholder,
} from "../../../components/HistoryAudioTrack";
import { MarkdownText } from "../../../components/MarkdownText";
import { type RowActionItem, RowActionsMenu } from "../../../components/RowActionsMenu";
import { SpeakerNameInput } from "../../../components/SpeakerNameInput";
import { TranscriptionStatsPanel } from "../../../components/TranscriptionStatsPanel";
import { retryCallCaptureHistoryEntry } from "../../../lib/callCapture";
import {
  type HistoryTextVariant,
  historyTextVariants,
  historyVariantText,
} from "../../../lib/cleanupHistory";
import { retryFileHistoryEntry } from "../../../lib/fileTranscription";
import {
  HISTORY_CLEARED_EVENT,
  HISTORY_DELETED_EVENT,
  HISTORY_UPDATED_EVENT,
  PROCESSING_CANCEL_REQUEST_EVENT,
  PROCESSING_CANCEL_RESULT_EVENT,
  type ProcessingCancelRequestPayload,
  type ProcessingCancelResultPayload,
  SETTINGS_UPDATED_EVENT,
  WIDGET_RETRY_PROCESSING_EVENT,
  type WidgetRetryProcessingPayload,
} from "../../../lib/hotkeyEvents";
import { type MsgKey, type TFunc, type UiLanguage, useI18n } from "../../../lib/i18n";
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconClipboard,
  IconCopy,
  IconListCheck,
  IconMicrophone,
  IconPencil,
  IconRotate2,
  IconSquare,
  IconTrash,
} from "../../../lib/icons";
import { logError, logInfo } from "../../../lib/logger";
import { cancelProcessing } from "../../../lib/processingControl";
import {
  addHistoryEntry,
  clearHistory,
  DEFAULT_HOTKEY,
  deleteHistoryEntry,
  formatHotkeyLabel,
  getHistoryEntry,
  getHistoryIndex,
  getSettings,
  type HistoryEntry,
  type HistoryListEntry,
  type Speaker,
  type SpeakerTranscriptSegment,
  toHistoryListEntry,
  updateHistoryEntry,
} from "../../../lib/store";
import { isSummaryAvailable } from "../../../lib/summarize";
import { formatDurationMs } from "../../../lib/utils";
import { Badge } from "../../../ui/Badge";
import { Button } from "../../../ui/Button";
import { Dialog } from "../../../ui/Dialog";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import { SlideConfirm } from "../../../ui/SlideConfirm";
import { Spinner } from "../../../ui/Spinner";
import { toast, toastUndo } from "../../../ui/toast";
import { retryHistoryEntry } from "../../widget/services/transcriptionPipeline";
import { HistoryTextVariantControl } from "./HistoryTextVariantControl";

const LazySummaryModal = lazy(() =>
  import("../../../components/SummaryModal").then((module) => ({
    default: module.SummaryModal,
  })),
);

interface MainTabProps {
  initialHistory?: Array<HistoryListEntry | HistoryEntry>;
  focusedEntryId?: string | null;
  focusedEntryNonce?: number;
}

interface HistoryGroup {
  id: string;
  label: string;
  items: HistoryListEntry[];
}

type HistorySource = "voice" | "file" | "call" | "liveTranslation";
type HistoryFilter = "all" | HistorySource;

const HISTORY_TEXT_PREVIEW_LIMIT = 250;
const HISTORY_INITIAL_RENDER_LIMIT = 80;
const HISTORY_RENDER_INCREMENT = 80;
const FULL_ENTRY_CACHE_LIMIT = 25;
const HISTORY_FILTER_OPTIONS: { id: HistoryFilter; labelKey: MsgKey }[] = [
  { id: "all", labelKey: "mainTab.filter.all" },
  { id: "voice", labelKey: "mainTab.filter.voice" },
  { id: "file", labelKey: "mainTab.filter.file" },
  { id: "call", labelKey: "mainTab.filter.call" },
  { id: "liveTranslation", labelKey: "mainTab.filter.liveTranslation" },
];

function getHistorySource(entry: { source?: HistoryEntry["source"] }): HistorySource {
  if (entry.source === "file" || entry.source === "call" || entry.source === "liveTranslation") {
    return entry.source;
  }

  return "voice";
}

function isHistoryListEntry(entry: HistoryListEntry | HistoryEntry): entry is HistoryListEntry {
  return "textPreview" in entry;
}

function toInitialHistoryListEntry(entry: HistoryListEntry | HistoryEntry): HistoryListEntry {
  return isHistoryListEntry(entry) ? entry : toHistoryListEntry(entry);
}

function addFullEntryToCache(
  cache: Map<string, HistoryEntry>,
  entry: HistoryEntry,
): Map<string, HistoryEntry> {
  const next = new Map(cache);
  next.delete(entry.id);
  next.set(entry.id, entry);

  while (next.size > FULL_ENTRY_CACHE_LIMIT) {
    const oldestId = next.keys().next().value;
    if (!oldestId) break;
    next.delete(oldestId);
  }

  return next;
}

function sourceLabelKey(source: HistorySource): MsgKey {
  if (source === "file") return "mainTab.source.file";
  if (source === "call") return "mainTab.source.call";
  if (source === "liveTranslation") return "mainTab.source.liveTranslation";
  return "mainTab.source.voice";
}

function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function formatSpeakerTranscript(segments: SpeakerTranscriptSegment[]): string {
  return segments
    .map(
      (segment) =>
        `[${formatTimestamp(segment.start)}] ${segment.speakerLabel}: ${segment.text.trim()}`,
    )
    .join("\n");
}

function SpeakerHistoryTranscript({
  segments,
}: {
  segments: SpeakerTranscriptSegment[];
}): ReactElement {
  return (
    <div className="ui-transcript">
      {segments.map((segment, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: segments can share a start time; the index keeps the key unique.
          key={`${segment.start}-${index}`}
          className="ui-transcript__segment"
        >
          <div className="ui-transcript__time">{formatTimestamp(segment.start)}</div>
          <div className="ui-transcript__body">
            <div className="ui-transcript__speaker">{segment.speakerLabel}</div>
            <div className="ui-transcript__text">
              <MarkdownText text={segment.text} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ExpandableHistoryText({
  text,
  textLength,
  hasSpeakerTranscript,
  speakers,
  segments,
  expanded,
  editing,
  loading,
  onSpeakerRename,
  onToggle,
}: {
  text: string;
  textLength?: number;
  hasSpeakerTranscript?: boolean;
  speakers?: Speaker[];
  segments?: SpeakerTranscriptSegment[];
  expanded: boolean;
  editing: boolean;
  loading?: boolean;
  onSpeakerRename: (speakerId: string, label: string) => Promise<void> | void;
  onToggle: () => void;
}): ReactElement {
  const { t } = useI18n();
  const speakerSegments = segments?.length ? segments : null;
  const textTooLong = (textLength ?? text.length) > HISTORY_TEXT_PREVIEW_LIMIT;
  const shouldCollapse = textTooLong || Boolean(speakerSegments) || Boolean(hasSpeakerTranscript);
  const visibleText =
    textTooLong && !expanded ? `${text.slice(0, HISTORY_TEXT_PREVIEW_LIMIT).trimEnd()}...` : text;
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);

  // Animate the available height, not a content panel from zero. The visible
  // top of the text stays in place while the rest grows underneath it, so an
  // expansion reads as "the rest of the text appears", not as a retype.
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    const measure = (): void => setContentHeight(content.offsetHeight);
    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <Collapsible.Root
      open={expanded}
      onOpenChange={(open) => {
        if (open !== expanded) onToggle();
      }}
    >
      <div className="ui-history-entry__text-wrap" style={{ height: contentHeight ?? "auto" }}>
        <div ref={contentRef} className="ui-history-entry__text">
          {expanded && speakerSegments ? (
            <>
              {editing && speakers?.length ? (
                <div className="ui-speaker-list">
                  {speakers.map((speaker) => (
                    <SpeakerNameInput
                      key={speaker.id}
                      value={speaker.label}
                      ariaLabel={t("mainTab.speakerNameAria", {
                        name: speaker.label,
                      })}
                      onCommit={(label) => onSpeakerRename(speaker.id, label)}
                    />
                  ))}
                </div>
              ) : null}
              <SpeakerHistoryTranscript segments={speakerSegments} />
            </>
          ) : (
            <MarkdownText text={expanded ? text : visibleText} />
          )}
          {expanded && loading && <Spinner size={16} label={t("mainTab.processing")} />}
        </div>
      </div>
      {shouldCollapse && (
        <Collapsible.Trigger className="ui-history-entry__expand">
          {expanded ? t("mainTab.collapse") : t("mainTab.expand")}
          <IconChevronDown size={12} stroke={2} />
        </Collapsible.Trigger>
      )}
    </Collapsible.Root>
  );
}

function formatDayLabel(timestamp: string, t: TFunc, lang: UiLanguage): string {
  const entryDate = new Date(timestamp);
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const startOfEntryDay = new Date(
    entryDate.getFullYear(),
    entryDate.getMonth(),
    entryDate.getDate(),
  );
  const diffDays = Math.round((startOfToday.getTime() - startOfEntryDay.getTime()) / 86400000);

  if (diffDays === 0) return t("mainTab.day.today");
  if (diffDays === 1) return t("mainTab.day.yesterday");

  return entryDate.toLocaleDateString(lang === "en" ? "en-US" : "ru-RU", {
    day: "numeric",
    month: "long",
    weekday: "long",
  });
}
function formatEntryCount(count: number, lang: UiLanguage, t: TFunc): string {
  const category = new Intl.PluralRules(lang === "en" ? "en-US" : "ru-RU").select(count);
  if (category === "one") return t("mainTab.entryCount.one", { count });
  if (category === "few") return t("mainTab.entryCount.few", { count });
  return t("mainTab.entryCount.many", { count });
}

export function MainTab({
  initialHistory = [],
  focusedEntryId = null,
  focusedEntryNonce = 0,
}: MainTabProps) {
  const { t, lang } = useI18n();
  const [history, setHistory] = useState<HistoryListEntry[]>(() =>
    initialHistory.map(toInitialHistoryListEntry),
  );
  const [historyLoaded, setHistoryLoaded] = useState(initialHistory.length > 0);
  const [textVariants, setTextVariants] = useState<Map<string, HistoryTextVariant>>(
    () => new Map(),
  );
  const [copied, setCopied] = useState<string | null>(null);
  const [pasteEntryId, setPasteEntryId] = useState<string | null>(null);
  const [pasteFeedback, setPasteFeedback] = useState<{ error: boolean; message: string } | null>(
    null,
  );
  const [pasting, setPasting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retrySucceededId, setRetrySucceededId] = useState<string | null>(null);
  const [hotkeyLabel, setHotkeyLabel] = useState(formatHotkeyLabel(DEFAULT_HOTKEY));
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const [visibleHistoryLimit, setVisibleHistoryLimit] = useState(HISTORY_INITIAL_RENDER_LIMIT);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [editingSpeakerEntryId, setEditingSpeakerEntryId] = useState<string | null>(null);
  const [summaryEntry, setSummaryEntry] = useState<HistoryEntry | null>(null);
  const [summaryAvailable, setSummaryAvailable] = useState(false);
  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [fullEntryCache, setFullEntryCache] = useState<Map<string, HistoryEntry>>(() => new Map());
  const [loadingFullEntryIds, setLoadingFullEntryIds] = useState<Set<string>>(() => new Set());
  const focusedRowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const expandedIdsRef = useRef(expandedIds);
  const summaryEntryRef = useRef(summaryEntry);
  const activeAudioIdRef = useRef(activeAudioId);

  const rememberFullEntry = useCallback((entry: HistoryEntry): void => {
    setFullEntryCache((current) => addFullEntryToCache(current, entry));
  }, []);

  const loadFullEntry = useCallback(
    async (id: string): Promise<HistoryEntry | null> => {
      const cached = fullEntryCache.get(id);
      if (cached) {
        rememberFullEntry(cached);
        return cached;
      }

      setLoadingFullEntryIds((current) => {
        const next = new Set(current);
        next.add(id);
        return next;
      });

      try {
        const entry = await getHistoryEntry(id);
        if (entry) {
          rememberFullEntry(entry);
        }
        return entry;
      } catch (error) {
        void logError(
          "HISTORY",
          `Failed to load history entry ${id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      } finally {
        setLoadingFullEntryIds((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }
    },
    [fullEntryCache, rememberFullEntry],
  );

  useEffect(() => {
    expandedIdsRef.current = expandedIds;
  }, [expandedIds]);

  useEffect(() => {
    summaryEntryRef.current = summaryEntry;
  }, [summaryEntry]);

  useEffect(() => {
    activeAudioIdRef.current = activeAudioId;
  }, [activeAudioId]);

  useEffect(() => {
    if (fullEntryCache.size > 0) {
      void logInfo("HISTORY", `Full entry cache size=${fullEntryCache.size}`);
    }
  }, [fullEntryCache.size]);

  useEffect(() => {
    const syncHotkeyLabel = async (reload = false) => {
      const settings = await getSettings({ reload });
      setHotkeyLabel(formatHotkeyLabel(settings.hotkey || DEFAULT_HOTKEY));
      setSummaryAvailable(isSummaryAvailable(settings));
    };

    const loadHistoryIndex = async (): Promise<void> => {
      try {
        setHistory(await getHistoryIndex());
      } catch (error) {
        void logError(
          "HISTORY",
          `Failed to load history: ${error instanceof Error ? error.message : String(error)}`,
        );
        toast.error(t("mainTab.historyLoadFailed"));
      } finally {
        setHistoryLoaded(true);
      }
    };

    void loadHistoryIndex();
    void syncHotkeyLabel();

    const unlistenHistory = listen<HistoryEntry>(HISTORY_UPDATED_EVENT, ({ payload }) => {
      setHistoryLoaded(true);
      if (!payload?.id) {
        void loadHistoryIndex();
        return;
      }

      const listEntry = toHistoryListEntry(payload);
      setHistory((current) => {
        const existingIndex = current.findIndex((entry) => entry.id === listEntry.id);
        if (existingIndex === -1) {
          return [listEntry, ...current];
        }

        const next = [...current];
        next[existingIndex] = listEntry;
        return next;
      });

      const shouldKeepFullEntry =
        expandedIdsRef.current.has(payload.id) ||
        summaryEntryRef.current?.id === payload.id ||
        Boolean(activeAudioIdRef.current?.startsWith(`${payload.id}:`));
      if (shouldKeepFullEntry) {
        setFullEntryCache((current) => addFullEntryToCache(current, payload));
      }
      setSummaryEntry((current) => (current?.id === payload.id ? payload : current));
    });

    const unlistenDeleted = listen<{ id: string }>(HISTORY_DELETED_EVENT, ({ payload }) => {
      if (!payload?.id) {
        void loadHistoryIndex();
        return;
      }

      setHistory((current) => current.filter((entry) => entry.id !== payload.id));
      setFullEntryCache((current) => {
        if (!current.has(payload.id)) return current;
        const next = new Map(current);
        next.delete(payload.id);
        return next;
      });
      setActiveAudioId((current) => (current?.startsWith(`${payload.id}:`) ? null : current));
      setEditingSpeakerEntryId((current) => (current === payload.id ? null : current));
      setSummaryEntry((current) => (current?.id === payload.id ? null : current));
    });

    const unlistenCleared = listen(HISTORY_CLEARED_EVENT, () => {
      setHistory([]);
      setFullEntryCache(new Map());
      setActiveAudioId(null);
      setEditingSpeakerEntryId(null);
      setSummaryEntry(null);
    });

    const unlistenSettings = listen(SETTINGS_UPDATED_EVENT, () => {
      void syncHotkeyLabel(true);
    });

    // The widget owns the real job. When it reports that the job already
    // finished, restore the authoritative row instead of leaving a stale
    // "stopping" state over a completed transcript.
    const unlistenCancelResult = listen<ProcessingCancelResultPayload>(
      PROCESSING_CANCEL_RESULT_EVENT,
      ({ payload }) => {
        if (!payload?.entryId || payload.cancelled) {
          return;
        }
        void getHistoryEntry(payload.entryId).then((entry) => {
          if (!entry) {
            void loadHistoryIndex();
            return;
          }
          const listEntry = toHistoryListEntry(entry);
          setHistory((current) => {
            const index = current.findIndex((item) => item.id === listEntry.id);
            if (index === -1) {
              return [listEntry, ...current];
            }
            const next = [...current];
            next[index] = listEntry;
            return next;
          });
          setFullEntryCache((current) =>
            current.has(entry.id) ? addFullEntryToCache(current, entry) : current,
          );
        });
      },
    );

    return () => {
      unlistenHistory.then((unlisten) => unlisten());
      unlistenDeleted.then((unlisten) => unlisten());
      unlistenCleared.then((unlisten) => unlisten());
      unlistenSettings.then((unlisten) => unlisten());
      unlistenCancelResult.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    if (!focusedEntryId) return;

    if (historyFilter !== "all") {
      setHistoryFilter("all");
      return;
    }

    const focusedIndex = history.findIndex((entry) => entry.id === focusedEntryId);
    if (focusedIndex >= visibleHistoryLimit) {
      setVisibleHistoryLimit(focusedIndex + 1);
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      focusedRowRefs.current.get(focusedEntryId)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [focusedEntryId, focusedEntryNonce, history, historyFilter, visibleHistoryLimit]);

  useEffect(() => {
    setVisibleHistoryLimit(HISTORY_INITIAL_RENDER_LIMIT);
  }, [historyFilter]);

  const deleteEntry = async (id: string) => {
    const listEntry = history.find((entry) => entry.id === id);
    const restorable =
      listEntry && !listEntry.hasAudio && !listEntry.hasCallTracks ? await loadFullEntry(id) : null;

    try {
      await deleteHistoryEntry(id);
      setHistory((h) => h.filter((x) => x.id !== id));
      setFullEntryCache((current) => {
        if (!current.has(id)) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      setActiveAudioId((current) => (current?.startsWith(`${id}:`) ? null : current));
      setEditingSpeakerEntryId((current) => (current === id ? null : current));
      setSummaryEntry((current) => (current?.id === id ? null : current));
      await emit(HISTORY_DELETED_EVENT, { id });

      if (restorable) {
        toastUndo(t("mainTab.deleted"), async () => {
          try {
            await addHistoryEntry(restorable);
            setHistory((current) => [toHistoryListEntry(restorable), ...current]);
            setHistoryLoaded(true);
            await emit(HISTORY_UPDATED_EVENT, restorable);
            toast.success(t("mainTab.restored"));
          } catch (error) {
            toast.error(t("mainTab.restoreFailed"), {
              description: error instanceof Error ? error.message : String(error),
            });
          }
        });
      } else {
        toast.success(t("mainTab.deleted"));
      }
    } catch (error) {
      toast.error(t("mainTab.deleteFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const clearAllHistory = async () => {
    try {
      await clearHistory();
      setHistory([]);
      setFullEntryCache(new Map());
      setActiveAudioId(null);
      setSummaryEntry(null);
      setClearDialogOpen(false);
      await emit(HISTORY_CLEARED_EVENT);
      toast.success(t("mainTab.historyCleared"));
    } catch (error) {
      toast.error(t("mainTab.clearFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const copyText = async (id: string, text: string) => {
    try {
      try {
        await writeText(text);
      } catch {
        await navigator.clipboard.writeText(text);
      }
      setCopied(id);
      toast.success(t("summary.copied"));
      setTimeout(() => setCopied((current) => (current === id ? null : current)), 1500);
    } catch (error) {
      toast.error(t("mainTab.copyFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const copyEntryText = async (id: string): Promise<void> => {
    const entry = await loadFullEntry(id);
    const text = entry ? historyVariantText(entry, textVariants.get(id) ?? "cleaned") : "";
    if (!text) return;
    await copyText(id, text);
  };

  const pasteHistoryEntry = async (): Promise<void> => {
    if (!pasteEntryId || pasting) return;
    setPasting(true);
    setPasteFeedback(null);
    try {
      const entry = await getHistoryEntry(pasteEntryId);
      const text = entry && historyVariantText(entry, textVariants.get(entry.id) ?? "cleaned");
      if (!text?.trim()) throw new Error(t("summary.empty.noText"));
      await invoke("paste_history_text", { text });
      setPasteEntryId(null);
      setPasteFeedback(null);
      toast.success(t("widget.pasted"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setPasteFeedback({ error: true, message });
      toast.error(t("mainTab.pasteFailed"), { description: message });
    } finally {
      setPasting(false);
    }
  };

  const editEntry = async (id: string): Promise<void> => {
    const entry = await loadFullEntry(id);
    if (!entry) return;

    if (!entry.segments?.length || !entry.speakers?.length) {
      toggleExpanded(entry.id);
      return;
    }

    setExpandedIds((current) => {
      const next = new Set(current);
      next.add(entry.id);
      return next;
    });
    setEditingSpeakerEntryId((current) => (current === entry.id ? null : entry.id));
  };

  const toggleExpanded = (id: string): void => {
    const shouldCloseEditing = expandedIds.has(id);
    const shouldOpen = !shouldCloseEditing;

    setExpandedIds((current) => {
      const next = new Set(current);

      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }

      return next;
    });

    if (shouldOpen) {
      void loadFullEntry(id);
    }

    if (shouldCloseEditing) {
      setEditingSpeakerEntryId((current) => (current === id ? null : current));
    }
  };

  const renameSpeaker = async (
    entry: HistoryEntry,
    speakerId: string,
    label: string,
  ): Promise<void> => {
    if (!entry.segments?.length || !entry.speakers?.length) return;

    const currentSpeaker = entry.speakers.find((speaker) => speaker.id === speakerId);
    const nextLabel = label.trim() || currentSpeaker?.label || "";
    const nextSpeakers = entry.speakers.map((speaker) =>
      speaker.id === speakerId ? { ...speaker, label: nextLabel } : speaker,
    );
    const nextSegments = entry.segments.map((segment) =>
      segment.speakerId === speakerId ? { ...segment, speakerLabel: nextLabel } : segment,
    );
    const nextText = formatSpeakerTranscript(nextSegments);
    const nextEntry: HistoryEntry = {
      ...entry,
      raw: nextText,
      cleaned: nextText,
      speakers: nextSpeakers,
      segments: nextSegments,
      mode: "speakers",
    };

    setHistory((current) =>
      current.map((item) => (item.id === entry.id ? toHistoryListEntry(nextEntry) : item)),
    );
    rememberFullEntry(nextEntry);
    setSummaryEntry((current) => (current?.id === nextEntry.id ? nextEntry : current));
    await updateHistoryEntry(nextEntry);
    await emit(HISTORY_UPDATED_EVENT, nextEntry);
  };

  const retryEntry = async (id: string) => {
    const entry = await loadFullEntry(id);
    if (!entry) return;

    const source = getHistorySource(entry);
    setRetryingId(entry.id);
    if (source === "voice" || source === "call") {
      await emit<WidgetRetryProcessingPayload>(WIDGET_RETRY_PROCESSING_EVENT, {
        active: true,
        source,
        entryId: entry.id,
      });
    }

    try {
      const settings = await getSettings();
      if (source === "call") {
        await retryCallCaptureHistoryEntry(entry, settings);
      } else if (source === "file") {
        await retryFileHistoryEntry(entry, settings);
      } else {
        await retryHistoryEntry(entry, settings, { shouldPaste: false });
      }
      setRetrySucceededId(entry.id);
      setTimeout(() => {
        setRetrySucceededId((current) => (current === entry.id ? null : current));
      }, 1800);
    } catch (error) {
      const message = error instanceof Error ? error.message : t("mainTab.retryFailed");

      setHistory((current) =>
        current.map((item) =>
          item.id === entry.id
            ? {
                ...item,
                status: "failed",
                errorMessage: message,
              }
            : item,
        ),
      );
      setFullEntryCache((current) => {
        const cached = current.get(entry.id);
        if (!cached) return current;
        return addFullEntryToCache(current, {
          ...cached,
          status: "failed",
          errorMessage: message,
        });
      });
    } finally {
      if (source === "voice" || source === "call") {
        await emit<WidgetRetryProcessingPayload>(WIDGET_RETRY_PROCESSING_EVENT, {
          active: false,
          source,
          entryId: entry.id,
        });
      }
      setRetryingId((current) => (current === entry.id ? null : current));
    }
  };

  const cancelEntry = async (id: string): Promise<void> => {
    // A retry may run in this window. Cancel it locally first; only ask the
    // widget when nothing was running here. The owner persists "interrupted"
    // only for a real in-flight job, and reports back so a stale row can be
    // refreshed instead of overwriting a completed transcript.
    const cancelledLocally = await cancelProcessing(id);
    if (cancelledLocally) {
      return;
    }
    await emit<ProcessingCancelRequestPayload>(PROCESSING_CANCEL_REQUEST_EVENT, {
      entryId: id,
    });
  };

  const filteredHistory = useMemo<HistoryListEntry[]>(() => {
    if (historyFilter === "all") {
      return history;
    }

    return history.filter((item) => getHistorySource(item) === historyFilter);
  }, [history, historyFilter]);

  const visibleHistory = useMemo<HistoryListEntry[]>(
    () => filteredHistory.slice(0, visibleHistoryLimit),
    [filteredHistory, visibleHistoryLimit],
  );

  const groupedHistory = useMemo<HistoryGroup[]>(() => {
    const groups: HistoryGroup[] = [];

    for (const item of visibleHistory) {
      const label = formatDayLabel(item.timestamp, t, lang);
      const existing = groups[groups.length - 1];

      if (!existing || existing.label !== label) {
        groups.push({
          id: `${new Date(item.timestamp).toISOString().slice(0, 10)}-${groups.length}`,
          label,
          items: [item],
        });
        continue;
      }

      existing.items.push(item);
    }

    return groups;
  }, [visibleHistory, t, lang]);

  const hiddenHistoryCount = filteredHistory.length - visibleHistory.length;

  return (
    <div className="ui-tab">
      <div className="ui-page-header">
        <div className="ui-page-header__title">{t("mainTab.page.title")}</div>
      </div>

      <TranscriptionStatsPanel />

      <section className="ui-history" aria-busy={!historyLoaded}>
        <div className="ui-history__header">
          <div>
            <h2 className="ui-history__title">{t("mainTab.historyTitle")}</h2>
          </div>
          <div className="ui-history__header-actions">
            {history.length > 0 && (
              <Dialog
                trigger={
                  <Button>
                    <IconTrash size={12} stroke={2} />
                    {t("mainTab.clear")}
                  </Button>
                }
                focusClose
                open={clearDialogOpen}
                onOpenChange={setClearDialogOpen}
                title={t("mainTab.clearAllTitle")}
                description={t("mainTab.clearAllConfirmTitle")}
              >
                <SlideConfirm
                  label={t("mainTab.slideToClear")}
                  confirmedLabel={t("mainTab.cleared")}
                  destructive
                  onConfirm={() => void clearAllHistory()}
                />
              </Dialog>
            )}
          </div>
        </div>

        {history.length > 0 && (
          <div className="ui-history__toolbar">
            <SegmentedControl
              value={historyFilter}
              ariaLabel={t("mainTab.historyTitle")}
              options={HISTORY_FILTER_OPTIONS.map((option) => ({
                value: option.id,
                label: t(option.labelKey),
              }))}
              onChange={setHistoryFilter}
            />
            <span className="ui-history__count">
              {formatEntryCount(filteredHistory.length, lang, t)}
            </span>
          </div>
        )}

        <div className="ui-history__body">
          {!historyLoaded ? (
            <div className="ui-history-skeleton" aria-hidden="true">
              {[0, 1, 2].map((row) => (
                <div key={row} className="ui-history-skeleton__row">
                  <div className="ui-skeleton ui-skeleton--meta" />
                  <div className="ui-skeleton ui-skeleton--line" />
                  <div className="ui-skeleton ui-skeleton--line is-short" />
                </div>
              ))}
            </div>
          ) : history.length === 0 ? (
            <div className="ui-empty-state">
              <div className="ui-empty-state__badge" aria-hidden="true">
                <IconMicrophone size={22} weight="regular" />
              </div>
              <div className="ui-empty-state__title">{t("mainTab.emptyTitle")}</div>
              <p className="ui-empty-state__hint">
                {t("mainTab.emptyHintBefore")} <b>{hotkeyLabel}</b> {t("mainTab.emptyHintAfter")}
              </p>
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="ui-empty-state ui-empty-state--compact">{t("mainTab.filterEmpty")}</div>
          ) : (
            <div className="ui-history__groups">
              {groupedHistory.map((group, groupIndex) => (
                <div
                  key={group.id}
                  className="ui-history__group"
                  style={
                    groupIndex > 0
                      ? {
                          contentVisibility: "auto",
                          containIntrinsicSize: "auto 220px",
                        }
                      : undefined
                  }
                >
                  <div className="ui-history__day">{group.label}</div>
                  <div className="ui-history__list">
                    {group.items.map((item) => {
                      const source = getHistorySource(item);
                      const fullEntry = fullEntryCache.get(item.id);
                      const isExpanded = expandedIds.has(item.id);
                      const isLoadingFullEntry = loadingFullEntryIds.has(item.id);
                      const textVariant = textVariants.get(item.id) ?? "cleaned";
                      const displayText =
                        isExpanded && fullEntry
                          ? historyVariantText(fullEntry, textVariant)
                          : item.textPreview;
                      const displayTextLength =
                        isExpanded && fullEntry
                          ? historyVariantText(fullEntry, textVariant).length
                          : item.textLength;
                      const isBusy = item.status === "recording" || item.status === "processing";
                      const isFailed = item.status === "failed" || item.status === "interrupted";
                      const timeLabel = new Date(item.timestamp).toLocaleTimeString("ru-RU", {
                        hour: "2-digit",
                        minute: "2-digit",
                      });

                      return (
                        <article
                          key={item.id}
                          ref={(element) => {
                            if (element) {
                              focusedRowRefs.current.set(item.id, element);
                            } else {
                              focusedRowRefs.current.delete(item.id);
                            }
                          }}
                          className={[
                            "ui-history-entry",
                            focusedEntryId === item.id ? "ui-history-entry--focused" : "",
                            isBusy ? "ui-history-entry--processing" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onDoubleClick={(event) => {
                            if (
                              event.target instanceof Element &&
                              !event.target.closest(".ui-call-brief, button, a")
                            ) {
                              void copyEntryText(item.id);
                            }
                          }}
                        >
                          <div className="ui-history-entry__meta">
                            <time dateTime={item.timestamp}>{timeLabel}</time>
                            {item.duration > 0 && (
                              <>
                                <span className="ui-history-entry__sep" aria-hidden="true" />
                                <span>{formatDurationMs(item.duration * 1000, lang)}</span>
                              </>
                            )}
                            {historyFilter === "all" && (
                              <>
                                <span className="ui-history-entry__sep" aria-hidden="true" />
                                <span className="ui-history-entry__source">
                                  {t(sourceLabelKey(source))}
                                </span>
                              </>
                            )}
                            {isBusy && (
                              <span className="ui-history-entry__status">
                                <Spinner size={11} label={t("mainTab.processing")} />
                                {t("mainTab.processing")}
                              </span>
                            )}
                            {isFailed && (
                              <span className="ui-history-entry__status ui-history-entry__status--error">
                                <IconAlertCircle size={12} stroke={2} aria-hidden="true" />
                                {item.status === "interrupted"
                                  ? t("mainTab.statusInterrupted")
                                  : t("mainTab.statusFailed")}
                              </span>
                            )}
                            <div className="ui-history-entry__actions">
                              {source === "voice" &&
                                item.textLength > 0 &&
                                (item.status === "completed" || !item.status) && (
                                  <Button
                                    className="ui-icon-button"
                                    title={
                                      copied === item.id ? t("mainTab.success") : t("rowMenu.copy")
                                    }
                                    aria-label={
                                      copied === item.id ? t("mainTab.success") : t("rowMenu.copy")
                                    }
                                    onClick={() => void copyEntryText(item.id)}
                                  >
                                    {copied === item.id ? (
                                      <IconCheck size={14} stroke={2.5} />
                                    ) : (
                                      <IconCopy size={14} stroke={2} />
                                    )}
                                  </Button>
                                )}
                              {source === "voice" &&
                                item.textLength > 0 &&
                                (item.status === "completed" || !item.status) && (
                                  <Dialog
                                    trigger={
                                      <Button
                                        className="ui-icon-button"
                                        aria-label={t("mainTab.paste")}
                                        title={t("mainTab.paste")}
                                      >
                                        <IconClipboard size={15} aria-hidden="true" />
                                      </Button>
                                    }
                                    open={pasteEntryId === item.id}
                                    onOpenChange={(open) => {
                                      if (pasting) return;
                                      setPasteFeedback(null);
                                      setPasteEntryId(open ? item.id : null);
                                    }}
                                    title={t("mainTab.paste")}
                                    description={t("mainTab.pasteDescription")}
                                    actions={
                                      <>
                                        <Button
                                          variant="primary"
                                          disabled={pasting}
                                          onClick={() => void pasteHistoryEntry()}
                                        >
                                          {t("mainTab.paste")}
                                        </Button>
                                        {pasteFeedback?.error && (
                                          <Button onClick={() => void copyEntryText(item.id)}>
                                            {t("summary.copy")}
                                          </Button>
                                        )}
                                      </>
                                    }
                                  >
                                    {pasteFeedback?.error && (
                                      <p role="alert" className="ui-history-entry__error">
                                        {pasteFeedback.message}
                                      </p>
                                    )}
                                  </Dialog>
                                )}
                              {item.status === "recording" ? (
                                <span aria-hidden="true" style={{ width: 28, height: 28 }} />
                              ) : item.status === "processing" ? (
                                <Button
                                  variant="destructive"
                                  className="ui-icon-button"
                                  title={t("mainTab.stopProcessing")}
                                  aria-label={t("mainTab.stopProcessing")}
                                  onClick={() => cancelEntry(item.id)}
                                >
                                  <IconSquare size={12} stroke={2} fill="currentColor" />
                                </Button>
                              ) : (item.status === "failed" || item.status === "interrupted") &&
                                ((source === "voice" && item.hasAudio) ||
                                  (source === "call" && item.hasCallTracks) ||
                                  (source === "file" && item.hasFilePath)) ? (
                                <Button
                                  className="ui-icon-button"
                                  disabled={retryingId === item.id}
                                  title={t("mainTab.retryProcess")}
                                  aria-label={t("mainTab.retryProcess")}
                                  onClick={() => {
                                    void retryEntry(item.id);
                                  }}
                                >
                                  {retryingId === item.id ? (
                                    <Spinner size={14} label={t("mainTab.retryProcess")} />
                                  ) : (
                                    <IconRotate2 size={14} stroke={2} />
                                  )}
                                </Button>
                              ) : (
                                <RowActionsMenu
                                  label={t("rowMenu.actions")}
                                  items={
                                    [
                                      (source === "file" || source === "call") && {
                                        key: "edit",
                                        label: t("rowMenu.edit"),
                                        icon: <IconPencil size={14} stroke={2} />,
                                        onSelect: () => {
                                          void editEntry(item.id);
                                        },
                                      },
                                      source === "voice" && {
                                        key: "correction",
                                        label: "Запомнить исправление…",
                                        icon: <IconPencil size={14} />,
                                        onSelect: () => {
                                          void invoke("open_settings_tab", {
                                            tab: "vocabulary",
                                            resultId: item.id,
                                          });
                                        },
                                      },
                                      {
                                        key: "copy",
                                        label:
                                          copied === item.id || retrySucceededId === item.id
                                            ? t("mainTab.success")
                                            : t("rowMenu.copy"),
                                        icon:
                                          copied === item.id || retrySucceededId === item.id ? (
                                            <IconCheck size={14} stroke={2.5} />
                                          ) : (
                                            <IconCopy size={14} stroke={2} />
                                          ),
                                        onSelect: () => {
                                          void copyEntryText(item.id);
                                        },
                                      },
                                      {
                                        key: "summarize",
                                        label: t("rowMenu.summarize"),
                                        icon: <IconListCheck size={14} stroke={2} />,
                                        disabled: !summaryAvailable && item.summaryCount === 0,
                                        hint: t("summary.unavailable.tooltip"),
                                        onSelect: () => {
                                          void loadFullEntry(item.id).then((entry) => {
                                            if (entry) {
                                              setSummaryEntry(entry);
                                            }
                                          });
                                        },
                                      },
                                    ].filter(Boolean) as RowActionItem[]
                                  }
                                />
                              )}
                              {item.status !== "processing" && item.status !== "recording" && (
                                <Button
                                  variant="destructive"
                                  className="ui-icon-button"
                                  title={t("mainTab.delete")}
                                  aria-label={t("mainTab.delete")}
                                  onClick={() => deleteEntry(item.id)}
                                >
                                  <IconTrash size={14} stroke={2} />
                                </Button>
                              )}
                            </div>
                          </div>

                          <div className="ui-history-entry__body">
                            {(item.callBrief || item.fileBrief) && (
                              <section
                                className="ui-call-brief"
                                aria-label={
                                  item.callBrief ? t("summary.callBrief") : t("summary.fileBrief")
                                }
                              >
                                <div className="ui-call-brief__header">
                                  <strong>
                                    {item.callBrief
                                      ? t("summary.callBrief")
                                      : t("summary.fileBrief")}
                                  </strong>
                                  <Button
                                    onClick={() => {
                                      const brief = item.callBrief ?? item.fileBrief ?? "";
                                      void copyText(`brief-${item.id}`, brief);
                                    }}
                                  >
                                    {copied === `brief-${item.id}`
                                      ? t("summary.copied")
                                      : t("summary.copy")}
                                  </Button>
                                </div>
                                <MarkdownText text={item.callBrief ?? item.fileBrief ?? ""} />
                              </section>
                            )}
                            {isBusy ? (
                              <>
                                {displayText ? (
                                  <ExpandableHistoryText
                                    text={displayText}
                                    textLength={displayTextLength}
                                    hasSpeakerTranscript={false}
                                    expanded={isExpanded}
                                    editing={false}
                                    loading={false}
                                    onSpeakerRename={() => {}}
                                    onToggle={() => toggleExpanded(item.id)}
                                  />
                                ) : null}
                                {item.errorMessage ? (
                                  <div className="ui-history-entry__error">{item.errorMessage}</div>
                                ) : null}
                              </>
                            ) : isFailed ? (
                              <div className="ui-history-entry__error">
                                {item.errorMessage || t("mainTab.audioSavedLocally")}
                              </div>
                            ) : (
                              <ExpandableHistoryText
                                text={displayText}
                                textLength={displayTextLength}
                                hasSpeakerTranscript={item.mode === "speakers"}
                                speakers={fullEntry?.speakers}
                                segments={isExpanded ? fullEntry?.segments : undefined}
                                expanded={isExpanded}
                                editing={editingSpeakerEntryId === item.id}
                                loading={isExpanded && isLoadingFullEntry && !fullEntry}
                                onSpeakerRename={(speakerId, label) => {
                                  if (fullEntry) {
                                    return renameSpeaker(fullEntry, speakerId, label);
                                  }
                                }}
                                onToggle={() => toggleExpanded(item.id)}
                              />
                            )}
                            {isExpanded &&
                              fullEntry &&
                              source === "voice" &&
                              historyTextVariants(fullEntry).length > 0 && (
                                <HistoryTextVariantControl
                                  entry={fullEntry}
                                  value={textVariant}
                                  onChange={(value) =>
                                    setTextVariants((current) =>
                                      new Map(current).set(item.id, value),
                                    )
                                  }
                                />
                              )}
                            {item.hasAudio || item.hasCallTracks ? (
                              <div className="ui-history-entry__audio">
                                {fullEntry ? (
                                  <HistoryAudioTrack
                                    entry={fullEntry}
                                    activeAudioId={activeAudioId}
                                    onActiveAudioChange={setActiveAudioId}
                                  />
                                ) : (
                                  <HistoryAudioTrackPlaceholder
                                    loading={isLoadingFullEntry}
                                    onLoadRequested={() => {
                                      void loadFullEntry(item.id);
                                    }}
                                  />
                                )}
                              </div>
                            ) : null}
                            {isExpanded && fullEntry?.callQuality ? (
                              <div className="ui-call-quality-meta">
                                <Badge>{t("mainTab.callQuality.summary")}</Badge>
                                <span>
                                  {t("mainTab.callQuality.replacements", {
                                    count: fullEntry.callQuality.replacements,
                                  })}
                                </span>
                                <Badge
                                  variant={
                                    fullEntry.callQuality.voiceprint.matched ? "success" : "neutral"
                                  }
                                >
                                  {fullEntry.callQuality.voiceprint.matched
                                    ? t("mainTab.callQuality.voiceprintMatched")
                                    : t("mainTab.callQuality.voiceprintNotMatched")}
                                </Badge>
                                {fullEntry.callQuality.warnings?.map((warning) => (
                                  <span key={warning} className="ui-call-quality-meta__warning">
                                    {warning}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))}
              {hiddenHistoryCount > 0 && (
                <Button
                  className="ui-history__more"
                  onClick={() =>
                    setVisibleHistoryLimit((current) =>
                      Math.min(current + HISTORY_RENDER_INCREMENT, filteredHistory.length),
                    )
                  }
                >
                  {t("mainTab.showMoreHistory", {
                    count: Math.min(HISTORY_RENDER_INCREMENT, hiddenHistoryCount),
                  })}
                </Button>
              )}
            </div>
          )}
        </div>
      </section>

      {summaryEntry && (
        <Suspense fallback={null}>
          <LazySummaryModal
            entry={summaryEntry}
            onClose={() => setSummaryEntry(null)}
            onEntryChange={(updated) => {
              setSummaryEntry(updated);
              rememberFullEntry(updated);
              setHistory((current) =>
                current.map((item) =>
                  item.id === updated.id ? toHistoryListEntry(updated) : item,
                ),
              );
              void emit(HISTORY_UPDATED_EVENT, updated);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
