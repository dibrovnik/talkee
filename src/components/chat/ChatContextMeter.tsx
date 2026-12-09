import type { ReactElement } from "react";

import { type ChatContextUsage, formatChatTokenCount } from "../../lib/chatSessions";
import { ProgressBar } from "../../ui/ProgressBar";

/**
 * Estimated prompt-context usage for the composer footer.
 * `chars / 4` is the estimate the model budget itself is described with; the
 * meter is a guide, not a tokenizer.
 */
export function ChatContextMeter({
  usage,
  label,
  valueLabel,
}: {
  usage: ChatContextUsage;
  label: string;
  valueLabel: string;
}): ReactElement {
  const ratio = usage.budget > 0 ? usage.tokens / usage.budget : 0;
  const over = usage.percent > 100;

  return (
    <div className={["chat-meter", over ? "chat-meter--over" : ""].filter(Boolean).join(" ")}>
      <span className="chat-meter__label">{label}</span>
      <span className="chat-meter__value">
        {usage.percent}% · ~{formatChatTokenCount(usage.tokens)} /{" "}
        {formatChatTokenCount(usage.budget)}
      </span>
      <span className="chat-meter__track">
        <ProgressBar ariaLabel={valueLabel} className="chat-meter__bar" value={ratio} />
      </span>
    </div>
  );
}
