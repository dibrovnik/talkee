import { listen } from "@tauri-apps/api/event";
import { motion, useReducedMotion } from "motion/react";
import type { ReactElement } from "react";
import { useEffect, useMemo, useState } from "react";
import { SETTINGS_UPDATED_EVENT } from "../lib/hotkeyEvents";
import { useI18n } from "../lib/i18n";
import { logError } from "../lib/logger";
import { getTranscriptionStats, STATS_UPDATED_EVENT } from "../lib/stats";
import { getSettings } from "../lib/store";
import {
  type ActivityHeatmap,
  type ActivityHeatmapCell,
  buildActivityHeatmap,
  heatmapMonthLabels,
} from "../windows/settings/tabs/statsTabView";
import "../styles/stats.css";
import { transcriptionStatsView } from "./transcriptionStatsView";

type TranslateFn = ReturnType<typeof useI18n>["t"];

function compact(scaled: number, suffix: string): string {
  // One decimal below 100 (12,5к), whole numbers above (123к); comma decimal.
  const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
  return `${text}${suffix}`;
}

/** Full number up to 10k, then abbreviated: 200000 → "200к", 1 200 000 → "1,2М". */
function formatStatValue(value: number, t: TranslateFn): string {
  if (value < 10_000) {
    return String(value);
  }
  if (value < 1_000_000) {
    return compact(value / 1000, t("stats.suffix.thousand"));
  }
  return compact(value / 1_000_000, t("stats.suffix.million"));
}

interface StatItem {
  key: string;
  label: string;
  value: string;
}

interface HomeStatsData {
  view: ReturnType<typeof transcriptionStatsView>;
  heatmap: ActivityHeatmap;
}

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

/** Stable keys for the seven Monday-first heatmap rows. */
const HEATMAP_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export function TranscriptionStatsPanel(): ReactElement {
  const { t, lang } = useI18n();
  const reduceMotion = useReducedMotion();
  const [data, setData] = useState<HomeStatsData | null>(null);

  useEffect(() => {
    let active = true;
    const reportError = (error: unknown): void => {
      void logError("STATS", `Failed to load home stats: ${String(error)}`);
    };
    const loadStats = async (): Promise<void> => {
      try {
        const [stats, settings] = await Promise.all([
          getTranscriptionStats(),
          getSettings({ reload: true }).catch((error) => {
            reportError(error);
            return null;
          }),
        ]);
        if (active) {
          setData({
            view: transcriptionStatsView(stats, settings?.typingWpm),
            heatmap: buildActivityHeatmap(stats.dailyWords),
          });
        }
      } catch (error) {
        reportError(error);
      }
    };
    void loadStats();
    const listeners = [STATS_UPDATED_EVENT, SETTINGS_UPDATED_EVENT].map((event) =>
      listen(event, () => void loadStats()),
    );
    window.addEventListener("focus", loadStats);
    return () => {
      active = false;
      window.removeEventListener("focus", loadStats);
      for (const listener of listeners)
        void listener.then((dispose) => dispose()).catch(reportError);
    };
  }, []);

  const number = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }), [lang]);
  const dayFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(lang === "en" ? "en-US" : "ru-RU", {
        day: "numeric",
        month: "long",
        year: "numeric",
      }),
    [lang],
  );
  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(lang === "en" ? "en-US" : "ru-RU", {
      weekday: "short",
    });
    // 2024-01-01 was a Monday; the heatmap rows are Monday-first.
    const monday = new Date(2024, 0, 1);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(monday);
      date.setDate(monday.getDate() + index);
      return formatter.format(date).replace(".", "");
    });
  }, [lang]);

  const emptyHeatmap = useMemo(() => buildActivityHeatmap({}), []);
  const heatmap = data?.heatmap ?? emptyHeatmap;
  const months = useMemo(() => heatmapMonthLabels(heatmap.weeks, lang), [heatmap.weeks, lang]);

  const view = data?.view;
  const hasComparison = view?.savings.status === "ok" || view?.savings.status === "incomplete";
  const seconds = view?.savings.savingsSec ?? 0;
  const savedTime =
    seconds >= 3600
      ? `${number.format(seconds / 3600)} ${t("stats.home.hours")}`
      : seconds >= 60
        ? `${number.format(seconds / 60)} ${t("stats.home.minutes")}`
        : `${number.format(seconds)} ${t("stats.home.seconds")}`;
  const stats: StatItem[] = [
    {
      key: "today",
      label: t("stats.wordsToday"),
      value: view ? formatStatValue(view.todayWords, t) : "—",
    },
    {
      key: "month",
      label: t("stats.wordsThisMonth"),
      value: view ? formatStatValue(view.monthWords, t) : "—",
    },
    {
      key: "speed",
      label: t("stats.wordsPerMinute"),
      value: view?.hasSpeed ? formatStatValue(view.averageWpm, t) : "—",
    },
    { key: "saved", label: t("statsExtra.savings.label"), value: hasComparison ? savedTime : "—" },
  ];

  const heatmapSummary = t("statsExtra.heatmap.summary", {
    active: String(heatmap.activeDays),
    total: String(heatmap.totalDays),
    weeks: String(heatmap.weeksCount),
  });

  const cellLabel = (cell: ActivityHeatmapCell): string => {
    const date = new Date(`${cell.day}T00:00:00`);
    const dateText = Number.isNaN(date.getTime()) ? cell.day : dayFormatter.format(date);
    return cell.words > 0
      ? t("statsExtra.heatmap.cell", { date: dateText, words: number.format(cell.words) })
      : t("statsExtra.heatmap.cellEmpty", { date: dateText });
  };

  return (
    <motion.section
      className="home-stats"
      aria-label={t("stats.home.summary")}
      initial={reduceMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
    >
      <div className="home-stats__inner">
        <div className="home-stats__metrics">
          {stats.map(({ key, label, value }) => (
            <div key={key} className="home-stats__metric">
              <motion.span
                key={value}
                className="home-stats__metric-value"
                initial={reduceMotion ? false : { opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: EASE_OUT }}
              >
                {value}
              </motion.span>
              <span className="home-stats__metric-label">{label}</span>
            </div>
          ))}
        </div>

        <div className="home-stats__activity">
          <div className="home-stats__activity-head">
            <span className="home-stats__activity-title">{t("statsExtra.heatmap.title")}</span>
            <span className="home-stats__legend" aria-hidden="true">
              <span className="home-stats__legend-label">{t("statsExtra.heatmap.less")}</span>
              {[1, 2, 3, 4].map((level) => (
                <span
                  key={level}
                  className={`home-stats__cell home-stats__cell--l${level} home-stats__legend-cell`}
                />
              ))}
              <span className="home-stats__legend-label">{t("statsExtra.heatmap.more")}</span>
            </span>
          </div>

          <div className="home-stats__heatmap">
            <div className="home-stats__months" aria-hidden="true">
              {months.map(({ index, label }) => (
                <span
                  key={`${index}-${label}`}
                  className="home-stats__month"
                  style={{
                    left: `calc(${index} * (var(--home-heat-cell) + var(--home-heat-gap)))`,
                  }}
                >
                  {label}
                </span>
              ))}
            </div>
            <div className="home-stats__heatmap-body">
              <div className="home-stats__weekdays" aria-hidden="true">
                {HEATMAP_WEEKDAYS.map((weekday, index) => (
                  <span key={weekday}>{index % 2 === 0 ? weekdayLabels[index] : ""}</span>
                ))}
              </div>
              <ul className="home-stats__grid" aria-label={heatmapSummary}>
                {heatmap.weeks.map((week, weekIndex) => (
                  <li className="home-stats__week" key={week[0]?.day ?? "week"}>
                    {week.map((cell, rowIndex) => {
                      if (cell === null) return null;
                      return (
                        <motion.span
                          key={cell.day}
                          className={`home-stats__cell home-stats__cell--l${cell.level}`}
                          role="img"
                          aria-label={cellLabel(cell)}
                          title={cellLabel(cell)}
                          initial={reduceMotion ? false : { opacity: 0, scale: 0.55 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{
                            duration: 0.18,
                            ease: EASE_OUT,
                            delay: reduceMotion
                              ? 0
                              : Math.min(0.04 + weekIndex * 0.008 + rowIndex * 0.002, 0.2),
                          }}
                        />
                      );
                    })}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </motion.section>
  );
}
