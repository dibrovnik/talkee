import { emit, listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../../../../styles/filters.css";
import { SETTINGS_UPDATED_EVENT } from "../../../../lib/hotkeyEvents";
import { useI18n } from "../../../../lib/i18n";
import { IconBook, IconPencil, IconPlus, IconTrash } from "../../../../lib/icons";
import { logError } from "../../../../lib/logger";
import { type AppSettings, getSettings } from "../../../../lib/store";
import {
  createDevelopmentStarter,
  type ImportPreview,
  type ImportSource,
  parseVocabularyError,
  type TermCategory,
  type TermInput,
  type VocabularyClient,
  type VocabularyConfigPatch,
  type VocabularyState,
  type VocabularyTerm,
  type VocabularyView,
  vocabularyClient,
} from "../../../../lib/vocabulary";
import {
  collectHintTerms,
  hintAdapterForBatch,
  selectVocabularyHints,
} from "../../../../lib/vocabularyHints";
import { Badge } from "../../../../ui/Badge";
import { Button } from "../../../../ui/Button";
import { FormRow } from "../../../../ui/FormRow";
import { FormSection } from "../../../../ui/FormSection";
import { SegmentedControl } from "../../../../ui/SegmentedControl";
import { SelectMenu } from "../../../../ui/SelectMenu";
import { TextField } from "../../../../ui/TextField";
import { Toggle } from "../../../../ui/Toggle";
import { Tooltip } from "../../../../ui/Tooltip";
import { toast } from "../../../../ui/toast";
import { resolveBatchTranscriptionModel } from "../../../widget/services/transcriptionModel";
import {
  CORRECTION_CAPTURE_EVENT,
  CORRECTION_DISMISS_EVENT,
  CORRECTION_PENDING_REQUEST_EVENT,
  type CorrectionCapture,
} from "../../../widget/services/vocabularyCorrection";
import { CorrectionDialog } from "./CorrectionDialog";
import { VocabularyAnalysisPanel } from "./VocabularyAnalysisPanel";
import { VocabularyCorrectionHotkey } from "./VocabularyCorrectionHotkey";
import { VocabularyDialog } from "./VocabularyDialog";
import { VocabularyEditor } from "./VocabularyEditor";
import { VocabularyImportReview } from "./VocabularyImportReview";
import { VocabularySuggestions } from "./VocabularySuggestions";
import {
  activeRuleCount,
  filterTerms,
  listDomains,
  readySuggestionCount,
  TERM_CATEGORIES,
} from "./vocabularyView";

type VocabularyPane = "terms" | "suggestions" | "analysis";

interface ReviewTarget {
  source: ImportSource;
  text: string;
  preview: ImportPreview;
}

const JSON_FILTER = [{ name: "JSON", extensions: ["json"] }];

interface EditorTarget {
  termId: string | null;
  /** Term as it was when the editor opened; later updates never reset the draft. */
  initial: VocabularyTerm | null;
}

export interface VocabularyTabProps {
  client?: VocabularyClient;
  initialView?: VocabularyView | null;
  correctionSourceId?: string | null;
  onCorrectionClosed?: () => void;
}

export function VocabularyTab({
  client = vocabularyClient(),
  initialView = null,
  correctionSourceId = null,
  onCorrectionClosed,
}: VocabularyTabProps): ReactElement {
  const { t } = useI18n();
  const [view, setView] = useState<VocabularyView | null>(initialView);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [pane, setPane] = useState<VocabularyPane>("terms");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TermCategory | "all">("all");
  const [correction, setCorrection] = useState<CorrectionCapture | null>(null);
  const correctionRef = useRef<CorrectionCapture | null>(null);
  correctionRef.current = correction;
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [review, setReview] = useState<ReviewTarget | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    void getSettings()
      .then((next) => {
        if (alive) setSettings(next);
      })
      .catch(() => {});
    client
      .getView()
      .then((next) => {
        if (alive) setView(next);
      })
      .catch((error) => {
        if (!alive) return;
        const message = parseVocabularyError(error).message;
        setLoadError(message);
        logError("VOCABULARY", `load failed: ${parseVocabularyError(error).code}`);
      });
    const unsubscribe = client.subscribe((next) => {
      if (alive) setView(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [client]);

  useEffect(() => {
    if (correctionSourceId) {
      setPane("terms");
      setCorrection({ id: crypto.randomUUID(), text: "", sourceId: correctionSourceId });
    }
  }, [correctionSourceId]);
  useEffect(() => {
    let alive = true;
    const watching = listen<CorrectionCapture>(CORRECTION_CAPTURE_EVENT, ({ payload }) => {
      if (alive) {
        setPane("terms");
        setCorrection(payload);
      }
    });
    void watching.then(() => emit(CORRECTION_PENDING_REQUEST_EVENT)).catch(() => {});
    const settingsListener = listen(SETTINGS_UPDATED_EVENT, () => {
      void getSettings({ reload: true }).then((next) => {
        if (alive) setSettings(next);
      });
    });
    return () => {
      alive = false;
      void watching.then((stop) => stop());
      void settingsListener.then((stop) => stop());
      void emit(CORRECTION_DISMISS_EVENT, { id: correctionRef.current?.id });
    };
  }, []);
  const closeCorrection = (): void => {
    if (correction) void emit(CORRECTION_DISMISS_EVENT, { id: correction.id });
    setCorrection(null);
    onCorrectionClosed?.();
  };

  const state: VocabularyState | null = view?.status === "ready" ? view.state : null;
  const revision = state?.revision ?? 0;
  const hintSelection = settings
    ? selectVocabularyHints(
        collectHintTerms(state, settings.language),
        hintAdapterForBatch(settings.whisperEndpoint, resolveBatchTranscriptionModel(settings)),
      )
    : null;
  const pending = state ? readySuggestionCount(state) : 0;
  const domains = useMemo(
    () => (state ? listDomains(state.terms, [state.config.activeDomain]) : []),
    [state],
  );
  const visibleTerms = useMemo(
    () => (state ? filterTerms(state.terms, query, category) : []),
    [state, query, category],
  );

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setView(await client.getView({ refresh: true }));
    } catch (error) {
      setLoadError(parseVocabularyError(error).message);
    }
  }, [client]);

  const reportAction = async (error: unknown, operation: string): Promise<void> => {
    const parsed = parseVocabularyError(error);
    logError("VOCABULARY", `${operation} failed: ${parsed.code}`);
    if (parsed.code === "conflict" || parsed.code === "not_found") {
      toast.error(t("vocabulary.editor.conflict"));
      await refresh();
      return;
    }
    toast.error(t("vocabulary.saveError", { error: parsed.message }));
  };

  const updateConfig = async (patch: VocabularyConfigPatch): Promise<void> => {
    if (!state) return;
    try {
      setView(await client.updateConfig(state.revision, patch));
    } catch (error) {
      await reportAction(error, "update config");
    }
  };

  const reportPreviewError = (error: unknown, operation: string): void => {
    const parsed = parseVocabularyError(error);
    logError("VOCABULARY", `${operation} failed: ${parsed.code}`);
    toast.error(t("vocabulary.import.rejected", { error: parsed.message }));
  };

  const beginOverlay = (action: string): void => {
    returnFocusRef.current = action;
    setPendingDelete(null);
  };

  const restoreFocus = (): void => {
    const target = returnFocusRef.current;
    requestAnimationFrame(() => {
      if (target) {
        rootRef.current
          ?.querySelector<HTMLElement>(`[data-vocabulary-action="${CSS.escape(target)}"]`)
          ?.focus();
      }
    });
  };

  const openEditor = (term: VocabularyTerm | null): void => {
    beginOverlay(term ? `edit-${term.id}` : "add");
    setEditor({ termId: term?.id ?? null, initial: term });
  };

  const closeEditor = (): void => {
    setEditor(null);
    restoreFocus();
  };

  const openStarter = async (): Promise<void> => {
    beginOverlay("starter");
    const text = JSON.stringify(createDevelopmentStarter());
    try {
      setReview({ source: "starter", text, preview: await client.previewImport(text) });
    } catch (error) {
      reportPreviewError(error, "preview starter");
    }
  };

  const openImport = async (): Promise<void> => {
    beginOverlay("import");
    try {
      const path = await open({ multiple: false, filters: JSON_FILTER });
      if (typeof path !== "string") return;
      const { text, preview } = await client.previewImportFile(path);
      setReview({ source: "import", text, preview });
    } catch (error) {
      reportPreviewError(error, "preview import");
    }
  };

  const exportVocabulary = async (): Promise<void> => {
    try {
      const path = await save({
        defaultPath: t("vocabulary.export.fileName"),
        filters: JSON_FILTER,
      });
      if (!path) return;
      const count = await client.exportFile(path);
      toast.success(t("vocabulary.export.done", { count }));
    } catch (error) {
      await reportAction(error, "export");
    }
  };

  const closeReview = (next: VocabularyView | null): void => {
    const source = review?.source;
    setReview(null);
    if (next) {
      setView(next);
      if (source) toast.success(t("vocabulary.import.saved"));
    }
    restoreFocus();
  };

  const saveTerm = async (expectedRevision: number, input: TermInput): Promise<void> => {
    setView(await client.saveTerm(expectedRevision, input));
    toast.success(t("filtersExtra.termSaved"));
  };

  const confirmDelete = async (term: VocabularyTerm): Promise<void> => {
    if (!state) return;
    try {
      setView(await client.deleteTerm(state.revision, term.id));
      setPendingDelete(null);
      toast.success(t("filtersExtra.termDeleted"), { description: term.canonical });
    } catch (error) {
      await reportAction(error, "delete term");
    }
  };

  const editedTermExists = Boolean(
    editor?.termId && state?.terms.some((term) => term.id === editor.termId),
  );
  const pendingDeleteTerm = state?.terms.find((term) => term.id === pendingDelete) ?? null;

  return (
    <div className="ui-tab" ref={rootRef}>
      <div className="ui-page-header">
        <h2 className="ui-page-header__title">{t("vocabulary.page.title")}</h2>
        <div className="ui-page-header__desc">{t("vocabulary.page.desc")}</div>
      </div>

      {loadError && (
        <div className="ui-callout ui-callout--error" role="alert">
          {t("vocabulary.loadError", { error: loadError })}
        </div>
      )}

      {view?.status === "corrupt" && (
        <div className="ui-callout ui-callout--error" role="alert">
          <div className="ui-callout__title">{t("vocabulary.corrupt.title")}</div>
          {t("vocabulary.corrupt.desc", { reason: view.reason })}
        </div>
      )}

      {state && (
        <>
          <SegmentedControl
            ariaLabel={t("vocabulary.view.aria")}
            value={pane}
            options={[
              { value: "terms", label: t("vocabulary.view.terms") },
              {
                value: "suggestions",
                label:
                  pending > 0
                    ? t("vocabulary.view.suggestionsCount", { count: pending })
                    : t("vocabulary.view.suggestions"),
                needsAttention: pending > 0,
              },
              { value: "analysis", label: t("vocabulary.view.analysis") },
            ]}
            onChange={setPane}
          />

          <FormSection title={t("vocabulary.apply.section")}>
            {settings && <VocabularyCorrectionHotkey settings={settings} onApplied={setSettings} />}
            <FormRow
              label={t("vocabulary.apply.toggle")}
              description={t("vocabulary.apply.toggleDesc")}
              control={
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                  <Badge variant={state.config.enabled ? "success" : "neutral"}>
                    {t(
                      state.config.enabled
                        ? "vocabulary.apply.status.on"
                        : "vocabulary.apply.status.off",
                    )}
                  </Badge>
                  <Toggle
                    checked={state.config.enabled}
                    ariaLabel={t("vocabulary.apply.toggle")}
                    onChange={(enabled) => void updateConfig({ enabled })}
                  />
                </span>
              }
            />
            <FormRow
              label={t("vocabulary.apply.domain")}
              description={t("vocabulary.apply.domainDesc")}
              control={
                <SelectMenu
                  className="ui-select-field"
                  ariaLabel={t("vocabulary.apply.domain")}
                  value={state.config.activeDomain ?? ""}
                  options={[
                    { value: "", label: t("vocabulary.apply.globalOnly") },
                    ...domains.map((domain) => ({ value: domain, label: domain })),
                  ]}
                  onChange={(value) => void updateConfig({ activeDomain: value || null })}
                />
              }
            />
            <FormRow
              label={t("vocabulary.capability.label")}
              description={t("vocabulary.capability.desc")}
              control={
                <Badge>
                  {hintSelection?.adapter
                    ? t("vocabulary.capability.hintCount", {
                        count: hintSelection.terms.length,
                        omitted: hintSelection.omitted,
                      })
                    : t("vocabulary.capability.replacementsOnly")}
                </Badge>
              }
            />
            {pending > 0 && (
              <FormRow
                label={t("vocabulary.view.suggestions")}
                control={<Badge>{t("vocabulary.apply.pending", { count: pending })}</Badge>}
              />
            )}
          </FormSection>

          {pane === "terms" &&
            (state.terms.length === 0 ? (
              <div className="ui-empty-state">
                <div className="ui-empty-state__badge" aria-hidden="true">
                  <IconBook size={20} />
                </div>
                <div className="ui-empty-state__title">{t("vocabulary.empty.title")}</div>
                <p className="ui-empty-state__hint">{t("vocabulary.empty.desc")}</p>
                <div
                  style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}
                >
                  <Button
                    data-vocabulary-action="add"
                    variant="primary"
                    onClick={() => openEditor(null)}
                  >
                    {t("vocabulary.action.add")}
                  </Button>
                  <Button data-vocabulary-action="starter" onClick={() => void openStarter()}>
                    {t("vocabulary.action.starter")}
                  </Button>
                  <Button data-vocabulary-action="import" onClick={() => void openImport()}>
                    {t("vocabulary.action.import")}
                  </Button>
                  <Button onClick={() => setPane("analysis")}>
                    {t("vocabulary.action.analyze")}
                  </Button>
                </div>
              </div>
            ) : (
              <section className="ui-panel" aria-label={t("vocabulary.list.section")}>
                <div className="ui-panel__head">
                  <h3 className="ui-panel__title">{t("vocabulary.list.section")}</h3>
                  <div className="ui-panel__actions">
                    <Button
                      data-vocabulary-action="add"
                      variant="primary"
                      onClick={() => openEditor(null)}
                    >
                      <IconPlus size={14} aria-hidden="true" />
                      {t("vocabulary.action.add")}
                    </Button>
                  </div>
                </div>
                <div className="ui-toolbar">
                  <TextField
                    type="search"
                    aria-label={t("vocabulary.list.search")}
                    placeholder={t("vocabulary.list.search")}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <SelectMenu
                    ariaLabel={t("vocabulary.editor.category")}
                    value={category}
                    options={[
                      { value: "all", label: t("vocabulary.list.allCategories") },
                      ...TERM_CATEGORIES.map((value) => ({
                        value,
                        label: t(`vocabulary.category.${value}`),
                      })),
                    ]}
                    onChange={(value) => setCategory(value as TermCategory | "all")}
                  />
                </div>
                {visibleTerms.length === 0 ? (
                  <div className="ui-flat-empty">{t("vocabulary.list.noMatches")}</div>
                ) : (
                  <ul aria-label={t("vocabulary.list.section")} className="ui-flat-list">
                    {visibleTerms.map((term) => (
                      <TermRow
                        key={term.id}
                        term={term}
                        onEdit={() => openEditor(term)}
                        onAskDelete={() => setPendingDelete(term.id)}
                      />
                    ))}
                  </ul>
                )}
                <div className="ui-section-actions">
                  <Button
                    className="ui-section-actions__leading"
                    data-vocabulary-action="starter"
                    onClick={() => void openStarter()}
                  >
                    {t("vocabulary.action.starter")}
                  </Button>
                  <Button data-vocabulary-action="import" onClick={() => void openImport()}>
                    {t("vocabulary.action.import")}
                  </Button>
                  <Button onClick={() => void exportVocabulary()}>
                    {t("vocabulary.action.export")}
                  </Button>
                </div>
              </section>
            ))}

          {pane === "suggestions" && <VocabularySuggestions state={state} client={client} />}

          {pane === "analysis" && (
            <VocabularyAnalysisPanel state={state} client={client} settings={settings} />
          )}

          <VocabularyDialog
            open={Boolean(editor)}
            onOpenChange={(next) => {
              if (!next) closeEditor();
            }}
            wide
            title={t(editor?.termId ? "vocabulary.editor.editTitle" : "vocabulary.editor.newTitle")}
            description={t("vocabulary.editor.canonicalDesc")}
          >
            {editor ? (
              <VocabularyEditor
                key={editor.termId ?? "new"}
                term={editor.initial}
                activeDomain={state.config.activeDomain}
                currentRevision={revision}
                removedElsewhere={Boolean(editor.termId) && !editedTermExists}
                save={saveTerm}
                close={closeEditor}
              />
            ) : null}
          </VocabularyDialog>

          <VocabularyDialog
            open={Boolean(review)}
            onOpenChange={(next) => {
              if (!next) closeReview(null);
            }}
            wide
            title={t(
              review?.source === "starter" ? "vocabulary.starter.title" : "vocabulary.import.title",
            )}
            description={t(
              review?.source === "starter" ? "vocabulary.starter.desc" : "vocabulary.import.desc",
            )}
          >
            {review ? (
              <VocabularyImportReview
                key={`${review.source}-${review.preview.revision}`}
                client={client}
                source={review.source}
                text={review.text}
                preview={review.preview}
                onDone={closeReview}
              />
            ) : null}
          </VocabularyDialog>

          <VocabularyDialog
            open={Boolean(pendingDeleteTerm)}
            onOpenChange={(next) => {
              if (!next) setPendingDelete(null);
            }}
            title={t("filtersExtra.deleteTermTitle")}
            description={
              pendingDeleteTerm
                ? t("vocabulary.delete.confirm", {
                    term: pendingDeleteTerm.canonical,
                    count: pendingDeleteTerm.variants.length,
                  })
                : ""
            }
          >
            <div className="ui-dialog-actions">
              <Button onClick={() => setPendingDelete(null)}>
                {t("vocabulary.action.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  if (pendingDeleteTerm) void confirmDelete(pendingDeleteTerm);
                }}
              >
                {t("vocabulary.action.delete")}
              </Button>
            </div>
          </VocabularyDialog>

          {correction ? (
            <CorrectionDialog
              capture={correction}
              client={client}
              state={state}
              close={closeCorrection}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

interface TermRowProps {
  term: VocabularyTerm;
  onEdit: () => void;
  onAskDelete: () => void;
}

function TermRow({ term, onEdit, onAskDelete }: TermRowProps): ReactElement {
  const { t } = useI18n();
  const rules = activeRuleCount(term);
  const scope = term.scope.domain
    ? t("vocabulary.scope.domain", { domain: term.scope.domain })
    : t("vocabulary.scope.global");

  return (
    <li className="ui-flat-row">
      <div className="ui-flat-row__head">
        <div className="ui-flat-row__main">
          <div className="ui-flat-row__title">{term.canonical}</div>
          <div className="ui-flat-row__meta">
            <span>{t(`vocabulary.category.${term.category}`)}</span>
            <span className="ui-flat-row__dot" aria-hidden="true">
              ·
            </span>
            <span>{scope}</span>
            <span className="ui-flat-row__dot" aria-hidden="true">
              ·
            </span>
            <span>
              {rules > 0
                ? t("vocabulary.list.rules", { count: rules })
                : t("vocabulary.list.noRules")}
            </span>
            {!term.enabled && <Badge>{t("vocabulary.list.disabled")}</Badge>}
            {term.enabled && term.useAsHint && <Badge>{t("vocabulary.list.hint")}</Badge>}
          </div>
        </div>
        <div className="ui-flat-row__actions">
          <Tooltip content={t("vocabulary.action.edit")}>
            <Button
              data-vocabulary-action={`edit-${term.id}`}
              className="ui-icon-button"
              aria-label={`${t("vocabulary.action.edit")}: ${term.canonical}`}
              onClick={onEdit}
            >
              <IconPencil size={14} aria-hidden="true" />
            </Button>
          </Tooltip>
          <Tooltip content={t("vocabulary.action.delete")}>
            <Button
              className="ui-icon-button"
              aria-label={`${t("vocabulary.action.delete")}: ${term.canonical}`}
              onClick={onAskDelete}
            >
              <IconTrash size={14} aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
      </div>
    </li>
  );
}
