import { expect, test } from "bun:test";
import {
  formatHotkeyLabel,
  getDefaultCleanupRecordingHotkey,
  getDefaultHotkey,
  normalizeSavedSettings,
  validateCleanupHotkey,
  validateCleanupRecordingHotkey,
  validateHotkey,
} from "./store";

test("cleanup settings migrate, allow disabling and reject alias conflicts", () => {
  expect(normalizeSavedSettings({}, "macos").cleanupEnabled).toBe(false);
  expect(normalizeSavedSettings({}, "macos").cleanupToggleHotkey).toBe("Control+Shift+C");
  expect(normalizeSavedSettings({ cleanupToggleHotkey: "" }, "macos").cleanupToggleHotkey).toBe("");
  expect(normalizeSavedSettings({}, "macos").cleanupRecordingHotkey).toBe("Alt+Command+Space");
  expect(normalizeSavedSettings({}, "macos").recordingHotkeyMode).toBe("hold");
  expect(
    normalizeSavedSettings({ recordingHotkeyMode: "toggle" }, "macos").recordingHotkeyMode,
  ).toBe("toggle");
  expect(
    normalizeSavedSettings({ cleanupRecordingHotkey: "" }, "macos").cleanupRecordingHotkey,
  ).toBe("");
  expect(
    normalizeSavedSettings(
      {
        hotkey: "Alt+Command+Space",
        cleanupRecordingHotkey: "Command+Option+Space",
      },
      "macos",
    ).cleanupRecordingHotkey,
  ).toBe("");
  const translation = { selectionHotkey: "Control+Shift+T" } as Parameters<
    typeof validateCleanupHotkey
  >[0]["translation"];
  expect(() =>
    validateCleanupHotkey(
      {
        hotkey: "Ctrl+Shift+C",
        translation,
        cleanupToggleHotkey: "Control+Shift+C",
        cleanupRecordingHotkey: "",
      },
      "macos",
    ),
  ).toThrow();
  expect(() =>
    validateCleanupHotkey(
      {
        hotkey: "Control+Shift+D",
        translation,
        cleanupToggleHotkey: "Ctrl+Shift+T",
        cleanupRecordingHotkey: "",
      },
      "macos",
    ),
  ).toThrow();
  expect(
    validateCleanupHotkey(
      {
        hotkey: "Control+Shift+D",
        translation,
        cleanupToggleHotkey: "",
        cleanupRecordingHotkey: "",
      },
      "macos",
    ),
  ).toBe("");
  expect(
    validateCleanupRecordingHotkey(
      {
        hotkey: "Shift+Command+Space",
        translation,
        cleanupToggleHotkey: "Control+Shift+C",
        cleanupRecordingHotkey: "Alt+Command+Space",
      },
      "macos",
    ),
  ).toBe("Alt+Command+Space");
  expect(() =>
    validateCleanupRecordingHotkey(
      {
        hotkey: "Shift+Command+Space",
        translation,
        cleanupToggleHotkey: "Control+Shift+C",
        cleanupRecordingHotkey: "Control+Shift+C",
      },
      "macos",
    ),
  ).toThrow();
});

test("Windows uses Ctrl/Alt defaults and migrates stored macOS defaults", () => {
  expect(getDefaultHotkey("windows")).toBe("Control+Alt+Space");
  expect(getDefaultCleanupRecordingHotkey("windows")).toBe("Control+Shift+Space");
  expect(formatHotkeyLabel("Control+Alt+Space", "windows")).toBe("Ctrl + Alt + Space");
  expect(formatHotkeyLabel("Command+Shift+Space", "macos")).toBe("Command + Shift + Space");

  const migrated = normalizeSavedSettings(
    {
      hotkey: "Command+Shift+Space",
      cleanupRecordingHotkey: "Alt+Command+Space",
    },
    "windows",
  );
  // The stored macOS defaults are dropped so the Windows defaults apply
  // instead of binding the Win key.
  expect(migrated.hotkey).toBeUndefined();
  expect(migrated.cleanupRecordingHotkey).toBe("Control+Shift+Space");

  const custom = normalizeSavedSettings(
    { hotkey: "Control+Alt+K", cleanupRecordingHotkey: "Control+Shift+Y" },
    "windows",
  );
  expect(custom.hotkey).toBe("Control+Alt+K");
  expect(custom.cleanupRecordingHotkey).toBe("Control+Shift+Y");

  expect(validateHotkey("Control+Alt+Space", "windows").valid).toBe(true);
  expect(validateHotkey("Command+Shift+Space", "windows").valid).toBe(false);
  expect(validateHotkey("Control+Alt+Space", "macos").valid).toBe(false);
  expect(validateHotkey("Command+Shift+Space", "macos").valid).toBe(true);

  // The island presentation is macOS-only.
  expect(
    normalizeSavedSettings({ widgetPresentation: "island", islandFallback: "island" }, "windows"),
  ).toMatchObject({ widgetPresentation: "pill", islandFallback: "pill" });
  expect(
    normalizeSavedSettings({ widgetPresentation: "island", islandFallback: "island" }, "macos"),
  ).toMatchObject({ widgetPresentation: "island", islandFallback: "island" });
});
