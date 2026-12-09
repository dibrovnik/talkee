import { invoke } from "@tauri-apps/api/core";
import { type ReactElement, useRef, useState } from "react";
import { ModelRow } from "../../../components/LocalSttModelCard";
import { useI18n } from "../../../lib/i18n";
import { IconBolt, IconCheck } from "../../../lib/icons";
import {
  hasVerifiedRealtimeCapability,
  REALTIME_TRANSLATION_ADAPTERS,
  type RealtimeTranslationAdapterId,
  realtimeConfigurationFingerprint,
} from "../../../lib/realtimeModels";
import type { ApiAdapterSettings, AppSettings } from "../../../lib/store";
import { Badge } from "../../../ui/Badge";
import { Button } from "../../../ui/Button";
import { SecureField } from "../../../ui/SecureField";
import { SelectMenu } from "../../../ui/SelectMenu";
import { Spinner } from "../../../ui/Spinner";
import { TextField } from "../../../ui/TextField";
import { toast } from "../../../ui/toast";

const CUSTOM_MODEL = "__custom_model__";
type TestStatus = "idle" | "testing" | "success" | "error";

/**
 * Realtime translation adapters as flat rows inside the translation surface.
 * The owning section provides the border; expansion uses the shared row.
 */
export function RealtimeTranslationModels({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
}): ReactElement {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<RealtimeTranslationAdapterId | null>(null);
  const [statuses, setStatuses] = useState<
    Partial<Record<RealtimeTranslationAdapterId, { status: TestStatus; message?: string }>>
  >({});
  const [dirtyAdapters, setDirtyAdapters] = useState<
    Partial<Record<RealtimeTranslationAdapterId, boolean>>
  >({});
  const editRevisionsRef = useRef<Partial<Record<RealtimeTranslationAdapterId, number>>>({});

  const patchAdapter = (
    id: RealtimeTranslationAdapterId,
    patch: Partial<ApiAdapterSettings>,
  ): void => {
    editRevisionsRef.current[id] = (editRevisionsRef.current[id] || 0) + 1;
    const catalogAdapter = REALTIME_TRANSLATION_ADAPTERS.find((adapter) => adapter.id === id);
    update({
      translationAdapters: {
        ...settings.translationAdapters,
        [id]: {
          ...(settings.translationAdapters[id] || {
            apiKey: "",
            model: catalogAdapter?.recommendedModel || "",
            endpoint: "",
          }),
          ...patch,
          connectionStatus: "saved",
          streamingCapability: undefined,
          streamingCapabilityFingerprint: undefined,
        },
      },
    });
    setDirtyAdapters((current) => ({ ...current, [id]: true }));
    setStatuses((current) => ({ ...current, [id]: { status: "idle" } }));
  };

  const test = async (id: RealtimeTranslationAdapterId): Promise<void> => {
    const adapter = REALTIME_TRANSLATION_ADAPTERS.find((item) => item.id === id);
    const values = settings.translationAdapters[id];
    if (!adapter || !values?.apiKey.trim() || !values.model.trim()) {
      const message = t("modelsExtra.translation.needConfig");
      setStatuses((current) => ({ ...current, [id]: { status: "error", message } }));
      toast.error(adapter?.name || t("modelsExtra.translation.testFailed"), {
        description: message,
      });
      return;
    }

    const testedRevision = editRevisionsRef.current[id] || 0;
    setStatuses((current) => ({ ...current, [id]: { status: "testing" } }));
    try {
      const result = await invoke<{ success: boolean; message: string }>(
        "test_realtime_connection",
        {
          req: {
            provider: id,
            apiKey: values.apiKey,
            model: values.model,
            endpoint: values.endpoint || adapter.defaultEndpoint,
            targetLanguage: settings.translation.liveTargetLanguage,
            purpose: "translation",
          },
        },
      );
      if (!result.success) throw new Error(result.message);
      if ((editRevisionsRef.current[id] || 0) !== testedRevision) {
        setStatuses((current) => ({ ...current, [id]: { status: "idle" } }));
        return;
      }

      const fingerprint = realtimeConfigurationFingerprint({
        provider: id,
        apiKey: values.apiKey,
        model: values.model,
        endpoint: values.endpoint,
        defaultEndpoint: adapter.defaultEndpoint,
      });
      update({
        translationAdapters: {
          ...settings.translationAdapters,
          [id]: {
            ...values,
            connectionStatus: "verified",
            lastConnectedAt: new Date().toISOString(),
            streamingCapability: "supported",
            streamingCapabilityFingerprint: fingerprint,
          },
        },
        selectedTranslationAdapter: id,
      });
      setDirtyAdapters((current) => ({ ...current, [id]: false }));
      setStatuses((current) => ({ ...current, [id]: { status: "success" } }));
      toast.success(t("modelsExtra.translation.test", { name: adapter.name }));
    } catch (error) {
      if ((editRevisionsRef.current[id] || 0) !== testedRevision) {
        setStatuses((current) => ({ ...current, [id]: { status: "idle" } }));
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setStatuses((current) => ({
        ...current,
        [id]: { status: "error", message },
      }));
      toast.error(t("modelsExtra.translation.testFailed", { name: adapter.name }), {
        description: message,
      });
    }
  };

  return (
    <div className="models-subsection">
      <div className="models-subsection__head">
        <div className="models-subsection__title-block">
          <div className="models-subsection__title">{t("modelsExtra.translation.models")}</div>
          <div className="models-subsection__desc">{t("modelsExtra.translation.modelsDesc")}</div>
        </div>
      </div>

      <div className="models-rows">
        {REALTIME_TRANSLATION_ADAPTERS.map((adapter, index) => {
          const id = adapter.id as RealtimeTranslationAdapterId;
          const values = settings.translationAdapters[id] || {
            apiKey: "",
            model: adapter.recommendedModel,
            endpoint: "",
          };
          const verified = !dirtyAdapters[id] && hasVerifiedRealtimeCapability(adapter, values);
          const isSelected = settings.selectedTranslationAdapter === id && verified;
          const status: TestStatus = statuses[id]?.status ?? (verified ? "success" : "idle");
          const isExpanded = expanded === id;
          const knownModel = adapter.models.some((model) => model.id === values.model);
          const selectValue = knownModel ? values.model : CUSTOM_MODEL;
          const statusLabel = isSelected
            ? t("modelsExtra.translation.selected")
            : status === "testing"
              ? t("modelsExtra.api.action.testing")
              : status === "success"
                ? t("modelsExtra.api.status.ready")
                : status === "error"
                  ? t("modelsExtra.api.status.error")
                  : values.apiKey.trim() && values.model.trim()
                    ? t("modelsExtra.api.status.notTested")
                    : t("modelsExtra.api.status.needKey");
          const statusColor =
            isSelected || status === "success"
              ? "var(--success)"
              : status === "error"
                ? "var(--danger)"
                : "var(--label-2)";
          const canTest =
            status !== "testing" && Boolean(values.apiKey.trim()) && Boolean(values.model.trim());

          return (
            <ModelRow
              key={id}
              initials={id === "gemini" ? "GM" : "AI"}
              logoHints={[id, adapter.name]}
              name={adapter.name}
              description={t(
                id === "gemini"
                  ? "modelsExtra.translation.gemini.desc"
                  : "modelsExtra.translation.openai.desc",
              )}
              badges={[
                {
                  label: t("modelsExtra.api.streaming"),
                  muted: true,
                },
              ]}
              meta={values.model || adapter.recommendedModel}
              statusLabel={statusLabel}
              statusColor={statusColor}
              statusTitle={statuses[id]?.message}
              expanded={isExpanded}
              onToggle={() => setExpanded(isExpanded ? null : id)}
              disclosureLabel={t(isExpanded ? "mainTab.collapse" : "mainTab.expand")}
              revealIndex={index}
              sideActions={
                canTest ? (
                  <Button
                    className="models-quick-icon"
                    aria-label={`${t("modelsExtra.api.action.test")}: ${adapter.name}`}
                    title={t("modelsExtra.api.action.test")}
                    onClick={() => void test(id)}
                  >
                    <IconBolt size={14} stroke={2.2} />
                  </Button>
                ) : null
              }
              notice={
                status === "error" && statuses[id]?.message
                  ? { message: statuses[id]?.message || "", tone: "error" }
                  : undefined
              }
              actions={
                isSelected ? (
                  <Badge variant="success">
                    <IconCheck size={14} stroke={2.5} />
                    {t("modelsExtra.translation.selected")}
                  </Badge>
                ) : (
                  <>
                    {verified ? (
                      <Button
                        onClick={() => {
                          update({ selectedTranslationAdapter: id });
                          toast.success(
                            t("modelsExtra.translation.selectedToast", {
                              name: adapter.name,
                            }),
                          );
                        }}
                      >
                        <IconCheck size={14} stroke={2.5} />
                        {t("modelsExtra.api.action.use")}
                      </Button>
                    ) : null}
                    <Button variant="primary" disabled={!canTest} onClick={() => void test(id)}>
                      {status === "testing" ? (
                        <>
                          <Spinner size={14} />
                          {t("modelsExtra.api.action.testing")}
                        </>
                      ) : (
                        <>
                          <IconBolt size={14} stroke={2.2} />
                          {t("models.test.testAndSave")}
                        </>
                      )}
                    </Button>
                  </>
                )
              }
            >
              <div className="models-field">
                <span className="models-field__label">{t("models.field.apiKey")}</span>
                <div className="models-field__control">
                  <SecureField
                    id={`translation-${id}-key`}
                    value={values.apiKey}
                    placeholder="API key"
                    className="ui-textfield--mono"
                    onChange={(event) => patchAdapter(id, { apiKey: event.currentTarget.value })}
                  />
                </div>
              </div>

              <div className="models-field">
                <span className="models-field__label">{t("modelsExtra.text.model")}</span>
                <div className="models-field__control">
                  <div className="models-field__stack">
                    <SelectMenu
                      value={selectValue}
                      ariaLabel={t("modelsExtra.text.model")}
                      options={[
                        ...adapter.models.map((model) => ({
                          value: model.id,
                          label: model.id,
                          description: t("modelsExtra.api.streaming"),
                        })),
                        { value: CUSTOM_MODEL, label: t("modelsExtra.api.customModel") },
                      ]}
                      onChange={(value) =>
                        patchAdapter(id, { model: value === CUSTOM_MODEL ? "" : value })
                      }
                    />
                    {selectValue === CUSTOM_MODEL ? (
                      <TextField
                        value={values.model}
                        aria-label={t("models.field.customModelPlaceholder")}
                        placeholder={t("models.field.customModelPlaceholder")}
                        className="ui-textfield--mono"
                        onChange={(event) => patchAdapter(id, { model: event.currentTarget.value })}
                      />
                    ) : null}
                  </div>
                  <span className="models-field__hint">
                    {t("modelsExtra.api.modelHint", { model: adapter.recommendedModel })}
                  </span>
                </div>
              </div>

              <div className="models-field">
                <span className="models-field__label">{t("modelsExtra.text.endpoint")}</span>
                <div className="models-field__control">
                  <TextField
                    id={`translation-${id}-host`}
                    type="url"
                    value={values.endpoint || ""}
                    className="ui-textfield--mono"
                    placeholder={t("modelsExtra.api.defaultHost", {
                      endpoint: adapter.defaultEndpoint,
                    })}
                    onChange={(event) => patchAdapter(id, { endpoint: event.currentTarget.value })}
                  />
                  {values.endpoint?.trim() ? (
                    <Button
                      onClick={() => patchAdapter(id, { endpoint: "" })}
                      aria-label={t("models.common.reset")}
                    >
                      {t("models.common.reset")}
                    </Button>
                  ) : (
                    <span className="models-field__hint">{t("models.common.optional")}</span>
                  )}
                </div>
              </div>
            </ModelRow>
          );
        })}
      </div>
    </div>
  );
}
