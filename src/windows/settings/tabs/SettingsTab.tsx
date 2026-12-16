import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { CallQualitySettings } from "../../../components/CallQualitySettings";
import { DictationHotkeyControl } from "../../../components/DictationHotkeyControl";
import { LANGUAGES } from "../../../config/languages";
import { DOCK_VISIBILITY_CHANGED_EVENT, SETTINGS_UPDATED_EVENT } from "../../../lib/hotkeyEvents";
import { type MsgKey, useI18n } from "../../../lib/i18n";
import { IconMail } from "../../../lib/icons";
import { logError, logInfo } from "../../../lib/logger";
import { checkMicrophonePermission } from "../../../lib/permissions";
import { isWindows } from "../../../lib/platform";
import {
  type AppSettings,
  type AppSettingsPatch,
  getSettings,
  mergeAppSettingsPatch,
  saveSettings,
} from "../../../lib/store";
import { applyThemePreference } from "../../../lib/theme";
import {
  formatWidgetScalePercent,
  normalizeWidgetScale,
  WIDGET_SCALE_MAX,
  WIDGET_SCALE_MIN,
  WIDGET_SCALE_STEP,
} from "../../../lib/widgetScale";
import { Button } from "../../../ui/Button";
import { FormRow } from "../../../ui/FormRow";
import { FormSection } from "../../../ui/FormSection";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import { SelectMenu } from "../../../ui/SelectMenu";
import { Slider } from "../../../ui/Slider";
import { TextField } from "../../../ui/TextField";
import { Toggle } from "../../../ui/Toggle";
import { toastError, toastInfo, toastSuccess } from "../../../ui/toast";
import { RecordingIndicatorSection } from "./RecordingIndicatorSection";

const SUPPORT_EMAIL = "david.perov60@gmail.com";

type UpdateOptions = {
  /** Toast title after the save; null keeps the change silent (slider drags). */
  success?: MsgKey | null;
  /** Stable id so repeated changes to one setting replace the previous toast. */
  toastId?: string;
};

function settingsToastForPatch(patch: AppSettingsPatch): MsgKey | null {
  if (patch.theme !== undefined) return "toast.settings.theme";
  if (patch.uiLanguage !== undefined) return "toast.settings.language";
  if (patch.language !== undefined) return "toast.settings.recognitionLanguage";
  if (patch.micId !== undefined) return "toast.settings.microphone";
  if (patch.callSpeakerDiarization !== undefined) return "toast.settings.diarization";
  if (patch.callQualityMode !== undefined) {
    return patch.callQualityMode ? "toast.callQuality.enabled" : "toast.callQuality.disabled";
  }
  if (patch.callMicSpeakerMode !== undefined) return "toast.saved";
  if (patch.recordingHotkeyMode !== undefined) return "toast.settings.hotkeyMode";
  if (patch.textDisplay !== undefined) return "toast.settings.textDisplay";
  if (patch.widgetPresentation !== undefined || patch.islandFallback !== undefined) {
    return "toast.settings.presentation";
  }
  if (patch.widgetScale !== undefined) return "toast.settings.widgetScale";
  if (patch.realtimeTranscriptionEnabled !== undefined) {
    return patch.realtimeTranscriptionEnabled
      ? "toast.settings.realtimeOn"
      : "toast.settings.realtimeOff";
  }
  if (patch.saveRecordingAudio !== undefined) {
    return patch.saveRecordingAudio ? "toast.settings.saveAudioOn" : "toast.settings.saveAudioOff";
  }
  if (patch.showInDock !== undefined) {
    return patch.showInDock ? "toast.settings.dockOn" : "toast.settings.dockOff";
  }
  return "toast.saved";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type MicAvailabilityState = "ready" | "missing-selected" | "permission-needed" | "empty";

const THEME_OPTIONS = [
  { value: "system", labelKey: "settings.theme.system" },
  { value: "light", labelKey: "settings.theme.light" },
  { value: "dark", labelKey: "settings.theme.dark" },
] as const;

export function SettingsTab() {
  const { lang, t } = useI18n();
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [micStatus, setMicStatus] = useState<MicAvailabilityState>("empty");
  const [, setMicMessage] = useState(t("settingsGeneralExtra.mic.checking"));

  const settingsRef = useRef<AppSettings | null>(null);
  const widgetScaleSaveRequestRef = useRef(0);
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  const [autostartLoaded, setAutostartLoaded] = useState(false);
  const [autostartPending, setAutostartPending] = useState(false);
  const [appDataDir, setAppDataDir] = useState("");
  const [appVersion, setAppVersion] = useState("");

  useEffect(() => {
    void getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion(""));
  }, []);

  useEffect(() => {
    getSettings({ reload: true })
      .then((s) => {
        setSettings(s);
        settingsRef.current = s;
      })
      .catch((error) => {
        void logError("SETTINGS", `Failed to load settings: ${errorMessage(error)}`);
        toastError(t("toast.settings.loadFailed"), errorMessage(error), {
          id: "settings-load",
        });
      });
  }, []);

  // The tray can toggle the Dock icon while this tab is open; Rust saves it.
  useEffect(() => {
    const unlistenPromise = listen<boolean>(DOCK_VISIBILITY_CHANGED_EVENT, ({ payload }) => {
      if (!settingsRef.current) return;
      const next = { ...settingsRef.current, showInDock: payload };
      settingsRef.current = next;
      setSettings(next);
    });
    return () => {
      void unlistenPromise.then((dispose) => dispose());
    };
  }, []);

  const updateShowInDock = async (show: boolean): Promise<void> => {
    const saved = await update({ showInDock: show }, { success: null });
    if (!saved) return;
    try {
      await invoke("set_dock_visibility", { show });
      toastSuccess(t(show ? "toast.settings.dockOn" : "toast.settings.dockOff"), undefined, {
        id: "settings-showInDock",
      });
    } catch (error) {
      void logError("SETTINGS", `Failed to apply Dock icon visibility: ${errorMessage(error)}`);
      toastError(t("toast.settings.dockFailed"), errorMessage(error), {
        id: "settings-showInDock",
      });
    }
  };

  useEffect(() => {
    invoke<string>("get_default_transcription_storage_dir")
      .then(setAppDataDir)
      .catch((error) => {
        void logError(
          "SETTINGS",
          `Failed to load app data directory: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }, []);

  useEffect(() => {
    let mounted = true;

    const loadAutostartState = async (): Promise<void> => {
      try {
        const enabled = await isAutostartEnabled();
        if (!mounted) return;
        setAutostartEnabled(enabled);
        setAutostartLoaded(true);
      } catch (error) {
        if (!mounted) return;
        setAutostartLoaded(true);
        void logError(
          "SETTINGS",
          `Failed to load autostart state: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    void loadAutostartState();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!settings) return;

    const fetchMics = async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) {
          void logInfo("SETTINGS", "Media devices API not available");
          setMicStatus("empty");
          setMicMessage(t("settingsGeneralExtra.mic.unavailableEnv"));
          return;
        }

        // Never open a capture stream just to label devices. On macOS that
        // starts an audio session and ducks other apps — a call in Telemost
        // gets about twice as quiet for as long as Talkee is running.
        const devices = await navigator.mediaDevices.enumerateDevices();
        const mics = devices.filter((d) => d.kind === "audioinput" && d.deviceId);
        if (mics.length === 0) {
          const permission = await checkMicrophonePermission();
          if (permission !== "granted") {
            setMicrophones([]);
            setMicStatus("permission-needed");
            setMicMessage(t("settingsGeneralExtra.mic.permissionNeeded"));
            return;
          }
        }

        const uniqueMics: MediaDeviceInfo[] = [];
        const seenIds = new Set<string>();
        for (const m of mics) {
          if (m.deviceId && !seenIds.has(m.deviceId)) {
            uniqueMics.push(m);
            seenIds.add(m.deviceId);
          }
        }

        setMicrophones(uniqueMics);

        const selectedMic = settings.micId
          ? uniqueMics.find((m) => m.deviceId === settings.micId)
          : null;
        if (settings.micId && !selectedMic) {
          setMicStatus("missing-selected");
          setMicMessage(t("settingsGeneralExtra.mic.missingSelected"));
          return;
        }

        if (uniqueMics.length === 0) {
          setMicStatus("empty");
          setMicMessage(t("settingsGeneralExtra.mic.noneFound"));
          return;
        }

        const activeLabel = selectedMic
          ? getMicrophoneLabel(selectedMic, uniqueMics.indexOf(selectedMic))
          : t("settings.mic.systemDefault");
        setMicStatus("ready");
        setMicMessage(t("settingsGeneralExtra.mic.inUse", { label: activeLabel }));
      } catch (err) {
        void logError(
          "SETTINGS",
          `IconMicrophone enumeration error: ${err instanceof Error ? err.message : String(err)}`,
        );
        setMicStatus("empty");
        setMicMessage(t("settingsGeneralExtra.mic.enumFailed"));
      }
    };

    fetchMics();

    navigator.mediaDevices?.addEventListener?.("devicechange", fetchMics);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", fetchMics);
    };
  }, [settings?.micId]);

  const update = async (
    patch: AppSettingsPatch,
    options: UpdateOptions = {},
  ): Promise<AppSettings | null> => {
    if (!settingsRef.current) return null;
    const s = mergeAppSettingsPatch(settingsRef.current, patch);
    settingsRef.current = s;
    setSettings(s);
    const patchKeys = Object.keys(patch);
    const toastId = options.toastId ?? `settings-${patchKeys[0] ?? "saved"}`;
    const scaleRequestId =
      patch.widgetScale === undefined ? null : ++widgetScaleSaveRequestRef.current;
    if (scaleRequestId !== null) {
      void logInfo(
        "WIDGET_SCALE",
        `requestId=${scaleRequestId} stage=queued scale=${normalizeWidgetScale(patch.widgetScale)}`,
      );
    }
    try {
      await saveSettings(patch);
    } catch (error) {
      void logError(
        "SETTINGS",
        `Failed to save settings (${patchKeys.join(", ")}): ${errorMessage(error)}`,
      );
      toastError(t("toast.settings.saveFailed"), errorMessage(error), { id: toastId });
      // The optimistic state above may not match the store: re-read it so the
      // next interaction starts from what actually persisted.
      const latestRequestId = widgetScaleSaveRequestRef.current;
      const fresh = await getSettings({ reload: true }).catch(() => null);
      if (fresh && (patch.widgetScale === undefined || latestRequestId === scaleRequestId)) {
        settingsRef.current = fresh;
        setSettings(fresh);
      }
      return null;
    }
    if (scaleRequestId !== null) {
      void logInfo(
        "WIDGET_SCALE",
        `requestId=${scaleRequestId} stage=saved scale=${normalizeWidgetScale(patch.widgetScale)}`,
      );
    }
    emit(SETTINGS_UPDATED_EVENT).catch((e) => {
      void logError(
        "SETTINGS",
        `Failed to emit settings update event: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
    const successKey =
      options.success === undefined ? settingsToastForPatch(patch) : options.success;
    if (successKey) {
      toastSuccess(t(successKey), undefined, { id: toastId });
    }
    return s;
  };

  const handleHotkeySettingsChange = (latestSettings: AppSettings): void => {
    const previous = settingsRef.current;
    settingsRef.current = latestSettings;
    setSettings(latestSettings);
    if (!previous) return;
    if (
      previous.hotkey !== latestSettings.hotkey ||
      previous.cleanupRecordingHotkey !== latestSettings.cleanupRecordingHotkey ||
      previous.cleanupToggleHotkey !== latestSettings.cleanupToggleHotkey
    ) {
      toastSuccess(t("toast.settings.hotkey"), undefined, { id: "settings-hotkey" });
    }
  };

  const contactSupport = async (): Promise<void> => {
    const subject = encodeURIComponent(t("settingsGeneralExtra.support.mailSubject"));
    const body = encodeURIComponent(t("settingsGeneralExtra.support.mailBody"));
    const mailto = `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`;

    try {
      await openUrl(mailto);
      toastSuccess(t("toast.settings.supportOpened"), SUPPORT_EMAIL, { id: "settings-support" });
    } catch (error) {
      void logError("SETTINGS", `Failed to open support mail: ${errorMessage(error)}`);
      // Fallback: put the address on the clipboard so support is still reachable.
      try {
        await navigator.clipboard.writeText(SUPPORT_EMAIL);
        toastInfo(t("toast.settings.supportCopied"), SUPPORT_EMAIL, { id: "settings-support" });
      } catch {
        toastError(t("toast.settings.supportFailed"), SUPPORT_EMAIL, { id: "settings-support" });
      }
    }
  };

  const toggleAutostart = async (): Promise<void> => {
    if (autostartPending) {
      return;
    }

    const nextEnabled = !autostartEnabled;
    setAutostartPending(true);

    try {
      if (nextEnabled) {
        await enableAutostart();
      } else {
        await disableAutostart();
      }

      const confirmedEnabled = await isAutostartEnabled();
      setAutostartEnabled(confirmedEnabled);
      setAutostartLoaded(true);
      void logInfo("SETTINGS", `Autostart ${confirmedEnabled ? "enabled" : "disabled"}`);
      toastSuccess(
        t(confirmedEnabled ? "toast.settings.autostartOn" : "toast.settings.autostartOff"),
        undefined,
        { id: "settings-autostart" },
      );
    } catch (error) {
      void logError("SETTINGS", `Failed to update autostart: ${errorMessage(error)}`);
      toastError(t("toast.settings.autostartFailed"), errorMessage(error), {
        id: "settings-autostart",
      });
    } finally {
      setAutostartPending(false);
    }
  };

  const openAppDataDir = async (): Promise<void> => {
    try {
      const dir = appDataDir || (await invoke<string>("get_default_transcription_storage_dir"));
      setAppDataDir(dir);
      await openPath(dir);
      void logInfo("SETTINGS", `Opened app data directory: ${dir}`);
      toastSuccess(t("toast.settings.openAppData"), dir, { id: "settings-appDataDir" });
    } catch (error) {
      void logError("SETTINGS", `Failed to open app data directory: ${errorMessage(error)}`);
      toastError(t("toast.settings.openAppDataFailed"), errorMessage(error), {
        id: "settings-appDataDir",
      });
    }
  };

  const getMicrophoneLabel = (mic: MediaDeviceInfo, index: number): string => {
    const label = mic.label?.trim();
    return label ? label : t("settingsGeneralExtra.mic.fallbackName", { index: index + 1 });
  };

  if (!settings) return null;

  const selectedMicrophone = microphones.find((m) => m.deviceId === settings.micId) || null;
  const visibleMicrophoneLabel = selectedMicrophone
    ? getMicrophoneLabel(selectedMicrophone, microphones.indexOf(selectedMicrophone))
    : t("settings.mic.systemDefault");
  const autostartDisabled = !autostartLoaded || autostartPending;
  const widgetScale = normalizeWidgetScale(settings.widgetScale);
  const realtimeTranscriptionActive = settings.realtimeTranscriptionEnabled;
  const micSelectDisabled = microphones.length === 0 || micStatus === "permission-needed";

  // Radix owns focus, type-ahead and Escape for these lists; the visible value
  // keeps the native name plus the display name, as before.
  const languageOptions = LANGUAGES.map((language) => ({
    value: language.code,
    label: `${language.native} (${language.name})`,
  }));
  const microphoneOptions = [
    { value: "", label: t("settings.mic.systemDefault") },
    ...microphones.map((mic, index) => ({
      value: mic.deviceId,
      label: getMicrophoneLabel(mic, index),
    })),
  ];

  return (
    <div className="ui-tab">
      <div className="ui-page-header">
        <div className="ui-page-header__title">{t("settingsGeneralExtra.page.title")}</div>
        <div className="ui-page-header__desc">{t("settingsGeneralExtra.page.desc")}</div>
      </div>

      <FormSection title={t("settings.uiLanguage.title")}>
        <FormRow
          label={t("settings.uiLanguage.title")}
          description={t("settings.uiLanguage.desc")}
          control={
            <SegmentedControl
              value={lang}
              onChange={(value) => {
                void update({ uiLanguage: value as "ru" | "en" });
              }}
              options={[
                { value: "ru", label: t("settings.uiLanguage.ru") },
                { value: "en", label: t("settings.uiLanguage.en") },
              ]}
              ariaLabel={t("settings.uiLanguage.title")}
            />
          }
        />
        <FormRow
          label={t("settings.theme.title")}
          description={t("settings.theme.desc")}
          control={
            <SegmentedControl
              value={settings.theme}
              onChange={(value) => {
                const theme = value as AppSettings["theme"];
                applyThemePreference(theme);
                void update({ theme });
              }}
              options={THEME_OPTIONS.map(({ value, labelKey }) => ({
                value,
                label: t(labelKey),
              }))}
              ariaLabel={t("settings.theme.title")}
            />
          }
        />
      </FormSection>

      <FormSection title={t("settings.recognitionLang.title")}>
        <FormRow
          label={t("settings.recognitionLang.title")}
          description={t("settings.recognitionLang.desc")}
          control={
            <SelectMenu
              className="ui-select-field"
              value={settings.language}
              ariaLabel={t("settings.recognitionLang.title")}
              placeholder={t("settings.recognitionLang.searchPlaceholder")}
              options={languageOptions}
              onChange={(code) => {
                void update({ language: code });
              }}
            />
          }
        />
        <FormRow
          label={t("settings.mic.title")}
          description={t("settings.mic.desc")}
          control={
            <SelectMenu
              className="ui-select-field"
              value={settings.micId}
              disabled={micSelectDisabled}
              ariaLabel={t("settings.mic.title")}
              placeholder={visibleMicrophoneLabel}
              options={microphoneOptions}
              onChange={(micId) => {
                void update({ micId });
              }}
            />
          }
        />
        <FormRow
          label={t("settings.callDiarization.title")}
          description={t("settings.callDiarization.desc")}
          control={
            <Toggle
              checked={settings.callSpeakerDiarization}
              ariaLabel={t("settings.callDiarization.title")}
              onChange={(callSpeakerDiarization) => {
                void update({ callSpeakerDiarization });
              }}
            />
          }
        />
      </FormSection>

      <CallQualitySettings settings={settings} update={update} />

      <FormSection title={t("settings.hotkey.title")}>
        <FormRow
          label={t("settings.hotkey.plain")}
          description={t("settings.hotkey.plainDesc")}
          control={
            <DictationHotkeyControl
              settings={settings}
              onSettingsChange={handleHotkeySettingsChange}
            />
          }
        />
        <FormRow
          label={t("settings.hotkey.cleanup")}
          description={t("settings.hotkey.cleanupDesc")}
          control={
            <DictationHotkeyControl
              target="dictationCleanup"
              settings={settings}
              onSettingsChange={handleHotkeySettingsChange}
            />
          }
        />
        <FormRow
          label={t("settings.hotkey.mode")}
          description={t("settings.hotkey.modeDesc")}
          control={
            <SegmentedControl
              ariaLabel={t("settings.hotkey.mode")}
              value={settings.recordingHotkeyMode}
              onChange={(recordingHotkeyMode) => {
                void update({ recordingHotkeyMode });
              }}
              options={[
                { value: "hold", label: t("settings.hotkey.modeHold") },
                { value: "toggle", label: t("settings.hotkey.modeToggle") },
              ]}
            />
          }
        />
      </FormSection>

      <RecordingIndicatorSection
        presentation={settings.widgetPresentation}
        fallback={settings.islandFallback}
        textDisplay={settings.textDisplay}
        onPresentationChange={(widgetPresentation) => {
          void update({ widgetPresentation });
        }}
        onFallbackChange={(islandFallback) => {
          void update({ islandFallback });
        }}
        onTextDisplayChange={(textDisplay) => {
          void update({ textDisplay });
        }}
      />

      {settings.widgetPresentation === "pill" && (
        <FormSection title={t("settings.widgetSize.title")}>
          <FormRow
            label={t("settings.widgetSize.title")}
            control={
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr) 48px",
                  alignItems: "center",
                  gap: 10,
                  // The row's control cell is shrink-to-fit, so a percentage
                  // width collapses the track to nothing. A fixed basis keeps
                  // the slider usable at the default window and still shrinks
                  // inside narrow windows through max-width.
                  width: 320,
                  maxWidth: "100%",
                  minWidth: 0,
                }}
              >
                <Slider
                  min={WIDGET_SCALE_MIN}
                  max={WIDGET_SCALE_MAX}
                  step={WIDGET_SCALE_STEP}
                  value={widgetScale}
                  onChange={(value) => {
                    void update({ widgetScale: normalizeWidgetScale(value) }, { success: null });
                  }}
                  onCommit={() => {
                    toastSuccess(t("toast.settings.widgetScale"), undefined, {
                      id: "settings-widgetScale",
                    });
                  }}
                  ariaLabel={t("settings.widgetSize.aria")}
                />
                <div
                  style={{
                    height: 36,
                    borderRadius: "var(--radius-control)",
                    background: "var(--control-track)",
                    color: "var(--label)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 13,
                    fontWeight: 600,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {formatWidgetScalePercent(widgetScale)}
                </div>
              </div>
            }
          />
        </FormSection>
      )}

      <FormSection title={t("settings.autostart.title")}>
        <FormRow
          label={t("settings.autostart.title")}
          description={t("settings.autostart.desc")}
          control={
            <Toggle
              checked={autostartEnabled}
              disabled={autostartDisabled}
              onChange={() => {
                void toggleAutostart();
              }}
              ariaLabel={t("settings.autostart.title")}
            />
          }
        />
        {/* The Dock toggle maps to the macOS activation policy; Windows has
            no equivalent, so the row is hidden there. */}
        {!isWindows() && (
          <FormRow
            label={t("settings.dock.title")}
            description={t("settings.dock.desc")}
            control={
              <Toggle
                checked={settings.showInDock}
                onChange={(checked) => {
                  void updateShowInDock(checked);
                }}
                ariaLabel={t("settings.dock.title")}
              />
            }
          />
        )}
        <FormRow
          label={t("settings.realtimeTranscription.title")}
          description={t("settings.realtimeTranscription.desc")}
          control={
            <Toggle
              checked={realtimeTranscriptionActive}
              onChange={() => {
                void update({
                  realtimeTranscriptionEnabled: !settings.realtimeTranscriptionEnabled,
                });
              }}
              ariaLabel={t("settings.realtimeTranscription.title")}
            />
          }
        />
        <FormRow
          label={t("settings.recordingAudio.title")}
          control={
            <Toggle
              checked={settings.saveRecordingAudio}
              onChange={() => {
                void update({
                  saveRecordingAudio: !settings.saveRecordingAudio,
                });
              }}
              ariaLabel={t("settings.recordingAudio.title")}
            />
          }
        />
      </FormSection>

      <FormSection title={t("settings.appDataDir.title")}>
        <FormRow
          label={t("settings.appDataDir.title")}
          control={
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                width: "100%",
              }}
            >
              <Button
                onClick={() => {
                  void openAppDataDir();
                }}
                style={{ width: "100%", justifyContent: "center" }}
              >
                {t("common.open")}
              </Button>
              <TextField
                value={appDataDir}
                readOnly
                placeholder={t("settings.modelsDir.placeholder")}
                style={{
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                  fontSize: "var(--fs-subhead)",
                }}
              />
            </div>
          }
        />
      </FormSection>

      <FormSection title={t("settings.support.title")}>
        <FormRow
          label={t("settings.support.title")}
          description={SUPPORT_EMAIL}
          control={
            <Button
              onClick={() => {
                void contactSupport();
              }}
              style={{ gap: 6 }}
            >
              <IconMail size={12} stroke={2} />
              {t("settings.support.button")}
            </Button>
          }
        />
      </FormSection>

      <FormSection title={t("settings.about.title")}>
        <FormRow
          label={t("settings.about.version")}
          description={appVersion ? t("settings.about.desc", { version: appVersion }) : undefined}
          control={<span className="ui-code-inline">{appVersion ? `v${appVersion}` : "—"}</span>}
        />
      </FormSection>
    </div>
  );
}
