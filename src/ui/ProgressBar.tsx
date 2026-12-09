import * as AnimateProgress from "@animate-ui/react/primitives/radix-ui/progress";
import type { ReactElement } from "react";

export interface ProgressBarProps {
  /** Progress in the 0..1 range. */
  value: number;
  ariaLabel?: string;
  className?: string;
}

export function ProgressBar({ value, ariaLabel, className }: ProgressBarProps): ReactElement {
  const percent = Math.max(0, Math.min(1, value)) * 100;

  return (
    <AnimateProgress.Root
      aria-label={ariaLabel}
      value={percent}
      max={100}
      className={["ui-progress", className ?? ""].filter(Boolean).join(" ")}
    >
      <AnimateProgress.Indicator className="ui-progress__bar" style={{ width: `${percent}%` }} />
    </AnimateProgress.Root>
  );
}
