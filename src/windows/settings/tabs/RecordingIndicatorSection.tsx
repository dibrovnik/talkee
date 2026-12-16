import { invoke } from "@tauri-apps/api/core";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";
import { useI18n } from "../../../lib/i18n";
import { IconCheck, IconCopy, IconPlayerPlay, IconSquare } from "../../../lib/icons";
import { isWindows } from "../../../lib/platform";
import type { AppSettings } from "../../../lib/store";
import "../../../styles/island.css";
import { Button } from "../../../ui/Button";
import { FormRow } from "../../../ui/FormRow";
import { FormSection } from "../../../ui/FormSection";
import { PopUpButton } from "../../../ui/PopUpButton";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import {
  IslandDoneMark,
  IslandLevelBars,
  IslandProcessingPulse,
  IslandRecordingDot,
  IslandTimer,
} from "../../widget/island/IslandVisuals";
import { computeIslandLayout, islandTransition } from "../../widget/island/islandLayout";
import { usePrefersReducedMotion } from "../../widget/island/usePrefersReducedMotion";
import { TextTicker } from "../../widget/ticker/TextTicker";

interface IslandAvailability {
  hasNotchScreen: boolean;
}

/** A MacBook 14" notch, in points, at the real island height. */
const DEMO_ANCHOR = { notchWidth: 180, notchHeight: 32 };
const DEMO_LEVEL = 0.62;
const DEMO_START_MS = 7_000;
const DEMO_STEP_MS = { recording: 2400, processing: 1600, done: 2400 } as const;
const DEMO_TICKER_TEXT =
  "Проверка бегущей строки: текст появляется прямо под чёлкой, без отдельного окна.";
/** Mirrors the three-wave pill illustration in PillPresentation. */
const DEMO_WAVES = [
  "M0 17 C 24 16, 42 16, 58 17 S 82 5, 96 6 S 122 28, 140 17 S 174 16, 190 17",
  "M0 17 C 20 18, 42 18, 58 17 S 78 30, 96 29 S 118 4, 138 17 S 170 18, 190 17",
  "M0 17 C 22 17, 44 16, 60 17 S 84 11, 96 12 S 116 23, 136 17 S 170 16, 190 17",
] as const;

type DemoState = keyof typeof DEMO_STEP_MS;

export function RecordingIndicatorSection({
  presentation,
  fallback,
  textDisplay,
  onPresentationChange,
  onFallbackChange,
  onTextDisplayChange,
}: {
  presentation: AppSettings["widgetPresentation"];
  fallback: AppSettings["islandFallback"];
  textDisplay: AppSettings["textDisplay"];
  onPresentationChange: (value: AppSettings["widgetPresentation"]) => void;
  onFallbackChange: (value: AppSettings["islandFallback"]) => void;
  onTextDisplayChange: (value: AppSettings["textDisplay"]) => void;
}): ReactElement {
  const { t } = useI18n();
  const [hasNotchScreen, setHasNotchScreen] = useState(true);

  useEffect(() => {
    if (isWindows()) {
      setHasNotchScreen(false);
      return;
    }
    let disposed = false;
    void invoke<IslandAvailability>("get_island_availability", { fallback })
      .then((availability) => {
        if (!disposed) setHasNotchScreen(availability.hasNotchScreen);
      })
      .catch(() => {
        if (!disposed) setHasNotchScreen(true);
      });
    return () => {
      disposed = true;
    };
  }, [fallback]);

  const windows = isWindows();

  return (
    <FormSection title={t("settings.indicator.title")}>
      {/* The notch island presentation only exists on macOS; Windows always
          shows the pill, so the switcher and its fallback row are hidden. */}
      {!windows && (
        <FormRow
          label={t("settings.indicator.title")}
          control={
            <SegmentedControl
              ariaLabel={t("settings.indicator.title")}
              value={presentation}
              onChange={onPresentationChange}
              options={[
                { value: "pill", label: t("settings.indicator.pill") },
                { value: "island", label: t("settings.indicator.island") },
              ]}
            />
          }
        />
      )}
      <IndicatorDemo presentation={presentation} textDisplay={textDisplay} />
      {!hasNotchScreen && (
        <div
          style={{ fontSize: "var(--fs-caption)", color: "var(--label-2)", padding: "0 16px 10px" }}
        >
          {t("settings.indicator.noNotch")}
        </div>
      )}
      <FormRow
        label={t("settings.indicator.text")}
        description={t("settings.indicator.textHint")}
        control={
          <SegmentedControl
            ariaLabel={t("settings.indicator.text")}
            value={textDisplay}
            onChange={onTextDisplayChange}
            options={[
              { value: "window", label: t("settings.indicator.textWindow") },
              { value: "ticker", label: t("settings.indicator.textTicker") },
            ]}
          />
        }
      />
      {!windows && (
        <FormRow
          label={t("settings.indicator.fallback")}
          control={
            <PopUpButton
              ariaLabel={t("settings.indicator.fallback")}
              value={fallback}
              onChange={(value) => onFallbackChange(value === "pill" ? "pill" : "island")}
              options={[
                { value: "island", label: t("settings.indicator.fallbackIsland") },
                { value: "pill", label: t("settings.indicator.fallbackPill") },
              ]}
            />
          }
        />
      )}
    </FormSection>
  );
}

/** A live preview of the selected indicator, with a real-size notch for the island. */
function IndicatorDemo({
  presentation,
  textDisplay,
}: {
  presentation: AppSettings["widgetPresentation"];
  textDisplay: AppSettings["textDisplay"];
}): ReactElement {
  const { t } = useI18n();
  const reduced = usePrefersReducedMotion();
  const [state, setState] = useState<DemoState>("recording");
  const [elapsedMs, setElapsedMs] = useState(DEMO_START_MS);
  const [playing, setPlaying] = useState(false);
  const ticker = textDisplay === "ticker";
  const layout = computeIslandLayout(state, DEMO_ANCHOR, {
    cleanupEnabled: true,
    noticeText: "",
    ticker,
  });
  const earWidth = Math.max(0, (layout.width - DEMO_ANCHOR.notchWidth) / 2);
  const radius = layout.expanded ? 22 : 14;
  const isIsland = presentation === "island";
  const kindLabel = t(isIsland ? "settings.indicator.island" : "settings.indicator.pill");
  const textModeLabel = t(
    ticker ? "settings.indicator.textTicker" : "settings.indicator.textWindow",
  );
  const label = t(
    state === "recording"
      ? "widget.listening"
      : state === "processing"
        ? "widget.processing"
        : "widget.pasted",
  );

  useEffect(() => {
    if (!playing) {
      return;
    }
    const next: DemoState =
      state === "recording" ? "processing" : state === "processing" ? "done" : "recording";
    const timer = window.setTimeout(() => {
      if (next === "recording") {
        setElapsedMs(DEMO_START_MS);
      }
      setState(next);
    }, DEMO_STEP_MS[state]);
    return () => window.clearTimeout(timer);
  }, [playing, state]);

  useEffect(() => {
    if (!playing || state !== "recording") {
      return;
    }
    const timer = window.setInterval(() => setElapsedMs((value) => value + 250), 250);
    return () => window.clearInterval(timer);
  }, [playing, state]);

  return (
    <div className="island-demo">
      <div
        className={[
          "island-demo__stage",
          isIsland ? "" : "island-demo__stage--pill",
          textDisplay === "window" ? "island-demo__stage--window" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        role="img"
        aria-label={`${kindLabel}: ${label}. ${textModeLabel}`}
      >
        {isIsland ? (
          <>
            <div
              className="island-demo__notch"
              style={{ width: DEMO_ANCHOR.notchWidth, height: DEMO_ANCHOR.notchHeight }}
            />
            <div
              className="talkee-island talkee-island--embedded island-demo__island"
              aria-hidden="true"
            >
              <div
                className="talkee-island__shell"
                style={{
                  width: layout.width,
                  height: layout.height,
                  borderBottomLeftRadius: radius,
                  borderBottomRightRadius: radius,
                  transition: islandTransition(reduced),
                }}
              >
                <DemoEar side="left" width={earWidth} contentKey={`left-${state}`}>
                  {state === "recording" && (
                    <>
                      <IslandRecordingDot label={t("widget.listening")} />
                      <IslandTimer elapsedMs={elapsedMs} />
                    </>
                  )}
                  {state === "processing" && <span className="talkee-island__cleanup" />}
                  {state === "done" && <IslandDoneMark label={t("widget.pasted")} />}
                </DemoEar>
                <DemoEar side="right" width={earWidth} contentKey={`right-${state}`}>
                  {state === "recording" && <IslandLevelBars level={DEMO_LEVEL} demo />}
                  {state === "processing" && (
                    <IslandProcessingPulse label={t("widget.processing")} reduced={reduced} />
                  )}
                  {state === "done" && <DemoCopyChip />}
                </DemoEar>
                {ticker ? (
                  <div className="talkee-island__ticker">
                    <TextTicker text={DEMO_TICKER_TEXT} live={false} />
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : (
          <div className="talkee-pill island-demo__pill" aria-hidden="true">
            <PillDemoWidget key={state} state={state} textDisplay={textDisplay} />
          </div>
        )}
        {textDisplay === "window" ? <DemoTextWindow inline={!isIsland} /> : null}
      </div>
      <div className="island-demo__footer">
        <span className="island-demo__caption">
          <span className="island-demo__caption-dot" data-state={state} />
          <span>{kindLabel}</span>
          <span className="island-demo__caption-sep" aria-hidden="true">
            ·
          </span>
          <span>{label}</span>
          <span className="island-demo__caption-sep" aria-hidden="true">
            ·
          </span>
          <span>{textModeLabel}</span>
        </span>
        <Button
          aria-pressed={playing}
          onClick={() => setPlaying((value) => !value)}
          style={{ minWidth: 124 }}
        >
          {playing ? (
            <IconSquare size={11} aria-hidden="true" />
          ) : (
            <IconPlayerPlay size={11} aria-hidden="true" />
          )}
          {playing ? t("island.demo.stop") : t("island.demo.play")}
        </Button>
      </div>
    </div>
  );
}

function DemoEar({
  side,
  width,
  contentKey,
  children,
}: {
  side: "left" | "right";
  width: number;
  contentKey: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={`talkee-island__ear talkee-island__ear--${side}`}
      style={{ width, height: DEMO_ANCHOR.notchHeight }}
    >
      <div key={contentKey} className="island-slot-content">
        {children}
      </div>
    </div>
  );
}

/** The same pill surface as the widget, without microphone or clipboard wiring. */
function PillDemoWidget({
  state,
  textDisplay,
}: {
  state: DemoState;
  textDisplay: AppSettings["textDisplay"];
}): ReactElement {
  if (textDisplay === "ticker") {
    return (
      <div className="island-demo__pill-ticker">
        {state === "recording" ? <span className="island-demo__pill-live" /> : null}
        <TextTicker text={DEMO_TICKER_TEXT} live={false} />
      </div>
    );
  }

  if (state === "done") {
    return (
      <div className="island-demo__pill-done">
        <span className="widget-paste-done" role="status">
          <IconCheck size={14} stroke={2.4} aria-hidden="true" />
        </span>
      </div>
    );
  }
  return (
    <div className={`flow-recording-widget is-${state}`}>
      <svg viewBox="0 0 190 34" preserveAspectRatio="none" aria-hidden="true">
        {DEMO_WAVES.map((path, index) => (
          <path key={path} className={`widget-wave-line widget-wave-line-${index + 1}`} d={path} />
        ))}
      </svg>
      {state === "recording" && <span className="flow-widget-long-mark is-record" />}
    </div>
  );
}

/** The separate text window, placed where the real overlay appears. */
function DemoTextWindow({ inline }: { inline: boolean }): ReactElement {
  const { t } = useI18n();
  return (
    <div
      className={[
        "island-demo__text-window",
        inline ? "island-demo__text-window--inline" : "island-demo__text-window--island",
      ].join(" ")}
      aria-hidden="true"
    >
      <div className="island-demo__text-window-head">
        <span>{t("settings.indicator.textWindow")}</span>
        <IconCopy size={11} stroke={2} />
      </div>
      <p>{t("settings.indicator.textSample")}</p>
    </div>
  );
}

/** Visual echo of the done-state copy affordance; the preview is pointer-free. */
function DemoCopyChip(): ReactElement {
  return (
    <span
      className="talkee-island__action talkee-island__action--icon talkee-island__action--static"
      aria-hidden="true"
    >
      <IconCopy size={12} stroke={2} />
    </span>
  );
}
