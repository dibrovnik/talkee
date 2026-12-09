import { describe, expect, it } from "bun:test";

import { translate } from "../../../lib/i18n";
import { createEmptyStats, UNKNOWN_MODEL_KEY } from "../../../lib/statsCore";
import {
  buildActivityHeatmap,
  chartMaximum,
  chartSlotWidth,
  formatStatsDurationShort,
  formatStatsSeconds,
  HOME_HEATMAP_WEEKS,
  heatmapLevel,
  heatmapMonthLabels,
  STATS_PERIOD_DAYS,
  STATS_SOURCE_KEYS,
  sourceLabelKey,
  statModelLabel,
} from "./statsTabView";

const t = (key: Parameters<typeof translate>[1]): string => translate("ru", key);

describe("stats tab view helpers", () => {
  it("maps periods onto look-back windows, with 'all' as no window", () => {
    expect(STATS_PERIOD_DAYS["7"]).toBe(7);
    expect(STATS_PERIOD_DAYS["30"]).toBe(30);
    expect(STATS_PERIOD_DAYS["90"]).toBe(90);
    expect(STATS_PERIOD_DAYS.all).toBeUndefined();
  });

  it("covers exactly the four known sources", () => {
    expect([...STATS_SOURCE_KEYS]).toEqual(["voice", "file", "call", "liveTranslation"]);
    expect(sourceLabelKey("file")).toBe("mainTab.source.file");
    expect(sourceLabelKey("liveTranslation")).toBe("mainTab.source.liveTranslation");
    expect(sourceLabelKey(undefined)).toBe("mainTab.source.voice");
  });

  it("labels the unknown model through i18n instead of the sentinel", () => {
    expect(statModelLabel(UNKNOWN_MODEL_KEY, t)).toBe("Неизвестно");
    expect(statModelLabel(UNKNOWN_MODEL_KEY, t)).not.toContain(UNKNOWN_MODEL_KEY);
    // A real model keeps its own name.
    expect(statModelLabel("whisper-large-v3-turbo", t)).toBe("whisper-large-v3-turbo");
  });

  it("renders missing or negative durations as zero, never as a negative value", () => {
    expect(formatStatsSeconds(0)).toBe("0 с");
    expect(formatStatsSeconds(-5)).toBe("0 с");
    expect(formatStatsSeconds(Number.NaN)).toBe("0 с");
    expect(formatStatsSeconds(3661)).toBe("1 час 1 мин 1 с");
  });

  it("scales charts against the largest positive value", () => {
    expect(chartMaximum([0, 0, 0])).toBe(0);
    expect(chartMaximum([])).toBe(0);
    expect(chartMaximum([3, Number.NaN, -8, 12])).toBe(12);
  });

  it("keeps bar geometry stable for an empty series", () => {
    expect(chartSlotWidth(0, 100)).toBe(100);
    expect(chartSlotWidth(4, 100)).toBe(25);
    expect(chartSlotWidth(Number.NaN, 100)).toBe(100);
  });

  it("works on a freshly migrated stats object without any breakdown", () => {
    const stats = createEmptyStats();
    expect(stats.breakdown).toEqual({});
    expect(stats.voiceCost.voiceCompletedCount).toBe(0);
  });
});

describe("dense durations", () => {
  it("drops zero trailing units but keeps the two largest", () => {
    expect(formatStatsDurationShort(0)).toBe("0 с");
    expect(formatStatsDurationShort(45)).toBe("45 с");
    expect(formatStatsDurationShort(90)).toBe("1 мин 30 с");
    expect(formatStatsDurationShort(120)).toBe("2 мин");
    expect(formatStatsDurationShort(3661)).toBe("1 ч 1 мин");
    expect(formatStatsDurationShort(7200)).toBe("2 ч");
    expect(formatStatsDurationShort(Number.NaN)).toBe("0 с");
    expect(formatStatsDurationShort(-90)).toBe("0 с");
    expect(formatStatsDurationShort(3661, "en")).toBe("1 h 1 min");
  });
});

describe("home activity heatmap", () => {
  // Wednesday, 9 December 2026.
  const now = new Date(2026, 11, 9);
  const daily = {
    "2026-11-30": 25,
    "2026-12-08": 50,
    "2026-12-09": 100,
  };

  it("builds Monday-first week columns that end with today", () => {
    const heatmap = buildActivityHeatmap(daily, 2, now);
    expect(heatmap.weeks).toHaveLength(2);
    expect(heatmap.weeks.map((week) => week.length)).toEqual([7, 7]);
    expect(heatmap.weeks[0][0]?.day).toBe("2026-11-30");
    expect(heatmap.weeks[1][2]?.day).toBe("2026-12-09");
    // 10–13 December are still in the future and must not read as empty days.
    expect(heatmap.weeks[1][3]).toBeNull();
    expect(heatmap.totalDays).toBe(10);
    expect(heatmap.activeDays).toBe(3);
    expect(heatmap.maxWords).toBe(100);
  });

  it("maps the busiest day onto four intensity steps", () => {
    const heatmap = buildActivityHeatmap(daily, 2, now);
    expect(heatmap.weeks[1][2]?.level).toBe(4);
    expect(heatmap.weeks[1][1]?.level).toBe(3);
    expect(heatmap.weeks[0][0]?.level).toBe(2);
    // A day without data stays quiet.
    expect(heatmap.weeks[1][0]?.level).toBe(0);
    expect(heatmap.maxWords).toBe(100);
  });

  it("keeps invalid input quiet instead of inventing activity", () => {
    expect(heatmapLevel(0, 100)).toBe(0);
    expect(heatmapLevel(10, 0)).toBe(0);
    expect(heatmapLevel(10, Number.NaN)).toBe(0);
    expect(heatmapLevel(Number.NaN, 100)).toBe(0);
    expect(heatmapLevel(-5, 100)).toBe(0);
    expect(heatmapLevel(24, 100)).toBe(1);
    expect(heatmapLevel(25, 100)).toBe(2);
    expect(heatmapLevel(49, 100)).toBe(2);
    expect(heatmapLevel(50, 100)).toBe(3);
    expect(heatmapLevel(74, 100)).toBe(3);
    expect(heatmapLevel(75, 100)).toBe(4);
  });

  it("labels month changes without letting labels overlap", () => {
    const heatmap = buildActivityHeatmap(daily, HOME_HEATMAP_WEEKS, now);
    expect(heatmap.weeks).toHaveLength(HOME_HEATMAP_WEEKS);
    const labels = heatmapMonthLabels(heatmap.weeks, "ru");
    expect(labels[0]?.index).toBe(0);
    expect(labels[0]?.label.length).toBeGreaterThan(0);
    for (let index = 1; index < labels.length; index += 1) {
      expect(labels[index].index - labels[index - 1].index).toBeGreaterThanOrEqual(3);
    }
    expect(heatmapMonthLabels([], "ru")).toEqual([]);
  });
});
