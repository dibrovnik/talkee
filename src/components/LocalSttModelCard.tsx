import { Collapsible } from "@animate-ui/react/primitives/radix-ui/collapsible";
import type { CSSProperties, ReactElement, ReactNode } from "react";

import { type Icon, IconCheck, IconGauge, IconTargetArrow } from "../lib/icons";
import { Badge } from "../ui/Badge";
import { ProgressBar } from "../ui/ProgressBar";
import { ModelCardDisclosureButton } from "./ModelCardDisclosureButton";
import { ProviderLogo } from "./ProviderLogo";

export interface ModelRowBadge {
  label: string;
  title?: string;
  /** Inverted pill for the main recommendation. */
  highlight?: boolean;
  /** Utility badge such as RU or Streaming. */
  muted?: boolean;
}

export interface ModelRowStat {
  label: string;
  title: string;
  Icon: Icon;
}

export interface ModelRowProgress {
  message: string;
  percent?: number;
  valueLabel?: string;
  downloadedLabel?: string;
  totalLabel?: string;
  totalTemplate?: string;
}

export interface ModelRowNotice {
  message: string;
  tone: "neutral" | "error";
}

/**
 * One row of a model surface: logo tile, name, a single description line,
 * compact badges and the current status. The whole header is the Animate UI
 * Collapsible trigger; quick actions live next to it so they are never nested
 * inside the trigger button. No cards inside cards.
 */
export function ModelRow({
  initials,
  logoHints = [],
  name,
  description,
  badges = [],
  meta,
  statusLabel,
  statusColor,
  statusTitle,
  expanded,
  onToggle,
  disclosureLabel,
  revealIndex = 0,
  sideActions,
  notice,
  progress,
  stats,
  actions,
  children,
}: {
  initials: string;
  /** Extra strings used to resolve a brand mark (adapter id, engine, model). */
  logoHints?: Array<string | null | undefined>;
  name: string;
  description?: string;
  badges?: ModelRowBadge[];
  meta?: string;
  statusLabel: string;
  statusColor?: string;
  statusTitle?: string;
  expanded: boolean;
  onToggle: () => void;
  disclosureLabel?: string;
  revealIndex?: number;
  sideActions?: ReactNode;
  notice?: ModelRowNotice;
  progress?: ModelRowProgress;
  stats?: ModelRowStat[];
  actions?: ReactNode;
  children?: ReactNode;
}): ReactElement {
  return (
    <Collapsible.Root
      open={expanded}
      onOpenChange={(open) => {
        if (open !== expanded) onToggle();
      }}
    >
      <div
        className="models-row"
        data-expanded={expanded}
        style={{ "--models-row-index": revealIndex } as CSSProperties}
      >
        <div className="models-row__head">
          <Collapsible.Trigger className="models-row__trigger">
            <span className="models-row__logo" aria-hidden="true">
              <ProviderLogo hints={[name, ...logoHints]} initials={initials} />
            </span>

            <span className="models-row__main">
              <span className="models-row__titleline">
                <span className="models-row__name" title={name}>
                  {name}
                </span>
                {badges.map((badge) => (
                  <Badge
                    key={badge.label}
                    title={badge.title}
                    className={[
                      "models-row__badge",
                      badge.highlight ? "models-row__badge--highlight" : "",
                      badge.muted ? "models-row__badge--muted" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    {badge.label}
                  </Badge>
                ))}
              </span>
              {description ? (
                <span className="models-row__desc" title={description}>
                  {description}
                </span>
              ) : null}
              {meta ? <span className="models-row__meta">{meta}</span> : null}
            </span>

            <span className="models-row__side">
              <Badge
                className="models-row__status"
                style={statusColor ? { color: statusColor } : undefined}
                title={statusTitle}
              >
                {statusLabel}
              </Badge>
            </span>
          </Collapsible.Trigger>

          <div className="models-row__quick">
            {sideActions}
            <ModelCardDisclosureButton
              expanded={expanded}
              onToggle={onToggle}
              label={disclosureLabel || name}
            />
          </div>
        </div>

        <Collapsible.Content>
          <div className="models-row__body">
            {notice ? (
              <div
                role={notice.tone === "error" ? "alert" : undefined}
                className={["models-note", notice.tone === "error" ? "models-note--error" : ""]
                  .filter(Boolean)
                  .join(" ")}
              >
                {notice.message}
              </div>
            ) : null}

            {progress ? <ModelProgress progress={progress} /> : null}

            {stats && stats.length > 0 ? (
              <div className="models-stats">
                {stats.map(({ label, title, Icon }) => (
                  <span
                    key={title}
                    role="img"
                    title={title}
                    aria-label={title}
                    className="models-stat"
                  >
                    <Icon size={14} stroke={1.9} />
                    <span>{label}</span>
                  </span>
                ))}
              </div>
            ) : null}

            {children}

            {actions ? <div className="models-actions">{actions}</div> : null}
          </div>
        </Collapsible.Content>
      </div>
    </Collapsible.Root>
  );
}

/** Compact status line used inside model bodies. */
export function ModelRowStatusNote({
  children,
  color,
  checked,
}: {
  children: ReactNode;
  color?: string;
  checked?: boolean;
}): ReactElement {
  return (
    <div className="models-status-note" style={color ? { color } : undefined}>
      {checked ? <IconCheck size={14} stroke={2.5} aria-hidden="true" /> : null}
      <span>{children}</span>
    </div>
  );
}

function ModelProgress({ progress }: { progress: ModelRowProgress }): ReactElement {
  return (
    <div role="status" className="models-progress">
      <div className="models-progress__head">
        <span>{progress.message}</span>
        <span className="models-progress__value">
          {progress.percent !== undefined
            ? `${progress.percent}%`
            : progress.valueLabel || progress.downloadedLabel}
        </span>
      </div>
      <ProgressBar value={(progress.percent ?? 2) / 100} />
      {(progress.downloadedLabel || progress.totalLabel) && (
        <div className="models-progress__meta">
          {progress.downloadedLabel}
          {progress.totalLabel ? ` ${progress.totalTemplate || progress.totalLabel}` : ""}
        </div>
      )}
    </div>
  );
}

/* ── Backward-compatible single card for onboarding ─────────────────────
   The model settings page renders ModelRow directly. Onboarding still uses
   this self-contained card API, so it is kept as a thin ModelRow wrapper
   with the same look and semantics. */

export interface LocalSttModelCardStats {
  storageLabel: string;
  storageTitle: string;
  languageLabel: string;
  languageTitle: string;
  speedLabel: string;
  speedTitle: string;
  accuracyLabel: string;
  accuracyTitle: string;
  streamingLabel?: string;
}

export interface LocalSttModelCardProgress {
  message: string;
  percent?: number;
  valueLabel?: string;
  downloadedLabel?: string;
  totalLabel?: string;
  totalTemplate?: string;
}

export interface LocalSttModelCardNotice {
  message: string;
  tone: "neutral" | "error";
}

export function LocalSttModelCard({
  name,
  description,
  recommendedLabel,
  statusLabel,
  statusColor,
  expanded,
  onToggle,
  disclosureLabel,
  stats,
  notice,
  progress,
  connectionLabel,
  connectionColor,
  showConnectionCheck,
  actions,
}: {
  name: string;
  description: string;
  recommendedLabel?: string;
  statusLabel: string;
  statusColor: string;
  expanded: boolean;
  onToggle: () => void;
  disclosureLabel: string;
  stats: LocalSttModelCardStats;
  notice?: LocalSttModelCardNotice;
  progress?: LocalSttModelCardProgress;
  connectionLabel?: string;
  connectionColor?: string;
  showConnectionCheck?: boolean;
  actions: ReactNode;
}): ReactElement {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() || "")
    .join("");
  const badges: ModelRowBadge[] = [
    ...(recommendedLabel ? [{ label: recommendedLabel, highlight: true }] : []),
    ...(stats.streamingLabel ? [{ label: stats.streamingLabel, muted: true }] : []),
  ];
  const rowStats = [
    { label: stats.speedLabel, title: stats.speedTitle, Icon: IconGauge },
    { label: stats.accuracyLabel, title: stats.accuracyTitle, Icon: IconTargetArrow },
  ];

  return (
    <div className="models-standalone">
      <ModelRow
        initials={initials || "ST"}
        logoHints={[name]}
        name={name}
        description={description}
        badges={badges}
        meta={`${stats.storageLabel} · ${stats.languageLabel}`}
        statusLabel={statusLabel}
        statusColor={statusColor}
        expanded={expanded}
        onToggle={onToggle}
        disclosureLabel={disclosureLabel}
        notice={notice}
        progress={progress}
        stats={rowStats}
        actions={
          <>
            {connectionLabel ? (
              <span className="models-actions__leading">
                <ModelRowStatusNote color={connectionColor} checked={showConnectionCheck}>
                  {connectionLabel}
                </ModelRowStatusNote>
              </span>
            ) : null}
            {actions}
          </>
        }
      />
    </div>
  );
}
