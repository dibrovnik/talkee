import { Collapsible } from "@animate-ui/react/primitives/radix-ui/collapsible";
import * as AnimateDialog from "@animate-ui/react/primitives/radix-ui/dialog";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import "../../../../styles/filters.css";

import { useI18n } from "../../../../lib/i18n";
import {
  IconChevronDown,
  IconMessage,
  IconPencil,
  IconPlus,
  IconTrash,
} from "../../../../lib/icons";
import {
  type AppSettings,
  deletePrompt,
  listPromptsByKind,
  upsertPrompt,
} from "../../../../lib/store";
import { generatePromptText, isSummaryAvailable } from "../../../../lib/summarize";
import { Button } from "../../../../ui/Button";
import {
  quickDialogExit,
  quickDialogTransition,
  quickOverlayTransition,
} from "../../../../ui/dialogMotion";
import { FormRow } from "../../../../ui/FormRow";
import { SegmentedControl } from "../../../../ui/SegmentedControl";
import { TextField } from "../../../../ui/TextField";
import { toast } from "../../../../ui/toast";
import { OptionCard, OptionList } from "../OptionCard";

interface PromptEditorState {
  id?: string;
  name: string;
  prompt: string;
  temperature?: number;
}

type PromptFilter = "all" | "builtin" | "custom";

const CARD_TEXT_PREVIEW_LIMIT = 250;

/** Long prompt bodies expand inside the row with the Animate UI collapsible. */
function PromptBody({ text }: { text: string }): ReactElement {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const tooLong = text.length > CARD_TEXT_PREVIEW_LIMIT;
  if (!tooLong) {
    return <span style={{ whiteSpace: "pre-wrap" }}>{text}</span>;
  }
  const preview = `${text.slice(0, CARD_TEXT_PREVIEW_LIMIT).trimEnd()}…`;
  return (
    <Collapsible.Root
      open={expanded}
      onOpenChange={setExpanded}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {!expanded ? <span style={{ whiteSpace: "pre-wrap" }}>{preview}</span> : null}
      <Collapsible.Content>
        <span style={{ whiteSpace: "pre-wrap" }}>{text}</span>
      </Collapsible.Content>
      <Collapsible.Trigger className="ui-flat-expand">
        {expanded ? t("mainTab.collapse") : t("mainTab.expand")}
        <IconChevronDown size={12} stroke={2} aria-hidden="true" />
      </Collapsible.Trigger>
    </Collapsible.Root>
  );
}

function PromptDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
}): ReactElement {
  return (
    <AnimateDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimateDialog.Portal>
        <AnimateDialog.Overlay
          className="ui-dialog-overlay"
          transition={quickOverlayTransition}
          exitTransition={quickDialogExit}
        />
        <AnimateDialog.Content
          className="ui-dialog-content ui-dialog-content--wide"
          transition={quickDialogTransition}
          exitTransition={quickDialogExit}
        >
          <AnimateDialog.Title className="ui-dialog-title">{title}</AnimateDialog.Title>
          <AnimateDialog.Description className="ui-dialog-description">
            {description}
          </AnimateDialog.Description>
          {children}
        </AnimateDialog.Content>
      </AnimateDialog.Portal>
    </AnimateDialog.Root>
  );
}

/**
 * Constructor for the summary prompt library: list built-in + user presets,
 * create / edit / duplicate / delete user prompts, and pick the default one.
 */
function PromptLibrary({
  settings,
  onReload,
  update,
}: {
  settings: AppSettings;
  onReload: () => Promise<unknown>;
  update: (patch: Partial<AppSettings>) => void;
}): ReactElement {
  const { t } = useI18n();
  const [editor, setEditor] = useState<PromptEditorState | null>(null);
  const [filter, setFilter] = useState<PromptFilter>("all");
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const promptFieldRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow the prompt textarea to fit its content up to a cap, then scroll.
  const autoSizePromptField = (el: HTMLTextAreaElement | null): void => {
    if (!el) return;
    const MAX_HEIGHT = 440;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  };
  useEffect(() => {
    autoSizePromptField(promptFieldRef.current);
  }, [editor?.id, editor?.prompt]);

  const canGenerate = isSummaryAvailable(settings);
  const handleGenerate = async (): Promise<void> => {
    if (!editor || generating || (!editor.prompt.trim() && !editor.name.trim())) return;
    setGenerating(true);
    setError(null);
    try {
      // The title participates in forming the prompt (it states the goal).
      const generated = await generatePromptText(settings, {
        title: editor.name,
        draft: editor.prompt,
      });
      setEditor((cur) => (cur ? { ...cur, prompt: generated } : cur));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(t("filtersExtra.saveFailed"), { description: message });
    } finally {
      setGenerating(false);
    }
  };

  const summaryPrompts = listPromptsByKind(settings, "summary");
  const defaultId = settings.defaultSummaryPromptId;
  const selectedPreset = summaryPrompts.find((preset) => preset.id === defaultId);
  const selectedIsCustom = selectedPreset ? !selectedPreset.builtin : false;
  const filteredPrompts = summaryPrompts.filter((preset) => {
    if (filter === "all") return true;
    return filter === "builtin" ? Boolean(preset.builtin) : !preset.builtin;
  });

  const startNew = () => {
    setError(null);
    setEditor({ name: "", prompt: "" });
  };
  const startEditSelected = () => {
    if (!selectedPreset) return;
    setError(null);
    setEditor({
      id: selectedPreset.id,
      name: selectedPreset.name,
      prompt: selectedPreset.prompt,
      temperature: selectedPreset.temperature,
    });
  };

  const handleSave = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    if (!editor) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await upsertPrompt({
        id: editor.id,
        name: editor.name,
        kind: "summary",
        prompt: editor.prompt,
        temperature: editor.temperature,
      });
      await onReload();
      update({ defaultSummaryPromptId: saved.id });
      setEditor(null);
      toast.success(t("filtersExtra.promptSaved"), { description: saved.name });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(t("filtersExtra.saveFailed"), { description: message });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedPreset || selectedPreset.builtin) return;
    setBusyId(selectedPreset.id);
    setError(null);
    try {
      await deletePrompt(selectedPreset.id);
      await onReload();
      toast.success(t("filtersExtra.promptDeleted"), { description: selectedPreset.name });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(t("filtersExtra.saveFailed"), { description: message });
    } finally {
      setBusyId(null);
    }
  };

  const cannotGenerate = generating || (!editor?.prompt.trim() && !editor?.name.trim());

  return (
    <>
      <section className="ui-panel" aria-label={t("models.styleTab.prompts")}>
        <div className="ui-toolbar">
          <SegmentedControl
            ariaLabel={t("models.styleTab.prompts")}
            value={filter}
            options={[
              { value: "all", label: t("filtersExtra.promptAll") },
              { value: "builtin", label: t("filtersExtra.promptBuiltin") },
              { value: "custom", label: t("filtersExtra.promptCustom") },
            ]}
            onChange={setFilter}
          />
          <Button className="ui-toolbar__end" onClick={startNew}>
            <IconPlus size={14} aria-hidden="true" />
            {t("models.prompt.create")}
          </Button>
        </div>

        {filteredPrompts.length === 0 ? (
          <div className="ui-flat-empty">{t("models.prompt.libraryHint")}</div>
        ) : (
          <OptionList flat ariaLabel={t("models.styleTab.prompts")}>
            {filteredPrompts.map((preset) => {
              const active = preset.id === defaultId;

              return (
                <OptionCard
                  key={preset.id}
                  active={active}
                  icon={<IconMessage size={16} />}
                  title={preset.name}
                  description={<PromptBody text={preset.prompt} />}
                  onClick={() => update({ defaultSummaryPromptId: preset.id })}
                />
              );
            })}
          </OptionList>
        )}

        <div className="ui-section-actions">
          <span className="ui-panel__meta ui-section-actions__leading">
            {t("models.prompt.libraryHint")}
          </span>
          {selectedIsCustom && (
            <>
              <Button onClick={startEditSelected}>
                <IconPencil size={14} aria-hidden="true" />
                {t("models.common.edit")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleDeleteSelected()}
                disabled={busyId === selectedPreset?.id}
              >
                <IconTrash size={14} aria-hidden="true" />
                {t("models.common.delete")}
              </Button>
            </>
          )}
        </div>
      </section>

      {error && !editor && (
        <div className="ui-callout ui-callout--error" role="alert">
          {error}
        </div>
      )}

      <PromptDialog
        open={Boolean(editor)}
        onOpenChange={(next) => {
          if (!next && !saving) {
            setEditor(null);
            setError(null);
          }
        }}
        title={t(editor?.id ? "models.common.edit" : "models.prompt.create")}
        description={t("models.prompt.libraryHint")}
      >
        {editor ? (
          <form className="ui-dialog-form" onSubmit={(event) => void handleSave(event)}>
            <div className="ui-form-group ui-form-group--flat">
              <FormRow
                label={<label htmlFor="prompt-editor-name">{t("models.prompt.nameLabel")}</label>}
                control={
                  <TextField
                    id="prompt-editor-name"
                    value={editor.name}
                    onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                    placeholder={t("models.prompt.namePlaceholder")}
                    maxLength={80}
                  />
                }
              />
              <div className="ui-flat-block">
                <label className="ui-flat-block__meta" htmlFor="prompt-editor-text">
                  {t("models.prompt.promptLabel")}
                </label>
                <textarea
                  id="prompt-editor-text"
                  ref={promptFieldRef}
                  className="ui-textfield ui-textarea"
                  value={editor.prompt}
                  onChange={(e) => {
                    setEditor({ ...editor, prompt: e.target.value });
                    autoSizePromptField(e.target);
                  }}
                  placeholder={t("models.prompt.promptPlaceholder")}
                  style={{ minHeight: 120, overflowY: "hidden" }}
                />
              </div>
            </div>
            {error && (
              <div className="ui-callout ui-callout--error" role="alert">
                {error}
              </div>
            )}
            <div className="ui-dialog-actions">
              {canGenerate ? (
                <Button
                  className="ui-section-actions__leading"
                  onClick={() => void handleGenerate()}
                  disabled={cannotGenerate}
                >
                  {generating ? t("models.prompt.improving") : t("models.prompt.improve")}
                </Button>
              ) : (
                <span className="ui-section-actions__leading ui-form-hint">
                  {t("models.prompt.noModelHint")}
                </span>
              )}
              <Button
                onClick={() => {
                  setEditor(null);
                  setError(null);
                }}
                disabled={saving}
              >
                {t("models.common.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? t("models.prompt.saving") : t("models.prompt.save")}
              </Button>
            </div>
          </form>
        ) : null}
      </PromptDialog>
    </>
  );
}

export { PromptLibrary };
