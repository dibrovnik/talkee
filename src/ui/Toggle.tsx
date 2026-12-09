import { Switch as AnimateSwitch } from "@animate-ui/react/primitives/radix-ui/switch";
import type { ReactElement } from "react";

export type ToggleSize = "regular" | "large";

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  size?: ToggleSize;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Animate UI switch: the droplet thumb stretches while pressed and settles on
 * a spring. Radix owns the accessible checked state and keyboard behavior.
 */
export function Toggle({
  checked,
  onChange,
  size = "regular",
  disabled,
  id,
  ariaLabel,
  className,
}: ToggleProps): ReactElement {
  const classes = ["ui-toggle", size === "large" ? "ui-toggle--large" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <AnimateSwitch.Root
      id={id}
      checked={checked}
      onCheckedChange={onChange}
      aria-label={ariaLabel}
      disabled={disabled}
      className={classes}
    >
      <AnimateSwitch.Thumb className="ui-toggle__thumb" />
    </AnimateSwitch.Root>
  );
}
