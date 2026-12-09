/**
 * Adapted from SmoothUI "AI Sources"
 * SmoothUI registry
 *
 * Kept: the collapsed stack that fans out on hover, the grid-row expand with
 * staggered rows, and the "quiet provenance" contract.
 * Changed: a record cannot have a favicon, so each source is a mono index badge
 * (`[1]`, `[2]`) that ties the answer to the citation; rows open a transcription
 * record instead of a URL.
 */

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useState } from "react";

import { IconChevronDown } from "../../../lib/icons";

const SPRING_DEFAULT = { bounce: 0.1, duration: 0.25, type: "spring" as const };
const STACK_LIMIT = 3;
const STACK_OVERLAP_PX = 6;
const FAN_GAP_PX = 3;
const ROW_STAGGER = 0.035;

export interface AISourceItem {
  id: string;
  index: number;
  title: string;
  meta: string;
  preview: string;
  onOpen?: () => void;
  openLabel?: string;
}

export interface AISourcesProps {
  className?: string;
  defaultOpen?: boolean;
  label?: string;
  sources: AISourceItem[];
}

const CITATION_PREFIX = /^\[\d+\]\s*/;

function rowTitle(title: string): string {
  return title.replace(CITATION_PREFIX, "");
}

export function AISources({
  className,
  defaultOpen = false,
  label = "Sources",
  sources,
}: AISourcesProps): ReactNode {
  const shouldReduceMotion = useReducedMotion();
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [isHovered, setIsHovered] = useState(false);

  if (sources.length === 0) return null;

  const stacked = sources.slice(0, STACK_LIMIT);
  const overflow = sources.length - stacked.length;
  const fanned = isHovered && !isOpen && !shouldReduceMotion;

  return (
    <div className={["chat-sources", className ?? ""].filter(Boolean).join(" ")}>
      <button
        aria-expanded={isOpen}
        className="chat-sources__toggle"
        onBlur={() => setIsHovered(false)}
        onClick={() => setIsOpen((current) => !current)}
        onFocus={() => setIsHovered(true)}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        type="button"
      >
        <span className="chat-sources__stack">
          {stacked.map((source, index) => {
            const offset = fanned ? FAN_GAP_PX : -STACK_OVERLAP_PX;
            return (
              <motion.span
                animate={{ marginLeft: index === 0 ? 0 : offset }}
                className="chat-sources__stack-item"
                key={source.id}
                style={{ zIndex: stacked.length - index }}
                transition={shouldReduceMotion ? { duration: 0 } : SPRING_DEFAULT}
              >
                <span className="chat-source-badge">{source.index}</span>
              </motion.span>
            );
          })}
          {overflow > 0 ? <span className="chat-sources__overflow">+{overflow}</span> : null}
        </span>

        <span className="chat-sources__label">
          {label}
          <span className="chat-sources__count">{sources.length}</span>
        </span>

        <motion.span
          animate={{ rotate: isOpen ? 180 : 0 }}
          className="chat-sources__chevron"
          transition={shouldReduceMotion ? { duration: 0 } : SPRING_DEFAULT}
        >
          <IconChevronDown size={13} stroke={2.1} aria-hidden="true" />
        </motion.span>
      </button>

      <AnimatePresence initial={false}>
        {isOpen ? (
          <motion.div
            animate={{ gridTemplateRows: "1fr", opacity: 1 }}
            className="chat-sources__expand"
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
            <div className="chat-sources__clip">
              <ul className="chat-sources__list">
                {sources.map((source, index) => {
                  const content = (
                    <>
                      <span className="chat-source-badge chat-source-badge--row">
                        {source.index}
                      </span>
                      <span className="chat-source-row__text">
                        <span className="chat-source-row__title">{rowTitle(source.title)}</span>
                        <span className="chat-source-row__meta">{source.meta}</span>
                        {source.preview ? (
                          <span className="chat-source-row__preview">{source.preview}</span>
                        ) : null}
                      </span>
                    </>
                  );

                  return (
                    <motion.li
                      animate={{ opacity: 1, y: 0 }}
                      initial={shouldReduceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }}
                      key={source.id}
                      transition={
                        shouldReduceMotion
                          ? { duration: 0 }
                          : { ...SPRING_DEFAULT, delay: index * ROW_STAGGER }
                      }
                    >
                      {source.onOpen ? (
                        <button
                          aria-label={source.openLabel}
                          className="chat-source-row"
                          onClick={source.onOpen}
                          title={source.openLabel}
                          type="button"
                        >
                          {content}
                        </button>
                      ) : (
                        <div className="chat-source-row">{content}</div>
                      )}
                    </motion.li>
                  );
                })}
              </ul>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
