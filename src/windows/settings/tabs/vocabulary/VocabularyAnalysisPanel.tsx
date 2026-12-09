import { emit, listen } from "@tauri-apps/api/event";
import { type ReactElement, useEffect, useState } from "react";
import { useI18n } from "../../../../lib/i18n";
import type { AppSettings } from "../../../../lib/store";
import { resolveSummaryBackend } from "../../../../lib/summarize";
import {
  parseVocabularyError,
  type VocabularyClient,
  type VocabularyState,
} from "../../../../lib/vocabulary";
import { Badge } from "../../../../ui/Badge";
import { Button } from "../../../../ui/Button";
import { FormRow } from "../../../../ui/FormRow";
import { FormSection } from "../../../../ui/FormSection";
import { SelectMenu } from "../../../../ui/SelectMenu";
import { Spinner } from "../../../../ui/Spinner";
import { Toggle } from "../../../../ui/Toggle";
import { toast } from "../../../../ui/toast";
import {
  ANALYSIS_CANCEL_EVENT,
  ANALYSIS_PROGRESS_EVENT,
  ANALYSIS_REQUEST_EVENT,
  type AnalysisIdentity,
  type AnalysisProgress,
  analysisIdentity,
} from "../../../widget/services/vocabularyAnalysisCoordinator";
import { VocabularyDialog } from "./VocabularyDialog";

const STATUS_LABELS = {
  idle: "ожидание",
  preparing: "подготовка",
  running: "анализ",
  completed: "завершён",
  paused: "можно продолжить",
  cancelled: "отменён",
  failed: "ошибка",
  "needs-attention": "нужна проверка",
} as const;

export function VocabularyAnalysisPanel({
  state,
  client,
  settings,
}: {
  state: VocabularyState;
  client: VocabularyClient;
  settings: AppSettings | null;
}): ReactElement {
  const { t } = useI18n();
  const [identity, setIdentity] = useState<AnalysisIdentity | null>(null);
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmation, setConfirmation] = useState<"learning" | "full" | null>(null);
  useEffect(() => {
    let alive = true;
    if (settings)
      void analysisIdentity(settings)
        .then((next) => {
          if (alive) setIdentity(next);
        })
        .catch(() => {
          if (alive) setIdentity(null);
        });
    return () => {
      alive = false;
    };
  }, [settings]);
  useEffect(() => {
    const watching = listen<AnalysisProgress>(ANALYSIS_PROGRESS_EVENT, ({ payload }) => {
      setProgress(payload);
      if (payload.error) setError(payload.error);
    });
    return () => {
      void watching.then((stop) => stop());
    };
  }, []);
  const available = !!settings && !!resolveSummaryBackend(settings);
  const manualConsent =
    !identity?.remote || state.config.manualApiConsent?.fingerprint === identity.fingerprint;
  const periodicConsent =
    !identity?.remote || state.config.periodicApiConsent?.fingerprint === identity.fingerprint;
  const periodicAvailable =
    available && !!identity && (identity.remote || identity.managed) && periodicConsent;
  const active =
    progress?.status === "preparing" ||
    progress?.status === "running" ||
    state.lastJob?.status === "running";
  const mutate = async (action: () => Promise<unknown>): Promise<void> => {
    setPending(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      const message = parseVocabularyError(failure).message;
      setError(message);
      toast.error(t("filtersExtra.analysisFailed"), { description: message });
    } finally {
      setPending(false);
    }
  };
  const consent = (periodic: boolean, granted: boolean): void => {
    if (!identity) return;
    void mutate(() =>
      client.setConsent(
        state.revision,
        periodic,
        granted
          ? {
              fingerprint: identity.fingerprint,
              endpointLabel: identity.endpointLabel,
              model: identity.model,
              grantedAt: Date.now(),
            }
          : null,
      ),
    );
  };
  const request = (mode: "full" | "new" | "resume"): void => {
    setError("");
    setProgress({ status: "preparing", requests: 0, processed: 0, remaining: 0 });
    void emit(ANALYSIS_REQUEST_EVENT, { mode }).catch(() => {
      const message = "Не удалось запустить анализ";
      setError(message);
      toast.error(t("filtersExtra.analysisFailed"), { description: message });
    });
  };
  const statusText = progress
    ? "Состояние: " +
      STATUS_LABELS[progress.status] +
      " · запросов: " +
      progress.requests +
      " · обработано: " +
      progress.processed +
      " · осталось пакетов: " +
      progress.remaining
    : state.lastJob
      ? "Последний проход: " +
        state.lastJob.requests +
        " запросов, осталось пакетов: " +
        state.lastJob.remainingSources
      : "Анализ ещё не запускался";
  const clearLearning = async (full: boolean): Promise<void> => {
    await mutate(async () => {
      await client.clearLearning(state.revision, full);
      setConfirmation(null);
      toast.success(t(full ? "filtersExtra.vocabularyReset" : "filtersExtra.learningCleared"));
    });
  };
  return (
    <div className="ui-tab">
      <FormSection title="Анализ истории">
        <div className="ui-flat-block">
          <p className="ui-dialog-note">
            Предложения требуют вашей проверки. Обычная диктовка всегда имеет приоритет.
          </p>
        </div>
        <FormRow
          label="Текстовая модель"
          control={
            <span className="ui-form-hint">
              {available && identity
                ? `${identity.model} · ${identity.endpointLabel}`
                : "Не выбрана. Ручной словарь доступен."}
            </span>
          }
        />
        {identity?.remote && available && (
          <>
            <FormRow
              label="Разрешить ручной анализ через этот API"
              description={
                "Выбранному API будут переданы исходные расшифровки и текст до словаря из завершённой обычной диктовки. Провайдер может взимать плату. До 20 запросов за ручной проход, до 3 за периодический. " +
                identity.endpointLabel +
                " · " +
                identity.model
              }
              control={
                <Toggle
                  checked={manualConsent}
                  disabled={pending}
                  onChange={(value) => consent(false, value)}
                />
              }
            />
            <FormRow
              label="Разрешить периодический анализ через этот API"
              description="Отдельное разрешение. Смена endpoint или модели требует нового согласия."
              control={
                <Toggle
                  checked={periodicConsent}
                  disabled={pending}
                  onChange={(value) => consent(true, value)}
                />
              }
            />
          </>
        )}
        {available && identity && !identity.remote && !identity.managed && (
          <div className="ui-flat-block">
            <p className="ui-dialog-note">
              Адресная отмена этого локального сервера не подтверждена. Доступен только ручной
              анализ; после остановки сервер может продолжать вычисление.
            </p>
          </div>
        )}
        <FormRow
          label="Периодический анализ"
          description="При 10 новых записях или оставшемся пакете, после 30 секунд простоя."
          control={
            <SelectMenu
              value={state.config.analysisSchedule}
              ariaLabel="Периодический анализ"
              disabled={pending || (!periodicAvailable && state.config.analysisSchedule === "off")}
              options={[
                { value: "off", label: "Выключен" },
                ...(periodicAvailable
                  ? [
                      { value: "daily", label: "Раз в сутки" },
                      { value: "weekly", label: "Раз в неделю" },
                    ]
                  : []),
              ]}
              onChange={(value) =>
                void mutate(() =>
                  client.updateConfig(state.revision, {
                    analysisSchedule: value as "off" | "daily" | "weekly",
                  }),
                )
              }
            />
          }
        />
        <div className="ui-flat-block">
          <div className="ui-flat-block__head">
            {active ? <Spinner size={14} /> : null}
            <span className="ui-flat-block__title">Состояние анализа</span>
            {progress ? <Badge>{STATUS_LABELS[progress.status]}</Badge> : null}
          </div>
          <p className="ui-dialog-note" aria-live="polite">
            {statusText}
          </p>
          <div className="ui-section-actions">
            <Button
              disabled={!available || !manualConsent || active || pending}
              onClick={() => request("full")}
            >
              Вся история
            </Button>
            <Button
              disabled={!available || !manualConsent || active || pending}
              onClick={() => request("new")}
            >
              Новые записи
            </Button>
            <Button
              disabled={!available || !manualConsent || active || pending}
              onClick={() => request("resume")}
            >
              Продолжить
            </Button>
            {active && <Button onClick={() => void emit(ANALYSIS_CANCEL_EVENT)}>Остановить</Button>}
          </div>
        </div>
        {error && (
          <div className="ui-callout ui-callout--error" role="alert">
            {error}
          </div>
        )}
      </FormSection>

      <FormSection
        title="Данные обучения"
        footer="Очистка удалит примеры, предложения, отклонения и прогресс. Утверждённый словарь останется. Старую историю можно выбрать через «Вся история»."
      >
        <div className="ui-flat-block">
          <div className="ui-section-actions">
            <Button
              className="ui-section-actions__leading"
              disabled={pending}
              onClick={() => setConfirmation("learning")}
            >
              Очистить обучение…
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() => setConfirmation("full")}
            >
              Сбросить весь словарь…
            </Button>
          </div>
        </div>
      </FormSection>

      <VocabularyDialog
        open={Boolean(confirmation)}
        onOpenChange={(next) => {
          if (!next) setConfirmation(null);
        }}
        title={confirmation === "full" ? "Сбросить весь словарь?" : "Очистить данные обучения?"}
        description={
          confirmation === "full"
            ? "Удалить все термины, замены, примеры и согласия? Применение и расписание выключатся. История и статистика сохранятся."
            : "Удалить данные обучения? Утверждённые термины и замены сохранятся."
        }
      >
        <div className="ui-dialog-actions">
          <Button disabled={pending} onClick={() => setConfirmation(null)}>
            Отмена
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => {
              if (confirmation) void clearLearning(confirmation === "full");
            }}
          >
            Подтвердить удаление
          </Button>
        </div>
      </VocabularyDialog>
    </div>
  );
}
