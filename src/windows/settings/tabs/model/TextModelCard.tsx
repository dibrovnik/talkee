import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

import { useI18n } from "../../../../lib/i18n";
import { IconBolt, IconCheck } from "../../../../lib/icons";
import { resolveTextProcessingMode } from "../../../../lib/modelMode";
import type { AppSettings } from "../../../../lib/store";
import { Badge } from "../../../../ui/Badge";
import { Button } from "../../../../ui/Button";
import { SecureField } from "../../../../ui/SecureField";
import { SelectMenu } from "../../../../ui/SelectMenu";
import { Spinner } from "../../../../ui/Spinner";
import { TextField } from "../../../../ui/TextField";
import { toast } from "../../../../ui/toast";
import {
  type AdapterTestStatus,
  CUSTOM_API_MODEL_VALUE,
  CUSTOM_TEXT_PRESET_VALUE,
  TEXT_MODEL_OPTIONS,
  TEXT_MODEL_PRESETS,
  type TextModelPreset,
} from "../settingsTabsTypes";

/**
 * API text-processing rows for the "Обработка текста" surface. A plain field
 * list separated by hairlines — the section itself owns the border, so this is
 * never a card inside a card.
 */
function TextModelCard({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
}) {
  const { t } = useI18n();
  const [testState, setTestState] = useState<{
    status: AdapterTestStatus;
    message: string;
  }>({ status: "idle", message: "" });
  const endpoint = (settings.llmEndpoint || "").trim();
  const model = (settings.llmModel || "").trim();
  const apiKey = (settings.llmApiKey || settings.apiKey || "").trim();
  const isLocalEndpoint = /127\.0\.0\.1|localhost/i.test(endpoint);
  // The text-processing mode is decided by the text endpoint alone: these rows
  // are the API branch and never inherit the recognition mode.
  const apiTextActive = resolveTextProcessingMode(settings) === "api";
  const hasSelectedModel = Boolean(model) && model.toLowerCase() !== "none";
  const configured = hasSelectedModel && (isLocalEndpoint || Boolean(apiKey));
  const isKnownModel = TEXT_MODEL_OPTIONS.includes(settings.llmModel);
  const modelSelectValue = isKnownModel ? settings.llmModel : CUSTOM_API_MODEL_VALUE;
  const activePreset = TEXT_MODEL_PRESETS.find(
    (preset) => preset.endpoint === endpoint && preset.model === model,
  );
  const presetSelectValue = activePreset?.id ?? CUSTOM_TEXT_PRESET_VALUE;
  const statusLabel =
    testState.status === "testing"
      ? t("modelsExtra.api.action.testing")
      : testState.status === "error"
        ? t("modelsExtra.text.statusError")
        : configured
          ? t("modelsExtra.text.statusSet")
          : t("modelsExtra.text.statusUnset");
  const statusVariant =
    testState.status === "error"
      ? "danger"
      : configured || testState.status === "success"
        ? "success"
        : "neutral";
  // Editing a custom text model means it's no longer the bundled local runtime,
  // so drop the marker that tells summary to auto-start the sidecar.
  const editField = (patch: Partial<AppSettings>) => {
    setTestState({ status: "idle", message: "" });
    update({ ...patch, llmLocalModelId: "" });
  };
  // Prefills the endpoint/model of a preset. The user's API key and any custom
  // model stay as they are, and no request is sent from here.
  const applyTextPreset = (preset: TextModelPreset) => {
    editField({ llmEndpoint: preset.endpoint, llmModel: preset.model });
  };
  const testTextModel = async (): Promise<void> => {
    if (!hasSelectedModel) {
      setTestState({ status: "error", message: t("modelsExtra.text.needModel") });
      toast.error(t("modelsExtra.text.testFailed"), {
        description: t("modelsExtra.text.needModel"),
      });
      return;
    }
    if (!isLocalEndpoint && !apiKey) {
      setTestState({ status: "error", message: t("modelsExtra.text.needKey") });
      toast.error(t("modelsExtra.text.testFailed"), {
        description: t("modelsExtra.text.needKey"),
      });
      return;
    }

    setTestState({ status: "testing", message: t("modelsExtra.api.action.testing") });
    try {
      await invoke<{ result: string }>("process_text", {
        req: {
          text: "Connection test",
          prompt: "Reply only with OK.",
          temperature: 0,
          max_tokens: 8,
          endpoint: endpoint || null,
          model,
          api_key: apiKey || null,
        },
      });
      setTestState({ status: "success", message: t("modelsExtra.text.testOk") });
      toast.success(t("modelsExtra.text.testOk"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setTestState({ status: "error", message });
      toast.error(t("modelsExtra.text.testFailed"), { description: message });
    }
  };

  return (
    <div className="models-subsection">
      <div className="models-subsection__head">
        <div className="models-subsection__title-block">
          <div className="models-subsection__title">{t("modelsExtra.text.apiTitle")}</div>
          <div className="models-subsection__desc">{t("modelsExtra.text.apiDesc")}</div>
        </div>
        <Badge variant={statusVariant}>{statusLabel}</Badge>
      </div>

      {!apiTextActive ? (
        <div className="models-note models-subsection__note">{t("modelsExtra.text.inactive")}</div>
      ) : null}

      {testState.status === "error" && testState.message ? (
        <div role="alert" className="models-note models-note--error models-subsection__note">
          {testState.message}
        </div>
      ) : null}

      <div className="models-form-rows">
        <div className="models-form-row">
          <span className="models-field__label">{t("modelsExtra.text.preset")}</span>
          <div className="models-field__control">
            <SelectMenu
              value={presetSelectValue}
              options={[
                ...TEXT_MODEL_PRESETS.map((preset) => ({
                  value: preset.id,
                  label: preset.recommended
                    ? `${preset.label} · ${t("modelsExtra.local.recommended")}`
                    : preset.label,
                })),
                {
                  value: CUSTOM_TEXT_PRESET_VALUE,
                  label: t("modelsExtra.text.customPreset"),
                },
              ]}
              onChange={(value) => {
                const preset = TEXT_MODEL_PRESETS.find((candidate) => candidate.id === value);
                if (preset) applyTextPreset(preset);
              }}
              ariaLabel={t("modelsExtra.text.preset")}
            />
            {activePreset?.nonThinking ? (
              <span className="models-field__hint">{t("modelsExtra.text.nonThinking")}</span>
            ) : null}
          </div>
        </div>

        <div className="models-form-row">
          <span className="models-field__label">{t("modelsExtra.text.key")}</span>
          <div className="models-field__control">
            <SecureField
              value={settings.llmApiKey}
              onChange={(event) => editField({ llmApiKey: event.target.value })}
              placeholder={t("models.textModel.apiKeyPlaceholder")}
              spellCheck={false}
              className="ui-textfield--mono"
            />
          </div>
        </div>

        <div className="models-form-row">
          <span className="models-field__label">{t("modelsExtra.text.model")}</span>
          <div className="models-field__control">
            <div className="models-field__stack">
              <SelectMenu
                value={modelSelectValue}
                options={[
                  ...TEXT_MODEL_OPTIONS.map((modelOption) => ({
                    value: modelOption,
                    label: modelOption,
                  })),
                  {
                    value: CUSTOM_API_MODEL_VALUE,
                    label: t("modelsExtra.text.customModel"),
                  },
                ]}
                onChange={(value) =>
                  editField({
                    llmModel: value === CUSTOM_API_MODEL_VALUE ? "" : value,
                  })
                }
                ariaLabel={t("modelsExtra.text.model")}
              />
              {modelSelectValue === CUSTOM_API_MODEL_VALUE ? (
                <TextField
                  value={settings.llmModel}
                  onChange={(event) => editField({ llmModel: event.currentTarget.value })}
                  placeholder={t("models.field.customModelPlaceholder")}
                  aria-label={t("models.field.customModelPlaceholder")}
                  spellCheck={false}
                  className="ui-textfield--mono"
                />
              ) : null}
            </div>
          </div>
        </div>

        <div className="models-form-row">
          <span className="models-field__label">{t("modelsExtra.text.endpoint")}</span>
          <div className="models-field__control">
            <TextField
              type="url"
              value={settings.llmEndpoint}
              onChange={(event) => editField({ llmEndpoint: event.target.value })}
              placeholder="https://api.openai.com/v1 · http://127.0.0.1:2455/v1"
              spellCheck={false}
              className="ui-textfield--mono"
            />
            {settings.llmEndpoint.trim() ? (
              <Button onClick={() => editField({ llmEndpoint: "" })}>
                {t("models.common.reset")}
              </Button>
            ) : (
              <span className="models-field__hint">{t("modelsExtra.text.hostHint")}</span>
            )}
          </div>
        </div>

        <div className="models-form-row models-form-row--actions">
          <span className="models-field__label" aria-hidden="true" />
          <div className="models-actions">
            {testState.status === "success" ? (
              <span className="models-status-note models-actions__leading">
                <IconCheck size={14} stroke={2.5} aria-hidden="true" />
                {t("modelsExtra.text.statusSet")}
              </span>
            ) : null}
            <Button
              variant="primary"
              onClick={() => void testTextModel()}
              disabled={testState.status === "testing"}
            >
              {testState.status === "testing" ? (
                <>
                  <Spinner size={14} />
                  {t("modelsExtra.api.action.testing")}
                </>
              ) : (
                <>
                  <IconBolt size={14} stroke={2.2} />
                  {t("modelsExtra.text.test")}
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export { TextModelCard };
