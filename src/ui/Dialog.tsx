import * as AnimateDialog from "@animate-ui/react/primitives/radix-ui/dialog";
import { type ReactElement, type ReactNode, useRef } from "react";
import { Button } from "./Button";
import { quickDialogExit, quickDialogTransition, quickOverlayTransition } from "./dialogMotion";

export interface DialogProps {
  trigger: ReactElement;
  title: string;
  description: string;
  children?: ReactNode;
  /** Footer actions rendered next to the close button, in the dialog footer. */
  actions?: ReactNode;
  open?: boolean;
  focusClose?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Animate UI dialog. Enter and exit are spring-driven opacity/scale/blur
 * transitions from the library; focus trapping, Escape and the modal contract
 * come from Radix.
 */
export function Dialog({
  trigger,
  title,
  description,
  children,
  actions,
  open,
  focusClose,
  onOpenChange,
}: DialogProps): ReactElement {
  const closeRef = useRef<HTMLButtonElement>(null);
  return (
    <AnimateDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimateDialog.Trigger asChild>{trigger}</AnimateDialog.Trigger>
      <AnimateDialog.Portal>
        <AnimateDialog.Overlay
          className="ui-dialog-overlay"
          transition={quickOverlayTransition}
          exitTransition={quickDialogExit}
        />
        <AnimateDialog.Content
          className="ui-dialog-content"
          transition={quickDialogTransition}
          exitTransition={quickDialogExit}
          onOpenAutoFocus={(event) => {
            if (focusClose && closeRef.current) {
              event.preventDefault();
              closeRef.current.focus();
            }
          }}
        >
          <AnimateDialog.Title className="ui-dialog-title">{title}</AnimateDialog.Title>
          <AnimateDialog.Description className="ui-dialog-description">
            {description}
          </AnimateDialog.Description>
          {children}
          <div className="ui-dialog-actions">
            <AnimateDialog.Close asChild>
              <Button ref={closeRef}>Закрыть</Button>
            </AnimateDialog.Close>
            {actions}
          </div>
        </AnimateDialog.Content>
      </AnimateDialog.Portal>
    </AnimateDialog.Root>
  );
}
