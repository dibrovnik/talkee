import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type ReactElement, useEffect, useState } from "react";

import { ModelRow } from "../components/LocalSttModelCard";
import { formatFileSize } from "../lib/fileTranscription";
import { useI18n } from "../lib/i18n";
import {
  type Icon,
  IconAlertCircle,
  IconCheck,
  IconDownload,
  IconGauge,
  IconGlobe,
  IconTargetArrow,
  IconTrash,
  IconX,
} from "../lib/icons";
import {
  isLocalLlmEndpoint,
  localLlmDeleteSettingsPatch,
  localLlmDeselectionSettingsPatch,
  selectedLocalLlmModelId,
} from "../lib/localLlmSelection";
import type { AppSettings } from "../lib/store";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { toast } from "../ui/toast";

interface LocalLlmModel {
  id: string;
  label: string;
  description: string;
  file_name: string;
  size_label: string;
  installed_bytes?: number | null;
  min_ram_gb: number;
  profile_label: string;
  languages_label: string;
  speed: string;
  accuracy: string;
  language_label: string;
  avatar_family: string;
  recommended: boolean;
  downloaded: boolean;
}

interface DownloadProgress {
  model_id: string;
  status: string;
  percent: number | null;
}

function initialsFor(label: string): string {
  return label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() || "")
    .join("");
}

/**
 * Local text (LLM) rows for "Обработка текста → Локально". Same surface and row
 * rules as the recognition list: download the bundled GGUF, start the managed
 * runtime, and point summaries at it.
 */
export function LocalLlmModels({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
}): ReactElement {
  const { t } = useI18n();
  const [models, setModels] = useState<LocalLlmModel[]>([]);
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    try {
      const list = await invoke<LocalLlmModel[]>("list_local_llm_models", {
        selectedModelId: selectedLocalLlmModelId(settings) || null,
      });
      setModels(list);
    } catch {
      /* keep last known state */
    }
  };

  useEffect(() => {
    void refresh();
    // Restore any in-flight download started before this view was mounted, so the
    // progress survives switching tabs / minimizing the app.
    invoke<DownloadProgress[]>("get_llm_download_progress")
      .then((items) => {
        setProgress((prev) => {
          const next = { ...prev };
          for (const item of items) {
            next[item.model_id] = item;
          }
          return next;
        });
      })
      .catch(() => {});

    const unlisten = listen<DownloadProgress>("local-llm-model-download-progress", (event) => {
      const payload = event.payload;
      setProgress((prev) => {
        const next = { ...prev };
        if (
          payload.status === "downloaded" ||
          payload.status === "cancelled" ||
          payload.status === "error"
        ) {
          delete next[payload.model_id];
        } else {
          next[payload.model_id] = payload;
        }
        return next;
      });
      if (payload.status === "downloaded" || payload.status === "cancelled") {
        void refresh();
      }
    });
    return () => {
      void unlisten.then((dispose) => dispose());
    };
  }, []);

  const download = async (model: LocalLlmModel): Promise<void> => {
    setError(null);
    // Optimistic start; the backend registry + events drive the bar from here,
    // so it survives this component unmounting (tab switch / minimize).
    setProgress((prev) => ({
      ...prev,
      [model.id]: { model_id: model.id, status: "starting", percent: null },
    }));
    try {
      await invoke("download_local_llm_model", { modelId: model.id });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!message.includes("отменена")) {
        setError(message);
        toast.error(t("modelsExtra.local.downloadFailed"), { description: message });
      }
    }
    await refresh();
  };

  const cancelDownload = async (model: LocalLlmModel): Promise<void> => {
    try {
      await invoke("cancel_local_model_download", { modelId: model.id });
    } catch {
      /* best-effort */
    }
  };

  const remove = async (model: LocalLlmModel): Promise<void> => {
    setBusy(model.id);
    setDeleting(model.id);
    setError(null);
    try {
      await invoke("delete_local_llm_model", { modelId: model.id });
      const cleanupPatch = localLlmDeleteSettingsPatch(settings, model.id);
      if (cleanupPatch) {
        update(cleanupPatch);
      }
      setProgress((prev) => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
      await refresh();
      toast.success(t("modelsExtra.local.deletedToast", { name: model.label }));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(t("models.common.delete"), { description: message });
    } finally {
      setBusy(null);
      setDeleting(null);
    }
  };

  const selectForSummary = async (model: LocalLlmModel): Promise<void> => {
    setBusy(model.id);
    setError(null);
    try {
      const baseUrl = await invoke<string>("start_local_llm", {
        modelId: model.id,
      });
      // Mark this as the BUNDLED runtime so summary can auto-(re)start the sidecar
      // after an app restart (the process dies but the endpoint stays persisted).
      update({
        llmEndpoint: baseUrl,
        llmModel: model.id,
        llmLocalModelId: model.id,
      });
      await refresh();
      toast.success(t("modelsExtra.api.selectToast", { name: model.label }));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(t("modelsExtra.local.selectFailed"), { description: message });
    } finally {
      setBusy(null);
    }
  };

  const deselect = async (model: LocalLlmModel): Promise<void> => {
    setBusy(model.id);
    setError(null);
    try {
      await invoke<void>("stop_local_llm");
    } catch {
      // The persisted selection must still be cleared if the runtime has
      // already stopped or is temporarily unavailable.
    } finally {
      update(localLlmDeselectionSettingsPatch());
      setBusy(null);
    }
  };

  const usingLocalEndpoint = isLocalLlmEndpoint(settings.llmEndpoint);
  const selectedModelId = selectedLocalLlmModelId(settings);

  const translateSpeedValue = (value: string): string => {
    switch (value) {
      case "очень быстро":
        return t("models.speedValue.veryFast");
      case "быстро":
        return t("models.speedValue.fast");
      case "средне":
        return t("models.speedValue.medium");
      default:
        return value;
    }
  };

  const translateAccuracyValue = (value: string): string => {
    switch (value) {
      case "максимальная":
        return t("models.accuracyValue.maximum");
      case "высокая":
        return t("models.accuracyValue.high");
      case "средняя":
        return t("models.accuracyValue.medium");
      case "средняя+":
        return t("models.accuracyValue.mediumPlus");
      case "базовая":
        return t("models.accuracyValue.basic");
      case "низкая+":
        return t("models.accuracyValue.lowPlus");
      case "служебная":
        return t("models.accuracyValue.utility");
      default:
        return value;
    }
  };

  const translateLanguageValue = (value: string): string => {
    if (value === "English") return t("models.languageValue.english");
    if (value === "1") return t("modelsExtra.language.one");
    if (/^\d+\+?$/.test(value)) return t("models.languageValue.count", { value });
    return value;
  };

  const statsFor = (model: LocalLlmModel): { label: string; title: string; Icon: Icon }[] => [
    {
      label: translateSpeedValue(model.speed),
      title: t("models.stat.speedTitle", { value: translateSpeedValue(model.speed) }),
      Icon: IconGauge,
    },
    {
      label: translateAccuracyValue(model.accuracy),
      title: t("models.stat.accuracyTitle", {
        value: translateAccuracyValue(model.accuracy),
      }),
      Icon: IconTargetArrow,
    },
    {
      label: translateLanguageValue(model.language_label),
      title: t("models.stat.languagesTitle", {
        value: translateLanguageValue(model.language_label),
      }),
      Icon: IconGlobe,
    },
  ];

  return (
    <div className="models-subsection">
      <div className="models-subsection__head">
        <div className="models-subsection__title-block">
          <div className="models-subsection__title">{t("modelsExtra.text.localTitle")}</div>
          <div className="models-subsection__desc">{t("modelsExtra.text.localDesc")}</div>
        </div>
      </div>

      {error ? (
        <div role="alert" className="models-note models-note--error models-subsection__note">
          {error}
        </div>
      ) : null}

      {!usingLocalEndpoint ? (
        <div className="models-note models-subsection__note">
          <IconAlertCircle size={14} stroke={2} aria-hidden="true" /> {t("localLlm.required")}
        </div>
      ) : null}

      <div className="models-rows">
        {models.map((model, index) => {
          const prog = progress[model.id];
          const isDownloading = prog?.status === "downloading" || prog?.status === "starting";
          const isBusy = busy === model.id;
          const isDeleting = deleting === model.id;
          const isSelected = selectedModelId === model.id && usingLocalEndpoint;
          // Collapsed by default like the recognition rows; force-open while a
          // download runs so its progress bar stays visible.
          const open = expandedId === model.id || isDownloading;

          const statusLabel = isDeleting
            ? t("models.local.deleting")
            : isDownloading
              ? t("models.local.downloading")
              : isSelected
                ? t("modelsExtra.local.active")
                : model.downloaded
                  ? t("modelsExtra.local.downloaded")
                  : t("models.local.notDownloaded");
          const statusColor = isSelected
            ? "var(--success)"
            : model.downloaded
              ? "var(--success)"
              : isDownloading || isDeleting
                ? "var(--label)"
                : "var(--label-3)";
          const storageLabel =
            model.downloaded && model.installed_bytes
              ? formatFileSize(model.installed_bytes)
              : model.size_label;
          const russian = /RU/i.test(model.languages_label);
          const badges = [
            ...(model.recommended
              ? [{ label: t("modelsExtra.local.recommended"), highlight: true }]
              : []),
            ...(russian ? [{ label: t("modelsExtra.local.ru"), muted: true }] : []),
          ];

          return (
            <ModelRow
              key={model.id}
              initials={initialsFor(model.label)}
              logoHints={[model.avatar_family, model.label, model.id]}
              name={model.label}
              description={model.description}
              badges={badges}
              meta={`${storageLabel} · ${translateLanguageValue(model.language_label)}`}
              statusLabel={statusLabel}
              statusColor={statusColor}
              expanded={open}
              onToggle={() => setExpandedId(expandedId === model.id ? null : model.id)}
              disclosureLabel={t(open ? "mainTab.collapse" : "mainTab.expand")}
              revealIndex={index}
              progress={
                isDownloading
                  ? {
                      message: t("localLlm.downloadingModel"),
                      percent: prog?.percent ?? undefined,
                      valueLabel:
                        prog?.percent != null ? `${prog.percent}%` : t("localLlm.preparing"),
                    }
                  : undefined
              }
              stats={statsFor(model)}
              sideActions={
                !model.downloaded ? (
                  isDownloading ? (
                    <Button
                      className="models-quick-icon"
                      aria-label={t("localLlm.cancel")}
                      title={t("localLlm.cancel")}
                      onClick={() => void cancelDownload(model)}
                    >
                      <IconX size={14} stroke={2.2} />
                    </Button>
                  ) : (
                    <Button
                      className="models-quick-icon"
                      aria-label={t("localLlm.download")}
                      title={t("localLlm.download")}
                      onClick={() => void download(model)}
                    >
                      <IconDownload size={14} stroke={2.2} />
                    </Button>
                  )
                ) : (
                  <>
                    {!isSelected ? (
                      <Button
                        className="models-quick-icon"
                        aria-label={t("localLlm.select")}
                        title={t("localLlm.select")}
                        disabled={isBusy}
                        onClick={() => void selectForSummary(model)}
                      >
                        {isBusy ? <Spinner size={14} /> : <IconCheck size={14} stroke={2.5} />}
                      </Button>
                    ) : null}
                    <Button
                      className="models-quick-icon"
                      aria-label={t("modelsExtra.local.delete")}
                      title={t("modelsExtra.local.delete")}
                      disabled={isBusy}
                      onClick={() => void remove(model)}
                    >
                      <IconTrash size={14} stroke={2.2} />
                    </Button>
                  </>
                )
              }
              actions={
                !model.downloaded ? (
                  isDownloading ? (
                    <Button onClick={() => void cancelDownload(model)}>
                      <IconX size={14} stroke={2.2} />
                      {t("localLlm.cancel")}
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={() => void download(model)}>
                      <IconDownload size={14} stroke={2.2} />
                      {t("localLlm.download")}
                    </Button>
                  )
                ) : (
                  <>
                    {isSelected ? (
                      <Button onClick={() => void deselect(model)} disabled={isBusy}>
                        <IconX size={14} stroke={2.2} />
                        {t("localLlm.deselect")}
                      </Button>
                    ) : (
                      <Button onClick={() => void selectForSummary(model)} disabled={isBusy}>
                        {isBusy ? <Spinner size={14} /> : <IconCheck size={14} stroke={2.5} />}
                        {t("localLlm.select")}
                      </Button>
                    )}
                    <Button
                      variant="destructive"
                      onClick={() => void remove(model)}
                      disabled={isBusy}
                    >
                      <IconTrash size={14} stroke={2.2} />
                      {t("modelsExtra.local.delete")}
                    </Button>
                  </>
                )
              }
            />
          );
        })}
        {models.length === 0 ? (
          <div className="models-empty">{t("models.download.loading")}</div>
        ) : null}
      </div>
    </div>
  );
}
