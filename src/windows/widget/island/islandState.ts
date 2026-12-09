import type { WidgetState } from "../widgetConstants";
import type { IslandVisualState } from "./islandLayout";

export interface IslandNotice {
  message: string;
  tone: "error" | "info";
  actionLabel?: string | null;
  actionTab?: string | null;
}

export interface IslandStateInput {
  widgetState: WidgetState;
  callActive: boolean;
  notice: IslandNotice | null;
  done: boolean;
}

export function mapIslandState(input: IslandStateInput): IslandVisualState {
  if (input.notice) {
    return "notice";
  }
  if (input.widgetState === "recording") {
    return "recording";
  }
  if (input.widgetState === "processing") {
    return "processing";
  }
  if (input.callActive) {
    return "call";
  }
  if (input.done) {
    return "done";
  }
  return "idle";
}

/**
 * Errors and action notices are interactive surfaces. An error can carry a
 * copy fallback for the last transcript, so the window has to accept clicks
 * while it is on screen; a quiet info notice stays click-through.
 */
export function islandNoticeIsInteractive(notice: IslandNotice | null): boolean {
  return Boolean(notice?.actionLabel) || notice?.tone === "error";
}

/** How long the island keeps the copy button after processing finishes. */
export const ISLAND_COPY_VISIBLE_MS = 3000;

export function islandShowsCopyButton(state: IslandVisualState, text: string | null): boolean {
  return state === "done" && Boolean(text?.trim());
}

/**
 * When an interactive notice is on screen (a paste error, or a notice with an
 * action), the last transcript is offered as a copy fallback. The notice is the
 * existing state; no separate event is needed.
 */
export function islandShowsNoticeCopy(
  state: IslandVisualState,
  notice: IslandNotice | null,
  text: string | null,
): boolean {
  return state === "notice" && islandNoticeIsInteractive(notice) && Boolean(text?.trim());
}
