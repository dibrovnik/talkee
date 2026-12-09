import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import {
  type CallVoiceProfileStatus,
  deleteCallVoiceProfile,
  enrollCallVoiceProfile,
  getCallVoiceProfile,
  VOICE_PROFILE_MIN_MS,
  VoiceProfileRecorder,
} from "../lib/callVoiceProfile";
import { type MsgKey, useI18n } from "../lib/i18n";
import type { AppSettings, AppSettingsPatch } from "../lib/store";
import { getSettings } from "../lib/store";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { FormRow } from "../ui/FormRow";
import { FormSection } from "../ui/FormSection";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Toggle } from "../ui/Toggle";
import { toastError, toastSuccess } from "../ui/toast";

const GIGAAM_MODEL_ID = "gigaam-v3-e2e-rnnt";
const PARAKEET_MODEL_ID = "parakeet-tdt-06b-v3";
const DIARIZATION_MODEL_ID = "sherpa-diarization-pyannote-titanet-int8";
const LOCAL_STT_ENDPOINT = "http://127.0.0.1:8000";
const LOCAL_DIARIZATION_ENDPOINT = "http://127.0.0.1:8003";
const MODEL_DOWNLOAD_PROGRESS_EVENT = "local-stt-model-download-progress";

interface QualityModel {
  catalogId: string;
  runtimeModel: string;
  endpoint: string;
  labelKey: MsgKey;
}

const QUALITY_MODELS: QualityModel[] = [
  {
    catalogId: GIGAAM_MODEL_ID,
    runtimeModel: "ai-sage/GigaAM-v3",
    endpoint: LOCAL_STT_ENDPOINT,
    labelKey: "settings.callQuality.models.gigaam",
  },
  {
    catalogId: PARAKEET_MODEL_ID,
    runtimeModel: "nvidia/parakeet-tdt-0.6b-v3",
    endpoint: LOCAL_STT_ENDPOINT,
    labelKey: "settings.callQuality.models.parakeet",
  },
  {
    catalogId: DIARIZATION_MODEL_ID,
    runtimeModel: DIARIZATION_MODEL_ID,
    endpoint: LOCAL_DIARIZATION_ENDPOINT,
    labelKey: "settings.callQuality.models.diarization",
  },
];

interface ModelDownloadProgressEvent {
  model: string;
  status: "starting" | "preparing" | "downloading" | "downloaded";
  downloaded_bytes: number;
  total_bytes?: number | null;
  percent?: number | null;
  message?: string | null;
}

interface InstallState {
  status: "installing" | "error";
  percent?: number;
  message?: string;
}

interface CallQualitySettingsProps {
  settings: AppSettings;
  update: (patch: AppSettingsPatch) => Promise<AppSettings | null>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function CallQualitySettings({ settings, update }: CallQualitySettingsProps): ReactElement {
  const { t } = useI18n();
  const [profile, setProfile] = useState<CallVoiceProfileStatus | null>(null);
  const [recorder, setRecorder] = useState<VoiceProfileRecorder | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [installStates, setInstallStates] = useState<Record<string, InstallState>>({});
  const recorderRef = useRef<VoiceProfileRecorder | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<ModelDownloadProgressEvent>(MODEL_DOWNLOAD_PROGRESS_EVENT, ({ payload }) => {
      const model = QUALITY_MODELS.find((candidate) => candidate.runtimeModel === payload.model);
      if (!model) return;
      setInstallStates((current) => ({
        ...current,
        [model.catalogId]: {
          status: "installing",
          percent: payload.percent ?? current[model.catalogId]?.percent ?? 0,
          message: payload.message || undefined,
        },
      }));
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const installModel = async (model: QualityModel): Promise<void> => {
    setInstallStates((current) => ({
      ...current,
      [model.catalogId]: { status: "installing", percent: 0 },
    }));
    try {
      const result = await invoke<{ success: boolean; message: string }>("install_stt_model", {
        req: {
          api_key: "",
          whisper_api_key: null,
          whisper_endpoint: model.endpoint,
          local_models_dir: settings.localModelsDir || null,
          whisper_model: model.runtimeModel,
        },
      });
      if (!result.success) {
        throw new Error(result.message || t("settings.callQuality.models.missing"));
      }
      const latest = await getSettings({ reload: true });
      const nextLocalModels = {
        ...(latest.localModels || {}),
        [model.catalogId]: {
          status: "downloaded" as const,
          downloadedAt: new Date().toISOString(),
        },
      };
      await update({ localModels: nextLocalModels });
      setInstallStates((current) => {
        const next = { ...current };
        delete next[model.catalogId];
        return next;
      });
      toastSuccess(t("settings.callQuality.models.installed"));
    } catch (installError) {
      const message = errorMessage(installError);
      setInstallStates((current) => ({
        ...current,
        [model.catalogId]: { status: "error", message },
      }));
      toastError(t("settings.callQuality.models.missing"), message, {
        id: `call-quality-model-${model.catalogId}`,
      });
    }
  };

  const modelReady = (id: string): boolean => settings.localModels?.[id]?.status === "downloaded";
  const allModelsReady =
    modelReady(GIGAAM_MODEL_ID) &&
    modelReady(PARAKEET_MODEL_ID) &&
    modelReady(DIARIZATION_MODEL_ID);

  const refreshProfile = useCallback(async (): Promise<void> => {
    try {
      setProfile(await getCallVoiceProfile());
    } catch (profileError) {
      setProfile({
        enrolled: false,
        available: false,
        sampleCount: 0,
        message: errorMessage(profileError),
      });
    }
  }, []);

  useEffect(() => {
    void refreshProfile();
  }, [refreshProfile]);

  useEffect(() => {
    if (!recorder) return;
    const timer = window.setInterval(() => setElapsedMs(recorder.elapsedMs), 250);
    return () => window.clearInterval(timer);
  }, [recorder]);

  useEffect(() => {
    return () => {
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, []);

  const finishRecording = useCallback(async (): Promise<void> => {
    const active = recorderRef.current;
    if (!active) return;
    recorderRef.current = null;
    setRecorder(null);
    setError(null);
    try {
      const recording = await active.stop();
      if (recording.durationMs < VOICE_PROFILE_MIN_MS) {
        setError(t("settings.callQuality.voice.tooShort"));
        return;
      }
      setBusy(true);
      const status = await enrollCallVoiceProfile({
        blob: recording.blob,
        localModelsDir: settings.localModelsDir,
      });
      setProfile(status);
      toastSuccess(t("settings.callQuality.voice.saved"));
    } catch (recordingError) {
      setError(errorMessage(recordingError));
      toastError(t("settings.callQuality.voice.error"), errorMessage(recordingError), {
        id: "call-quality-voice",
      });
    } finally {
      setBusy(false);
    }
  }, [settings.localModelsDir, t]);

  const startRecording = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const next = await VoiceProfileRecorder.create(settings.micId);
      recorderRef.current = next;
      setRecorder(next);
      setElapsedMs(0);
      window.setTimeout(() => {
        if (recorderRef.current === next) {
          void finishRecording();
        }
      }, 30_000);
    } catch (recordingError) {
      const message = errorMessage(recordingError);
      setError(message);
      toastError(t("settings.callQuality.voice.error"), message, {
        id: "call-quality-voice",
      });
    } finally {
      setBusy(false);
    }
  };

  const deleteProfile = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setProfile(await deleteCallVoiceProfile());
      setDeleteOpen(false);
      toastSuccess(t("settings.callQuality.voice.deleted"));
    } catch (deleteError) {
      const message = errorMessage(deleteError);
      setError(message);
      toastError(t("settings.callQuality.voice.error"), message, {
        id: "call-quality-voice",
      });
    } finally {
      setBusy(false);
    }
  };

  const recordingSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const recorded = profile?.enrolled === true;
  const localEndpoint = /127\.0\.0\.1|localhost/i.test(settings.whisperEndpoint || "");
  const russianLike = ["ru", "auto", ""].includes(settings.language.trim().toLowerCase());

  return (
    <FormSection title={t("settings.callQuality.title")}>
      <FormRow
        label={t("settings.callQuality.toggle.title")}
        description={t("settings.callQuality.toggle.desc")}
        control={
          <Toggle
            checked={settings.callQualityMode}
            ariaLabel={t("settings.callQuality.toggle.title")}
            onChange={(callQualityMode) => {
              void update({
                callQualityMode,
                ...(callQualityMode ? { callSpeakerDiarization: true } : {}),
              });
            }}
          />
        }
      />

      {settings.callQualityMode && !localEndpoint ? (
        <div role="alert" className="ui-call-voice-profile__error" style={{ padding: "8px 12px" }}>
          {t("callQuality.error.localOnly")}
        </div>
      ) : null}
      {settings.callQualityMode && !russianLike ? (
        <div role="alert" className="ui-call-voice-profile__error" style={{ padding: "8px 12px" }}>
          {t("callQuality.error.russianOnly")}
        </div>
      ) : null}

      {settings.callQualityMode ? (
        <>
          <FormRow
            label={t("settings.callQuality.micMode.title")}
            description={t("settings.callQuality.micMode.desc")}
            control={
              <SegmentedControl
                value={settings.callMicSpeakerMode}
                ariaLabel={t("settings.callQuality.micMode.title")}
                disabled={busy || Boolean(recorder)}
                onChange={(callMicSpeakerMode) => {
                  void update({
                    callMicSpeakerMode: callMicSpeakerMode as AppSettings["callMicSpeakerMode"],
                  });
                }}
                options={[
                  { value: "auto", label: t("settings.callQuality.micMode.auto") },
                  { value: "onlyMe", label: t("settings.callQuality.micMode.onlyMe") },
                  { value: "several", label: t("settings.callQuality.micMode.several") },
                ]}
              />
            }
          />

          <FormRow
            label={t("settings.callQuality.models.title")}
            description={t("settings.callQuality.models.hint")}
            control={
              <div className="ui-call-quality-models">
                {QUALITY_MODELS.map((model) => {
                  const ready = modelReady(model.catalogId);
                  const install = installStates[model.catalogId];
                  return (
                    <div key={model.catalogId} className="ui-call-quality-model">
                      <span>{t(model.labelKey)}</span>
                      <Badge variant={ready ? "success" : "neutral"}>
                        {ready
                          ? t("settings.callQuality.models.installed")
                          : install?.status === "installing"
                            ? install.percent
                              ? `${t("settings.callQuality.models.installing")} ${install.percent}%`
                              : t("settings.callQuality.models.installing")
                            : t("settings.callQuality.models.missing")}
                      </Badge>
                      {!ready && install?.status !== "installing" ? (
                        <Button
                          disabled={busy || Boolean(recorder)}
                          onClick={() => void installModel(model)}
                        >
                          {t("settings.callQuality.models.install")}
                        </Button>
                      ) : null}
                      {install?.status === "error" && install.message ? (
                        <span className="ui-call-quality-model__error">{install.message}</span>
                      ) : null}
                    </div>
                  );
                })}
                {!allModelsReady ? (
                  <Button
                    onClick={() => {
                      void invoke("open_settings_tab", { tab: "model", resultId: null });
                    }}
                  >
                    {t("settings.callQuality.models.open")}
                  </Button>
                ) : null}
              </div>
            }
          />

          <FormRow
            label={t("settings.callQuality.voice.title")}
            description={t("settings.callQuality.voice.desc")}
            control={
              <div className="ui-call-voice-profile">
                <div className="ui-call-voice-profile__status">
                  <Badge variant={recorded ? "success" : "neutral"}>
                    {recorded
                      ? t("settings.callQuality.voice.recorded")
                      : t("settings.callQuality.voice.notRecorded")}
                  </Badge>
                  {recorded ? (
                    <span>
                      {t("settings.callQuality.voice.sampleCount", {
                        count: profile?.sampleCount ?? 0,
                      })}
                    </span>
                  ) : null}
                </div>

                {recorder ? (
                  <div className="ui-call-voice-profile__recording">
                    <span>
                      {t("settings.callQuality.voice.recording", {
                        seconds: 30 - Math.min(30, recordingSeconds),
                      })}
                    </span>
                    <Button variant="primary" onClick={() => void finishRecording()}>
                      {t("settings.callQuality.voice.stop")}
                    </Button>
                  </div>
                ) : (
                  <div className="ui-call-voice-profile__actions">
                    <Button variant="primary" disabled={busy} onClick={() => void startRecording()}>
                      {recorded
                        ? t("settings.callQuality.voice.addSample")
                        : t("settings.callQuality.voice.record")}
                    </Button>
                    {busy ? <span>{t("settings.callQuality.voice.processing")}</span> : null}
                    {recorded || profile?.canDelete ? (
                      <Dialog
                        trigger={
                          <Button disabled={busy}>{t("settings.callQuality.voice.delete")}</Button>
                        }
                        title={t("settings.callQuality.voice.deleteTitle")}
                        description={t("settings.callQuality.voice.deleteDesc")}
                        open={deleteOpen}
                        onOpenChange={setDeleteOpen}
                        actions={
                          <Button
                            variant="destructive"
                            disabled={busy}
                            onClick={() => void deleteProfile()}
                          >
                            {t("settings.callQuality.voice.delete")}
                          </Button>
                        }
                      />
                    ) : null}
                  </div>
                )}

                {error ? (
                  <div role="alert" className="ui-call-voice-profile__error">
                    {error}
                  </div>
                ) : null}
                {profile?.available === false ? (
                  <div className="ui-call-voice-profile__error">
                    {profile.message || t("settings.callQuality.voice.unavailable")}
                  </div>
                ) : null}
              </div>
            }
          />
        </>
      ) : null}
    </FormSection>
  );
}
