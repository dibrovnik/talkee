import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from "react";
import { IconTrash } from "../lib/icons";
import { Button, type ButtonSize } from "./Button";
import { Spinner } from "./Spinner";

const DEFAULT_TIMEOUT = 4000;

type Phase = "idle" | "armed" | "pending";

export interface InlineConfirmProps {
  onConfirm: () => void | Promise<void>;
  /** Idle button label. */
  label?: string;
  /** Armed confirmation label. */
  confirmLabel?: string;
  /** Armed cancellation label. */
  cancelLabel?: string;
  /** Short question shown between the two buttons while armed. */
  question?: string;
  disabled?: boolean;
  /** Auto-cancel after this many milliseconds; 0 keeps it armed. */
  timeoutMs?: number;
  size?: ButtonSize;
  className?: string;
}

/**
 * Two-step delete confirmation that stays in place: Delete turns into a
 * question with Confirm/Cancel, Escape cancels, and the question times out so
 * a stray press never leaves the control stuck. The caller owns the undo toast
 * after `onConfirm` resolves.
 */
export function InlineConfirm({
  onConfirm,
  label = "Удалить",
  confirmLabel = "Подтвердить",
  cancelLabel = "Отмена",
  question = "Удалить?",
  disabled = false,
  timeoutMs = DEFAULT_TIMEOUT,
  size = "regular",
  className,
}: InlineConfirmProps): ReactElement {
  const [phase, setPhase] = useState<Phase>("idle");
  const idleButtonRef = useRef<HTMLButtonElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<number | null>(null);

  const clearTimer = (): void => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  const focusIdleIfInside = (): void => {
    if (!groupRef.current?.contains(document.activeElement)) return;
    requestAnimationFrame(() => idleButtonRef.current?.focus());
  };

  useEffect(() => clearTimer, []);

  useEffect(() => {
    if (disabled && phase !== "idle") setPhase("idle");
  }, [disabled, phase]);

  useEffect(() => {
    clearTimer();
    if (phase !== "armed" || timeoutMs <= 0) return;
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null;
      setPhase("idle");
      focusIdleIfInside();
    }, timeoutMs);
    return clearTimer;
  }, [phase, timeoutMs]);

  const cancel = (returnFocus: boolean): void => {
    clearTimer();
    setPhase("idle");
    if (returnFocus) {
      requestAnimationFrame(() => idleButtonRef.current?.focus());
    }
  };

  const confirm = async (): Promise<void> => {
    if (phase !== "armed") return;
    clearTimer();
    setPhase("pending");
    try {
      await onConfirm();
      setPhase("idle");
      focusIdleIfInside();
    } catch {
      // The caller reports the failure (usually with an error toast); never
      // leave the control stuck in a pending state.
      setPhase("idle");
      focusIdleIfInside();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape" && phase !== "idle") {
      event.preventDefault();
      cancel(true);
    }
  };

  if (phase === "idle") {
    return (
      <Button
        ref={idleButtonRef}
        type="button"
        variant="destructive"
        size={size}
        disabled={disabled}
        className={className}
        onClick={() => setPhase("armed")}
      >
        <IconTrash size={14} aria-hidden="true" />
        {label}
      </Button>
    );
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: the two buttons already name the action; a fieldset would add form chrome to an inline control.
    <div
      ref={groupRef}
      className={["ui-inline-confirm", className].filter(Boolean).join(" ")}
      role="group"
      aria-label={question}
      onKeyDown={handleKeyDown}
    >
      <span className="ui-inline-confirm__question">{question}</span>
      <Button
        type="button"
        variant="destructive"
        size={size}
        autoFocus
        disabled={phase === "pending"}
        aria-busy={phase === "pending"}
        onClick={() => {
          void confirm();
        }}
      >
        {phase === "pending" ? <Spinner size={12} label={question} /> : null}
        {confirmLabel}
      </Button>
      <Button type="button" size={size} disabled={phase === "pending"} onClick={() => cancel(true)}>
        {cancelLabel}
      </Button>
    </div>
  );
}
