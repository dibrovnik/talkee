import type { ReactElement } from "react";
import { IconCheck, IconCopy, IconPhoneCall } from "../../../lib/icons";
import { islandBarScale } from "./islandLevel";

/** Shared atoms for the notch island so the settings demo paints the same look. */

export function formatIslandTimer(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function IslandRecordingDot({ label }: { label: string }): ReactElement {
  return <span className="talkee-island__dot" role="status" aria-label={label} />;
}

export function IslandTimer({ elapsedMs }: { elapsedMs: number }): ReactElement {
  return <span className="talkee-island__timer">{formatIslandTimer(elapsedMs)}</span>;
}

/** Five bars driven by the native RMS/peak level; `demo` breathes without a mic. */
export function IslandLevelBars({
  level,
  demo = false,
}: {
  level: number;
  demo?: boolean;
}): ReactElement {
  return (
    <span className="talkee-island__bars" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((index) => (
        <span
          key={index}
          className={demo ? "island-level-bar island-level-bar--demo" : "island-level-bar"}
          style={{ transform: `scaleY(${islandBarScale(level, index)})` }}
        />
      ))}
    </span>
  );
}

export function IslandProcessingPulse({
  label,
  reduced,
}: {
  label: string;
  reduced: boolean;
}): ReactElement {
  return (
    <span
      role="status"
      aria-label={label}
      className="talkee-island__pulse"
      style={reduced ? { animation: "none" } : undefined}
    />
  );
}

export function IslandDoneMark({ label }: { label: string }): ReactElement {
  return (
    <span className="talkee-island__check" role="status" aria-label={label}>
      <IconCheck size={13} stroke={2.6} aria-hidden="true" />
    </span>
  );
}

export function IslandCopyButton({
  label,
  copied = false,
  iconOnly = false,
  onClick,
}: {
  label: string;
  copied?: boolean;
  iconOnly?: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`talkee-island__action${iconOnly ? " talkee-island__action--icon" : ""}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {copied ? <IconCheck size={12} stroke={2.4} aria-hidden="true" /> : null}
      {!copied && <IconCopy size={iconOnly ? 12 : 11} stroke={2} aria-hidden="true" />}
      {!iconOnly && <span>{label}</span>}
    </button>
  );
}

export function IslandNoticeAction({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="talkee-island__action talkee-island__action--primary"
      onClick={onClick}
    >
      {label}
    </button>
  );
}

export function IslandCleanupMark({ label }: { label: string }): ReactElement {
  return <span className="talkee-island__cleanup" role="img" aria-label={label} title={label} />;
}

export function IslandCallLabel({ label }: { label: string }): ReactElement {
  return (
    <span className="talkee-island__call">
      <IconPhoneCall size={11} stroke={2} aria-hidden="true" />
      {label}
    </span>
  );
}
