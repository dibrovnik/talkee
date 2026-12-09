import type { KeyboardEvent, ReactElement, ReactNode } from "react";

import { IconCheck } from "../../../lib/icons";

interface OptionCardProps {
  active?: boolean;
  icon: ReactNode;
  title: string;
  description: ReactNode;
  badge?: string;
  onClick?: () => void;
  disabled?: boolean;
}

/** Radio-style list of `OptionCard` rows inside one grouped surface. */
function OptionList({
  ariaLabel,
  flat = false,
  children,
}: {
  ariaLabel?: string;
  /** Drops the group border so the list can live inside an existing panel. */
  flat?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={[flat ? "" : "ui-form-group", "ui-choice-list"].filter(Boolean).join(" ")}
    >
      {children}
    </div>
  );
}

function OptionCard({
  active = false,
  icon,
  title,
  description,
  badge,
  onClick,
  disabled = false,
}: OptionCardProps): ReactElement {
  const select = (): void => {
    if (!disabled) onClick?.();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      select();
    }
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: the row hosts nested controls, so a native radio input cannot wrap it.
    <div
      role="radio"
      aria-checked={active}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={select}
      onKeyDown={handleKeyDown}
      className={[
        "ui-choice",
        active ? "ui-choice--active" : "",
        disabled ? "ui-choice--disabled" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="ui-choice__icon">{icon}</div>
      <div className="ui-choice__main">
        <div className="ui-choice__title">
          <span>{title}</span>
          {badge && <span className="ui-choice__badge">{badge}</span>}
        </div>
        <div className="ui-choice__desc">{description}</div>
      </div>
      <div className="ui-choice__check" aria-hidden="true">
        {active && <IconCheck size={14} stroke={2.6} />}
      </div>
    </div>
  );
}

export { OptionCard, type OptionCardProps, OptionList };
