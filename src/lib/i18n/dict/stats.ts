// Statistics page and home productivity summary.
export const statsExtra = {
  // ── Home activity heatmap ────────────────────────────────
  "statsExtra.heatmap.title": { ru: "Активность", en: "Activity" },
  "statsExtra.heatmap.less": { ru: "меньше", en: "less" },
  "statsExtra.heatmap.more": { ru: "больше", en: "more" },
  "statsExtra.heatmap.cell": { ru: "{date}: слов — {words}", en: "{date}: words — {words}" },
  "statsExtra.heatmap.cellEmpty": { ru: "{date}: нет слов", en: "{date}: no words" },
  "statsExtra.heatmap.summary": {
    ru: "Активность диктовки: {active} из {total} дней за {weeks} недель",
    en: "Dictation activity: {active} of {total} days over {weeks} weeks",
  },

  // ── Statistics page ──────────────────────────────────────
  "statsExtra.summary.title": { ru: "Сводка", en: "Summary" },
  "statsExtra.chart.title": { ru: "Динамика", en: "Trend" },
  "statsExtra.chart.words": { ru: "Слова", en: "Words" },
  "statsExtra.chart.time": { ru: "Время", en: "Time" },
  "statsExtra.chart.audio": { ru: "Аудио", en: "Audio" },
  "statsExtra.chart.processing": { ru: "Обработка", en: "Processing" },
  "statsExtra.chart.table": { ru: "Таблица данных", en: "Data table" },
  "statsExtra.chart.aria": {
    ru: "{title}. Значения по дням доступны в таблице под графиком.",
    en: "{title}. Daily values are available in the table below the chart.",
  },
  "statsExtra.chart.tooltipWords": {
    ru: "{date}: слов — {words}",
    en: "{date}: words — {words}",
  },
  "statsExtra.chart.tooltipTime": {
    ru: "{date}: аудио — {audio}, обработка — {processing}",
    en: "{date}: audio — {audio}, processing — {processing}",
  },

  // ── Savings and typing speed ─────────────────────────────
  "statsExtra.savings.label": { ru: "Сэкономлено", en: "Saved" },
  "statsExtra.typing.title": { ru: "Скорость печати", en: "Typing speed" },
  "statsExtra.typing.value": { ru: "{wpm} слов/мин", en: "{wpm} wpm" },
  "statsExtra.typing.empty": { ru: "не задана", en: "not set" },
} as const;
