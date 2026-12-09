import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { NATIVE_VOICE_LEVEL_EVENT } from "../../../lib/hotkeyEvents";
import { useI18n } from "../../../lib/i18n";
import { logError } from "../../../lib/logger";
import "../../../styles/island.css";
import { TextTicker } from "../ticker/TextTicker";
import {
  IslandCallLabel,
  IslandCleanupMark,
  IslandCopyButton,
  IslandDoneMark,
  IslandLevelBars,
  IslandNoticeAction,
  IslandProcessingPulse,
  IslandRecordingDot,
  IslandTimer,
} from "./IslandVisuals";
import {
  computeIslandLayout,
  type IslandLayout,
  type IslandLayoutInput,
  type IslandVisualState,
  islandTransition,
} from "./islandLayout";
import { islandVoiceLevel } from "./islandLevel";
import { type IslandNotice, islandShowsCopyButton, islandShowsNoticeCopy } from "./islandState";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";

const LEVEL_FRAME_MS = 1000 / 30;
const COPIED_FEEDBACK_MS = 1400;

export interface IslandPresentationProps {
  anchor: IslandLayoutInput;
  state: IslandVisualState;
  notice: IslandNotice | null;
  cleanupEnabled: boolean;
  elapsedMs: number;
  tickerText: string;
  tickerLive: boolean;
  copyText: string | null;
}

export function IslandPresentation({
  anchor,
  state,
  notice,
  cleanupEnabled,
  elapsedMs,
  tickerText,
  tickerLive,
  copyText,
}: IslandPresentationProps): ReactElement {
  const { t } = useI18n();
  const reduced = usePrefersReducedMotion();
  const { copied, copy } = useCopyFeedback();
  const layout = computeIslandLayout(state, anchor, {
    cleanupEnabled,
    noticeText: notice?.message ?? "",
    ticker: tickerText.length > 0,
  });
  const earWidth = Math.max(0, (layout.width - anchor.notchWidth) / 2);
  const bottomRadius = layout.expanded ? 22 : 14;
  const showDoneCopy = islandShowsCopyButton(state, copyText) && Boolean(copyText);
  const showNoticeCopy = islandShowsNoticeCopy(state, notice, copyText) && Boolean(copyText);
  const slotHeight = tickerText ? anchor.notchHeight : undefined;

  const leftContent = islandLeftContent({
    layout,
    state,
    elapsedMs,
    doneCopy: showDoneCopy,
    listeningLabel: t("widget.listening"),
    cleanupLabel: t("cleanup.indicator"),
    doneLabel: t("widget.pasted"),
  });
  const rightContent = islandRightContent({
    layout,
    state,
    reduced,
    doneCopy: showDoneCopy,
    processingLabel: t("widget.processing"),
    copyLabel: copied ? t("island.copied") : t("island.copy"),
    copied,
    onCopy: () => copy(copyText ?? ""),
    doneLabel: t("widget.pasted"),
    callLabel: t("widget.island.call"),
  });

  return (
    <div className="talkee-island" data-state={state}>
      <div
        className="talkee-island__shell"
        style={{
          width: layout.width,
          height: layout.height,
          borderBottomLeftRadius: bottomRadius,
          borderBottomRightRadius: bottomRadius,
          opacity: reduced && state === "idle" ? 0 : 1,
          transition: islandTransition(reduced),
        }}
      >
        <div
          className="talkee-island__ear talkee-island__ear--left"
          style={{
            width: earWidth,
            height: slotHeight ?? "100%",
            transition: islandTransition(reduced),
          }}
        >
          <SlotContent key={`left:${leftContent.key}`} node={leftContent.node} />
        </div>
        <div
          className="talkee-island__ear talkee-island__ear--right"
          style={{
            width: earWidth,
            height: slotHeight ?? "100%",
            transition: islandTransition(reduced),
          }}
        >
          <SlotContent key={`right:${rightContent.key}`} node={rightContent.node} />
        </div>

        {layout.expanded && notice && (
          <div className="talkee-island__notice" style={{ top: anchor.notchHeight + 8 }}>
            <div className="talkee-island__notice-line">
              <span
                aria-hidden="true"
                className={`talkee-island__notice-mark${
                  notice.tone === "info" ? " talkee-island__notice-mark--info" : ""
                }`}
              />
              <p className="talkee-island__notice-text" aria-live="polite">
                {notice.message}
              </p>
            </div>
            {(showNoticeCopy || notice.actionLabel) && (
              <div className="talkee-island__notice-actions">
                {showNoticeCopy && (
                  <IslandCopyButton
                    label={copied ? t("island.copied") : t("island.copy")}
                    copied={copied}
                    onClick={() => copy(copyText ?? "")}
                  />
                )}
                {notice.actionLabel && (
                  <IslandNoticeAction
                    label={notice.actionLabel}
                    onClick={() => {
                      if (notice.actionTab) {
                        void invoke("open_settings_tab", { tab: notice.actionTab });
                      }
                      void invoke("hide_widget_notice");
                    }}
                  />
                )}
              </div>
            )}
          </div>
        )}

        {tickerText && (
          <div className="talkee-island__ticker">
            <TextTicker text={tickerText} live={tickerLive} />
          </div>
        )}
      </div>
    </div>
  );
}

interface SlotContentProps {
  node: ReactNode;
}

interface IslandSlotContent {
  key: string;
  node: ReactNode;
}

function islandLeftContent({
  layout,
  state,
  elapsedMs,
  doneCopy,
  listeningLabel,
  cleanupLabel,
  doneLabel,
}: {
  layout: IslandLayout;
  state: IslandVisualState;
  elapsedMs: number;
  doneCopy: boolean;
  listeningLabel: string;
  cleanupLabel: string;
  doneLabel: string;
}): IslandSlotContent {
  if (layout.leftSlot === "recording" || layout.leftSlot === "call") {
    return {
      key: layout.leftSlot,
      node: (
        <>
          <IslandRecordingDot label={listeningLabel} />
          <IslandTimer elapsedMs={elapsedMs} />
        </>
      ),
    };
  }
  if (layout.leftSlot === "cleanup") {
    return { key: "cleanup", node: <IslandCleanupMark label={cleanupLabel} /> };
  }
  if (state === "done" && doneCopy) {
    return { key: "done-copy", node: <IslandDoneMark label={doneLabel} /> };
  }
  return { key: "empty", node: null };
}

function islandRightContent({
  layout,
  state,
  reduced,
  doneCopy,
  processingLabel,
  copyLabel,
  copied,
  onCopy,
  doneLabel,
  callLabel,
}: {
  layout: IslandLayout;
  state: IslandVisualState;
  reduced: boolean;
  doneCopy: boolean;
  processingLabel: string;
  copyLabel: string;
  copied: boolean;
  onCopy: () => void;
  doneLabel: string;
  callLabel: string;
}): IslandSlotContent {
  if (layout.rightSlot === "level") {
    return { key: "level", node: <LevelBars active={state === "recording"} /> };
  }
  if (layout.rightSlot === "spinner") {
    return {
      key: "spinner",
      node: <IslandProcessingPulse label={processingLabel} reduced={reduced} />,
    };
  }
  if (layout.rightSlot === "check") {
    if (doneCopy) {
      return {
        key: "copy",
        node: <IslandCopyButton label={copyLabel} copied={copied} iconOnly onClick={onCopy} />,
      };
    }
    return { key: "check", node: <IslandDoneMark label={doneLabel} /> };
  }
  if (layout.rightSlot === "call") {
    return { key: "call", node: <IslandCallLabel label={callLabel} /> };
  }
  return { key: "empty", node: null };
}

function SlotContent({ node }: SlotContentProps): ReactElement {
  return <div className="island-slot-content">{node}</div>;
}

function LevelBars({ active }: { active: boolean }): ReactElement {
  const level = useVoiceLevel(active);
  return <IslandLevelBars level={level} />;
}

function useCopyFeedback(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copy = (text: string): void => {
    if (!text.trim()) {
      return;
    }
    void writeText(text)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, COPIED_FEEDBACK_MS);
      })
      .catch((error) => {
        void logError("ISLAND", `Failed to copy island text: ${String(error)}`);
      });
  };

  return { copied, copy };
}

function useVoiceLevel(active: boolean): number {
  const [level, setLevel] = useState(0);
  const lastFrame = useRef(0);

  useEffect(() => {
    if (!active) {
      setLevel(0);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<{ rms: number; peak: number }>(NATIVE_VOICE_LEVEL_EVENT, (event) => {
      const now = performance.now();
      if (now - lastFrame.current < LEVEL_FRAME_MS) {
        return;
      }
      lastFrame.current = now;
      const { rms, peak } = event.payload;
      const next = islandVoiceLevel(rms, peak);
      if (!disposed) {
        setLevel(next);
      }
    })
      .then((stop) => {
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      })
      .catch((error) => {
        if (!disposed)
          void logError("ISLAND", `Failed to listen for voice levels: ${String(error)}`);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [active]);

  return level;
}
