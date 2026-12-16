import { expect, test } from "bun:test";
import { normalizeSavedSettings } from "./store";

test("widget presentation defaults to the pill and keeps a valid island choice", () => {
  expect(normalizeSavedSettings({}, "macos").widgetPresentation).toBe("pill");
  expect(normalizeSavedSettings({}, "macos").islandFallback).toBe("island");
  expect(
    normalizeSavedSettings({ widgetPresentation: "island", islandFallback: "pill" }, "macos")
      .widgetPresentation,
  ).toBe("island");
  expect(
    normalizeSavedSettings({ widgetPresentation: "island", islandFallback: "pill" }, "macos")
      .islandFallback,
  ).toBe("pill");
  expect(normalizeSavedSettings({ widgetPresentation: "notch" }, "macos").widgetPresentation).toBe(
    "pill",
  );
  expect(normalizeSavedSettings({ islandFallback: "hidden" }, "macos").islandFallback).toBe(
    "island",
  );
  expect(normalizeSavedSettings({}, "macos").textDisplay).toBe("window");
  expect(normalizeSavedSettings({ textDisplay: "ticker" }, "macos").textDisplay).toBe("ticker");
  expect(normalizeSavedSettings({ textDisplay: "marquee" }, "macos").textDisplay).toBe("window");
});
