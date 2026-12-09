// Pure view helpers for the statistics surfaces (the Statistics tab and the
// home activity summary). Kept out of the components so the empty/legacy/model
// behaviour, chart geometry and heatmap buckets can be tested without a Tauri
// runtime.

import type { MsgKey, TFunc } from "../../../lib/i18n";
import { statModelLabelKey } from "../../../lib/stats";
import { dayKeyOf, type StatSourceKey, UNKNOWN_MODEL_KEY } from "../../../lib/statsCore";
import { formatDurationMs } from "../../../lib/utils";

export type StatsPeriodValue = "7" | "30" | "90" | "all";

/** `all` has no window, which the selectors read as "all time". */
export const STATS_PERIOD_DAYS: Record<StatsPeriodValue, number | undefined> = {
  "7": 7,
  "30": 30,
  "90": 90,
  all: undefined,
};

export const STATS_SOURCE_KEYS: readonly StatSourceKey[] = [
  "voice",
  "file",
  "call",
  "liveTranslation",
];

/** A missing source means ordinary dictation in the stored aggregates. */
export function sourceLabelKey(source: StatSourceKey | undefined): MsgKey {
  if (source === "file") return "mainTab.source.file";
  if (source === "call") return "mainTab.source.call";
  if (source === "liveTranslation") return "mainTab.source.liveTranslation";
  return "mainTab.source.voice";
}

/**
 * Unknown models are shown through i18n rather than by printing the internal
 * `unknown` sentinel; a known model keeps its own identifier, because the user
 * picked it by that name.
 */
export function statModelLabel(model: string, t: TFunc): string {
  if (model === UNKNOWN_MODEL_KEY) {
    return t("stats.model.unknown");
  }
  const key = statModelLabelKey(model);
  return key ? t(key) : model;
}

/** Seconds rendered with the shared duration formatter (never negative). */
export function formatStatsSeconds(seconds: number, lang: "ru" | "en" = "ru"): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return formatDurationMs(Math.round(safe * 1000), lang);
}

/**
 * Dense duration for metric tiles and the savings number: whole units only, and
 * no zero trailing unit ("2 ч 36 мин", "18 мин 5 с", "12 с").
 */
export function formatStatsDurationShort(seconds: number, lang: "ru" | "en" = "ru"): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = safe % 60;
  const units =
    lang === "en"
      ? { hours: "h", minutes: "min", seconds: "s" }
      : { hours: "ч", minutes: "мин", seconds: "с" };

  if (hours > 0) {
    return minutes > 0
      ? `${hours} ${units.hours} ${minutes} ${units.minutes}`
      : `${hours} ${units.hours}`;
  }
  if (minutes > 0) {
    return rest > 0
      ? `${minutes} ${units.minutes} ${rest} ${units.seconds}`
      : `${minutes} ${units.minutes}`;
  }
  return `${rest} ${units.seconds}`;
}

/**
 * Largest value a chart has to scale against. Zero means "nothing to draw", so
 * an empty period renders a flat baseline instead of a broken axis.
 */
export function chartMaximum(values: readonly number[]): number {
  return values.reduce((highest, value) => {
    if (!Number.isFinite(value) || value <= 0) return highest;
    return Math.max(highest, value);
  }, 0);
}

/** Stable slot geometry so bars keep their position when the window resizes. */
export function chartSlotWidth(pointCount: number, width: number): number {
  if (!Number.isFinite(pointCount) || pointCount <= 0) return width;
  return width / pointCount;
}

// ── Home activity heatmap ────────────────────────────────────────────────

/** Weeks of daily activity shown next to the home metrics (about a quarter). */
export const HOME_HEATMAP_WEEKS = 15;

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;

export interface ActivityHeatmapCell {
  /** Local day key, `YYYY-MM-DD`. */
  day: string;
  words: number;
  level: HeatmapLevel;
}

/**
 * Column layout: one array per week, Monday first. Days later than "today" are
 * `null` so the current week reads as a calendar instead of fake zeros.
 */
export type ActivityHeatmapWeek = (ActivityHeatmapCell | null)[];

export interface ActivityHeatmap {
  weeks: ActivityHeatmapWeek[];
  weeksCount: number;
  activeDays: number;
  totalDays: number;
  maxWords: number;
}

/** Four intensity steps relative to the busiest day, plus the quiet state. */
export function heatmapLevel(words: number, maxWords: number): HeatmapLevel {
  if (!Number.isFinite(words) || words <= 0 || !Number.isFinite(maxWords) || maxWords <= 0) {
    return 0;
  }
  const ratio = words / maxWords;
  if (ratio >= 0.75) return 4;
  if (ratio >= 0.5) return 3;
  if (ratio >= 0.25) return 2;
  return 1;
}

/**
 * Build the last `weeks` Monday-first columns ending with the current week.
 * The first column starts on a Monday, so the window is at most 6 days longer
 * than `weeks * 7`; that keeps the seven weekday rows aligned.
 */
export function buildActivityHeatmap(
  dailyWords: Readonly<Record<string, number>>,
  weeks: number = HOME_HEATMAP_WEEKS,
  now: Date = new Date(),
): ActivityHeatmap {
  const weeksCount = Math.max(1, Math.floor(Number.isFinite(weeks) ? weeks : 1));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekdayIndex = (today.getDay() + 6) % 7;
  const start = new Date(today);
  start.setDate(start.getDate() - weekdayIndex - (weeksCount - 1) * 7);

  const columns: ActivityHeatmapWeek[] = [];
  let maxWords = 0;
  let activeDays = 0;
  let totalDays = 0;

  for (let week = 0; week < weeksCount; week += 1) {
    const column: ActivityHeatmapWeek = [];
    for (let row = 0; row < 7; row += 1) {
      const date = new Date(start);
      date.setDate(start.getDate() + week * 7 + row);
      if (date.getTime() > today.getTime()) {
        column.push(null);
        continue;
      }
      const day = dayKeyOf(date);
      const raw = dailyWords[day];
      const words = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
      maxWords = Math.max(maxWords, words);
      if (words > 0) activeDays += 1;
      totalDays += 1;
      column.push({ day, words, level: 0 });
    }
    columns.push(column);
  }

  for (const column of columns) {
    for (const cell of column) {
      if (cell) cell.level = heatmapLevel(cell.words, maxWords);
    }
  }

  return {
    weeks: columns,
    weeksCount,
    activeDays,
    totalDays,
    maxWords,
  };
}

export interface HeatmapMonthLabel {
  /** Week column the month starts on. */
  index: number;
  label: string;
}

/**
 * Short month names above the heatmap, placed on the week where the month
 * changes. Labels closer than `minGap` columns collapse so they never overlap.
 */
export function heatmapMonthLabels(
  weeks: readonly ActivityHeatmapWeek[],
  lang: "ru" | "en" = "ru",
  minGap = 3,
): HeatmapMonthLabel[] {
  const formatter = new Intl.DateTimeFormat(lang === "en" ? "en-US" : "ru-RU", {
    month: "short",
  });
  const labels: HeatmapMonthLabel[] = [];
  let lastMonth = -1;
  let lastIndex = -minGap;

  weeks.forEach((week, index) => {
    const first = week.find((cell): cell is ActivityHeatmapCell => cell !== null);
    if (!first) return;
    const date = new Date(`${first.day}T00:00:00`);
    if (Number.isNaN(date.getTime())) return;
    const month = date.getMonth();
    if (month === lastMonth) return;
    lastMonth = month;
    if (index - lastIndex < minGap) return;
    labels.push({ index, label: formatter.format(date) });
    lastIndex = index;
  });

  return labels;
}
