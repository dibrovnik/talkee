import * as AnimateSlider from "@animate-ui/react/primitives/radix-ui/slider";
import type { CSSProperties, ReactElement } from "react";

export interface SliderProps {
  value: number;
  onChange: (value: number) => void;
  /** Fired once the drag/keyboard interaction ends — use it to persist. */
  onCommit?: () => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * Animate UI slider: the Radix thumb stretches while dragged and the range
 * indicator follows on a spring.
 */
export function Slider({
  value,
  onChange,
  onCommit,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  ariaLabel,
  id,
  className,
  style,
}: SliderProps): ReactElement {
  return (
    <AnimateSlider.Root
      id={id}
      className={["ui-slider", className ?? ""].filter(Boolean).join(" ")}
      style={style}
      value={[value]}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      aria-label={ariaLabel}
      onValueChange={(next) => {
        const first = next[0];
        if (typeof first === "number") onChange(first);
      }}
      onValueCommit={() => onCommit?.()}
    >
      <AnimateSlider.Track className="ui-slider__track">
        <AnimateSlider.Range className="ui-slider__range" />
      </AnimateSlider.Track>
      <AnimateSlider.Thumb className="ui-slider__thumb" />
    </AnimateSlider.Root>
  );
}
