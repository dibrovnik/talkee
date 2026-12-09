import { Collapsible } from "@animate-ui/react/primitives/radix-ui/collapsible";
import { emit, listen } from "@tauri-apps/api/event";
import { MotionConfig, motion, useReducedMotion } from "motion/react";
import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { TypingSpeedTest } from "../../../components/TypingSpeedTest";
import { SETTINGS_UPDATED_EVENT } from "../../../lib/hotkeyEvents";
import { useI18n } from "../../../lib/i18n";
import { IconChartBar, IconChevronDown } from "../../../lib/icons";
import { logError } from "../../../lib/logger";
import { getTranscriptionStats, STATS_UPDATED_EVENT } from "../../../lib/stats";
import {
  collectDailySeries,
  collectTotals,
  listStatsModels,
  normalizeStats,
  type StatSourceKey,
  type StatsDailyPoint,
  type StatsTotals,
  type TranscriptionStats,
} from "../../../lib/statsCore";
import { type AppSettings, getSettings } from "../../../lib/store";
import {
  computeTypingSavings,
  MAX_TYPING_WPM,
  MIN_TYPING_WPM,
  normalizeTypingWpm,
  SUGGESTED_TYPING_WPM,
  type TypingSavings,
} from "../../../lib/typingSpeed";
import { Button } from "../../../ui/Button";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import { SelectMenu } from "../../../ui/SelectMenu";
import { TextField } from "../../../ui/TextField";
import { toast } from "../../../ui/toast";
import "../../../styles/stats.css";
import {
  chartMaximum,
  formatStatsDurationShort,
  formatStatsSeconds,
  STATS_PERIOD_DAYS,
  STATS_SOURCE_KEYS,
  type StatsPeriodValue,
  sourceLabelKey,
  statModelLabel,
} from "./statsTabView";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

type ChartMode = "words" | "time";

interface StatsTabState {
  stats: TranscriptionStats;
  loaded: boolean;
}

/**
 * HTML bar chart: one column per day, animated from the baseline. The same
 * numbers stay available as text in the collapsible table, so the plot itself
 * is a visual summary rather than the only way to read the data.
 */
function AnimatedBarChart({
  points,
  mode,
  reduceMotion,
  ariaLabel,
  tooltip,
}: {
  points: StatsDailyPoint[];
  mode: ChartMode;
  reduceMotion: boolean | null;
  ariaLabel: string;
  tooltip: (point: StatsDailyPoint) => string;
}): ReactElement {
  const max = chartMaximum(
    points.flatMap((point) =>
      mode === "words" ? [point.words] : [point.audioSec, point.processingSec],
    ),
  );
  const heightOf = (value: number): string =>
    max > 0 && value > 0 ? `${Math.min(100, (value / max) * 100)}%` : "0%";

  return (
    <div
      className={["stats-chart__plot", points.length > 120 ? "stats-chart__plot--dense" : ""]
        .filter(Boolean)
        .join(" ")}
      role="img"
      aria-label={ariaLabel}
    >
      {points.map((point, index) => (
        <div
          className="stats-chart__column"
          key={point.day}
          title={tooltip(point)}
          aria-hidden="true"
        >
          <div className="stats-chart__bars">
            {mode === "words" ? (
              <motion.span
                className="stats-chart__bar stats-chart__bar--primary"
                style={{ height: heightOf(point.words), minHeight: point.words > 0 ? 2 : 0 }}
                initial={reduceMotion ? false : { scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={{
                  duration: 0.28,
                  ease: EASE_OUT,
                  delay: reduceMotion ? 0 : Math.min(index * 0.004, 0.16),
                }}
              />
            ) : (
              <>
                <motion.span
                  className="stats-chart__bar stats-chart__bar--audio"
                  style={{
                    height: heightOf(point.audioSec),
                    minHeight: point.audioSec > 0 ? 2 : 0,
                  }}
                  initial={reduceMotion ? false : { scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{
                    duration: 0.28,
                    ease: EASE_OUT,
                    delay: reduceMotion ? 0 : Math.min(index * 0.004, 0.16),
                  }}
                />
                <motion.span
                  className="stats-chart__bar stats-chart__bar--processing"
                  style={{
                    height: heightOf(point.processingSec),
                    minHeight: point.processingSec > 0 ? 2 : 0,
                  }}
                  initial={reduceMotion ? false : { scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{
                    duration: 0.28,
                    ease: EASE_OUT,
                    delay: reduceMotion ? 0 : Math.min(index * 0.004 + 0.04, 0.2),
                  }}
                />
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function SummaryTile({
  label,
  value,
  reduceMotion,
}: {
  label: string;
  value: string;
  reduceMotion: boolean | null;
}): ReactElement {
  return (
    <div className="stats-summary__item">
      <span className="stats-summary__label">{label}</span>
      <motion.span
        key={value}
        className="stats-summary__value"
        initial={reduceMotion ? false : { opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: EASE_OUT }}
      >
        {value}
      </motion.span>
    </div>
  );
}

function SavingsNotes({ savings }: { savings: TypingSavings }): ReactElement {
  const { t, lang } = useI18n();

  if (savings.status === "no-speed") {
    return <p className="stats-savings__hint">{t("statsTab.savings.noSpeed")}</p>;
  }
  if (savings.status === "no-data") {
    return <p className="stats-savings__hint">{t("statsTab.savings.noData")}</p>;
  }

  return (
    <div className="stats-savings__notes">
      <span>
        {t("statsTab.savings.costNote", {
          audio: formatStatsDurationShort(savings.audioSec, lang),
          processing: formatStatsDurationShort(savings.processingSec, lang),
        })}
      </span>
      {savings.status === "incomplete" ? (
        <span>{t("statsTab.savings.incomplete", { count: String(savings.incompleteCount) })}</span>
      ) : null}
      {savings.typingWpm !== undefined ? (
        <span>{t("statsTab.savings.formula", { wpm: String(savings.typingWpm) })}</span>
      ) : null}
      <span>{t("statsTab.savings.manualNote")}</span>
    </div>
  );
}

export function StatsTab(): ReactElement {
  const { t, lang } = useI18n();
  const reduceMotion = useReducedMotion();
  const [period, setPeriod] = useState<StatsPeriodValue>("30");
  const [source, setSource] = useState<StatSourceKey | "">("");
  const [model, setModel] = useState<string>("");
  const [state, setState] = useState<StatsTabState>({
    stats: normalizeStats(null),
    loaded: false,
  });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [typingDraft, setTypingDraft] = useState("");
  const [typingError, setTypingError] = useState("");
  const [testOpen, setTestOpen] = useState(false);
  const [chartMode, setChartMode] = useState<ChartMode>("words");
  const [tableOpen, setTableOpen] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const [stats, loadedSettings] = await Promise.all([
      getTranscriptionStats().catch((error) => {
        void logError("STATS_TAB", `Failed to read stats: ${String(error)}`);
        return normalizeStats(null);
      }),
      getSettings({ reload: true }).catch(() => null),
    ]);
    setState({ stats, loaded: true });
    setSettings(loadedSettings);
  }, []);

  useEffect(() => {
    void reload();
    const unlistenStats = listen(STATS_UPDATED_EVENT, () => {
      void reload();
    });
    const unlistenSettings = listen(SETTINGS_UPDATED_EVENT, () => {
      void reload();
    });
    return () => {
      void unlistenStats.then((dispose) => dispose());
      void unlistenSettings.then((dispose) => dispose());
    };
  }, [reload]);

  const days = STATS_PERIOD_DAYS[period];
  const filter = useMemo(
    () => ({
      days,
      source: source === "" ? undefined : source,
      model: model === "" ? undefined : model,
    }),
    [days, source, model],
  );

  const totals: StatsTotals = useMemo(
    () => collectTotals(state.stats, filter),
    [state.stats, filter],
  );
  const series: StatsDailyPoint[] = useMemo(
    () => collectDailySeries(state.stats, filter),
    [state.stats, filter],
  );

  const modelOptions = useMemo(() => {
    const models = listStatsModels(state.stats);
    return [
      { value: "", label: t("statsTab.filter.allModels") },
      ...models.map((key) => ({ value: key, label: statModelLabel(key, t) })),
    ];
    // `t` changes with the language; the labels must follow it.
  }, [state.stats, t]);

  const sourceOptions = useMemo(
    () => [
      { value: "", label: t("statsTab.filter.allSources") },
      ...STATS_SOURCE_KEYS.map((key) => ({ value: key, label: t(sourceLabelKey(key)) })),
    ],
    [t],
  );

  const savings = useMemo(
    () => computeTypingSavings(state.stats, settings?.typingWpm),
    [state.stats, settings?.typingWpm],
  );

  const number = useMemo(() => new Intl.NumberFormat(lang), [lang]);
  const axisDay = useMemo(
    () =>
      new Intl.DateTimeFormat(lang === "en" ? "en-US" : "ru-RU", {
        day: "numeric",
        month: "short",
      }),
    [lang],
  );

  const hasData = totals.completedCount > 0 || totals.words > 0;
  const filtered = source !== "" || model !== "";

  const rangeLabel = useMemo(() => {
    if (series.length === 0) return "";
    const first = new Date(`${series[0].day}T00:00:00`);
    const last = new Date(`${series[series.length - 1].day}T00:00:00`);
    if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime())) return "";
    return `${axisDay.format(first)} — ${axisDay.format(last)}`;
  }, [series, axisDay]);

  const chartTitle = chartMode === "words" ? t("statsTab.chart.words") : t("statsTab.chart.time");
  const chartAria = t("statsExtra.chart.aria", { title: chartTitle });
  const plotKey = `${chartMode}-${period}-${source}-${model}`;

  const chartTooltip = (point: StatsDailyPoint): string => {
    const date = axisDay.format(new Date(`${point.day}T00:00:00`));
    if (chartMode === "words") {
      return t("statsExtra.chart.tooltipWords", {
        date,
        words: number.format(point.words),
      });
    }
    return t("statsExtra.chart.tooltipTime", {
      date,
      audio: formatStatsDurationShort(point.audioSec, lang),
      processing: formatStatsDurationShort(point.processingSec, lang),
    });
  };

  const saveTypingWpm = (): void => {
    const parsed = Number(typingDraft.replace(",", "."));
    const normalized = normalizeTypingWpm(parsed);
    if (normalized === undefined) {
      const message = t("statsTab.typing.invalid", {
        min: String(MIN_TYPING_WPM),
        max: String(MAX_TYPING_WPM),
      });
      setTypingError(message);
      toast.error(message);
      return;
    }
    setTypingError("");
    void (async () => {
      try {
        const { saveSettings } = await import("../../../lib/store");
        await saveSettings({ typingWpm: normalized });
        setSettings((current) => (current ? { ...current, typingWpm: normalized } : current));
        setTypingDraft("");
        await emit(SETTINGS_UPDATED_EVENT).catch(() => null);
        toast.success(t("stats.typing.saved", { wpm: String(normalized) }));
      } catch (error) {
        void logError("STATS_TAB", `Failed to save typing speed: ${String(error)}`);
        const message = t("stats.typing.saveFailed");
        setTypingError(message);
        toast.error(message);
      }
    })();
  };

  const summaryTiles = [
    { key: "words", label: t("statsTab.metric.words"), value: number.format(totals.words) },
    {
      key: "completed",
      label: t("statsTab.metric.completed"),
      value: number.format(totals.completedCount),
    },
    {
      key: "audio",
      label: t("statsTab.metric.audio"),
      value: formatStatsDurationShort(totals.audioSec, lang),
    },
    {
      key: "processing",
      label: t("statsTab.metric.processing"),
      value: formatStatsDurationShort(totals.processingSec, lang),
    },
  ];

  const hasSavings = savings.status === "ok" || savings.status === "incomplete";

  return (
    <MotionConfig reducedMotion="user">
      <div className="ui-tab stats-page">
        <div className="ui-page-header">
          <h2 className="ui-page-header__title">{t("statsTab.page.title")}</h2>
          <div className="ui-page-header__desc">{t("statsTab.page.desc")}</div>
        </div>

        <div className="stats-toolbar">
          <SegmentedControl<StatsPeriodValue>
            value={period}
            ariaLabel={t("statsTab.period.label")}
            options={[
              { value: "7", label: t("statsTab.period.7") },
              { value: "30", label: t("statsTab.period.30") },
              { value: "90", label: t("statsTab.period.90") },
              { value: "all", label: t("statsTab.period.all") },
            ]}
            onChange={setPeriod}
          />
          <div className="stats-toolbar__selects">
            {/* The visible text is the selected value; the field name is the
              accessible name for Radix's button-based trigger. */}
            <div className="stats-toolbar__field">
              <SelectMenu
                value={source}
                ariaLabel={t("statsTab.filter.source")}
                options={sourceOptions}
                onChange={(value) => setSource(value as StatSourceKey | "")}
              />
            </div>
            <div className="stats-toolbar__field">
              <SelectMenu
                value={model}
                ariaLabel={t("statsTab.filter.model")}
                options={modelOptions}
                onChange={setModel}
              />
            </div>
          </div>
        </div>

        {!hasData ? (
          <div className="ui-empty-state">
            <div className="ui-empty-state__title">
              {filtered ? t("statsTab.filterEmpty") : t("statsTab.empty")}
            </div>
          </div>
        ) : (
          <>
            <motion.section
              className="stats-block"
              aria-label={t("statsExtra.summary.title")}
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: EASE_OUT }}
            >
              <div className="stats-summary">
                {summaryTiles.map((tile) => (
                  <SummaryTile
                    key={tile.key}
                    label={tile.label}
                    value={tile.value}
                    reduceMotion={reduceMotion}
                  />
                ))}
              </div>
            </motion.section>

            <motion.section
              className="stats-block stats-chart"
              aria-label={t("statsExtra.chart.title")}
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: EASE_OUT, delay: reduceMotion ? 0 : 0.04 }}
            >
              <div className="stats-chart__head">
                <div className="stats-chart__heading">
                  <h3 className="stats-chart__title">{t("statsExtra.chart.title")}</h3>
                  {rangeLabel ? <span className="stats-chart__meta">{rangeLabel}</span> : null}
                </div>
                <SegmentedControl<ChartMode>
                  value={chartMode}
                  ariaLabel={t("statsExtra.chart.title")}
                  options={[
                    { value: "words", label: t("statsExtra.chart.words") },
                    { value: "time", label: t("statsExtra.chart.time") },
                  ]}
                  onChange={setChartMode}
                />
              </div>

              {chartMode === "time" ? (
                <div className="stats-chart__legend">
                  <span className="stats-chart__legend-item">
                    <span
                      className="stats-chart__swatch stats-chart__swatch--audio"
                      aria-hidden="true"
                    />
                    {t("statsExtra.chart.audio")}
                  </span>
                  <span className="stats-chart__legend-item">
                    <span
                      className="stats-chart__swatch stats-chart__swatch--processing"
                      aria-hidden="true"
                    />
                    {t("statsExtra.chart.processing")}
                  </span>
                </div>
              ) : null}

              <div className="stats-chart__plot-wrap">
                <AnimatedBarChart
                  key={plotKey}
                  points={series}
                  mode={chartMode}
                  reduceMotion={reduceMotion}
                  ariaLabel={chartAria}
                  tooltip={chartTooltip}
                />
              </div>
              {series.length > 0 ? (
                <div className="stats-chart__axis" aria-hidden="true">
                  <span>{axisDay.format(new Date(`${series[0].day}T00:00:00`))}</span>
                  <span>
                    {axisDay.format(new Date(`${series[series.length - 1].day}T00:00:00`))}
                  </span>
                </div>
              ) : null}

              <Collapsible.Root
                open={tableOpen}
                onOpenChange={setTableOpen}
                className="stats-chart__table"
              >
                <div className="stats-chart__footer">
                  <div className="stats-chart__notes">
                    {totals.missingAudioCount > 0 ? (
                      <span>
                        {t("statsTab.missing.audio", { count: String(totals.missingAudioCount) })}
                      </span>
                    ) : null}
                    {totals.missingProcessingCount > 0 ? (
                      <span>
                        {t("statsTab.missing.processing", {
                          count: String(totals.missingProcessingCount),
                        })}
                      </span>
                    ) : null}
                  </div>

                  <Collapsible.Trigger className="stats-chart__table-toggle">
                    <IconChartBar size={13} aria-hidden="true" />
                    {t("statsExtra.chart.table")}
                    <IconChevronDown size={12} aria-hidden="true" />
                  </Collapsible.Trigger>
                </div>
                <Collapsible.Content>
                  <div className="stats-chart__table-wrap">
                    <table className="stats-table" aria-label={t("statsTab.chart.summaryTitle")}>
                      <thead>
                        <tr>
                          <th scope="col">{t("statsTab.table.day")}</th>
                          <th scope="col" className="stats-table__num">
                            {t("statsTab.metric.words")}
                          </th>
                          <th scope="col" className="stats-table__num">
                            {t("statsExtra.chart.audio")}
                          </th>
                          <th scope="col" className="stats-table__num">
                            {t("statsExtra.chart.processing")}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {series.map((point) => (
                          <tr key={point.day}>
                            <td>{axisDay.format(new Date(`${point.day}T00:00:00`))}</td>
                            <td className="stats-table__num">{number.format(point.words)}</td>
                            <td className="stats-table__num">
                              {formatStatsSeconds(point.audioSec, lang)}
                            </td>
                            <td className="stats-table__num">
                              {formatStatsSeconds(point.processingSec, lang)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Collapsible.Content>
              </Collapsible.Root>
            </motion.section>
          </>
        )}

        <motion.section
          className="stats-block stats-savings"
          aria-label={t("statsTab.savings.title")}
          initial={reduceMotion ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT, delay: reduceMotion ? 0 : 0.08 }}
        >
          <div className="stats-savings__main">
            <div className="stats-savings__body">
              <span className="stats-savings__label">{t("statsExtra.savings.label")}</span>
              <span className="stats-savings__value">
                {hasSavings ? formatStatsDurationShort(savings.savingsSec, lang) : "—"}
              </span>
            </div>
            <Button onClick={() => setTestOpen(true)}>{t("statsTab.typing.openTest")}</Button>
          </div>

          <div className="stats-savings__notes-wrap">
            <SavingsNotes savings={savings} />
          </div>

          <div className="stats-savings__typing">
            <div className="stats-typing__copy">
              <span className="stats-typing__title">{t("statsExtra.typing.title")}</span>
              <span className="stats-typing__status">
                {savings.typingWpm === undefined
                  ? t("statsExtra.typing.empty")
                  : t("statsExtra.typing.value", { wpm: String(savings.typingWpm) })}
              </span>
            </div>
            <form
              className="stats-typing__form"
              onSubmit={(event) => {
                event.preventDefault();
                saveTypingWpm();
              }}
            >
              <TextField
                className="stats-typing__input"
                inputMode="numeric"
                aria-label={t("statsTab.typing.manual")}
                placeholder={String(SUGGESTED_TYPING_WPM)}
                value={typingDraft}
                onChange={(event) => {
                  setTypingDraft(event.target.value);
                  if (typingError) setTypingError("");
                }}
              />
              <Button type="submit" disabled={typingDraft.trim() === ""}>
                {t("statsTab.typing.save")}
              </Button>
            </form>
          </div>
          {typingError ? (
            <div className="stats-typing__error ui-inline-error">{typingError}</div>
          ) : null}
        </motion.section>

        <p className="stats-page__note">{t("statsTab.legacyNote")}</p>

        {testOpen ? (
          <TypingSpeedTest
            onClose={() => setTestOpen(false)}
            onSaved={(wpm) => {
              setTestOpen(false);
              setTypingDraft("");
              setSettings((current) => (current ? { ...current, typingWpm: wpm } : current));
              toast.success(t("stats.typing.saved", { wpm: String(wpm) }));
            }}
          />
        ) : null}
      </div>
    </MotionConfig>
  );
}
