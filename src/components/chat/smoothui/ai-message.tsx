/**
 * Adapted from SmoothUI "AI Message"
 * SmoothUI registry
 *
 * Kept: the action row that slides out of the message's own edge on hover and
 * on focus-within (so keyboard users reach it), and the copy confirmation pop.
 * Changed: Geist classes instead of shadcn/Tailwind, our icons and `Spinner`,
 * an optional meta slot for duration, and translate/retry actions that can be
 * busy independently.
 */

import { type ReactNode, useEffect, useState } from "react";

import { IconCheck, IconCopy, IconLanguage, IconRotate2 } from "../../../lib/icons";
import { Button } from "../../../ui/Button";
import { Spinner } from "../../../ui/Spinner";
import { Tooltip } from "../../../ui/Tooltip";

const COPIED_RESET_MS = 1600;

export type AIMessageAuthor = "user" | "assistant";

export interface AIMessageProps {
  from?: AIMessageAuthor;
  children: ReactNode;
  className?: string;
  /** Plain text handed to the clipboard. Omit to hide the copy action. */
  copyText?: string;
  copyLabel?: string;
  copiedLabel?: string;
  onCopyError?: () => void;
  /** Duration, model or any preformatted metadata. */
  meta?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  retryBusy?: boolean;
  onTranslate?: () => void;
  translateLabel?: string;
  translateBusy?: boolean;
  /** Disables translate/retry while another answer is being generated. */
  actionsDisabled?: boolean;
}

export function AIMessage({
  from = "assistant",
  children,
  className,
  copyText,
  copyLabel = "Copy",
  copiedLabel = "Copied",
  onCopyError,
  meta,
  onRetry,
  retryLabel = "Retry",
  retryBusy = false,
  onTranslate,
  translateLabel = "Translate",
  translateBusy = false,
  actionsDisabled = false,
}: AIMessageProps): ReactNode {
  const [hasCopied, setHasCopied] = useState(false);
  const isUser = from === "user";

  useEffect(() => {
    if (!hasCopied) return;
    const timeout = window.setTimeout(() => setHasCopied(false), COPIED_RESET_MS);
    return () => window.clearTimeout(timeout);
  }, [hasCopied]);

  const copy = async (): Promise<void> => {
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setHasCopied(true);
    } catch {
      onCopyError?.();
    }
  };

  return (
    <div
      className={["chat-message", `chat-message--${from}`, className ?? ""]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="chat-message__body">{children}</div>

      <div className="chat-message__footer">
        {meta ? <span className="chat-message__meta">{meta}</span> : null}

        <div className="chat-message__actions">
          {copyText ? (
            <Tooltip content={hasCopied ? copiedLabel : copyLabel}>
              <Button
                aria-label={hasCopied ? copiedLabel : copyLabel}
                className="chat-icon-button"
                onClick={() => void copy()}
              >
                <span className={hasCopied ? "chat-copy-pop" : undefined}>
                  {hasCopied ? (
                    <IconCheck size={14} stroke={2.5} aria-hidden="true" />
                  ) : (
                    <IconCopy size={14} stroke={2} aria-hidden="true" />
                  )}
                </span>
              </Button>
            </Tooltip>
          ) : null}

          {!isUser && onTranslate ? (
            <Tooltip content={translateLabel}>
              <Button
                aria-label={translateLabel}
                className="chat-icon-button"
                disabled={actionsDisabled || translateBusy}
                onClick={onTranslate}
              >
                {translateBusy ? (
                  <Spinner size={14} />
                ) : (
                  <IconLanguage size={14} stroke={2} aria-hidden="true" />
                )}
              </Button>
            </Tooltip>
          ) : null}

          {!isUser && onRetry ? (
            <Tooltip content={retryLabel}>
              <Button
                aria-label={retryLabel}
                className="chat-icon-button"
                disabled={actionsDisabled || retryBusy}
                onClick={onRetry}
              >
                {retryBusy ? (
                  <Spinner size={14} />
                ) : (
                  <IconRotate2 size={14} stroke={2} aria-hidden="true" />
                )}
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </div>
  );
}
