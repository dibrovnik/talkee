import { type ReactElement, useEffect, useState } from "react";
import { useI18n } from "../../../../lib/i18n";
import {
  getHistory,
  type HistoryEntry,
  normalizeHistoryEntryFromStorage,
} from "../../../../lib/store";
import {
  parseVocabularyError,
  type VocabularyClient,
  type VocabularyState,
  vocabularySourceFingerprint,
} from "../../../../lib/vocabulary";
import { Button, FormRow, SelectMenu, TextField, Toggle } from "../../../../ui";
import { toast } from "../../../../ui/toast";
import type { CorrectionCapture } from "../../../widget/services/vocabularyCorrection";
import { VocabularyDialog } from "./VocabularyDialog";

const EMPTY_SOURCE = "none";

export interface CorrectionDialogProps {
  capture: CorrectionCapture;
  client: VocabularyClient;
  state: VocabularyState;
  close: () => void;
}

export function CorrectionDialog({
  capture,
  client,
  state,
  close,
}: CorrectionDialogProps): ReactElement {
  const { t } = useI18n();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [sourceId, setSourceId] = useState(capture.sourceId ?? "");
  const [variant, setVariant] = useState("");
  const [canonical, setCanonical] = useState("");
  const [domain, setDomain] = useState(state.config.activeDomain ?? "");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [context, setContext] = useState("");
  const [approve, setApprove] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void getHistory()
      .then((entries) => {
        if (alive)
          setHistory(
            entries
              .map(normalizeHistoryEntryFromStorage)
              .filter(
                (e) =>
                  (e.source ?? "voice") === "voice" &&
                  (!e.status || e.status === "completed") &&
                  !e.dictationTranslation &&
                  !e.errorMessage &&
                  e.raw.trim(),
              ),
          );
      })
      .catch(() => {
        if (alive) setError("Не удалось прочитать историю");
      });
    return () => {
      alive = false;
    };
  }, []);
  const source = history.find((e) => e.id === sourceId);
  const before =
    source?.preVocabularyText ??
    (!source?.personalization && source?.cleaned !== source?.raw ? source?.cleaned : "") ??
    "";
  const save = async (addRule: boolean): Promise<void> => {
    if (!source || !variant.trim() || !canonical.trim()) {
      setError("Выберите исходную запись и подтвердите конкретную пару");
      return;
    }
    if (!source.raw.includes(variant) && !before.includes(variant)) {
      setError("Ошибочный фрагмент отсутствует в исходнике. Уточните пару вручную.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await client.saveCorrection(state.revision, {
        sourceId,
        sourceFingerprint: await vocabularySourceFingerprint(source.raw, before),
        sourceVariant: variant,
        canonical,
        language: "any",
        category: "other",
        scope: domain.trim() ? { domain: domain.trim() } : { global: true },
        caseSensitive,
        contextWords: context
          .split(",")
          .map((word) => word.trim())
          .filter(Boolean),
        addRule,
      });
      toast.success(t("filtersExtra.correctionSaved"));
      close();
    } catch (raw) {
      const message = parseVocabularyError(raw).message;
      setError(message);
      toast.error(t("filtersExtra.correctionFailed"), { description: message });
    } finally {
      setSaving(false);
    }
  };
  return (
    <VocabularyDialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      wide
      title="Запомнить исправление"
      description="Недавняя вставка — только подсказка. Подтвердите, что исправление относится к выбранной диктовке."
    >
      <form
        className="ui-dialog-form"
        aria-label="Запомнить исправление"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
      >
        <div className="ui-form-group ui-form-group--flat">
          {capture.text && (
            <div className="ui-flat-block">
              <span className="ui-flat-block__meta">Выделенная исправленная фраза</span>
              <p className="ui-dialog-note">{capture.text}</p>
            </div>
          )}
          <FormRow
            label="Исходная диктовка"
            control={
              <SelectMenu
                className="ui-select-field"
                value={sourceId || EMPTY_SOURCE}
                ariaLabel="Исходная диктовка"
                placeholder="Выберите запись…"
                options={[
                  { value: EMPTY_SOURCE, label: "Выберите запись…" },
                  ...history.map((entry) => ({
                    value: entry.id,
                    label: `${new Date(entry.timestamp).toLocaleString()} · ${entry.raw.slice(0, 80)}`,
                  })),
                ]}
                onChange={(value) => {
                  setSourceId(value === EMPTY_SOURCE ? "" : value);
                  setApprove(false);
                }}
              />
            }
          />
          {source && (
            <div className="ui-flat-block">
              <p className="ui-dialog-note" style={{ whiteSpace: "pre-wrap" }}>
                {source.raw}
                {before && `\nДо словаря: ${before}`}
              </p>
            </div>
          )}
          <FormRow
            label="Ошибочный фрагмент"
            control={
              <TextField
                aria-label="Ошибочный фрагмент"
                value={variant}
                maxLength={64}
                onChange={(e) => {
                  setVariant(e.target.value);
                  setApprove(false);
                }}
              />
            }
          />
          <FormRow
            label="Правильное написание"
            control={
              <TextField
                aria-label="Правильное написание"
                value={canonical}
                maxLength={64}
                onChange={(e) => {
                  setCanonical(e.target.value);
                  setApprove(false);
                }}
              />
            }
          />
          <FormRow
            label="Область (пусто — общий словарь)"
            control={
              <TextField
                aria-label="Область исправления"
                value={domain}
                maxLength={64}
                onChange={(e) => {
                  setDomain(e.target.value);
                  setApprove(false);
                }}
              />
            }
          />
          <FormRow
            label="Слова контекста через запятую"
            control={
              <TextField
                aria-label="Контекст исправления"
                value={context}
                onChange={(e) => {
                  setContext(e.target.value);
                  setApprove(false);
                }}
              />
            }
          />
          <FormRow
            label="Учитывать регистр"
            control={
              <Toggle
                ariaLabel="Учитывать регистр исправления"
                checked={caseSensitive}
                onChange={(next) => {
                  setCaseSensitive(next);
                  setApprove(false);
                }}
              />
            }
          />
          <FormRow
            label="Разрешить эту замену в указанной области"
            control={
              <Toggle
                ariaLabel="Разрешить замену исправления"
                checked={approve}
                onChange={setApprove}
              />
            }
          />
        </div>
        {error && (
          <div className="ui-callout ui-callout--error" role="alert">
            {error}
          </div>
        )}
        <div className="ui-dialog-actions">
          <Button onClick={close}>Отмена</Button>
          <Button type="submit" variant="primary" disabled={saving}>
            Сохранить пример
          </Button>
          <Button disabled={saving || !approve} onClick={() => void save(true)}>
            Сохранить и добавить правило
          </Button>
        </div>
      </form>
    </VocabularyDialog>
  );
}
