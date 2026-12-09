import { Highlight, HighlightItem } from "@animate-ui/react/primitives/effects/highlight";
import { Tabs, TabsList, TabsTrigger } from "@animate-ui/react/primitives/tabs";
import type { ReactElement } from "react";

export interface SegmentedControlOption<Value extends string = string> {
  value: Value;
  label: string;
  /** Shows a marker dot after the label (e.g. an unconfigured slot). */
  needsAttention?: boolean;
}

export interface SegmentedControlProps<Value extends string = string> {
  value: Value;
  options: SegmentedControlOption<Value>[];
  onChange: (value: Value) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Animate UI tabs + highlight. The highlight is the library's shared pill: it
 * measures the active trigger and slides between options on a spring. Radix-
 * style tabs semantics (roving tabindex, arrow keys) come from the primitive.
 */
export function SegmentedControl<Value extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  className,
}: SegmentedControlProps<Value>): ReactElement {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next);
        if (option) onChange(option.value);
      }}
      aria-label={ariaLabel}
      className={["ui-segmented", className ?? ""].filter(Boolean).join(" ")}
    >
      <Highlight
        mode="parent"
        controlledItems
        value={value}
        transition={{ type: "spring", stiffness: 560, damping: 42 }}
        className="ui-segmented__highlight"
        containerClassName="ui-segmented__container"
      >
        <TabsList className="ui-segmented__list">
          {options.map((option) => (
            <HighlightItem key={option.value} value={option.value} asChild>
              <TabsTrigger value={option.value} disabled={disabled} className="ui-segment">
                {option.label}
                {option.needsAttention ? (
                  <span className="ui-segment__marker" title={option.label} aria-hidden="true" />
                ) : null}
              </TabsTrigger>
            </HighlightItem>
          ))}
        </TabsList>
      </Highlight>
    </Tabs>
  );
}
