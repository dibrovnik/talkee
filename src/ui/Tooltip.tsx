import * as AnimateTooltip from "@animate-ui/react/primitives/radix-ui/tooltip";
import type { ReactElement, ReactNode } from "react";

export interface TooltipProps {
  children: ReactElement;
  content: ReactNode;
}

/**
 * Animate UI tooltip with the library's spring reveal and a liquid surface.
 * Radix keeps hover/focus intent, collision handling and Escape dismissal.
 */
export function Tooltip({ children, content }: TooltipProps): ReactElement {
  return (
    <AnimateTooltip.Provider delayDuration={350}>
      <AnimateTooltip.Root>
        <AnimateTooltip.Trigger asChild>{children}</AnimateTooltip.Trigger>
        <AnimateTooltip.Portal>
          <AnimateTooltip.Content className="ui-tooltip" sideOffset={8}>
            {content}
            <AnimateTooltip.Arrow className="ui-tooltip__arrow" />
          </AnimateTooltip.Content>
        </AnimateTooltip.Portal>
      </AnimateTooltip.Root>
    </AnimateTooltip.Provider>
  );
}
