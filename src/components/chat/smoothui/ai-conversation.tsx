/**
 * Adapted from SmoothUI "AI Conversation"
 * SmoothUI registry
 *
 * Kept: the pinned-to-bottom contract (follow the bottom only while the reader
 * is already there), the ResizeObserver fallback and the jump-to-latest pill.
 * Changed: Tailwind/shadcn classes replaced with the Geist `.chat-*` styles,
 * the library button replaced with the shared `Button`, and the pill copy is
 * passed in as a label.
 */

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { IconChevronDown } from "../../../lib/icons";
import { Button } from "../../../ui/Button";

const SPRING_DEFAULT = { bounce: 0.1, duration: 0.25, type: "spring" as const };
const BOTTOM_THRESHOLD_PX = 48;

export interface AIConversationProps {
  children: ReactNode;
  className?: string;
  /** Changes whenever the content grows, so the viewport knows to follow. */
  contentKey?: string | number;
  /** Accessible label for the jump pill. */
  scrollLabel?: string;
  /** Optional handle to the scroll container, for manual scroll anchoring. */
  viewportRef?: RefObject<HTMLDivElement | null>;
}

export function AIConversation({
  children,
  className,
  contentKey,
  scrollLabel = "Jump to latest",
  viewportRef,
}: AIConversationProps): ReactNode {
  const shouldReduceMotion = useReducedMotion();
  const innerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = viewportRef ?? innerRef;
  const [isPinned, setIsPinned] = useState(true);

  const measure = useCallback(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    setIsPinned(distance <= BOTTOM_THRESHOLD_PX);
  }, [scrollRef]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior) => {
      const viewport = scrollRef.current;
      if (!viewport) return;
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ behavior, top: viewport.scrollHeight });
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
      setIsPinned(true);
    },
    [scrollRef],
  );

  useLayoutEffect(() => {
    if (!isPinned) return;
    scrollToBottom(shouldReduceMotion ? "auto" : "smooth");
  }, [contentKey, isPinned, scrollToBottom, shouldReduceMotion]);

  useEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const child of Array.from(viewport.children)) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  }, [measure, scrollRef]);

  return (
    <div className={["chat-thread-viewport", className ?? ""].filter(Boolean).join(" ")}>
      <div className="chat-thread-scroll" onScroll={measure} ref={scrollRef}>
        {children}
      </div>

      <AnimatePresence initial={false}>
        {!isPinned && (
          <motion.div
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="chat-jump-layer"
            exit={
              shouldReduceMotion
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, scale: 0.96, y: 8 }
            }
            initial={
              shouldReduceMotion
                ? { opacity: 1, scale: 1, y: 0 }
                : { opacity: 0, scale: 0.96, y: 8 }
            }
            transition={shouldReduceMotion ? { duration: 0 } : SPRING_DEFAULT}
          >
            <Button
              aria-label={scrollLabel}
              className="chat-jump"
              onClick={() => scrollToBottom(shouldReduceMotion ? "auto" : "smooth")}
              title={scrollLabel}
            >
              <IconChevronDown size={16} stroke={2.2} aria-hidden="true" />
              <span>{scrollLabel}</span>
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
