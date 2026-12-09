import type { ReactElement } from "react";

/**
 * Thinking/typing indicator shown at the end of the thread while the answer is
 * being prepared. The dots are CSS-only and stop moving under reduced motion.
 */
export function ChatThinking({ label }: { label: string }): ReactElement {
  return (
    <div aria-live="polite" className="chat-thinking" role="status">
      <span aria-hidden="true" className="chat-thinking__dots">
        <span className="chat-thinking__dot" />
        <span className="chat-thinking__dot" />
        <span className="chat-thinking__dot" />
      </span>
      <span className="chat-thinking__label">{label}</span>
    </div>
  );
}
