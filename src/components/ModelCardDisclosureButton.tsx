import type { ReactElement } from "react";

import { IconChevronDown } from "../lib/icons";
import { Button } from "../ui/Button";

/**
 * Disclosure control for a row. When `onToggle` is provided it is a real
 * button (focusable, announces `aria-expanded`); inside a collapsible trigger it
 * is rendered without `onToggle` as a decorative indicator.
 */
export function ModelCardDisclosureButton({
  expanded,
  onToggle,
  label,
}: {
  expanded: boolean;
  onToggle?: () => void;
  label?: string;
}): ReactElement {
  if (!onToggle) {
    return (
      <span
        aria-hidden="true"
        data-expanded={expanded}
        className="models-row__chevron"
        style={{ display: "inline-flex" }}
      >
        <IconChevronDown size={14} stroke={2} />
      </span>
    );
  }

  return (
    <Button
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className="ui-icon-button models-row__disclosure"
    >
      <IconChevronDown
        size={14}
        stroke={2}
        aria-hidden="true"
        className="models-row__chevron"
        data-expanded={expanded}
      />
    </Button>
  );
}
