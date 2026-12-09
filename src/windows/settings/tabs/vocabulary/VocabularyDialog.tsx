import * as AnimateDialog from "@animate-ui/react/primitives/radix-ui/dialog";
import type { ReactElement, ReactNode } from "react";
import "../../../../styles/filters.css";
import {
  quickDialogExit,
  quickDialogTransition,
  quickOverlayTransition,
} from "../../../../ui/dialogMotion";

export interface VocabularyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  wide?: boolean;
  children: ReactNode;
}

/**
 * Animate UI dialog with the shared Geist surface classes. The vocabulary
 * editor, import review and correction forms need their own action rows, so
 * this wrapper keeps the library primitives and drops the fixed "close" row of
 * `src/ui/Dialog`.
 */
export function VocabularyDialog({
  open,
  onOpenChange,
  title,
  description,
  wide = false,
  children,
}: VocabularyDialogProps): ReactElement {
  return (
    <AnimateDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimateDialog.Portal>
        <AnimateDialog.Overlay
          className="ui-dialog-overlay"
          transition={quickOverlayTransition}
          exitTransition={quickDialogExit}
        />
        <AnimateDialog.Content
          className={["ui-dialog-content", wide ? "ui-dialog-content--wide" : ""]
            .filter(Boolean)
            .join(" ")}
          transition={quickDialogTransition}
          exitTransition={quickDialogExit}
        >
          <AnimateDialog.Title className="ui-dialog-title">{title}</AnimateDialog.Title>
          <AnimateDialog.Description className="ui-dialog-description">
            {description}
          </AnimateDialog.Description>
          {children}
        </AnimateDialog.Content>
      </AnimateDialog.Portal>
    </AnimateDialog.Root>
  );
}
