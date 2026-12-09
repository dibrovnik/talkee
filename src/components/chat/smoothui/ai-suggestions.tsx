/**
 * Adapted from SmoothUI "AI Suggestions"
 * SmoothUI registry
 *
 * Kept: chips radiate out from the centre of the row rather than sweeping left
 * to right, so they read as alternatives of equal weight.
 * Changed: Geist chips (shared `Button`) instead of pill outline buttons, no
 * uppercase label, and a disabled state while an answer is running.
 */

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useMemo } from "react";

import { Button } from "../../../ui/Button";

const SPRING_DEFAULT = { bounce: 0.1, duration: 0.25, type: "spring" as const };
const STAGGER_SECONDS = 0.045;

export interface AISuggestion {
  id: string;
  label: string;
  prompt: string;
}

export interface AISuggestionsProps {
  className?: string;
  disabled?: boolean;
  label?: string;
  onSelect?: (suggestion: AISuggestion) => void;
  suggestions: AISuggestion[];
}

function centreOutOrder(count: number): number[] {
  const middle = (count - 1) / 2;
  return Array.from({ length: count }, (_, index) => Math.abs(index - middle));
}

export function AISuggestions({
  className,
  disabled = false,
  label,
  onSelect,
  suggestions,
}: AISuggestionsProps): ReactNode {
  const shouldReduceMotion = useReducedMotion();
  const delays = useMemo(() => centreOutOrder(suggestions.length), [suggestions.length]);

  return (
    <div className={["chat-suggestions", className ?? ""].filter(Boolean).join(" ")}>
      {label ? <p className="chat-suggestions__label">{label}</p> : null}

      <ul className="chat-suggestions__list">
        <AnimatePresence initial>
          {suggestions.map((suggestion, index) => (
            <motion.li
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                shouldReduceMotion
                  ? { opacity: 0, transition: { duration: 0 } }
                  : { opacity: 0, scale: 0.94 }
              }
              initial={
                shouldReduceMotion
                  ? { opacity: 1, scale: 1, y: 0 }
                  : { opacity: 0, scale: 0.94, y: 6 }
              }
              key={suggestion.id}
              layout={!shouldReduceMotion}
              transition={
                shouldReduceMotion
                  ? { duration: 0 }
                  : { ...SPRING_DEFAULT, delay: (delays[index] ?? 0) * STAGGER_SECONDS }
              }
            >
              <Button
                className="chat-suggestion"
                disabled={disabled}
                onClick={() => onSelect?.(suggestion)}
                title={suggestion.prompt}
              >
                {suggestion.label}
              </Button>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </div>
  );
}
