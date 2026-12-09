import { useEffect, useState } from "react";
import { Toaster } from "sonner";
import { useI18n } from "../lib/i18n";
import "../styles/toasts.css";

type ToastTheme = "light" | "dark";

function readTheme(): ToastTheme {
  if (typeof document === "undefined") return "dark";
  const root = document.documentElement;
  const explicit =
    root.style.colorScheme ||
    (typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(root).colorScheme
      : "");
  if (explicit === "dark" || explicit === "light") return explicit;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "dark";
}

/**
 * Sonner toasts themed with the Geist surface tokens. Mount once per window
 * that can report actions; the settings shell uses it, the tiny widget does not.
 * The visual theme is driven by `color-scheme` through the tokens in
 * `src/styles/toasts.css`, while `theme` keeps sonner's own icons in sync.
 */
export function ToastProvider(): React.ReactElement {
  const { t } = useI18n();
  const [theme, setTheme] = useState<ToastTheme>(readTheme);

  useEffect(() => {
    const sync = (): void => setTheme(readTheme());
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class", "data-theme"],
    });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      media.removeEventListener("change", sync);
    };
  }, []);

  return (
    <Toaster
      className="ui-toaster"
      theme={theme}
      position="bottom-right"
      offset={20}
      mobileOffset={16}
      gap={8}
      closeButton
      visibleToasts={3}
      containerAriaLabel={t("toast.notifications")}
      toastOptions={{
        duration: 3200,
        closeButtonAriaLabel: t("toast.close"),
        classNames: {
          toast: "ui-toast-item",
          title: "ui-toast-item__title",
          description: "ui-toast-item__description",
          actionButton: "ui-toast-item__action",
          cancelButton: "ui-toast-item__cancel",
          closeButton: "ui-toast-item__close",
        },
      }}
    />
  );
}
