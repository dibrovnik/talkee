import { Collapsible } from "@animate-ui/react/primitives/radix-ui/collapsible";
import { invoke } from "@tauri-apps/api/core";
import { lazy, type ReactElement, Suspense, useState } from "react";

import { ModelRow, ModelRowStatusNote } from "../../../../components/LocalSttModelCard";
import { ModelCardDisclosureButton } from "../../../../components/ModelCardDisclosureButton";
import {
  type Icon,
  IconBolt,
  IconBroadcast,
  IconCheck,
  IconDownload,
  IconGauge,
  IconGlobe,
  IconTargetArrow,
  IconTrash,
  IconX,
} from "../../../../lib/icons";
import { selectedLocalLlmModelId } from "../../../../lib/localLlmSelection";
import {
  apiModelModeSettingsPatch,
  apiTextModelSettingsPatch,
  localModelModeSettingsPatch,
  resolveProcessingMode,
  resolveTextProcessingMode,
} from "../../../../lib/modelMode";
import {
  hasVerifiedRealtimeCapability,
  REALTIME_TRANSLATION_ADAPTERS,
  realtimeConfigurationFingerprint,
  STREAMING_STT_ADAPTERS,
} from "../../../../lib/realtimeModels";
import type { AppSettings, LocalModelSettings } from "../../../../lib/store";
import { Badge } from "../../../../ui/Badge";
import { Button } from "../../../../ui/Button";
import { SecureField } from "../../../../ui/SecureField";
import { SegmentedControl } from "../../../../ui/SegmentedControl";
import { SelectMenu } from "../../../../ui/SelectMenu";
import { Spinner } from "../../../../ui/Spinner";
import { TextField } from "../../../../ui/TextField";
import { toast } from "../../../../ui/toast";
import "../../../../styles/models.css";
import { RealtimeTranslationModels } from "../RealtimeTranslationModels";
import {
  type AdapterTestStatus,
  API_ADAPTER_DESCRIPTION_KEYS,
  API_ADAPTERS,
  type ApiAdapterId,
  type ApiAdapterOption,
  apiAdapterById,
  CUSTOM_API_MODEL_VALUE,
  LEGACY_API_ADAPTERS,
  LEGACY_LOCAL_MODEL_OPTIONS,
  LOCAL_MODEL_DESCRIPTION_KEYS,
  LOCAL_MODEL_OPTIONS,
  LOCAL_OTHER_COMPONENTS,
  LOCAL_RUNTIME_ENDPOINTS,
  LOCAL_STT_PRESET_MODEL,
  type LocalModelOption,
  type LocalOtherComponent,
  localModelOptionForModel,
  type ModelMode,
} from "../settingsTabsTypes";
import { useSettingsTabsState } from "../useSettingsTabsState";
import { TextModelCard } from "./TextModelCard";

const LocalLlmModels = lazy(() =>
  import("../../../../components/LocalLlmModels").then((module) => ({
    default: module.LocalLlmModels,
  })),
);

type VisibleAdapterStatus = {
  label: string;
  color: string;
  status: AdapterTestStatus;
  isSelected: boolean;
  message: string | null;
  canLiveTest: boolean;
};

export function ModelsTab(): ReactElement | null {
  const {
    t,
    settings,
    update,
    sttModeView,
    setSttModeView,
    textModeView,
    setTextModeView,
    expandedApiAdapter,
    setExpandedApiAdapter,
    expandedLocalModel,
    setExpandedLocalModel,
    expandedLocalOtherComponent,
    setExpandedLocalOtherComponent,
    pendingDeleteModel,
    setPendingDeleteModel,
    setTestStatus,
    setTestMessage,
    localInstalledModels,
    setLocalInstalledModels,
    installedModelBytes,
    localTranslators,
    refreshLocalInstalledModels,
    refreshLocalTranslators,
    apiAdapterTestStates,
    setApiAdapterTestStates,
    setDirtyApiAdapters,
    apiAdapterEditRevisionsRef,
    localModelActionStates,
    setLocalModelActionStates,
    optimisticLocalInstalledModelsRef,
  } = useSettingsTabsState("model");

  const [allProvidersOpen, setAllProvidersOpen] = useState<boolean | null>(null);
  const [allLocalOpen, setAllLocalOpen] = useState<boolean | null>(null);
  const [translationOpen, setTranslationOpen] = useState(false);

  if (!settings) return null;

  // Recognition follows the STT endpoint, text processing follows the text
  // endpoint. Both are switched independently and viewing a category never
  // rewrites the active configuration.
  const activeSttMode: ModelMode = resolveProcessingMode(settings);
  const visibleSttMode = sttModeView ?? activeSttMode;
  const isSttApiMode = visibleSttMode === "api";
  const activeTextMode: ModelMode = resolveTextProcessingMode(settings);
  const visibleTextMode = textModeView ?? activeTextMode;
  const isTextApiMode = visibleTextMode === "api";
  const selectedApiAdapterId = (settings.selectedApiAdapter || "openai") as ApiAdapterId;
  // In Local mode a local text (LLM) model is "selected" once llmEndpoint points
  // at a local runtime. Without it, transcription works but summarization can't.
  const localTextModelSelected = /127\.0\.0\.1|localhost/i.test(settings.llmEndpoint || "");
  // In API mode the text model is "set up" once its own endpoint or API key is
  // filled. The model name has a built-in default ("gpt-4o-mini"), so it can't
  // signal configuration on its own.
  const apiTextModelConfigured =
    Boolean((settings.llmEndpoint || "").trim()) || Boolean((settings.llmApiKey || "").trim());
  const localSttTargetModel =
    (settings.whisperModel || LOCAL_STT_PRESET_MODEL).trim() || LOCAL_STT_PRESET_MODEL;
  const localInstalledModelSet = new Set(localInstalledModels);
  const localModelsDir = (settings.localModelsDir || "").trim();
  const activeSttModelLabel =
    activeSttMode === "local"
      ? localModelOptionForModel(settings.whisperModel)?.name || localSttTargetModel
      : apiAdapterById(settings.selectedApiAdapter)?.name ||
        (settings.whisperModel || "").trim() ||
        "API";
  const activeTextModelLabel =
    activeTextMode === "local"
      ? selectedLocalLlmModelId(settings) || (settings.llmModel || "").trim()
      : (settings.llmModel || "").trim() || "API";
  const modeOptions: Array<{ id: ModelMode; label: string }> = [
    { id: "api", label: "API" },
    { id: "local", label: t("models.mode.local") },
  ];
  const textModeOptions: Array<{
    id: ModelMode;
    label: string;
    needsAttention?: boolean;
  }> = [
    { id: "api", label: "API", needsAttention: !apiTextModelConfigured },
    {
      id: "local",
      label: t("models.mode.local"),
      needsAttention: !localTextModelSelected,
    },
  ];
  const selectedLocalIsLegacy = LEGACY_LOCAL_MODEL_OPTIONS.some(
    (model) => model.model === localSttTargetModel || model.id === localSttTargetModel,
  );
  const selectedIsLegacyAdapter = LEGACY_API_ADAPTERS.some(
    (adapter) => adapter.id === selectedApiAdapterId,
  );
  const providersOpen = allProvidersOpen ?? selectedIsLegacyAdapter;
  const localCatalogOpen = allLocalOpen ?? selectedLocalIsLegacy;
  const installedLocalModelBytes = Object.values(installedModelBytes).reduce(
    (total, size) => total + size,
    0,
  );
  const activeTranslationAdapter = REALTIME_TRANSLATION_ADAPTERS.find((adapter) =>
    hasVerifiedRealtimeCapability(adapter, settings.translationAdapters[adapter.id]),
  );

  const resetTestState = () => {
    setTestStatus("idle");
    setTestMessage(null);
    setApiAdapterTestStates({});
  };

  const resetInstallState = () => {
    setLocalModelActionStates({});
  };

  const getRuntimeKindFromEndpoint = (endpoint: string): LocalModelOption["runtimeKind"] | null => {
    try {
      const parsed = new URL(endpoint);
      const port = Number(parsed.port);
      if (
        (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") ||
        !Number.isFinite(port)
      ) {
        return null;
      }

      if (port === 8000 || port === 8001 || port === 8002 || (port >= 18000 && port <= 18149))
        return "whisper";
      if (port === 8003 || (port >= 18150 && port <= 18199)) return "diarization";
    } catch {
      return null;
    }

    return null;
  };

  const getLocalModelEndpoint = (model: LocalModelOption) => {
    const currentEndpoint = settings.whisperEndpoint.trim();
    if (currentEndpoint && getRuntimeKindFromEndpoint(currentEndpoint) === model.runtimeKind) {
      return currentEndpoint;
    }

    return LOCAL_RUNTIME_ENDPOINTS[model.runtimeKind];
  };

  const isApiAdapterSelected = (adapter: ApiAdapterOption) =>
    activeSttMode === "api" && selectedApiAdapterId === adapter.id;

  const getApiAdapterValues = (adapter: ApiAdapterOption) => {
    if (isApiAdapterSelected(adapter)) {
      return {
        apiKey: settings.apiKey || "",
        model: settings.whisperModel || "",
        endpoint: settings.whisperEndpoint || "",
      };
    }

    const savedAdapter = settings.apiAdapters?.[adapter.id];
    return {
      apiKey: savedAdapter?.apiKey || (adapter.id === "openai" ? settings.apiKey || "" : ""),
      model: savedAdapter?.model || adapter.recommendedModel,
      endpoint: savedAdapter?.endpoint || "",
    };
  };

  const getApiAdapterModelOption = (adapter: ApiAdapterOption, model: string) =>
    adapter.models.find((option) => option.id === model.trim());

  /**
   * The value the request actually uses. Groq/Mistral need their host even when
   * the user leaves the field empty; OpenAI treats an empty host as its default.
   */
  const resolveApiAdapterEndpoint = (adapter: ApiAdapterOption, endpoint: string) =>
    endpoint.trim() || adapter.defaultEndpoint;

  const isAdapterVerified = (
    adapter: ApiAdapterOption,
    apiKey: string,
    model: string,
    endpoint: string,
  ) => {
    const savedAdapter = settings.apiAdapters?.[adapter.id];
    if (!savedAdapter?.connectionStatus || savedAdapter.connectionStatus !== "verified") {
      return false;
    }
    if (!apiKey.trim() || !model.trim()) {
      return false;
    }

    return (
      savedAdapter.lastTestedApiKey === apiKey.trim() &&
      savedAdapter.lastTestedModel === model.trim() &&
      (savedAdapter.lastTestedEndpoint || "") ===
        resolveApiAdapterEndpoint(adapter, endpoint).trim()
    );
  };

  const getAdapterStatus = (adapter: ApiAdapterOption): VisibleAdapterStatus => {
    const values = getApiAdapterValues(adapter);
    const verified = isAdapterVerified(adapter, values.apiKey, values.model, values.endpoint);
    const isSelected = isApiAdapterSelected(adapter);
    const state = apiAdapterTestStates[adapter.id];
    const canLiveTest =
      adapter.testable ||
      Boolean(
        STREAMING_STT_ADAPTERS.find((candidate) => candidate.id === adapter.id) &&
          (getApiAdapterModelOption(adapter, values.model)?.supportsStreaming ??
            !getApiAdapterModelOption(adapter, values.model)),
      );

    if (state?.status === "testing") {
      return {
        label: t("modelsExtra.api.action.testing"),
        color: "var(--label)",
        status: "testing",
        isSelected,
        message: null,
        canLiveTest,
      };
    }
    if (state?.status === "error") {
      return {
        label: t("modelsExtra.api.status.error"),
        color: "var(--danger)",
        status: "error",
        isSelected,
        message: state.message,
        canLiveTest,
      };
    }
    if (isSelected) {
      return {
        label: t("modelsExtra.api.status.selected"),
        color: verified ? "var(--success)" : "var(--label)",
        status: verified ? "success" : "idle",
        isSelected,
        message: null,
        canLiveTest,
      };
    }
    if (verified) {
      return {
        label: t("modelsExtra.api.status.ready"),
        color: "var(--success)",
        status: "success",
        isSelected,
        message: null,
        canLiveTest,
      };
    }
    if (state?.status === "info") {
      return {
        label: t("modelsExtra.api.status.saved"),
        color: "var(--label-2)",
        status: "info",
        isSelected,
        message: null,
        canLiveTest,
      };
    }
    if (!values.apiKey.trim()) {
      return {
        label: t("modelsExtra.api.status.needKey"),
        color: "var(--label-2)",
        status: "idle",
        isSelected,
        message: null,
        canLiveTest,
      };
    }
    if (!values.model.trim()) {
      return {
        label: t("modelsExtra.api.status.needModel"),
        color: "var(--label-2)",
        status: "idle",
        isSelected,
        message: null,
        canLiveTest,
      };
    }

    return {
      label: t("modelsExtra.api.status.notTested"),
      color: "var(--label-2)",
      status: "idle",
      isSelected,
      message: null,
      canLiveTest,
    };
  };

  const updateApiAdapterValues = (
    adapter: ApiAdapterOption,
    patch: Partial<{ apiKey: string; model: string; endpoint: string }>,
  ) => {
    apiAdapterEditRevisionsRef.current[adapter.id] =
      (apiAdapterEditRevisionsRef.current[adapter.id] || 0) + 1;
    const currentValues = getApiAdapterValues(adapter);
    const nextValues = {
      ...currentValues,
      ...patch,
    };

    update({
      ...(isApiAdapterSelected(adapter)
        ? {
            apiKey: nextValues.apiKey,
            whisperModel: nextValues.model,
            whisperEndpoint: nextValues.endpoint,
          }
        : {}),
      apiAdapters: {
        ...(settings.apiAdapters || {}),
        [adapter.id]: {
          ...nextValues,
        },
      },
    });
    setApiAdapterTestStates((prev) => ({
      ...prev,
      [adapter.id]: { status: "idle", message: "" },
    }));
    setDirtyApiAdapters((prev) => ({ ...prev, [adapter.id]: true }));
  };

  const handleApiAdapterTest = async (adapter: ApiAdapterOption) => {
    const values = getApiAdapterValues(adapter);
    const apiKey = values.apiKey.trim();
    const model = values.model.trim();
    if (!apiKey || !model) {
      const message = t("models.test.needKeyAndModel");
      setApiAdapterTestStates((prev) => ({
        ...prev,
        [adapter.id]: { status: "error", message },
      }));
      toast.error(t("modelsExtra.api.testFailed", { name: adapter.name }), {
        description: message,
      });
      return;
    }

    const testedRevision = apiAdapterEditRevisionsRef.current[adapter.id] || 0;
    const configurationChanged = () =>
      (apiAdapterEditRevisionsRef.current[adapter.id] || 0) !== testedRevision;
    const modelOption = getApiAdapterModelOption(adapter, model);
    const realtimeCatalogAdapter = STREAMING_STT_ADAPTERS.find(
      (candidate) => candidate.id === adapter.id,
    );
    const shouldTestRealtime = Boolean(
      realtimeCatalogAdapter && (modelOption?.supportsStreaming ?? true),
    );
    const canLiveTest = shouldTestRealtime || adapter.testable;
    const effectiveEndpoint = resolveApiAdapterEndpoint(adapter, values.endpoint);
    let streamingCapability: "supported" | "unsupported" | undefined;
    let streamingCapabilityFingerprint: string | undefined;

    if (canLiveTest) {
      setApiAdapterTestStates((prev) => ({
        ...prev,
        [adapter.id]: {
          status: "testing",
          message: t("modelsExtra.api.action.testing"),
        },
      }));

      try {
        const result = shouldTestRealtime
          ? await invoke<{ success: boolean; message: string }>("test_realtime_connection", {
              req: {
                provider: adapter.id,
                apiKey: values.apiKey,
                model: values.model,
                endpoint: effectiveEndpoint,
                purpose: "stt",
              },
            })
          : await invoke<{ success: boolean; message: string }>("test_api_connection", {
              req: {
                api_key: values.apiKey,
                whisper_api_key: null,
                whisper_endpoint: effectiveEndpoint || null,
                local_models_dir: null,
                whisper_model: values.model,
                llm_api_key: null,
                llm_endpoint: null,
                llm_model: "none",
                test_stt: true,
                test_llm: false,
              },
            });

        if (configurationChanged()) {
          setApiAdapterTestStates((prev) => ({
            ...prev,
            [adapter.id]: { status: "idle", message: "" },
          }));
          return;
        }
        if (!result.success) throw new Error(result.message);
        if (shouldTestRealtime && realtimeCatalogAdapter) {
          streamingCapability = "supported";
          streamingCapabilityFingerprint = realtimeConfigurationFingerprint({
            provider: adapter.id,
            apiKey: values.apiKey,
            model: values.model,
            endpoint: effectiveEndpoint,
            defaultEndpoint: realtimeCatalogAdapter.defaultEndpoint,
          });
        }
      } catch (err) {
        if (configurationChanged()) {
          setApiAdapterTestStates((prev) => ({
            ...prev,
            [adapter.id]: { status: "idle", message: "" },
          }));
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        setApiAdapterTestStates((prev) => ({
          ...prev,
          [adapter.id]: { status: "error", message },
        }));
        toast.error(t("modelsExtra.api.testFailed", { name: adapter.name }), {
          description: message,
        });
        return;
      }
    }

    if (configurationChanged()) {
      return;
    }
    setApiAdapterTestStates((prev) => ({
      ...prev,
      [adapter.id]: {
        status: canLiveTest ? "success" : "info",
        message: "",
      },
    }));
    setDirtyApiAdapters((prev) => ({ ...prev, [adapter.id]: false }));
    update({
      apiAdapters: {
        ...(settings.apiAdapters || {}),
        [adapter.id]: {
          apiKey: values.apiKey,
          model: values.model,
          endpoint: effectiveEndpoint,
          connectionStatus: canLiveTest ? "verified" : "saved",
          lastConnectedAt: canLiveTest ? new Date().toISOString() : undefined,
          lastTestedApiKey: canLiveTest ? values.apiKey.trim() : undefined,
          lastTestedModel: canLiveTest ? values.model.trim() : undefined,
          lastTestedEndpoint: canLiveTest ? effectiveEndpoint.trim() : undefined,
          streamingCapability,
          streamingCapabilityFingerprint,
        },
      },
    });
    if (canLiveTest) {
      toast.success(t("modelsExtra.api.testSaved", { name: adapter.name }));
    } else {
      toast.success(t("modelsExtra.toast.saved"));
    }
  };

  const buildActiveApiAdapterSnapshot = (): Partial<AppSettings> => {
    if (activeSttMode !== "api") {
      return {};
    }

    const adapterId = selectedApiAdapterId || "openai";
    const currentAdapter = settings.apiAdapters?.[adapterId] || {
      apiKey: settings.apiKey || "",
      model: settings.whisperModel || "whisper-1",
    };

    return {
      apiAdapters: {
        ...(settings.apiAdapters || {}),
        [adapterId]: {
          ...currentAdapter,
          apiKey: settings.apiKey || "",
          model: settings.whisperModel || "whisper-1",
          endpoint: settings.whisperEndpoint || "",
        },
      },
    };
  };

  const handleSelectApiAdapter = (adapter: ApiAdapterOption) => {
    const values = getApiAdapterValues(adapter);
    const apiKey = values.apiKey.trim();
    const model = values.model.trim();
    const endpoint = resolveApiAdapterEndpoint(adapter, values.endpoint);

    if (!apiKey || !model) {
      const message = t("models.test.needKeyAndModelBeforeSelect");
      setApiAdapterTestStates((prev) => ({
        ...prev,
        [adapter.id]: { status: "error", message },
      }));
      toast.error(t("modelsExtra.api.testFailed", { name: adapter.name }), {
        description: message,
      });
      return;
    }

    update({
      provider: "openai",
      selectedApiAdapter: adapter.id,
      apiKey,
      whisperApiKey: "",
      whisperEndpoint: endpoint,
      whisperModel: model,
      apiAdapters: {
        ...(settings.apiAdapters || {}),
        [adapter.id]: {
          ...(settings.apiAdapters?.[adapter.id] || {}),
          apiKey,
          model,
          endpoint,
          connectionStatus: settings.apiAdapters?.[adapter.id]?.connectionStatus || "saved",
          lastConnectedAt:
            settings.apiAdapters?.[adapter.id]?.lastConnectedAt || new Date().toISOString(),
          lastTestedApiKey: settings.apiAdapters?.[adapter.id]?.lastTestedApiKey,
          lastTestedModel: settings.apiAdapters?.[adapter.id]?.lastTestedModel,
          lastTestedEndpoint: settings.apiAdapters?.[adapter.id]?.lastTestedEndpoint,
        },
      },
    });
    setSttModeView("api");
    resetInstallState();
    toast.success(t("modelsExtra.api.selectToast", { name: adapter.name }));
  };

  // Only the recognition view changes here: the text (LLM) endpoint, model and
  // key are owned by the text-processing section and are never touched.
  const handleSttModeChange = (mode: ModelMode) => {
    if (mode === visibleSttMode) {
      return;
    }

    setSttModeView(mode);
    resetTestState();
    resetInstallState();
  };

  const handleTextModeChange = (mode: ModelMode) => {
    if (mode === visibleTextMode) {
      return;
    }

    setTextModeView(mode);
  };

  // Explicit "use this mode" commit for the API / Local segments. The recognition
  // and text model are independent, so committing one never rewrites the other.
  const handleSelectApiMode = () => {
    const adapter = apiAdapterById(selectedApiAdapterId) || API_ADAPTERS[0];
    const values = getApiAdapterValues(adapter);
    update(
      apiModelModeSettingsPatch({
        adapterId: adapter.id,
        apiKey: values.apiKey,
        endpoint: values.endpoint,
        model: values.model,
      }),
    );
    setSttModeView("api");
    resetTestState();
    resetInstallState();
    toast.success(t("modelsExtra.toast.saved"));
  };

  /** Commit the API text-processing configuration (text fields only). */
  const handleSelectTextApiMode = () => {
    update(
      apiTextModelSettingsPatch({
        endpoint: settings.llmEndpoint,
        model: settings.llmModel,
      }),
    );
    setTextModeView("api");
    toast.success(t("modelsExtra.toast.saved"));
  };

  const handleSelectLocalMode = () => {
    const allLocalOptions = [...LOCAL_MODEL_OPTIONS, ...LEGACY_LOCAL_MODEL_OPTIONS];
    const preferredModel =
      allLocalOptions.find((model) => localInstalledModelSet.has(model.model)) ||
      allLocalOptions.find((model) => settings.localModels?.[model.id]?.status === "downloaded") ||
      LOCAL_MODEL_OPTIONS.find((model) => model.model === LOCAL_STT_PRESET_MODEL) ||
      LOCAL_MODEL_OPTIONS[0];

    update(
      localModelModeSettingsPatch(
        {
          endpoint: getLocalModelEndpoint(preferredModel),
          model: preferredModel.model,
        },
        buildActiveApiAdapterSnapshot(),
      ),
    );
    setSttModeView("local");
    resetTestState();
    resetInstallState();
    toast.success(t("modelsExtra.toast.saved"));
  };

  const updateLocalModelCache = (modelId: string, patch: Partial<LocalModelSettings>) => {
    update((current) => ({
      localModels: {
        ...current.localModels,
        [modelId]: {
          ...(current.localModels?.[modelId] ?? { status: "not_downloaded" }),
          ...patch,
        },
      },
    }));
  };

  const handleSelectLocalTranslator = (component: LocalOtherComponent, selected: boolean) => {
    update({
      translation: {
        ...settings.translation,
        selectionLocalTranslatorProvider: selected ? component.id : "",
      },
    });
    if (selected) {
      toast.success(t("modelsExtra.translation.selectedToast", { name: component.name }));
    }
  };

  const getLocalModelStatus = (model: LocalModelOption) => {
    const actionState = localModelActionStates[model.id];
    const cachedState = settings.localModels?.[model.id];
    const isRuntimeReady = model.runtimeReady === true;
    const isInstalled = isRuntimeReady && localInstalledModelSet.has(model.model);
    const isSelected =
      activeSttMode === "local" && localSttTargetModel === model.model && isInstalled;

    if (!isRuntimeReady) {
      const runtimeName = model.runtimeKind === "diarization" ? "Diarization" : "transcribe.cpp";
      const isRuntimeSlotReady = model.runtimeKind === "diarization";
      return {
        label: isRuntimeSlotReady
          ? t("models.local.modelNotConnected")
          : t("models.local.engineNotConnected"),
        status: "unsupported" as const,
        color: "var(--label-2)",
        message:
          model.unavailableReason || t("models.local.sidecarPending", { runtime: runtimeName }),
        isInstalled: false,
        isSelected: false,
      };
    }

    if (actionState?.status === "deleting") {
      return {
        label: t("models.local.deleting"),
        status: "deleting" as const,
        color: "var(--label)",
        message: actionState.message || cachedState?.message || null,
        isInstalled,
        isSelected,
      };
    }

    if (
      !isInstalled &&
      (actionState?.status === "installing" || cachedState?.status === "downloading")
    ) {
      return {
        label: t("models.local.downloading"),
        status: "installing" as const,
        color: "var(--label)",
        message: actionState?.message || cachedState?.message || null,
        isInstalled,
        isSelected,
      };
    }

    if (isSelected) {
      return {
        label: t("modelsExtra.local.active"),
        status: "selected" as const,
        color: "var(--success)",
        message: actionState?.message || cachedState?.message || null,
        isInstalled,
        isSelected,
      };
    }

    if (isInstalled) {
      return {
        label: t("modelsExtra.local.downloaded"),
        status: "installed" as const,
        color: "var(--success)",
        message: actionState?.message || cachedState?.message || null,
        isInstalled,
        isSelected,
      };
    }

    if (actionState?.status === "error" || cachedState?.status === "error") {
      return {
        label: t("modelsExtra.api.status.error"),
        status: "error" as const,
        color: "var(--danger)",
        message: actionState?.message || cachedState?.message || null,
        isInstalled,
        isSelected,
      };
    }

    return {
      label: t("models.local.notDownloaded"),
      status: "idle" as const,
      color: "var(--label-2)",
      message: actionState?.message || cachedState?.message || null,
      isInstalled,
      isSelected,
    };
  };

  const getLocalOtherStatus = (component: LocalOtherComponent) => {
    const actionState = localModelActionStates[component.id];
    const cachedState = settings.localModels?.[component.id];
    const backendState =
      localTranslators[component.id] ||
      (component.id === "nllb-200" ? localTranslators.trad : undefined);
    const isSelected =
      settings.translation.selectionLocalTranslatorProvider === component.id ||
      (component.id === "nllb-200" &&
        settings.translation.selectionLocalTranslatorProvider === "trad");

    if (actionState?.status === "deleting") {
      return {
        label: t("models.local.deleting"),
        status: "deleting" as const,
        color: "var(--label)",
        message: actionState.message || cachedState?.message || backendState?.message || null,
        isInstalled: backendState?.status === "ready",
        isSelected,
        canDelete: backendState?.managed === true,
      };
    }

    if (actionState?.status === "installing" || backendState?.status === "downloading") {
      return {
        label: t("models.localOther.status.downloading"),
        status: "installing" as const,
        color: "var(--label)",
        message: actionState?.message || cachedState?.message || backendState?.message || null,
        isInstalled: false,
        isSelected: false,
        canDelete: false,
      };
    }

    if (backendState?.status === "ready") {
      return {
        label: isSelected
          ? t("modelsExtra.translation.selected")
          : t("modelsExtra.translation.installed"),
        status: "installed" as const,
        color: isSelected ? "var(--success)" : "var(--label-2)",
        message: backendState.message || cachedState?.message || null,
        isInstalled: true,
        isSelected,
        canDelete: backendState.managed === true,
      };
    }

    if (actionState?.status === "error" || backendState?.status === "error") {
      return {
        label: t("models.localOther.status.error"),
        status: "error" as const,
        color: "var(--danger)",
        message: actionState?.message || cachedState?.message || backendState?.message || null,
        isInstalled: false,
        isSelected: false,
        canDelete: false,
      };
    }

    return {
      label: t("modelsExtra.translation.notInstalled"),
      status: "idle" as const,
      color: "var(--label-2)",
      message: backendState?.message || null,
      isInstalled: false,
      isSelected: false,
      canDelete: false,
    };
  };

  const formatLocalDownloadBytes = (bytes?: number, options: { showZero?: boolean } = {}) => {
    if (!bytes || bytes <= 0) return options.showZero ? t("models.size.zero") : "";
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) {
      const gb = mb / 1024;
      return t("models.size.gb", {
        value: gb.toFixed(gb >= 10 ? 0 : 1).replace(".", ","),
      });
    }

    return t("models.size.mb", {
      value: mb.toFixed(mb >= 10 ? 0 : 1).replace(".", ","),
    });
  };

  const getLocalModelStorageLabel = (
    model: Pick<LocalModelOption, "downloadBytes" | "runtimeReady"> & {
      model?: string;
      installedBytes?: number;
    },
  ) => {
    return (
      formatLocalDownloadBytes(
        model.installedBytes ??
          (model.model ? installedModelBytes[model.model] : undefined) ??
          model.downloadBytes,
      ) || (model.runtimeReady ? t("models.size.unknown") : t("models.size.notConnected"))
    );
  };

  const translateSpeedValue = (value: string) => {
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

  const translateAccuracyValue = (value: string) => {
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

  const translateLanguageValue = (value: string) => {
    if (value === "English") return t("models.languageValue.english");
    if (value === "1") return t("modelsExtra.language.one");
    if (value.includes("->") || value.includes("→")) return value;
    return t("models.languageValue.count", { value });
  };

  const localModelStats = (
    model: Pick<LocalModelOption, "speed" | "accuracy" | "languageLabel" | "supportsStreaming">,
  ): Array<{ label: string; title: string; Icon: Icon }> => {
    const stats: Array<{ label: string; title: string; Icon: Icon }> = [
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
        label: translateLanguageValue(model.languageLabel),
        title: t("models.stat.languagesTitle", {
          value: translateLanguageValue(model.languageLabel),
        }),
        Icon: IconGlobe,
      },
    ];
    if (model.supportsStreaming) {
      stats.push({
        label: t("models.stat.streaming"),
        title: t("models.stat.streaming"),
        Icon: IconBroadcast,
      });
    }
    return stats;
  };

  const handleSelectLocalModel = (
    model: LocalModelOption,
    endpointOverride?: string,
    options: { silent?: boolean } = {},
  ) => {
    update({
      ...buildActiveApiAdapterSnapshot(),
      provider: "custom",
      whisperApiKey: "",
      whisperEndpoint: endpointOverride || getLocalModelEndpoint(model),
      whisperModel: model.model,
    });
    setSttModeView("local");
    resetTestState();
    resetInstallState();

    if (localInstalledModelSet.has(model.model)) {
      updateLocalModelCache(model.id, {
        status: "downloaded",
        downloadedAt: settings.localModels?.[model.id]?.downloadedAt || new Date().toISOString(),
        lastCheckedAt: new Date().toISOString(),
        message: undefined,
      });
    }
    if (options.silent !== true) {
      toast.success(t("modelsExtra.api.selectToast", { name: model.name }));
    }
  };

  const handleInstallLocalSttModel = async (model: LocalModelOption) => {
    optimisticLocalInstalledModelsRef.current.delete(model.model);
    setLocalModelActionStates((prev) => ({
      ...prev,
      [model.id]: {
        status: "installing",
        message: t("models.install.preparingRuntime"),
        progress: 0,
      },
    }));
    updateLocalModelCache(model.id, {
      status: "downloading",
      message: t("models.install.preparingRuntime"),
    });

    try {
      const result = await invoke<{
        success: boolean;
        message: string;
        whisper_endpoint?: string | null;
      }>("install_stt_model", {
        req: {
          api_key: settings.apiKey || "",
          whisper_api_key: settings.whisperApiKey || null,
          whisper_endpoint: getLocalModelEndpoint(model),
          local_models_dir: localModelsDir || null,
          whisper_model: model.model,
        },
      });

      if (result.success) {
        optimisticLocalInstalledModelsRef.current.add(model.model);
        setLocalInstalledModels((prev) =>
          prev.includes(model.model) ? prev : [...prev, model.model],
        );
      } else {
        optimisticLocalInstalledModelsRef.current.delete(model.model);
      }
      setLocalModelActionStates((prev) => ({
        ...prev,
        [model.id]: {
          status: result.success ? "success" : "error",
          message: result.success ? "" : result.message,
        },
      }));
      updateLocalModelCache(model.id, {
        status: result.success ? "downloaded" : "error",
        message: result.success ? undefined : result.message,
        downloadedAt: result.success ? new Date().toISOString() : undefined,
        lastCheckedAt: new Date().toISOString(),
      });

      if (result.success && model.purpose !== "diarization") {
        handleSelectLocalModel(model, result.whisper_endpoint || undefined, {
          silent: true,
        });
        await refreshLocalInstalledModels();
        toast.success(t("modelsExtra.local.downloadedToast", { name: model.name }));
      } else if (result.success) {
        await refreshLocalInstalledModels();
        toast.success(t("modelsExtra.local.downloadedToast", { name: model.name }));
      } else {
        toast.error(t("modelsExtra.local.downloadFailed"), {
          description: result.message,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("отменена")) {
        // The user cancelled — reset to the not-downloaded state silently.
        optimisticLocalInstalledModelsRef.current.delete(model.model);
        setLocalModelActionStates((prev) => {
          const next = { ...prev };
          delete next[model.id];
          return next;
        });
        updateLocalModelCache(model.id, {
          status: "not_downloaded",
          message: undefined,
          lastCheckedAt: new Date().toISOString(),
        });
        return;
      }
      optimisticLocalInstalledModelsRef.current.delete(model.model);
      setLocalModelActionStates((prev) => ({
        ...prev,
        [model.id]: { status: "error", message },
      }));
      updateLocalModelCache(model.id, {
        status: "error",
        message,
        lastCheckedAt: new Date().toISOString(),
      });
      toast.error(t("modelsExtra.local.downloadFailed"), { description: message });
    }
  };

  const handleCancelLocalSttDownload = async (model: LocalModelOption) => {
    try {
      await invoke("cancel_local_model_download", { modelId: model.model });
    } catch {
      /* best-effort */
    }
  };

  const handleDeleteLocalSttModel = async (model: LocalModelOption) => {
    setPendingDeleteModel(null);
    optimisticLocalInstalledModelsRef.current.delete(model.model);
    setLocalModelActionStates((prev) => ({
      ...prev,
      [model.id]: {
        status: "deleting",
        message: t("models.delete.removingFile"),
      },
    }));

    try {
      const result = await invoke<{ success: boolean; message: string }>("delete_stt_model", {
        req: {
          api_key: settings.apiKey || "",
          whisper_api_key: settings.whisperApiKey || null,
          whisper_endpoint: getLocalModelEndpoint(model),
          local_models_dir: localModelsDir || null,
          whisper_model: model.model,
        },
      });

      setLocalModelActionStates((prev) => ({
        ...prev,
        [model.id]: {
          status: result.success ? "success" : "error",
          message: result.success ? "" : result.message,
        },
      }));
      updateLocalModelCache(model.id, {
        status: result.success ? "not_downloaded" : "error",
        message: result.success ? undefined : result.message,
        downloadedAt: undefined,
        lastCheckedAt: new Date().toISOString(),
      });

      if (result.success) {
        setLocalInstalledModels((prev) => prev.filter((id) => id !== model.model));
        await refreshLocalInstalledModels();
        toast.success(t("modelsExtra.local.deletedToast", { name: model.name }));
      } else {
        toast.error(t("models.common.delete"), { description: result.message });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setLocalModelActionStates((prev) => ({
        ...prev,
        [model.id]: { status: "error", message },
      }));
      updateLocalModelCache(model.id, {
        status: "error",
        message,
        lastCheckedAt: new Date().toISOString(),
      });
      toast.error(t("models.common.delete"), { description: message });
    }
  };

  const handleInstallLocalTranslator = async (component: LocalOtherComponent) => {
    setLocalModelActionStates((prev) => ({
      ...prev,
      [component.id]: {
        status: "installing",
        message: t("models.install.preparingRuntime"),
        progress: 0,
      },
    }));
    updateLocalModelCache(component.id, {
      status: "downloading",
      message: t("models.install.preparingRuntime"),
    });

    try {
      const result = await invoke<{ success: boolean; message: string }>(
        "download_local_translator",
        {
          req: { provider: component.id },
        },
      );
      setLocalModelActionStates((prev) => ({
        ...prev,
        [component.id]: {
          status: result.success ? "success" : "error",
          message: result.success ? "" : result.message,
        },
      }));
      updateLocalModelCache(component.id, {
        status: result.success ? "downloaded" : "error",
        message: result.success ? undefined : result.message,
        downloadedAt: result.success ? new Date().toISOString() : undefined,
        lastCheckedAt: new Date().toISOString(),
      });
      await refreshLocalTranslators();
      if (result.success) {
        toast.success(t("modelsExtra.local.downloadedToast", { name: component.name }));
      } else {
        toast.error(t("modelsExtra.local.downloadFailed"), {
          description: result.message,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setLocalModelActionStates((prev) => ({
        ...prev,
        [component.id]: { status: "error", message },
      }));
      updateLocalModelCache(component.id, {
        status: "error",
        message,
        lastCheckedAt: new Date().toISOString(),
      });
      await refreshLocalTranslators();
      toast.error(t("modelsExtra.local.downloadFailed"), { description: message });
    }
  };

  const handleDeleteLocalTranslator = async (component: LocalOtherComponent) => {
    setLocalModelActionStates((prev) => ({
      ...prev,
      [component.id]: {
        status: "deleting",
        message: t("models.delete.removingFile"),
      },
    }));

    try {
      const result = await invoke<{ success: boolean; message: string }>(
        "delete_local_translator",
        {
          req: { provider: component.id },
        },
      );
      setLocalModelActionStates((prev) => ({
        ...prev,
        [component.id]: {
          status: result.success ? "success" : "error",
          message: result.success ? "" : result.message,
        },
      }));
      updateLocalModelCache(component.id, {
        status: result.success ? "not_downloaded" : "error",
        message: result.success ? undefined : result.message,
        downloadedAt: undefined,
        lastCheckedAt: new Date().toISOString(),
      });
      if (
        result.success &&
        (settings.translation.selectionLocalTranslatorProvider === component.id ||
          (component.id === "nllb-200" &&
            settings.translation.selectionLocalTranslatorProvider === "trad"))
      ) {
        handleSelectLocalTranslator(component, false);
      }
      await refreshLocalTranslators();
      if (result.success) {
        toast.success(t("modelsExtra.translation.deletedToast", { name: component.name }));
      } else {
        toast.error(t("models.common.delete"), { description: result.message });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setLocalModelActionStates((prev) => ({
        ...prev,
        [component.id]: { status: "error", message },
      }));
      updateLocalModelCache(component.id, {
        status: "error",
        message,
        lastCheckedAt: new Date().toISOString(),
      });
      await refreshLocalTranslators();
      toast.error(t("models.common.delete"), { description: message });
    }
  };

  const renderModeStrip = ({
    activeMode,
    visibleMode,
    activeLabel,
    onUse,
    useLabel,
    hint,
  }: {
    activeMode: ModelMode;
    visibleMode: ModelMode;
    activeLabel: string;
    onUse?: () => void;
    useLabel: string;
    hint?: string;
  }): ReactElement => {
    if (visibleMode === activeMode) {
      return (
        <div className="models-active">
          <span className="models-active__dot" aria-hidden="true" />
          <span>{t("modelsExtra.mode.active", { model: activeLabel })}</span>
        </div>
      );
    }

    return (
      <div className="models-viewing">
        <span className="models-viewing__dot" aria-hidden="true" />
        <span>{t("modelsExtra.mode.viewingActive", { model: activeLabel })}</span>
        {onUse ? (
          <Button className="models-viewing__action" onClick={onUse}>
            {useLabel}
          </Button>
        ) : (
          <span className="models-viewing__action models-field__hint">{hint}</span>
        )}
      </div>
    );
  };

  const renderApiAdapterRow = (adapter: ApiAdapterOption, index: number): ReactElement => {
    const isExpanded = expandedApiAdapter === adapter.id;
    const values = getApiAdapterValues(adapter);
    const status = getAdapterStatus(adapter);
    const selectedModelOption = getApiAdapterModelOption(adapter, values.model);
    const modelSelectValue = selectedModelOption?.id || CUSTOM_API_MODEL_VALUE;
    const canSelect = Boolean(values.apiKey.trim()) && Boolean(values.model.trim());
    const isTesting = status.status === "testing";
    const savedModelRussian = selectedModelOption?.russian === true;
    const badges: Array<{ label: string; highlight?: boolean; muted?: boolean; title?: string }> =
      [];
    if (adapter.recommended) {
      badges.push({
        label: t("modelsExtra.api.recommended"),
        highlight: true,
      });
    }
    if (savedModelRussian) {
      badges.push({
        label: t("modelsExtra.api.ru"),
        muted: true,
        title: t("modelsExtra.ru.ready"),
      });
    }
    if (selectedModelOption?.supportsStreaming) {
      badges.push({
        label: t("modelsExtra.api.streaming"),
        muted: true,
      });
    }

    return (
      <ModelRow
        key={adapter.id}
        initials={adapter.initials}
        logoHints={[adapter.id]}
        name={adapter.name}
        description={t(API_ADAPTER_DESCRIPTION_KEYS[adapter.id])}
        badges={badges}
        meta={values.model || undefined}
        statusLabel={status.label}
        statusColor={status.color}
        statusTitle={status.message || undefined}
        expanded={isExpanded}
        onToggle={() => setExpandedApiAdapter(isExpanded ? null : adapter.id)}
        disclosureLabel={t(isExpanded ? "mainTab.collapse" : "mainTab.expand")}
        revealIndex={index}
        sideActions={
          canSelect && status.canLiveTest ? (
            <Button
              className="models-quick-icon"
              aria-label={`${t("modelsExtra.api.action.test")}: ${adapter.name}`}
              title={t("modelsExtra.api.action.test")}
              disabled={isTesting}
              onClick={() => void handleApiAdapterTest(adapter)}
            >
              {isTesting ? <Spinner size={14} /> : <IconBolt size={14} stroke={2.2} />}
            </Button>
          ) : null
        }
        notice={
          status.message
            ? { message: status.message, tone: "error" }
            : adapter.legacy
              ? { message: t("modelsExtra.api.legacyHint"), tone: "neutral" }
              : adapter.realtimeOnly
                ? { message: t("modelsExtra.api.realtimeOnly"), tone: "neutral" }
                : undefined
        }
        actions={
          <>
            {status.isSelected ? (
              <Badge variant="success">
                <IconCheck size={14} stroke={2.5} />
                {t("modelsExtra.api.status.selected")}
              </Badge>
            ) : (
              <Button onClick={() => handleSelectApiAdapter(adapter)} disabled={!canSelect}>
                <IconCheck size={14} stroke={2.5} />
                {t("modelsExtra.api.action.use")}
              </Button>
            )}
            <Button
              variant="primary"
              onClick={() => void handleApiAdapterTest(adapter)}
              disabled={isTesting || !canSelect}
            >
              {isTesting ? (
                <>
                  <Spinner size={14} />
                  {t("modelsExtra.api.action.testing")}
                </>
              ) : (
                <>
                  <IconBolt size={14} stroke={2.2} />
                  {status.canLiveTest
                    ? t("modelsExtra.api.action.test")
                    : t("models.test.saveButton")}
                </>
              )}
            </Button>
          </>
        }
      >
        <div className="models-field">
          <span className="models-field__label">{t("models.field.apiKey")}</span>
          <div className="models-field__control">
            <SecureField
              value={values.apiKey}
              onChange={(event) =>
                updateApiAdapterValues(adapter, {
                  apiKey: event.target.value,
                })
              }
              placeholder="API key"
              spellCheck={false}
              className="ui-textfield--mono"
            />
          </div>
        </div>

        <div className="models-field">
          <span className="models-field__label">{t("modelsExtra.text.model")}</span>
          <div className="models-field__control">
            <div className="models-field__stack">
              <SelectMenu
                value={modelSelectValue}
                options={[
                  ...adapter.models.map((modelOption) => ({
                    value: modelOption.id,
                    label: modelOption.id,
                    description:
                      [
                        modelOption.russian ? t("modelsExtra.api.ru") : null,
                        modelOption.supportsStreaming ? t("modelsExtra.api.streaming") : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || undefined,
                  })),
                  {
                    value: CUSTOM_API_MODEL_VALUE,
                    label: t("modelsExtra.api.customModel"),
                  },
                ]}
                onChange={(value) => {
                  updateApiAdapterValues(adapter, {
                    model: value === CUSTOM_API_MODEL_VALUE ? "" : value,
                  });
                }}
                ariaLabel={t("modelsExtra.text.model")}
              />
              {modelSelectValue === CUSTOM_API_MODEL_VALUE ? (
                <TextField
                  value={values.model}
                  onChange={(event) =>
                    updateApiAdapterValues(adapter, {
                      model: event.currentTarget.value,
                    })
                  }
                  placeholder={t("models.field.customModelPlaceholder")}
                  aria-label={t("models.field.customModelPlaceholder")}
                  spellCheck={false}
                  className="ui-textfield--mono"
                />
              ) : null}
            </div>
            <span className="models-field__hint">
              {t("modelsExtra.api.modelHint", { model: adapter.recommendedModel })}
            </span>
          </div>
        </div>

        <div className="models-field">
          <span className="models-field__label">{t("models.field.host")}</span>
          <div className="models-field__control">
            <TextField
              type="url"
              value={values.endpoint}
              onChange={(event) =>
                updateApiAdapterValues(adapter, {
                  endpoint: event.target.value,
                })
              }
              placeholder={
                adapter.defaultEndpoint
                  ? t("modelsExtra.api.defaultHost", { endpoint: adapter.defaultEndpoint })
                  : t("models.field.hostPlaceholder")
              }
              spellCheck={false}
              className="ui-textfield--mono"
            />
            {values.endpoint.trim() ? (
              <Button
                onClick={() =>
                  updateApiAdapterValues(adapter, {
                    endpoint: "",
                  })
                }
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
  };

  const renderLocalModelRow = (model: LocalModelOption, index: number): ReactElement => {
    const modelStatus = getLocalModelStatus(model);
    const modelActionState = localModelActionStates[model.id];
    const isRuntimeReady = modelStatus.status !== "unsupported" && model.runtimeReady === true;
    const isDownloaded = modelStatus.isInstalled;
    const isModelBusy = modelStatus.status === "installing" || modelStatus.status === "deleting";
    const isInstallDisabled = isModelBusy || !isRuntimeReady;
    const canSelect = isRuntimeReady && modelStatus.isInstalled;
    const downloadProgress =
      modelStatus.status === "installing" ? modelActionState?.progress : undefined;
    const downloadedLabel = formatLocalDownloadBytes(modelActionState?.downloadedBytes, {
      showZero: Boolean(modelActionState?.totalBytes),
    });
    const totalLabel = formatLocalDownloadBytes(modelActionState?.totalBytes);
    const storageLabel = getLocalModelStorageLabel(model);
    const isExpanded = expandedLocalModel === model.id || modelStatus.status === "installing";
    const badges: Array<{ label: string; highlight?: boolean; muted?: boolean }> = [];
    if (model.recommended) {
      badges.push({ label: t("modelsExtra.local.recommended"), highlight: true });
    }
    if (model.russian) {
      badges.push({ label: t("modelsExtra.local.ru"), muted: true });
    }
    if (model.supportsStreaming) {
      badges.push({ label: t("modelsExtra.local.streaming"), muted: true });
    }

    return (
      <ModelRow
        key={model.id}
        initials={model.initials}
        logoHints={[model.engineLabel, model.model]}
        name={model.name}
        description={t(LOCAL_MODEL_DESCRIPTION_KEYS[model.id])}
        badges={badges}
        meta={`${storageLabel} · ${translateLanguageValue(model.languageLabel)}`}
        statusLabel={modelStatus.label}
        statusColor={modelStatus.color}
        statusTitle={modelStatus.message || undefined}
        expanded={isExpanded}
        onToggle={() => setExpandedLocalModel(isExpanded ? null : model.id)}
        disclosureLabel={t(isExpanded ? "mainTab.collapse" : "mainTab.expand")}
        revealIndex={index}
        sideActions={
          isModelBusy ? (
            modelStatus.status === "installing" ? (
              <Button
                className="models-quick-icon"
                aria-label={t("models.common.cancel")}
                title={t("models.common.cancel")}
                onClick={() => void handleCancelLocalSttDownload(model)}
              >
                <IconX size={14} stroke={2.2} />
              </Button>
            ) : (
              <span className="models-quick-spinner">
                <Spinner size={14} />
              </span>
            )
          ) : (
            <>
              {canSelect && !modelStatus.isSelected ? (
                <Button
                  className="models-quick-icon"
                  aria-label={`${t("modelsExtra.local.select")}: ${model.name}`}
                  title={t("modelsExtra.local.select")}
                  onClick={() => handleSelectLocalModel(model)}
                >
                  <IconCheck size={14} stroke={2.5} />
                </Button>
              ) : null}
              {isDownloaded ? (
                <Button
                  className="models-quick-icon"
                  aria-label={`${t("modelsExtra.local.delete")}: ${model.name}`}
                  title={t("modelsExtra.local.delete")}
                  onClick={() => setPendingDeleteModel(model)}
                >
                  <IconTrash size={14} stroke={2.2} />
                </Button>
              ) : (
                <Button
                  className="models-quick-icon"
                  aria-label={`${t("modelsExtra.local.download")}: ${model.name}`}
                  title={
                    isRuntimeReady
                      ? t("modelsExtra.local.download")
                      : t("modelsExtra.local.unavailable")
                  }
                  disabled={isInstallDisabled}
                  onClick={() => void handleInstallLocalSttModel(model)}
                >
                  <IconDownload size={14} stroke={2.2} />
                </Button>
              )}
            </>
          )
        }
        notice={
          model.legacy &&
          (modelStatus.isInstalled || settings.localModels?.[model.id]?.status === "downloaded") &&
          modelStatus.status !== "error"
            ? { message: t("models.local.legacyHint"), tone: "neutral" }
            : modelStatus.message &&
                modelStatus.status !== "installing" &&
                modelStatus.status !== "installed" &&
                modelStatus.status !== "selected"
              ? {
                  message: modelStatus.message,
                  tone: modelStatus.status === "error" ? "error" : "neutral",
                }
              : undefined
        }
        progress={
          modelStatus.status === "installing"
            ? {
                message: modelActionState?.message || t("models.download.loading"),
                percent: downloadProgress,
                valueLabel: downloadedLabel || t("models.download.preparing"),
                downloadedLabel,
                totalLabel,
                totalTemplate: totalLabel
                  ? t("models.download.of", { total: totalLabel })
                  : undefined,
              }
            : undefined
        }
        stats={localModelStats(model)}
        actions={
          <>
            {modelStatus.isSelected ? (
              <ModelRowStatusNote checked color="var(--success)">
                {t("models.connection.usedForRecognition")}
              </ModelRowStatusNote>
            ) : null}
            {canSelect && !modelStatus.isSelected ? (
              <Button onClick={() => handleSelectLocalModel(model)}>
                <IconCheck size={14} stroke={2.5} />
                {t("modelsExtra.local.select")}
              </Button>
            ) : null}
            {!isModelBusy ? (
              <Button
                variant={isDownloaded || isInstallDisabled ? "default" : "primary"}
                onClick={() => {
                  if (isDownloaded) {
                    setPendingDeleteModel(model);
                    return;
                  }

                  void handleInstallLocalSttModel(model);
                }}
                disabled={isInstallDisabled}
              >
                {isDownloaded ? (
                  <>
                    <IconTrash size={14} stroke={2.2} />
                    {t("modelsExtra.local.delete")}
                  </>
                ) : (
                  <>
                    <IconDownload size={14} stroke={2.2} />
                    {isRuntimeReady
                      ? t("modelsExtra.local.download")
                      : t("models.common.unavailable")}
                  </>
                )}
              </Button>
            ) : null}
          </>
        }
      />
    );
  };

  const renderLocalTranslatorRow = (
    component: LocalOtherComponent,
    index: number,
  ): ReactElement => {
    const componentStatus = getLocalOtherStatus(component);
    const actionState = localModelActionStates[component.id];
    const isBusy = componentStatus.status === "installing" || componentStatus.status === "deleting";
    const isExpanded = expandedLocalOtherComponent === component.id || isBusy;

    return (
      <ModelRow
        key={component.id}
        initials={component.initials}
        logoHints={[component.id]}
        name={component.name}
        description={t(component.descriptionKey)}
        meta={`${component.size} · ${component.languageLabel}`}
        statusLabel={componentStatus.label}
        statusColor={componentStatus.color}
        statusTitle={componentStatus.message || undefined}
        expanded={isExpanded}
        onToggle={() => setExpandedLocalOtherComponent(isExpanded ? null : component.id)}
        disclosureLabel={t(isExpanded ? "mainTab.collapse" : "mainTab.expand")}
        revealIndex={index}
        progress={
          componentStatus.status === "installing"
            ? {
                message: actionState?.message || t("models.install.preparingRuntime"),
                percent: actionState?.progress,
                valueLabel: t("models.download.preparing"),
              }
            : undefined
        }
        stats={localModelStats(component)}
        actions={
          <>
            {componentStatus.message && componentStatus.status !== "installed" ? (
              <span className="models-actions__leading models-field__hint">
                {componentStatus.message}
              </span>
            ) : null}
            {!isBusy && componentStatus.isInstalled ? (
              <Button
                onClick={() => handleSelectLocalTranslator(component, !componentStatus.isSelected)}
              >
                {componentStatus.isSelected ? (
                  <>
                    <IconX size={14} stroke={2.2} />
                    {t("models.localOther.cancelSelection")}
                  </>
                ) : (
                  <>
                    <IconCheck size={14} stroke={2.5} />
                    {t("models.localOther.select")}
                  </>
                )}
              </Button>
            ) : null}
            {!isBusy && (!componentStatus.isInstalled || componentStatus.canDelete) ? (
              <Button
                variant={componentStatus.isInstalled ? "destructive" : "primary"}
                onClick={() => {
                  if (componentStatus.isInstalled) {
                    void handleDeleteLocalTranslator(component);
                    return;
                  }

                  void handleInstallLocalTranslator(component);
                }}
              >
                {componentStatus.isInstalled ? (
                  <>
                    <IconTrash size={14} stroke={2.2} />
                    {t("modelsExtra.translation.delete")}
                  </>
                ) : (
                  <>
                    <IconDownload size={14} stroke={2.2} />
                    {t("modelsExtra.translation.download")}
                  </>
                )}
              </Button>
            ) : null}
          </>
        }
      />
    );
  };

  return (
    <div className="ui-tab models-page">
      <header className="models-page__header">
        <h1 className="models-page__title">{t("modelsExtra.page.title")}</h1>
        <p className="models-page__desc">{t("modelsExtra.page.desc")}</p>
      </header>

      {/* ── 1. Recognition (STT) ─────────────────────────── */}
      <section className="models-section" aria-labelledby="models-recognition-title">
        <div className="models-section__head">
          <div className="models-section__title-block">
            <h2 id="models-recognition-title" className="models-section__title">
              {t("modelsExtra.section.recognition.title")}
            </h2>
            <p className="models-section__desc">{t("modelsExtra.section.recognition.desc")}</p>
          </div>
          <div className="models-section__control">
            <SegmentedControl
              value={visibleSttMode}
              options={modeOptions.map(({ id, label }) => ({ value: id, label }))}
              onChange={handleSttModeChange}
              ariaLabel={t("modelsExtra.section.recognition.title")}
            />
          </div>
        </div>

        {renderModeStrip({
          activeMode: activeSttMode,
          visibleMode: visibleSttMode,
          activeLabel: activeSttModelLabel,
          onUse: isSttApiMode ? handleSelectApiMode : handleSelectLocalMode,
          useLabel: isSttApiMode ? t("modelsExtra.mode.useApi") : t("modelsExtra.mode.useLocal"),
        })}

        {isSttApiMode ? (
          <>
            <div className="models-rows">
              {API_ADAPTERS.map((adapter, index) => renderApiAdapterRow(adapter, index))}
            </div>
            <Collapsible.Root
              open={providersOpen}
              onOpenChange={(open) => setAllProvidersOpen(open)}
            >
              <div className="models-group">
                <Collapsible.Trigger className="models-group__trigger">
                  <span className="models-group__title">{t("modelsExtra.api.all")}</span>
                  <span className="models-group__meta">
                    {t("modelsExtra.api.allCount", { count: LEGACY_API_ADAPTERS.length })}
                  </span>
                  <span className="models-group__spacer" />
                  <ModelCardDisclosureButton expanded={providersOpen} />
                </Collapsible.Trigger>
                <Collapsible.Content>
                  <div className="models-group__body">
                    <div className="models-rows models-rows--nested">
                      {LEGACY_API_ADAPTERS.map((adapter, index) =>
                        renderApiAdapterRow(adapter, index),
                      )}
                    </div>
                  </div>
                </Collapsible.Content>
              </div>
            </Collapsible.Root>
          </>
        ) : (
          <>
            <div className="models-rows">
              {LOCAL_MODEL_OPTIONS.map((model, index) => renderLocalModelRow(model, index))}
            </div>
            <Collapsible.Root
              open={localCatalogOpen}
              onOpenChange={(open) => setAllLocalOpen(open)}
            >
              <div className="models-group">
                <Collapsible.Trigger className="models-group__trigger">
                  <span className="models-group__title">{t("modelsExtra.local.all")}</span>
                  <span className="models-group__meta">
                    {t("modelsExtra.local.allCount", {
                      count: LEGACY_LOCAL_MODEL_OPTIONS.length,
                    })}
                  </span>
                  {installedLocalModelBytes > 0 ? (
                    <span className="models-group__meta">
                      ·{" "}
                      {t("modelsExtra.local.installedSummary", {
                        count: Object.keys(installedModelBytes).length,
                        size: formatLocalDownloadBytes(installedLocalModelBytes),
                      })}
                    </span>
                  ) : null}
                  <span className="models-group__spacer" />
                  <ModelCardDisclosureButton expanded={localCatalogOpen} />
                </Collapsible.Trigger>
                <Collapsible.Content>
                  <div className="models-group__body">
                    <div className="models-rows models-rows--nested">
                      {LEGACY_LOCAL_MODEL_OPTIONS.map((model, index) =>
                        renderLocalModelRow(model, index),
                      )}
                    </div>
                  </div>
                </Collapsible.Content>
              </div>
            </Collapsible.Root>
          </>
        )}
      </section>

      {/* ── 2. Text processing (LLM) ─────────────────────── */}
      <section className="models-section" aria-labelledby="models-text-title">
        <div className="models-section__head">
          <div className="models-section__title-block">
            <h2 id="models-text-title" className="models-section__title">
              {t("modelsExtra.section.text.title")}
            </h2>
            <p className="models-section__desc">{t("modelsExtra.section.text.desc")}</p>
          </div>
          <div className="models-section__control">
            <SegmentedControl
              value={visibleTextMode}
              options={textModeOptions.map(({ id, label, needsAttention }) => ({
                value: id,
                label,
                needsAttention,
              }))}
              onChange={handleTextModeChange}
              ariaLabel={t("modelsExtra.section.text.title")}
            />
          </div>
        </div>

        {renderModeStrip({
          activeMode: activeTextMode,
          visibleMode: visibleTextMode,
          activeLabel: activeTextModelLabel,
          onUse: visibleTextMode === "api" ? handleSelectTextApiMode : undefined,
          useLabel: t("modelsExtra.mode.useApi"),
          hint: t("models.modeCommit.selectLocalHint"),
        })}

        {isTextApiMode ? (
          <TextModelCard settings={settings} update={update} />
        ) : (
          <Suspense fallback={<div className="models-empty">{t("models.download.loading")}</div>}>
            <LocalLlmModels settings={settings} update={update} />
          </Suspense>
        )}
      </section>

      {/* ── 3. Translation (collapsible, not a top-level tab) ── */}
      <Collapsible.Root open={translationOpen} onOpenChange={setTranslationOpen}>
        <section className="models-section" aria-labelledby="models-translation-title">
          <Collapsible.Trigger className="models-section__head models-section__trigger">
            <span className="models-section__title-block">
              <span id="models-translation-title" className="models-section__title">
                {t("modelsExtra.section.translation.title")}
              </span>
              <span className="models-section__desc">
                {t("modelsExtra.section.translation.desc")}
              </span>
            </span>
            <span className="models-section__control models-translation__meta">
              <Badge variant={activeTranslationAdapter ? "success" : "neutral"}>
                {activeTranslationAdapter
                  ? t("modelsExtra.section.translation.badgeOn")
                  : t("modelsExtra.section.translation.badgeOff")}
              </Badge>
              {activeTranslationAdapter ? (
                <span className="models-group__meta">{activeTranslationAdapter.name}</span>
              ) : null}
              <ModelCardDisclosureButton expanded={translationOpen} />
            </span>
          </Collapsible.Trigger>
          <Collapsible.Content>
            <RealtimeTranslationModels settings={settings} update={update} />
            <div className="models-subsection">
              <div className="models-subsection__head">
                <div className="models-subsection__title-block">
                  <div className="models-subsection__title">
                    {t("modelsExtra.translation.localModels")}
                  </div>
                  <div className="models-subsection__desc">
                    {t("modelsExtra.translation.localModelsDesc")}
                  </div>
                </div>
              </div>
              <div className="models-rows">
                {LOCAL_OTHER_COMPONENTS.map((component, index) =>
                  renderLocalTranslatorRow(component, index),
                )}
              </div>
            </div>
          </Collapsible.Content>
        </section>
      </Collapsible.Root>

      {pendingDeleteModel && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: modal scrim closes on click; keyboard users have the Escape handler and the dialog controls.
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-local-model-title"
          className="ui-modal-scrim"
          onClick={() => setPendingDeleteModel(null)}
        >
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: the click handler only stops propagation so clicks inside the dialog do not close it. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the click handler only stops propagation so clicks inside the dialog do not close it. */}
          <div
            className="ui-modal"
            style={{ width: "min(420px, 100%)", background: "var(--window-bg)" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div id="delete-local-model-title" className="ui-modal__title">
              {t("models.deleteDialog.title")}
            </div>
            <div className="ui-modal__body">
              {t("models.deleteDialog.body", {
                name: pendingDeleteModel.name,
              })}
            </div>
            <div className="ui-modal__actions">
              <Button onClick={() => setPendingDeleteModel(null)}>
                {t("models.common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleDeleteLocalSttModel(pendingDeleteModel)}
              >
                {t("models.common.delete")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
