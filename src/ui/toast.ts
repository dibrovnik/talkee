import { type ExternalToast, toast as sonnerToast } from "sonner";
import { tn } from "../lib/i18n";

export interface ToastOptions {
  /** Reuse an id to replace the previous toast for the same setting. */
  id?: string;
  /** Override the default 3.2 s lifetime. */
  duration?: number;
}

type ToastId = string | number;

function optionsFor(
  description: string | undefined,
  options: ToastOptions | undefined,
): ExternalToast {
  return {
    ...(description ? { description } : {}),
    ...(options?.id !== undefined ? { id: options.id } : {}),
    ...(options?.duration !== undefined ? { duration: options.duration } : {}),
  };
}

/**
 * Geist-styled feedback helpers on top of sonner. Use them for the result of a
 * user action; keep the title to a few words and put details in the description.
 */
export function toastSuccess(title: string, description?: string, options?: ToastOptions): ToastId {
  return sonnerToast.success(title, optionsFor(description, options));
}

export function toastError(title: string, description?: string, options?: ToastOptions): ToastId {
  return sonnerToast.error(title, optionsFor(description, options));
}

export function toastInfo(title: string, description?: string, options?: ToastOptions): ToastId {
  return sonnerToast.info(title, optionsFor(description, options));
}

/**
 * A reversible action: the toast stays for six seconds and offers one Undo
 * action. Sonner dismisses it after the action is pressed.
 */
export function toastUndo(
  title: string,
  onUndo: () => void,
  description?: string,
  options?: ToastOptions,
): ToastId {
  return sonnerToast(title, {
    ...optionsFor(description, options),
    duration: options?.duration ?? 6000,
    action: {
      label: tn("toast.undo"),
      onClick: () => {
        onUndo();
      },
    },
  });
}

/**
 * Raw sonner handle for callers that need promise/loading/custom toasts.
 * MainTab already uses this surface; prefer the helpers above for new code.
 */
export { sonnerToast as toast };
