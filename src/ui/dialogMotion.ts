import type { Transition } from "motion/react";

/**
 * Dialog motion is intentionally twice as fast as the Animate UI defaults
 * (stiffness 150 / damping 25, overlay 0.4s). Modals are small utility
 * surfaces here: they should resolve in about a third of a second, not linger.
 */
export const quickDialogTransition: Transition = {
  type: "spring",
  stiffness: 600,
  damping: 50,
};

export const quickDialogExit: Transition = {
  duration: 0.14,
  ease: [0.16, 1, 0.3, 1],
};

export const quickOverlayTransition: Transition = {
  duration: 0.18,
  ease: [0.16, 1, 0.3, 1],
};
