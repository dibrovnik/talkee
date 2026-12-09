/**
 * Adapted from SmoothUI "AI Prompt Input"
 * SmoothUI registry
 *
 * Kept: autogrowing textarea measured from its own scroll height, Enter to
 * send / Shift+Enter for a new line, attachment chips that animate in and out,
 * and the send control that swaps to a busy state.
 * Changed: Geist markup instead of shadcn/Tailwind, record chips carry
 * time/duration/source metadata, and the toolbar exposes slots for the attach
 * control and the context meter.
 */

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";

import { IconArrowUp, IconX } from "../../../lib/icons";
import { Button } from "../../../ui/Button";
import { Spinner } from "../../../ui/Spinner";
import { Tooltip } from "../../../ui/Tooltip";

const MAX_INPUT_HEIGHT_PX = 156;
const SUBMIT_ICON_SIZE = 17;
const SPRING_DEFAULT = { bounce: 0.1, duration: 0.25, type: "spring" as const };

export interface AIPromptAttachment {
  id: string;
  title: string;
  /** Time · duration · source, preformatted by the caller. */
  meta: string;
}

export interface AIPromptInputProps {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: (value: string) => void;
  placeholder?: string;
  ariaLabel: string;
  attachments?: AIPromptAttachment[];
  onRemoveAttachment?: (id: string) => void;
  removeAttachmentLabel?: (title: string) => string;
  /** Left side of the toolbar — the attach control lives here. */
  toolbarStart?: ReactNode;
  /** Right side of the toolbar before the send control — the context meter. */
  toolbarEnd?: ReactNode;
  /** Small caption under the toolbar. */
  hint?: string;
  busy?: boolean;
  sendLabel?: string;
  busyLabel?: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}

export function AIPromptInput({
  value,
  onValueChange,
  onSubmit,
  placeholder = "Ask anything…",
  ariaLabel,
  attachments = [],
  onRemoveAttachment,
  removeAttachmentLabel,
  toolbarStart,
  toolbarEnd,
  hint,
  busy = false,
  sendLabel = "Send",
  busyLabel = "Sending…",
  inputRef,
}: AIPromptInputProps): ReactNode {
  const shouldReduceMotion = useReducedMotion();
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = inputRef ?? innerRef;
  const canSubmit = value.trim().length > 0 && !busy;

  const resize = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    // Collapse first, otherwise scrollHeight only ever grows.
    textarea.style.height = "0px";
    const nextHeight = Math.min(textarea.scrollHeight, MAX_INPUT_HEIGHT_PX);
    textarea.style.height = `${Math.max(nextHeight, 22)}px`;
    textarea.style.overflowY = textarea.scrollHeight > MAX_INPUT_HEIGHT_PX ? "auto" : "hidden";
  }, [textareaRef]);

  useLayoutEffect(() => {
    if (value.length === 0 && textareaRef.current) {
      textareaRef.current.style.height = "";
    }
    resize();
  }, [value, resize, textareaRef]);

  const submit = (): void => {
    if (!canSubmit) return;
    onSubmit(value.trim());
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter sends, Shift+Enter breaks the line; never intercept IME composition.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className="chat-composer">
      <AnimatePresence initial={false}>
        {attachments.length > 0 ? (
          <motion.div
            animate={{ gridTemplateRows: "1fr", opacity: 1 }}
            className="chat-attachments-wrap"
            exit={
              shouldReduceMotion
                ? { opacity: 0, transition: { duration: 0 } }
                : { gridTemplateRows: "0fr", opacity: 0 }
            }
            initial={
              shouldReduceMotion
                ? { gridTemplateRows: "1fr", opacity: 1 }
                : { gridTemplateRows: "0fr", opacity: 0 }
            }
            transition={
              shouldReduceMotion ? { duration: 0 } : { duration: 0.18, ease: [0.23, 1, 0.32, 1] }
            }
          >
            <div className="chat-attachments-clip">
              <ul className="chat-attachments">
                {attachments.map((attachment, index) => (
                  <motion.li
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    className="chat-attachment"
                    exit={
                      shouldReduceMotion
                        ? { opacity: 0, transition: { duration: 0 } }
                        : { opacity: 0, scale: 0.94 }
                    }
                    initial={
                      shouldReduceMotion
                        ? { opacity: 1, scale: 1, y: 0 }
                        : { opacity: 0, scale: 0.94, y: 4 }
                    }
                    key={attachment.id}
                    layout={!shouldReduceMotion}
                    transition={
                      shouldReduceMotion
                        ? { duration: 0 }
                        : { ...SPRING_DEFAULT, delay: index * 0.035 }
                    }
                  >
                    <span className="chat-attachment__title">{attachment.title}</span>
                    <span className="chat-attachment__meta">{attachment.meta}</span>
                    {onRemoveAttachment ? (
                      <Button
                        aria-label={
                          removeAttachmentLabel?.(attachment.title) ?? `Remove ${attachment.title}`
                        }
                        className="chat-attachment__remove"
                        onClick={() => onRemoveAttachment(attachment.id)}
                        title={removeAttachmentLabel?.(attachment.title)}
                      >
                        <IconX size={11} stroke={2.2} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </motion.li>
                ))}
              </ul>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <textarea
        aria-label={ariaLabel}
        className="chat-composer__input"
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        ref={textareaRef}
        rows={1}
        value={value}
      />

      <div className="chat-composer__toolbar">
        <div className="chat-composer__tools">{toolbarStart}</div>

        <div className="chat-composer__end">
          {toolbarEnd}
          <Tooltip content={busy ? busyLabel : sendLabel}>
            <Button
              aria-label={busy ? busyLabel : sendLabel}
              className="chat-composer__send"
              disabled={!canSubmit}
              onClick={submit}
              variant="primary"
            >
              {busy ? (
                <Spinner size={15} label={busyLabel} />
              ) : (
                <IconArrowUp size={SUBMIT_ICON_SIZE} stroke={2.3} aria-hidden="true" />
              )}
            </Button>
          </Tooltip>
        </div>
      </div>

      {hint ? <p className="chat-composer__hint">{hint}</p> : null}
    </div>
  );
}
