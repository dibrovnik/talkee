import * as AnimateSelect from "@animate-ui/react/primitives/radix-ui/select";
import type { CSSProperties, ReactElement } from "react";

import { type Icon, IconCheck, IconChevronDown } from "../lib/icons";

export interface SelectMenuOption {
  value: string;
  label: string;
  description?: string;
  icon?: Icon;
}

export interface SelectMenuProps {
  value: string;
  options: SelectMenuOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * Animate UI select: the trigger is a regular field, the list scales in on a
 * spring. Radix owns focus, type-ahead and dismissal. Native lists use
 * PopUpButton.
 */
export function SelectMenu({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
  placeholder,
  className,
  style,
}: SelectMenuProps): ReactElement {
  const current = options.find((option) => option.value === value);

  return (
    <AnimateSelect.Root
      value={current ? `option:${value}` : ""}
      onValueChange={(next) => onChange(next.slice("option:".length))}
      disabled={disabled}
    >
      <AnimateSelect.Trigger
        className={["ui-button", "ui-select-trigger", className ?? ""].filter(Boolean).join(" ")}
        aria-label={ariaLabel}
        style={style}
      >
        <AnimateSelect.Value placeholder={placeholder ?? value}>
          <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            {current?.icon ? <current.icon size={16} aria-hidden="true" /> : null}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {current?.label ?? placeholder ?? value}
            </span>
          </span>
        </AnimateSelect.Value>
        <AnimateSelect.Icon>
          <IconChevronDown size={14} aria-hidden="true" />
        </AnimateSelect.Icon>
      </AnimateSelect.Trigger>
      <AnimateSelect.Portal>
        <AnimateSelect.Content className="ui-select-content" position="popper" sideOffset={6}>
          <AnimateSelect.Viewport>
            {options.map((option) => (
              <AnimateSelect.Item
                key={option.value}
                value={`option:${option.value}`}
                textValue={option.label}
                className="ui-select-option"
              >
                {option.icon ? <option.icon size={16} aria-hidden="true" /> : null}
                <span style={{ flex: 1, minWidth: 0 }}>
                  <AnimateSelect.ItemText>{option.label}</AnimateSelect.ItemText>
                  {option.description ? (
                    <span className="ui-select-option__description">{option.description}</span>
                  ) : null}
                </span>
                <AnimateSelect.ItemIndicator>
                  <IconCheck size={16} aria-hidden="true" />
                </AnimateSelect.ItemIndicator>
              </AnimateSelect.Item>
            ))}
          </AnimateSelect.Viewport>
        </AnimateSelect.Content>
      </AnimateSelect.Portal>
    </AnimateSelect.Root>
  );
}
