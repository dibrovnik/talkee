import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { IconCheck, IconChevronDown, IconTrash } from "../lib/icons";

const TRACK_HEIGHT = 44;
const HANDLE_SIZE = 36;
const TRACK_PADDING = 4;
const DEFAULT_WIDTH = 280;
const MIN_WIDTH = 220;
const MAX_WIDTH = 380;
const THRESHOLD = 0.85;
const KEYBOARD_STEP = 10;
const DEFAULT_RESET_DELAY = 1800;

export interface SlideConfirmProps {
  /** Instruction shown on the track and used as the accessible name. */
  label: string;
  /** Short confirmation shown once the handle reaches the end. */
  confirmedLabel?: string;
  onConfirm: () => void;
  disabled?: boolean;
  /** Uses the danger state tokens for the fill, border and label. */
  destructive?: boolean;
  /** Track length in pixels; clamped to 220–380 like the Bencho block. */
  width?: number;
  /** Time before the completed track returns to rest; 0 keeps it completed. */
  resetDelay?: number;
  className?: string;
  id?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampWidth(width: number | undefined): number {
  if (width === undefined || !Number.isFinite(width)) return DEFAULT_WIDTH;
  return Math.round(clamp(width, MIN_WIDTH, MAX_WIDTH));
}

/**
 * Slide-to-confirm control inspired by Bencho: the handle follows the pointer
 * exactly, and past 85% of the travel it takes over and finishes the slide by
 * itself. Keyboard: arrows move in 10% steps, Home resets, End or Enter/Space
 * completes. The value is deliberately not a controlled prop — this is a
 * one-shot gesture, not a setting.
 */
export function SlideConfirm({
  label,
  confirmedLabel = "Готово",
  onConfirm,
  disabled = false,
  destructive = false,
  width,
  resetDelay = DEFAULT_RESET_DELAY,
  className,
  id,
}: SlideConfirmProps): ReactElement {
  const trackWidth = clampWidth(width);
  const travel = trackWidth - HANDLE_SIZE - TRACK_PADDING * 2;
  const markLeft = TRACK_PADDING + HANDLE_SIZE + travel * THRESHOLD;

  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startProgress: number;
    travel: number;
  } | null>(null);
  const progressRef = useRef(0);
  const confirmedRef = useRef(false);
  const resetTimerRef = useRef<number | null>(null);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (disabled && (confirmedRef.current || dragRef.current)) {
      dragRef.current = null;
      confirmedRef.current = false;
      progressRef.current = 0;
      setDragging(false);
      setConfirmed(false);
      setProgress(0);
    }
  }, [disabled]);

  const applyProgress = (next: number): void => {
    const value = clamp(next, 0, 1);
    progressRef.current = value;
    setProgress(value);
  };

  const reset = (): void => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    confirmedRef.current = false;
    dragRef.current = null;
    progressRef.current = 0;
    setDragging(false);
    setConfirmed(false);
    setProgress(0);
  };

  const complete = (): void => {
    if (disabled || confirmedRef.current) return;
    confirmedRef.current = true;
    dragRef.current = null;
    progressRef.current = 1;
    setDragging(false);
    setConfirmed(true);
    setProgress(1);
    try {
      onConfirm();
    } finally {
      if (resetDelay > 0) {
        if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = window.setTimeout(reset, resetDelay);
      }
    }
  };

  const endDrag = (commit: boolean): void => {
    dragRef.current = null;
    setDragging(false);
    if (commit && progressRef.current >= THRESHOLD) {
      complete();
      return;
    }
    applyProgress(0);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (disabled || confirmedRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startProgress: progressRef.current,
      travel: Math.max(
        1,
        (trackRef.current?.getBoundingClientRect().width ?? trackWidth) -
          HANDLE_SIZE -
          TRACK_PADDING * 2,
      ),
    };
    setDragging(true);
    trackRef.current?.focus();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    applyProgress(drag.startProgress + (event.clientX - drag.startX) / drag.travel);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // The browser releases the implicit capture after pointerup; releasing it
    // here would dispatch lostpointercapture before the progress is committed.
    endDrag(true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        event.preventDefault();
        if (!confirmedRef.current) {
          applyProgress(progressRef.current + KEYBOARD_STEP / 100);
        }
        break;
      case "ArrowLeft":
      case "ArrowDown":
        event.preventDefault();
        if (!confirmedRef.current) {
          applyProgress(progressRef.current - KEYBOARD_STEP / 100);
        }
        break;
      case "Home":
        event.preventDefault();
        if (!confirmedRef.current) applyProgress(0);
        break;
      case "End":
      case "Enter":
      case " ":
        event.preventDefault();
        complete();
        break;
      case "Escape":
        if (dragging || confirmedRef.current) {
          event.preventDefault();
          reset();
        }
        break;
      default:
        break;
    }
  };

  const Icon = confirmed ? IconCheck : destructive ? IconTrash : IconChevronDown;
  const handleIconStyle: CSSProperties | undefined =
    !confirmed && !destructive ? { transform: "rotate(-90deg)" } : undefined;

  return (
    <div className="ui-slide-confirm-shell" style={{ width: trackWidth, maxWidth: "100%" }}>
      <div
        id={id}
        ref={trackRef}
        className={["ui-slide-confirm", className].filter(Boolean).join(" ")}
        style={{ height: TRACK_HEIGHT }}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
        aria-valuetext={confirmed ? confirmedLabel : `${Math.round(progress * 100)}%`}
        aria-disabled={disabled}
        data-dragging={dragging}
        data-confirmed={confirmed}
        data-disabled={disabled}
        data-destructive={destructive}
        onKeyDown={handleKeyDown}
      >
        <span
          className="ui-slide-confirm__fill"
          style={{ transform: `scaleX(${progress})` }}
          aria-hidden="true"
        />
        <span className="ui-slide-confirm__mark" style={{ left: markLeft }} aria-hidden="true" />
        <span className="ui-slide-confirm__label" aria-hidden="true">
          {confirmed ? confirmedLabel : label}
        </span>
        <div
          className="ui-slide-confirm__handle"
          style={{ transform: `translateX(${progress * travel}px)` }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={(event) => {
            if (dragRef.current?.pointerId !== event.pointerId) return;
            endDrag(false);
          }}
          onLostPointerCapture={() => {
            if (dragRef.current) endDrag(false);
          }}
          aria-hidden="true"
        >
          <Icon size={16} weight="bold" style={handleIconStyle} />
        </div>
      </div>
      <span className="ui-sr-only" role="status" aria-live="polite">
        {confirmed ? confirmedLabel : ""}
      </span>
    </div>
  );
}
