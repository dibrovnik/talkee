import { EyeIcon } from "@phosphor-icons/react/Eye";
import { EyeSlashIcon } from "@phosphor-icons/react/EyeSlash";
import { type InputHTMLAttributes, type ReactElement, useState } from "react";
import { useI18n } from "../lib/i18n";
import { Button } from "./Button";
import { Tooltip } from "./Tooltip";

export interface SecureFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  className?: string;
}

/**
 * Password input with a Bencho-style reveal: the eye swaps for a slashed eye
 * with a short crossfade and rotation, and the field flashes a hairline ring on
 * the toggle. The value stays controlled by the caller; only the input type and
 * the toggle state live here.
 */
export function SecureField({ className, ...rest }: SecureFieldProps): ReactElement {
  const { t } = useI18n();
  const [revealed, setRevealed] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const label = t(revealed ? "models.hideKey" : "models.revealKey");
  return (
    <div className="ui-secret-field" data-revealed={revealed} data-interacted={interacted}>
      <input
        {...rest}
        type={revealed ? "text" : "password"}
        autoComplete="off"
        autoCapitalize="off"
        className={["ui-textfield", className].filter(Boolean).join(" ")}
      />
      <Tooltip content={label}>
        <Button
          type="button"
          className="ui-icon-button"
          aria-label={label}
          aria-pressed={revealed}
          onClick={() => {
            setInteracted(true);
            setRevealed(!revealed);
          }}
        >
          <span className="ui-secret-field__glyph" aria-hidden="true">
            <span className="ui-secret-field__glyph-icon ui-secret-field__glyph-icon--show">
              <EyeIcon size={16} />
            </span>
            <span className="ui-secret-field__glyph-icon ui-secret-field__glyph-icon--hide">
              <EyeSlashIcon size={16} />
            </span>
          </span>
        </Button>
      </Tooltip>
      <span className="ui-secret-field__sheen" aria-hidden="true" />
    </div>
  );
}
