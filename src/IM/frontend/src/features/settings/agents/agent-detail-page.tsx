import { AgentDeletionControls, AgentDeletionStatus, useAgentDeletion } from "./agent-deletion";
import { formatSchedule } from "./schedule-display";
import { AgentLifecycleAction, AgentLifecycleStatus, useAgentLifecycle } from './agent-lifecycle';
import { useAuthStore } from '../../auth/auth-store';
import "./agent-settings.css";
import {AgentOverviewPanel, AgentSessionsPanel} from "./agent-summary-panels";
import {
  effectiveCapabilityFeatures,
  effectiveSelectedTools,
  sanitizeStaticToolAllowlist,
  type CapabilityCatalog,
} from "@nano/product-contracts/capabilities";
import { capabilityCatalog, useCapabilityEditor } from "./capability-editor";
import { PersonalAgentSettings } from '../../personal-agent/personal-agent-settings';
import { ApprovalModeField, type ApprovalMode } from "./approval-mode-field";
import { tr } from "./agent-work-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Label from "@radix-ui/react-label";
import type { FocusEvent, FormEvent, MouseEvent, ReactNode } from "react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useTranslation } from "../../../i18n";
import { createConversation } from "../../chat/chat-api";
import { Avatar, agentAvatarId } from "../../chat/components/avatar";
import { AgentsRailDesktop } from "./agents-rail-desktop";
import {
  effectiveReasoningModel,
  isStaleReasoningEffort,
  ModelReasoningField,
  reasoningEffortAfterModelChange,
} from "./model-reasoning-field";
import { fallbacksAfterPrimaryChange, ModelFallbackField } from "./model-fallback-field";
import { AgentPluginsPanel } from "./agent-plugins-panel";
import { BrowserPairingSection } from "../nodes/browser-pairing-section";
import { AgentRoleEditor, useAgentRoleEditor } from "./agent-role-editor";
import { PillSelector } from "./pill-selector";
import { SkillSourceSelector } from "./skill-source-selector";
import { AgentWorkPanel } from "./agent-work-panel";
import { AgentChannelsPanel } from "./agent-channels-panel";
import { useAgentSettingsState } from "./use-agent-settings-state";
import { SettingsReadNotice } from "./settings-read-notice";
import { validateWorkerPolicyDraft, WorkerPolicyField } from "./worker-policy-field";
import {
  AgentAllowlistOption,
  AgentConfig,
  AgentFeature,
  type AgentDetailState,
  type CapabilitySnapshot,
  CronJobSummary,
  ModelOption,
  SkillUsageItem,
  SkillsUsageResponse,
  type SettingsRead,
  getAgentConfigRequestDetail,
  getAgentConfigRequestStatus,
  getAgentHeartbeatMd,
  getAgentSettingsSection,
  AgentConfigRequestError,
  deleteAgentCronJob,
  promptPreview,
  isConfigApplyPendingError,
  refreshNodeWorkers,
  updateAgentConfig
} from "./im-agent-config-api";

type AgentConfigFormState = AgentConfig;

function normalizeAllowlist(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

function normalizeText(value: string) {
  return value.trim();
}

function normalizeAgentConfig(
  config: AgentConfigFormState,
  capabilities?: CapabilitySnapshot,
  personal = false,
): AgentConfigFormState {
  const defaultModel = normalizeText(config.default_model ?? "") || null;
  const workspaceNames = (capabilities?.tools ?? [])
    .filter((tool) => tool.source_group === "workspace")
    .map((tool) => tool.name);
  return {
    ...config,
    display_name: normalizeText(config.display_name),
    description: normalizeText(config.description),
    features: config.features ?? {},
    skills: normalizeAllowlist(config.skills),
    tool_allowlist: sanitizeStaticToolAllowlist(
      config.tool_allowlist,
      config.work_mode,
      personal ? "personal" : "root",
      workspaceNames,
    ),
    default_model: defaultModel,
    model_fallbacks: fallbacksAfterPrimaryChange(config.model_fallbacks ?? [], defaultModel),
    reasoning_effort: config.reasoning_effort,
    worker_policy: config.work_mode === "single_thread" ? null : (config.worker_policy ?? null),
  };
}

// Presence, timestamps and server revisions never turn an untouched form into a draft.
function sameEditableConfig(
  a: AgentConfig,
  b: AgentConfig,
  capabilities?: CapabilitySnapshot,
  personal = false,
): boolean {
  const fields = (config: AgentConfig) => {
    const {node_id, node_name, node_status, updated_at, profile_version, ...editable} = normalizeAgentConfig(config, capabilities, personal);
    return editable;
  };
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b));
}

function validateDraft(draft: AgentConfigFormState) {
  const errors: Partial<Record<"display_name", string>> = {};
  if (!draft.display_name) errors.display_name = "Display name is required.";
  return errors;
}

// feat-379-M3 / feat-791: resolve effective feature values from draft + capabilities defaults,
// preserving pre-feat-791 plugin_manager restrictions without disk migration.
function resolveEffectiveFeatures(
  draft: AgentConfigFormState,
  capabilityFeatures: AgentFeature[],
  catalog?: CapabilityCatalog,
  capabilitiesKnown = true,
): Record<string, boolean> {
  if (!capabilitiesKnown) {
    const result: Record<string, boolean> = {};
    for (const feat of capabilityFeatures) {
      result[feat.key] = draft.features?.[feat.key] ?? feat.default_on;
    }
    if (
      result.proactive_planning &&
      draft.features?.proactive_planning === undefined &&
      (result.task_graph === false || (draft.tool_allowlist !== undefined && !draft.tool_allowlist.includes("task_graph")))
    ) {
      result.proactive_planning = false;
    }
    return result;
  }
  return effectiveCapabilityFeatures(draft, capabilityFeatures, catalog);
}

function resolveModelOptions(modelOptions: ModelOption[] | undefined, currentModel: string | null, fallbacks: string[] = []): ModelOption[] {
  const resolved: ModelOption[] = [];
  const seen = new Set<string>();
  for (const option of modelOptions ?? []) {
    const name = option.name.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    resolved.push({ ...option, name });
  }
  // bugfix-429 R5: keep the agent's current model selectable even if it is no
  // longer advertised by the node (provider unknown → label degrades to name).
  for (const name of [currentModel, ...fallbacks]) {
    if (name && !seen.has(name)) { resolved.unshift({name, provider: ""}); seen.add(name); }
  }
  return resolved;
}

function formatUpdatedAt(value?: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString();
}

// Behavior card with independent role editor, feature controls and stable prompt preview.
// Uses the same checkbox idiom as allowlist-selector.tsx (appearance:none + :checked → --im-accent)
// and the same collapsible pattern as tool-calls-panel.tsx (aria-expanded + ▸/▾ + class toggle).
interface BehaviorCardProps {
  readOnly: boolean;
  personal?: boolean;
  savedScope?: "team" | "project" | "owner_only";
  unknownFeatures?: string[];
  capabilitiesKnown: boolean;
  agentId: string;
  draft: AgentConfigFormState;
  catalog: CapabilityCatalog;
  inheritedRules?: "nano" | "codex" | "dsh" | null;
  capabilityFeatures: AgentFeature[];
  onApprovalModeChange: (value: ApprovalMode) => void;
  roleEditor: ReactNode;
  onFeatureToggle: (key: string, value: boolean) => void;
  onScopeChange: (value: "team" | "project" | "owner_only") => void;
}

function BehaviorCard({
  readOnly,
  personal = false,
  savedScope,
  unknownFeatures = [],
  capabilitiesKnown,
  agentId,
  draft,
  catalog,
  capabilityFeatures,
  inheritedRules,
  onApprovalModeChange,
  roleEditor,
  onFeatureToggle,
  onScopeChange
}: BehaviorCardProps) {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewCapturedAt, setPreviewCapturedAt] = useState<string | null>(null);
  const [previewStale, setPreviewStale] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // Debounce handle for preview re-fetch on change
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewAbort = useRef<AbortController | null>(null);
  useEffect(() => { if (readOnly) { previewAbort.current?.abort(); setPreviewLoading(false); setPreviewStale(true); } return () => previewAbort.current?.abort(); }, [readOnly]);

  const effectiveFeatures = useMemo(
    () => resolveEffectiveFeatures(draft, capabilityFeatures, catalog, capabilitiesKnown),
    [draft, capabilityFeatures, catalog, capabilitiesKnown]
  );

  // Fetch preview when opened or when draft changes while open.
  const fetchPreview = useCallback(async () => {
    if (readOnly) return;
    previewAbort.current?.abort();
    const controller = new AbortController();
    previewAbort.current = controller;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const text = await promptPreview(agentId, {
        features: effectiveFeatures,
        tool_ids: effectiveSelectedTools(draft, catalog),
        ...(draft.work_mode === "global" ? { work_mode: "global" as const } : {}),
        skill_ids: draft.skills,
        skills_selection_mode: draft.skills_selection_mode
      }, controller.signal);
      if (!controller.signal.aborted) { setPreviewText(text); setPreviewCapturedAt(new Date().toISOString()); setPreviewStale(false); }
    } catch (err) {
      if (!controller.signal.aborted) { setPreviewError(err instanceof Error ? err.message : "Preview failed"); setPreviewStale(true); }
    } finally {
      setPreviewLoading(false);
    }
  }, [readOnly, agentId, effectiveFeatures, catalog, draft]);

  // Debounce preview re-fetch when draft changes while preview is open.
  useEffect(() => {
    if (!previewOpen || readOnly) return;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => { void fetchPreview(); }, 600);
    return () => { if (previewTimer.current) clearTimeout(previewTimer.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, previewOpen, draft.features, draft.work_mode, draft.tool_allowlist, draft.skills, draft.skills_selection_mode]);

  function handlePreviewToggle() {
    if (!previewOpen) {
      setPreviewOpen(true);
      void fetchPreview();
    } else {
      setPreviewOpen(false);
    }
  }

  return (
    <section className="im-agent-card">
      <div>
        <h3 className="im-agent-card-title">{t("agents.form.behavior.title")}</h3>
      </div>

      <ApprovalModeField inheritedRules={inheritedRules} disabled={readOnly} value={draft.approval_mode} onChange={onApprovalModeChange} />

      {roleEditor}

      {!capabilitiesKnown && capabilityFeatures.length === 0 && <div className="im-agent-field" data-testid="features-section">
        <span className="text-[13px] font-semibold text-slate-900">{t("agents.form.behavior.features")}</span>
        <p className="im-agent-field-help">{t("agents.settings.featureUnknown")}</p>
      </div>}
      {/* Features use confirmed defaults only; unknown values stay indeterminate. */}
      {capabilityFeatures.length > 0 && (
        <div data-testid="features-section" className="im-agent-field">
          <span className="text-[13px] font-semibold text-slate-900">{t("agents.form.behavior.features")}</span>
          <div className="im-settings-features">
            {capabilityFeatures.map((feat) => {
              const checked = effectiveFeatures[feat.key] ?? feat.default_on;
              return (
                <label
                  key={feat.key}
                  className="im-settings-feature"
                >
                  <input
                    type="checkbox"
                    data-feature-key={feat.key}
                    aria-labelledby={`feature-${feat.key}-label`}
                    aria-describedby={`feature-${feat.key}-help${unknownFeatures.includes(feat.key) ? ` feature-${feat.key}-state` : ""}`}
                    disabled={readOnly}
                    ref={input => { if (input) input.indeterminate = unknownFeatures.includes(feat.key); }}
                    checked={checked}
                    className="im-feature-checkbox mt-[2px] shrink-0"
                    onChange={(e) => onFeatureToggle(feat.key, e.target.checked)}
                  />
                  <div className="min-w-0">
                    {/* label_i18n / help_i18n are i18n keys provided by the backend registry */}
                    <p id={`feature-${feat.key}-label`} className="im-settings-feature-name">{t(feat.label_i18n, feat.key)}</p>
                    <p id={`feature-${feat.key}-help`} className="im-settings-feature-help">{t(feat.key === "proactive_planning" && !personal ? "feature.proactive_planning.globalHelp" : feat.help_i18n, "")}</p>
                    {feat.key === "dreaming" && feat.missing_tools?.length ? <p className="im-settings-feature-help">{t("feature.dreaming.unavailable", {tools: feat.missing_tools.join(", ")})}</p> : null}
                    {unknownFeatures.includes(feat.key) && <p id={`feature-${feat.key}-state`} className="im-settings-feature-state">{t("agents.settings.featureUnknown")}</p>}
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Collaboration scope */}
      <div className="im-agent-field">
        <Label.Root htmlFor="collaboration-scope">{t("agents.form.behavior.scope")}</Label.Root>
        <select
          disabled={readOnly}
          id="collaboration-scope"
          className="im-input"
          value={personal && draft.collaboration_scope === "project" ? "team" : draft.collaboration_scope}
          onChange={(e) =>
            onScopeChange(
              e.target.value === "owner_only"
                ? "owner_only"
                : !personal && e.target.value === "project"
                  ? "project"
                  : "team",
            )
          }
        >
          <option value="team">{t("agents.form.behavior.team")}</option>
          {!personal && <option value="project">{t("agents.form.behavior.project")}</option>}
          <option value="owner_only">{t("agents.form.behavior.ownerOnly")}</option>
        </select>
        <p className="im-settings-feature-help">{t(
          draft.collaboration_scope === "owner_only"
            ? (personal ? "agents.form.behavior.ownerOnlyPaHelp" : "agents.form.behavior.ownerOnlyHelp")
            : draft.collaboration_scope === "project"
              ? "agents.form.behavior.projectHelp"
              : "agents.form.behavior.teamHelp",
        )}</p>
        {savedScope && savedScope !== "owner_only" && draft.collaboration_scope === "owner_only" && (
          <p className="im-settings-feature-help" role="status">{t("agents.form.behavior.tightenScopeNotice")}</p>
        )}
        {savedScope === "team" && draft.collaboration_scope === "project" && (
          <p className="im-settings-feature-help" role="status">{t("agents.form.behavior.tightenToProjectNotice")}</p>
        )}
      </div>

      {/* Collapsible preview — mirrors tool-calls-panel aria-expanded + ▸/▾ pattern */}
      <div>
        <button
          type="button"
          className={`im-behavior-preview-toggle ${previewOpen ? "im-behavior-preview-toggle--open" : ""}`}
          disabled={readOnly && previewText === null}
          onClick={handlePreviewToggle}
          aria-expanded={previewOpen}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: "none",
            border: "none",
            padding: "6px 0",
            cursor: "pointer",
            fontSize: "0.8rem",
            fontWeight: 600,
            color: "var(--im-accent, oklch(0.55 0.18 180))"
          }}
        >
          <span aria-hidden="true">{previewOpen ? "▾" : "▸"}</span>
          <span>{t("agents.form.behavior.previewToggle")}</span>
        </button>

        {previewOpen && (
          <div className="im-behavior-preview-panel im-behavior-preview-panel--open" style={{ marginTop: 8 }}>
            {previewLoading && (
              <p className="text-[11px] text-slate-500">{t("agents.form.behavior.previewLoading")}</p>
            )}
            {!previewLoading && <SettingsReadNotice read={{source: previewText === null ? "unavailable" : previewStale ? "last_known" : "current", captured_at: previewCapturedAt, data: previewText, error: previewError ? {code: "read_failed", message: previewError} : null}} />}
            {!previewLoading && previewText !== null && (
              <>
                <pre
                  style={{
                    fontSize: "0.72rem",
                    lineHeight: 1.5,
                    color: "var(--im-muted, oklch(0.50 0.01 240))",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    background: "oklch(0.96 0.004 240)",
                    border: "1px solid var(--im-border)",
                    borderRadius: 8,
                    padding: "10px 12px",
                    maxHeight: 360,
                    overflowY: "auto",
                    margin: 0
                  }}
                >
                  {previewText}
                </pre>
                <p
                  style={{
                    fontSize: "0.70rem",
                    color: "var(--im-muted, oklch(0.55 0.01 240))",
                    marginTop: 4,
                    marginBottom: 0
                  }}
                >
                  {t("agents.form.behavior.previewHelp")}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

// feat-394 decision 5: HeartbeatCard — per-agent heartbeat enable/disable + cadence + activeHours.
// Shows a toggle for heartbeat_enabled, an optional "every" interval input and optional
// active-hours start/end time inputs when enabled.
// feat-394-M7 R5-3 fix: added activeHours start/end UI (spec S2.5 requirement).
// feat-394-M11 decision E: cadence input binds to backend config value (no hardcoded 30m fallback).
// feat-394-M13: adds collapsible HEARTBEAT.md read-only preview panel via RPC (Decision G).
// feat-394 followup: cadence is edited as a number stepper + unit dropdown rather than
// a free-text duration box.  This guarantees the stored value is always in the backend's
// strict `<int><unit>` shape (scheduler parser is `\d+[smhd]`), so an invalid duration that
// only blows up at tick time can never be produced from the UI.
const HEARTBEAT_UNITS = ["m", "h", "d"] as const;
type HeartbeatUnit = "s" | "m" | "h" | "d";

function parseCadence(every: string): { amount: string; unit: HeartbeatUnit } {
  const match = /^\s*(\d+)\s*([smhd])\s*$/i.exec(every);
  if (!match) return { amount: "", unit: "m" };
  return { amount: match[1], unit: match[2].toLowerCase() as HeartbeatUnit };
}

interface HeartbeatCardProps {
  readOnly: boolean;
  agentId: string;
  draft: AgentConfigFormState;
  onToggle: (enabled: boolean) => void;
  onEveryChange: (every: string) => void;
  onActiveHoursChange: (start: string, end: string) => void;
  // feat-394 M9 R6: when heartbeat enable is managed by the Features checkbox list
  // (heartbeat is in capabilityFeatures), hide the redundant inline enable toggle.
  hideEnableToggle?: boolean;
}

function HeartbeatCard({ readOnly, agentId, draft, onToggle, onEveryChange, onActiveHoursChange, hideEnableToggle = false }: HeartbeatCardProps) {
  const { t } = useTranslation();
  // feat-394-M11 decision E: no hardcoded fallback — cadence binds directly to backend value.
  // When heartbeat is not configured, every is undefined → input shows empty (placeholder "30m").
  const heartbeat = draft.heartbeat;
  // feat-394 M9-E: enable is the single-true-source in features["heartbeat"], not heartbeat.enabled.
  const enabled = draft.features?.heartbeat ?? false;
  const every = heartbeat?.every ?? "";
  const { amount: cadenceAmount, unit: cadenceUnit } = parseCadence(every);
  // Show m/h/d; keep a legacy "s" value as an extra option so opening the form never
  // silently rewrites a seconds-based cadence into minutes.
  const cadenceUnitOptions: HeartbeatUnit[] = (HEARTBEAT_UNITS as readonly string[]).includes(cadenceUnit)
    ? [...HEARTBEAT_UNITS]
    : [cadenceUnit, ...HEARTBEAT_UNITS];
  const emitCadence = (amount: string, unit: HeartbeatUnit) => {
    const trimmed = amount.trim();
    // Empty amount → unconfigured (backend falls back to default 30m); never emit a unit-only string.
    onEveryChange(trimmed === "" ? "" : `${trimmed}${unit}`);
  };
  const activeStart = heartbeat?.active_hours?.start ?? "";
  const activeEnd = heartbeat?.active_hours?.end ?? "";

  // feat-394-M13: HEARTBEAT.md collapsible read-only preview — fetched via RPC, not direct file access.
  // Decision G: IM process must never directly read gateway-side workspace files.
  const [hbMdOpen, setHbMdOpen] = useState(false);
  const [hbMdContent, setHbMdContent] = useState<string | null>(null);
  const [hbMdLoading, setHbMdLoading] = useState(false);
  const [hbMdCapturedAt, setHbMdCapturedAt] = useState<string | null>(null);
  const [hbMdStale, setHbMdStale] = useState(false);
  const [hbMdError, setHbMdError] = useState<SettingsRead<string>["error"]>(null);
  const hbAbort = useRef<AbortController | null>(null);
  useEffect(() => { if (readOnly) { hbAbort.current?.abort(); setHbMdLoading(false); setHbMdStale(true); } return () => hbAbort.current?.abort(); }, [readOnly]);

  async function handleHbMdToggle() {
    if (!hbMdOpen) {
      setHbMdOpen(true);
      if (readOnly) return;
      hbAbort.current?.abort();
      const controller = new AbortController();
      hbAbort.current = controller;
      setHbMdLoading(true);
      setHbMdError(null);
      try {
        const resp = await getAgentHeartbeatMd(agentId, controller.signal);
        if (controller.signal.aborted) return;
        if (resp.node_online) { setHbMdContent(resp.content); setHbMdCapturedAt(new Date().toISOString()); setHbMdStale(false); }
        else { setHbMdStale(true); setHbMdError({code: "offline", message: "offline"}); }
      } catch (error) {
        if (!controller.signal.aborted) { setHbMdStale(true); setHbMdError({code: "read_failed", message: String(error)}); }
      } finally {
        setHbMdLoading(false);
      }
    } else {
      setHbMdOpen(false);
    }
  }

  return (
    <section className="im-agent-card">
      <div>
        <h3 className="im-agent-card-title">{t("agents.form.heartbeat.title")}</h3>
      </div>
      {/* feat-394 M9 R6: enable toggle shown only when not managed by Features list */}
      {!hideEnableToggle && (
        <div className="im-agent-field">
          <label className="flex items-center gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={readOnly}
                data-testid="heartbeat-enabled-toggle"
              checked={enabled}
              className="im-feature-checkbox"
              onChange={(e) => onToggle(e.target.checked)}
            />
            <div>
              <p className="im-settings-feature-name">
                {t("agents.form.heartbeat.enabledLabel")}
              </p>
              <p className="m-0 text-[11px] text-slate-500 leading-[1.4]">
                {t("agents.form.heartbeat.enabledHelp")}
              </p>
            </div>
          </label>
        </div>
      )}
      {/* When hideEnableToggle, the card is only rendered when enabled=true (controlled externally),
          so we always show cadence/activeHours config panels. */}
      {(enabled || hideEnableToggle) && (
        <>
          <div className="im-agent-field">
            <Label.Root htmlFor="heartbeat-every">{t("agents.form.heartbeat.everyLabel")}</Label.Root>
            <div className="flex gap-2 items-center">
              <input
                disabled={readOnly}
                id="heartbeat-every"
                className="im-input"
                type="number"
                min={1}
                step={1}
                value={cadenceAmount}
                placeholder="30"
                onChange={(e) => emitCadence(e.target.value, cadenceUnit)}
                // feat-394-M3 minor Issue 4: select-all on focus so typing replaces the old value
                // rather than appending to it (standard UX for numeric input fields).
                onFocus={(e) => e.target.select()}
              />
              <select
                disabled={readOnly}
                id="heartbeat-every-unit"
                className="im-input"
                data-testid="heartbeat-every-unit"
                value={cadenceUnit}
                aria-label={t("agents.form.heartbeat.everyUnitLabel")}
                onChange={(e) => emitCadence(cadenceAmount, e.target.value as HeartbeatUnit)}
              >
                {cadenceUnitOptions.map((u) => (
                  <option key={u} value={u}>
                    {t(`agents.form.heartbeat.unit.${u}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {/* feat-394-M7 R5-3 fix: activeHours UI — spec S2.5 "活跃时段外不打扰" */}
          <div className="im-agent-field">
            <Label.Root htmlFor="heartbeat-active-start">
              {t("agents.form.heartbeat.activeHoursLabel", "Active hours (optional)")}
            </Label.Root>
            <div className="flex gap-2 items-center">
              <input
                disabled={readOnly}
                id="heartbeat-active-start"
                className="im-input"
                data-testid="heartbeat-active-hours-start"
                type="time"
                value={activeStart}
                placeholder="09:00"
                aria-label={t("agents.form.heartbeat.activeHoursStart")}
                onChange={(e) => onActiveHoursChange(e.target.value, activeEnd)}
              />
              <span className="text-slate-500 text-sm">–</span>
              <input
                disabled={readOnly}
                id="heartbeat-active-end"
                className="im-input"
                data-testid="heartbeat-active-hours-end"
                type="time"
                value={activeEnd}
                placeholder="22:00"
                aria-label={t("agents.form.heartbeat.activeHoursEnd")}
                onChange={(e) => onActiveHoursChange(activeStart, e.target.value)}
              />
            </div>
            <p className="im-agent-field-help">
              {t("agents.form.heartbeat.activeHoursHelp", "Uses your local time; leave blank for always-on")}
            </p>
          </div>

          {/* feat-394-M13: HEARTBEAT.md read-only preview — content fetched from gateway via RPC
              so IM never directly reads gateway-side workspace files (Decision G). */}
          <div>
            <button
              type="button"
              className={`im-behavior-preview-toggle ${hbMdOpen ? "im-behavior-preview-toggle--open" : ""}`}
              onClick={() => { void handleHbMdToggle(); }}
              aria-expanded={hbMdOpen}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                background: "none",
                border: "none",
                padding: "6px 0",
                cursor: "pointer",
                fontSize: "0.8rem",
                fontWeight: 600,
                color: "var(--im-accent, oklch(0.55 0.18 180))"
              }}
            >
              <span aria-hidden="true">{hbMdOpen ? "▾" : "▸"}</span>
              <span>{t("agents.form.heartbeat.heartbeatMdToggle", "View HEARTBEAT.md")}</span>
            </button>

            {hbMdOpen && (
              <div className="im-behavior-preview-panel im-behavior-preview-panel--open" style={{ marginTop: 8 }}>
                {hbMdLoading && (
                  <p className="text-[11px] text-slate-500">{t("agents.form.heartbeat.heartbeatMdLoading", "Loading...")}</p>
                )}
                {!hbMdLoading && <SettingsReadNotice read={{source: hbMdContent === null ? "unavailable" : hbMdStale ? "last_known" : "current", captured_at: hbMdCapturedAt, data: hbMdContent, error: hbMdError}} />}
                {!hbMdLoading && hbMdContent !== null && hbMdContent === "" && (
                  <p className="text-[11px] text-slate-400 italic">
                    {t("agents.form.heartbeat.heartbeatMdEmpty", "HEARTBEAT.md not found")}
                  </p>
                )}
                {!hbMdLoading && hbMdContent !== null && hbMdContent !== "" && (
                  <pre
                    style={{
                      fontSize: "0.72rem",
                      lineHeight: 1.5,
                      color: "var(--im-muted, oklch(0.50 0.01 240))",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      background: "oklch(0.96 0.004 240)",
                      border: "1px solid var(--im-border)",
                      borderRadius: 8,
                      padding: "10px 12px",
                      maxHeight: 360,
                      overflowY: "auto",
                      margin: 0
                    }}
                  >
                    {hbMdContent}
                  </pre>
                )}
              </div>
            )}
          </div>

        </>
      )}
    </section>
  );
}

// feat-394-M2 decision 5: CronCard — per-agent cron enable/disable.
// feat-394-M3 WARNING-3: also shows task list + delete (spec Scenario: 配置页查看并手动删除任务).
interface CronCardProps {
  readOnly: boolean;
  operationReadOnly: boolean;
  agentId: string;
  draft: Pick<AgentConfigFormState, "features">;
  onToggle: (enabled: boolean) => void;
  // feat-394 M9 R6: when cron enable is managed by the Features checkbox list, hide inline toggle.
  hideEnableToggle?: boolean;
}

function ScheduleIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="4" /><path d="M7 3v4M17 3v4M3 11h18M8 15h3M8 18h6" /></svg>;
}

export function CronCard({ readOnly, operationReadOnly, agentId, draft, onToggle, hideEnableToggle = false }: CronCardProps) {
  const { t, i18n } = useTranslation();
  // feat-394 M9-E: enable is the single-true-source in features["cron_scheduling"]; no draft.cron object.
  const enabled = draft.features?.cron_scheduling ?? false;
  const queryClient = useQueryClient();

  // feat-394-M3: fetch cron jobs list for this agent
  // When hideEnableToggle the card only renders when cron is on, so enabled||hideEnableToggle.
  const jobsQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "cron"],
    queryFn: ({signal}) => getAgentSettingsSection(agentId, "cron", signal),
    enabled: enabled || hideEnableToggle,  // when controlled externally, always fetch
    staleTime: 30_000,
  });

  const deleteMutation = useMutation({
    mutationFn: (jobId: string) => {
      if (operationReadOnly || jobsQuery.isFetching || jobsQuery.data?.source !== "current") throw new Error(t("agents.settings.refreshing"));
      return deleteAgentCronJob(agentId, jobId);
    },
    onError: () => { void jobsQuery.refetch(); },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents", agentId, "cron"] });
    },
  });

  const jobs = (jobsQuery.data?.data ?? []).filter(job => job.enabled);

  return (
    <section className="im-agent-card im-plans-section">
      <div className="im-plans-heading">
        <div>
          <h3 className="im-agent-card-title">{t("agents.form.cron.title")}{jobs.length > 0 && <span className="im-plans-count">{jobs.length}</span>}</h3>
          <p className="im-plans-subtitle">{t("agents.form.cron.subtitle")}</p>
        </div>
      </div>
      {/* feat-394 M9 R6: enable toggle shown only when not managed by Features list */}
      {!hideEnableToggle && (
        <div className="im-agent-field">
          <label className="flex items-center gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={readOnly}
              data-testid="cron-enabled-toggle"
              checked={enabled}
              className="im-feature-checkbox"
              onChange={(e) => onToggle(e.target.checked)}
            />
            <div>
              <p className="im-settings-feature-name">
                {t("agents.form.cron.enabledLabel")}
              </p>
              <p className="m-0 text-[11px] text-slate-500 leading-[1.4]">
                {t("agents.form.cron.enabledHelp")}
              </p>
            </div>
          </label>
        </div>
      )}
      {/* feat-394-M3: cron jobs task list (spec Scenario: 配置页查看并手动删除任务) */}
      {(enabled || hideEnableToggle) && (
        <div className="im-agent-field" data-testid="cron-jobs-list">
          <SettingsReadNotice read={jobsQuery.data} />
          {(jobsQuery.isError || jobsQuery.data?.source !== "current" || deleteMutation.isError) && <button type="button" className="im-btn im-btn-muted" disabled={jobsQuery.isFetching} onClick={() => {deleteMutation.reset(); void jobsQuery.refetch();}}>{t("agents.settings.retry")}</button>}
          {deleteMutation.isError && <p role="alert" className="im-agent-field-error">{t("agents.settings.pending")}</p>}
          {jobsQuery.isError && (
            <p className="text-[12px] text-red-500">{t("agents.form.cron.loadError")}</p>
          )}
          {!jobsQuery.isError && jobsQuery.data?.data !== null && jobsQuery.data !== undefined && jobs.length === 0 && (
            <div className="im-plans-empty">
              <span className="im-plan-icon"><ScheduleIcon /></span>
              <p className="im-plans-empty-title">{t("agents.form.cron.noJobs")}</p>
              <p>{t("agents.form.cron.emptyHelp")}</p>
            </div>
          )}
          {jobs.length > 0 && (
            <ul className="im-plans-list" role="list" aria-label={t("agents.form.cron.jobsListLabel")}>
              {jobs.map((job: CronJobSummary) => {
                const timing = formatSchedule(job.schedule, i18n.language, t);
                const recurring = !["at", "after"].includes(String(job.schedule.kind));
                return <li key={job.id} className="im-plan" data-testid={`cron-job-${job.id}`}>
                  <div className="im-plan-main">
                    <span className="im-plan-icon"><ScheduleIcon /></span>
                    <div className="im-plan-content">
                      <div className="im-plan-title-row">
                        <h4>{job.name}</h4>
                        <span className="im-plan-kind">{t(`agents.form.cron.${recurring ? "recurring" : "once"}`)}</span>
                      </div>
                      {recurring && <p className="im-plan-rule">{timing.rule}</p>}
                    </div>
                      <p className="im-plan-next"><span>{t("agents.form.cron.nextLabel")}</span><time dateTime={String(job.schedule.scheduledAt)}>{timing.next}</time></p>
                  </div>
                  <details className="im-plan-details">
                    <summary>{t("agents.form.cron.details")}<span className="im-plan-chevron" aria-hidden="true">⌄</span></summary>
                    <div className="im-plan-detail-body">
                      <p className="im-plan-detail-label">{t("agents.form.cron.instructionLabel")}</p>
                      <p className="im-plan-instruction">{job.instruction}</p>
                      {job.schedule.kind === "cron" && <p className="im-plan-rule">{t("agents.form.cron.rule")}: {String(job.schedule.expression)} · {String(job.schedule.timeZone)}</p>}
                      <button type="button" data-testid={`cron-job-delete-${job.id}`} className="im-plan-cancel"
                        onClick={() => deleteMutation.mutate(job.id)}
                        disabled={operationReadOnly || jobsQuery.isFetching || jobsQuery.data?.source !== "current" || deleteMutation.isPending || deleteMutation.isError}
                        aria-label={`${t("agents.form.cron.deleteJob")} ${job.name}`}>
                        {t("agents.form.cron.deleteJob")}
                      </button>
                    </div>
                  </details>
                </li>;
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

type SkillsUsageView = "list" | "agent" | "health";
type AgentDetailSection = "work" | "overview" | "config" | "channels" | "skills" | "plugins" | "sessions";

const HEATMAP_DATA_DAYS = 30;
const UNKNOWN_USAGE_BACKGROUND = "repeating-linear-gradient(45deg, #fafafa, #fafafa 3px, #cbd5e1 3px, #cbd5e1 4px)";
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface ContributionCell {
  key: string;
  date: Date;
  inWindow: boolean;
  covered: boolean;
  value: number;
}

interface FloatingTooltipState {
  left: number;
  top: number;
  text: string;
}

function normalizedUsageSeries(values: number[] | undefined): number[] {
  const series = [...(values ?? [])].slice(-HEATMAP_DATA_DAYS);
  while (series.length < HEATMAP_DATA_DAYS) series.unshift(0);
  return series;
}

function statisticsLabel(since: string | null) {
  return since ? `${tr("新统计始于")} ${since.slice(0, 10)} (UTC)` : tr("尚无新调用");
}

function formatSkillTimestamp(value?: string | null) {
  if (!value) return "Never";
  return new Date(value).toLocaleDateString();
}

function formatTooltipDate(date: Date) {
  const day = date.getUTCDate();
  const suffix = day % 10 === 1 && day !== 11
    ? "st"
    : day % 10 === 2 && day !== 12
      ? "nd"
      : day % 10 === 3 && day !== 13
        ? "rd"
        : "th";
  return `${date.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })} ${day}${suffix} (UTC)`;
}

function FloatingTooltip({ tooltip }: { tooltip: FloatingTooltipState | null }) {
  if (!tooltip) return null;
  return (
    <div
      className="pointer-events-none fixed z-50 rounded-md bg-slate-900 px-3 py-2 text-[13px] font-semibold text-white shadow-lg"
      style={{
        left: tooltip.left,
        top: tooltip.top,
        transform: "translate(-50%, -100%)"
      }}
      role="tooltip"
    >
      {tooltip.text}
      <span
        className="absolute left-1/2 top-full h-2 w-2 -translate-x-1/2 -translate-y-1 rotate-45 bg-slate-900"
        aria-hidden="true"
      />
    </div>
  );
}

function heatLevel(value: number, max: number) {
  if (max <= 0 || value <= 0) return "#ebedf0";
  const ratio = Math.min(1, value / max);
  if (ratio > 0.75) return "#216e39";
  if (ratio > 0.5) return "#30a14e";
  if (ratio > 0.25) return "#40c463";
  return "#9be9a8";
}

function SkillTrend({ skill, periodStart }: { skill: SkillUsageItem; periodStart: string }) {
  const [hoveredBar, setHoveredBar] = useState<FloatingTooltipState | null>(null);
  const buckets = normalizedUsageSeries(skill.trend_buckets);
  const max = Math.max(1, ...buckets);
  const dateAt = (index: number) => new Date(Date.parse(`${periodStart}T00:00:00Z`) + index * 86400000);
  const covered = (index: number) => !!skill.statistics_since && dateAt(index).toISOString().slice(0, 10) >= skill.statistics_since.slice(0, 10);
  const showTrendTooltip = (
    event: MouseEvent<HTMLSpanElement> | FocusEvent<HTMLSpanElement>,
    value: number,
    index: number
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const date = dateAt(index);
    setHoveredBar({
      left: rect.left + rect.width / 2,
      top: rect.top - 8,
      text: covered(index) ? `${value.toLocaleString()} skill uses on ${formatTooltipDate(date)}.` : `${formatTooltipDate(date)}: ${tr("未纳入统计")}`
    });
  };
  if (!skill.statistics_since) return <span className="text-xs text-slate-500">{tr("尚无新调用")}</span>;
  return (
    <div
      className="relative flex h-8 items-end gap-[2px]"
      data-testid={`skill-trend-${skill.skill_id}`}
      aria-label={`${skill.name} 30-day trend`}
    >
      {buckets.map((value, index) => (
        <span
          key={`${skill.skill_id}-${index}`}
          tabIndex={0}
          className="block w-[4px] rounded-sm"
          style={{
            height: `${Math.max(3, Math.round((value / max) * 28))}px`,
            background: !covered(index) ? UNKNOWN_USAGE_BACKGROUND : value > 0 ? "oklch(0.55 0.16 155)" : "oklch(0.88 0.006 240)"
          }}
          aria-label={`${formatTooltipDate(dateAt(index))}: ${covered(index) ? `${value} skill uses` : tr("未纳入统计")}`}
          onMouseEnter={(event) => showTrendTooltip(event, value, index)}
          onMouseLeave={() => setHoveredBar(null)}
          onFocus={(event) => showTrendTooltip(event, value, index)}
          onBlur={() => setHoveredBar(null)}
        />
      ))}
      <FloatingTooltip tooltip={hoveredBar} />
    </div>
  );
}

function skillSourceLabel(source: string): string {
  switch (source) {
    case "F1":
      return "手动创建";
    case "F2":
      return "历史蒸馏";
    case "F3":
      return "自动沉淀";
    case "F4":
      return "批量复盘";
    default:
      return source || "unknown";
  }
}

function skillBadgeClass(kind: "source" | "state", value: string): string {
  if (kind === "state") {
    if (value === "active") return "bg-emerald-50 text-emerald-700";
    if (value === "stale") return "bg-amber-50 text-amber-700";
    if (value === "archived") return "bg-slate-100 text-slate-600";
    return "bg-slate-100 text-slate-600";
  }
  if (value === "F1") return "bg-fuchsia-50 text-fuchsia-700";
  if (value === "F2") return "bg-indigo-50 text-indigo-700";
  if (value === "F3") return "bg-teal-50 text-teal-700";
  if (value === "F4") return "bg-yellow-50 text-yellow-700";
  return "bg-slate-100 text-slate-600";
}

function SkillBadge({ kind, value, children }: { kind: "source" | "state"; value: string; children: ReactNode }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-[2px] text-[0.65rem] font-semibold ${skillBadgeClass(kind, value)}`}>
      {children}
    </span>
  );
}

function SkillsListView({
  usage,
  showArchived,
  onToggleArchived
}: {
  usage: SkillsUsageResponse;
  showArchived: boolean;
  onToggleArchived: () => void;
}) {
  const visibleSkills = usage.skills.filter(
    (skill) => showArchived || skill.state !== "archived"
  );
  return (
    <section className="im-agent-card" data-testid="skills-usage-list">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="im-agent-card-title">{tr("全部 Skill")}</h3>
        </div>
        <button
          type="button"
          className="rounded-lg border border-[var(--im-border)] bg-transparent px-[10px] py-[5px] text-[0.72rem] font-semibold text-slate-500 hover:bg-[var(--im-surface-2)]"
          onClick={onToggleArchived}
        >
          {showArchived ? tr("隐藏 archived") : tr("显示 archived")}
        </button>
      </div>
      {visibleSkills.length === 0 ? (
        <p className="text-[13px] text-slate-500">{tr("当前过滤条件下没有 skill")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[0.78rem]">
            <thead>
              <tr className="border-b border-[var(--im-border)] text-left text-[0.68rem] font-semibold uppercase tracking-[0.04em] text-slate-500">
                <th className="px-2 py-[6px]">{tr("名字")}</th>
                <th className="px-2 py-[6px]">{tr("来源")}</th>
                <th className="px-2 py-[6px]">{tr("状态")}</th>
                <th className="px-2 py-[6px]">{tr("使用次数")}</th>
                <th className="px-2 py-[6px]">{tr("最近使用")}</th>
                <th className="px-2 py-[6px]">{tr("趋势")} · 30 {tr("天")} (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {visibleSkills.map((skill) => (
                <tr key={skill.skill_id} className="border-b border-slate-100 last:border-0">
                  <td className="px-2 py-3 font-semibold text-slate-900">{skill.name}<small className="block whitespace-nowrap text-[11px] font-normal text-slate-500">{statisticsLabel(skill.statistics_since)}</small></td>
                  <td className="px-2 py-3">
                    <SkillBadge kind="source" value={skill.source ?? "unknown"}>{skillSourceLabel(skill.source ?? "unknown")}</SkillBadge>
                  </td>
                  <td className="px-2 py-3">
                    <SkillBadge kind="state" value={skill.state ?? "unknown"}>{skill.state}</SkillBadge>
                  </td>
                  <td className="px-2 py-3 font-semibold text-slate-900">{skill.use_count}</td>
                  <td className="px-2 py-3 font-mono text-[12px] text-slate-500">{formatSkillTimestamp(skill.last_used_at)}</td>
                  <td className="px-2 py-3"><SkillTrend skill={skill} periodStart={usage.period_start} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function AgentHeatmapCard({ usage }: { usage: SkillsUsageResponse }) {
  const [hoveredCell, setHoveredCell] = useState<FloatingTooltipState | null>(null);
  const series = normalizedUsageSeries(usage.heatmap_data);
  const max = Math.max(0, ...series);
  const total = normalizedUsageSeries(usage.heatmap_data).reduce((sum, value) => sum + value, 0);
  const today = new Date(`${usage.period_end}T00:00:00Z`);
  const start = new Date(`${usage.period_start}T00:00:00Z`);
  const gridStart = new Date(start);
  gridStart.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const cells: ContributionCell[] = [];
  for (let cursor = new Date(gridStart), index = 0; cursor <= today; cursor.setUTCDate(cursor.getUTCDate() + 1), index += 1) {
    const inWindow = cursor >= start;
    const valueIndex = Math.floor((cursor.getTime() - start.getTime()) / 86_400_000);
    cells.push({
      key: `heat-${index}`,
      date: new Date(cursor),
      inWindow,
      covered: !!usage.statistics_since && cursor.toISOString().slice(0, 10) >= usage.statistics_since.slice(0, 10),
      value: inWindow ? series[valueIndex] ?? 0 : 0
    });
  }
  const weeks: ContributionCell[][] = [];
  for (let index = 0; index < cells.length; index += 7) {
    weeks.push(cells.slice(index, index + 7));
  }
  const monthLabels = weeks.map((week, index) => {
    const month = week.find((cell) => cell.inWindow)?.date.getUTCMonth();
    const prevMonth = index > 0 ? weeks[index - 1]?.find((cell) => cell.inWindow)?.date.getUTCMonth() : undefined;
    return month !== undefined && month !== prevMonth ? MONTH_LABELS[month] : "";
  });
  const formatCellDate = (date: Date) =>
    date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const showCellTooltip = (
    event: MouseEvent<HTMLSpanElement> | FocusEvent<HTMLSpanElement>,
    cell: ContributionCell
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setHoveredCell({
      left: rect.left + rect.width / 2,
      top: rect.top - 8,
      text: cell.covered ? `${cell.value.toLocaleString()} skill uses on ${formatTooltipDate(cell.date)}.` : `${formatTooltipDate(cell.date)}: ${tr("未纳入统计")}`
    });
  };
  return (
    <section className="im-agent-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="im-agent-card-title">{tr("使用热力图")}</h3>
          <p className="text-xs text-slate-500">{statisticsLabel(usage.statistics_since)}</p>
          <p className="text-sm font-semibold">{usage.skills.reduce((sum, skill) => sum + (skill.use_count ?? 0), 0).toLocaleString()} {tr("新累计调用")}</p>
        </div>
      </div>
      {usage.statistics_since && <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white px-5 py-4">
        <p className="mb-3 text-xs text-slate-500">{usage.period_start} — {usage.period_end} · UTC</p>
        <div className="min-w-max">
          <div
            className="ml-[34px] grid h-5 gap-[4px]"
            style={{ gridTemplateColumns: `repeat(${weeks.length}, 12px)` }}
            aria-hidden="true"
          >
            {monthLabels.map((label, index) => (
              <span key={`month-${index}`} className="text-[11px] leading-4 text-slate-600">
                {label}
              </span>
            ))}
          </div>
          <div className="flex gap-2">
            <div className="grid grid-rows-7 gap-[4px] pr-1 text-right text-[12px] leading-3 text-slate-600">
              {["", "Mon", "", "Wed", "", "Fri", ""].map((label, index) => (
                <span key={`weekday-${index}`} className="h-3">{label}</span>
              ))}
            </div>
            <div
              className="flex gap-[4px]"
              data-testid="skills-agent-heatmap"
              aria-label="Agent skill usage contribution calendar"
            >
              {weeks.map((week, weekIndex) => (
                <div key={`week-${weekIndex}`} className="grid grid-rows-7 gap-[4px]">
                  {week.map((cell) => (
                    cell.inWindow ? (
                      <span
                        key={cell.key}
                        tabIndex={0}
                        className="h-3 w-3 rounded-[3px] border border-slate-200"
                        style={{ background: cell.covered ? heatLevel(cell.value, max) : UNKNOWN_USAGE_BACKGROUND }}
                        aria-label={`${formatCellDate(cell.date)} (UTC): ${cell.covered ? `${cell.value} skill uses` : tr("未纳入统计")}`}
                        onMouseEnter={(event) => showCellTooltip(event, cell)}
                        onMouseLeave={() => setHoveredCell(null)}
                        onFocus={(event) => showCellTooltip(event, cell)}
                        onBlur={() => setHoveredCell(null)}
                      />
                    ) : (
                      <span
                        key={cell.key}
                        className="invisible h-3 w-3 rounded-[3px] border border-slate-200"
                        aria-hidden="true"
                      />
                    )
                  ))}
                </div>
              ))}
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">{total.toLocaleString()} {tr("最近 30 天")} (UTC)</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-slate-600">
            <span className="h-3 w-3 rounded-sm" style={{background:UNKNOWN_USAGE_BACKGROUND}} />
            <span>{tr("未纳入统计")}</span>
            <span>Less</span>
            {[0, 1, 2, 3, 4].map((level) => (
              <span
                key={`legend-${level}`}
                className="h-3 w-3 rounded-[3px] border border-slate-200"
                style={{ backgroundColor: heatLevel(level, 4) }}
              />
            ))}
            <span>More</span>
          </div>
        </div>
      </div>}
      <FloatingTooltip tooltip={hoveredCell} />
    </section>
  );
}

function AgentAutoSkillsCard({ usage }: { usage: SkillsUsageResponse }) {
  const automatedSkills = usage.skills.filter((skill) => ["F3", "F4"].includes(skill.source ?? ""));
  return (
    <section className="im-agent-card">
      <div>
        <h3 className="im-agent-card-title">{tr("自动创建的 Skill")}</h3>
      </div>
      {automatedSkills.length === 0 ? (
        <p className="text-[0.8rem] text-slate-500">{tr("暂无自动创建的 skill")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[0.78rem]">
            <thead>
              <tr className="border-b border-[var(--im-border)] text-left text-[0.68rem] font-semibold uppercase tracking-[0.04em] text-slate-500">
                <th className="px-2 py-[6px]">{tr("名字")}</th>
                <th className="px-2 py-[6px]">{tr("来源")}</th>
                <th className="px-2 py-[6px]">{tr("使用次数")}</th>
                <th className="px-2 py-[6px]">{tr("状态")}</th>
              </tr>
            </thead>
            <tbody>
              {automatedSkills.map((skill) => (
                <tr key={skill.skill_id} className="border-b border-slate-100 last:border-0">
                  <td className="px-2 py-[7px] font-semibold text-slate-900">{skill.name}</td>
                  <td className="px-2 py-[7px]"><SkillBadge kind="source" value={skill.source ?? "unknown"}>{skillSourceLabel(skill.source ?? "unknown")}</SkillBadge></td>
                  <td className="px-2 py-[7px]">{skill.use_count}</td>
                  <td className="px-2 py-[7px]"><SkillBadge kind="state" value={skill.state ?? "unknown"}>{skill.state}</SkillBadge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function AgentDimensionView({ usage }: { usage: SkillsUsageResponse }) {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <AgentHeatmapCard usage={usage} />
      <AgentAutoSkillsCard usage={usage} />
    </div>
  );
}

function HealthFunnelView({ usage }: { usage: SkillsUsageResponse }) {
  const rows = [
    { label: tr("自动创建总数"), value: usage.health.created_auto_total },
    { label: tr("still active"), value: usage.health.active_auto_total },
    { label: tr("use_count > 0"), value: usage.health.used_auto_total },
  ];
  const survivalRate = usage.health.created_auto_total !== undefined && usage.health.created_auto_total > 0 && usage.health.used_auto_total !== undefined
    ? `${usage.health.used_auto_total} / ${usage.health.created_auto_total} = ${Math.round((usage.health.used_auto_total / usage.health.created_auto_total) * 100)}%`
    : "0 / 0 = 0%";
  const automatedSkills = usage.skills.filter((skill) => ["F3", "F4"].includes(skill.source ?? ""));
  return (
    <div className="grid gap-3">
      <section className="im-agent-card">
        <div>
          <h3 className="im-agent-card-title">{tr("自进化存活率")}</h3>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-4 py-2">
          {rows.map((row, index) => (
            <Fragment key={row.label}>
              {index > 0 ? <span className="text-[18px] text-slate-300">→</span> : null}
              <div className="min-w-[96px] text-center">
                <p className="m-0 text-[26px] font-extrabold text-slate-900">{row.value}</p>
                <p className="m-0 mt-1 text-[11px] text-slate-500">{row.label}</p>
              </div>
            </Fragment>
          ))}
        </div>
        <p className="m-0 mt-1 text-center text-[12px] text-slate-500">{tr("存活率")} <strong>{survivalRate}</strong></p>
      </section>
      <section className="im-agent-card">
        <div>
          <h3 className="im-agent-card-title">{tr("生命周期时间线")}</h3>
        </div>
        {automatedSkills.length === 0 ? (
          <p className="text-[13px] text-slate-500">{tr("暂无自动创建的 skill")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--im-border)] text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">{tr("名字")}</th>
                  <th className="px-2 py-2">{tr("来源")}</th>
                  <th className="px-2 py-2">{tr("创建时间")}</th>
                  <th className="px-2 py-2">{tr("首次使用")}</th>
                  <th className="px-2 py-2">{tr("最后使用")}</th>
                  <th className="px-2 py-2">{tr("状态")}</th>
                </tr>
              </thead>
              <tbody>
                {automatedSkills.map((skill) => {
                  const firstUsed = skill.session_refs?.[0]?.timestamp ?? skill.last_used_at ?? null;
                  return (
                    <tr key={skill.skill_id} className="border-b border-slate-100 last:border-0">
                      <td className="px-2 py-3 font-semibold text-slate-900">{skill.name}</td>
                      <td className="px-2 py-3"><SkillBadge kind="source" value={skill.source ?? "unknown"}>{skillSourceLabel(skill.source ?? "unknown")}</SkillBadge></td>
                      <td className="px-2 py-3 font-mono text-[12px] text-slate-500">{formatSkillTimestamp(skill.created_at)}</td>
                      <td className="px-2 py-3 font-mono text-[12px] text-slate-500">{formatSkillTimestamp(firstUsed)}</td>
                      <td className="px-2 py-3 font-mono text-[12px] text-slate-500">{formatSkillTimestamp(skill.last_used_at)}</td>
                      <td className="px-2 py-3"><SkillBadge kind="state" value={skill.state ?? "unknown"}>{skill.state}</SkillBadge></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function AgentSkillsUsagePanel({ agentId }: { agentId: string }) {
  const {t} = useTranslation();
  const [view, setView] = useState<SkillsUsageView>("list");
  const [showArchived, setShowArchived] = useState(false);
  const usageQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "skills-usage"],
    queryFn: ({signal}) => getAgentSettingsSection(agentId, "usage", signal),
    staleTime: 30_000,
  });

  if (usageQuery.isLoading) {
    return <p className="text-sm text-slate-500">{tr("Loading skill usage...")}</p>;
  }

  const read: SettingsRead<SkillsUsageResponse> | undefined = usageQuery.isError
    ? {source: usageQuery.data?.data ? "last_known" : "unavailable", data: usageQuery.data?.data ?? null, captured_at: usageQuery.data?.captured_at ?? null, error: {code: "read_failed", message: String(usageQuery.error)}}
    : usageQuery.data;
  const usage = read?.data;
  if (!usage) return <section className="im-agent-card"><SettingsReadNotice read={read} /><button type="button" className="im-btn im-btn-muted w-fit" disabled={usageQuery.isFetching} onClick={() => void usageQuery.refetch()}>{t("agents.retry")}</button></section>;
  if (!usage || usage.skills.length === 0) {
    return (
      <section className="im-agent-card">
        <div>
          <SettingsReadNotice read={read} />
          <h3 className="im-agent-card-title">{tr("No skill usage yet")}</h3>

          {read?.error && <button type="button" className="im-btn im-btn-muted w-fit" onClick={() => void usageQuery.refetch()}>{t("agents.retry")}</button>}
        </div>
      </section>
    );
  }

  return (
    <div className="grid gap-3 im-settings-skills" data-testid="agent-skills-usage-panel">
      <SettingsReadNotice read={read} />
      {read?.error && <button type="button" className="im-btn im-btn-muted w-fit" onClick={() => void usageQuery.refetch()}>{t("agents.retry")}</button>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="mb-3 flex flex-wrap gap-0" role="tablist" aria-label="Skill usage views">
          {(["list", "agent", "health"] as SkillsUsageView[]).map((item, index) => (
            <button
              key={item}
              type="button"
              className={`relative border px-[10px] py-[5px] text-[0.72rem] font-semibold transition-colors ${
                index === 0 ? "rounded-l-md" : "-ml-px"
              } ${
                index === 2 ? "rounded-r-md" : ""
              } ${
                view === item
                  ? "z-10 border-slate-900 bg-slate-900 text-white"
                  : "border-[var(--im-border)] bg-transparent text-slate-500 hover:bg-[var(--im-surface-2)]"
              }`}
              onClick={() => setView(item)}
              aria-pressed={view === item}
            >
              {item === "list" ? tr("Skill 列表") : item === "agent" ? tr("Agent 维度") : tr("自进化健康度")}
            </button>
          ))}
        </div>
        <span className="text-[12px] text-slate-500">{usage.skills.length} skills</span>
      </div>
      {view === "list" && (
        <SkillsListView
          usage={usage}
          showArchived={showArchived}
          onToggleArchived={() => setShowArchived((value) => !value)}
        />
      )}
      {view === "agent" && <AgentDimensionView usage={usage} />}
      {view === "health" && <HealthFunnelView usage={usage} />}
    </div>
  );
}

export function AgentDetailPage({ personal = false, inactive = false }: { personal?: boolean; inactive?: boolean } = {}) {
  const { agentId = "" } = useParams();
  return <AgentDetailPageContent key={agentId} agentId={agentId} personal={personal} inactive={inactive} />;
}

function AgentDetailPageContent({ agentId, personal, inactive }: { agentId: string; personal: boolean; inactive: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const isMobile = useIsMobile();
  const [refreshWorkersError, setRefreshWorkersError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AgentConfigFormState | null>(null);
  const [pendingAgent, setPendingAgent] = useState<string | null>(null);
  const baseConfig = useRef<AgentConfigFormState | null>(null);
  const [saved, setSaved] = useState(false);
  const location = useLocation();
  const [errorMessage, setErrorMessage] = useState<string | null>(() => location.state?.chatOpenFailed ? t("cooperation.chatOpenFailed") : null);
  const [applyPending, setApplyPending] = useState(false);
  const [hasAttemptedSave, setHasAttemptedSave] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSection = (inactive ? 'config' : searchParams.get("view") ?? "config") as AgentDetailSection;
  const setActiveSection = (section: AgentDetailSection) => setSearchParams({ view: section }, { replace: true });
  const savedResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (savedResetTimer.current) clearTimeout(savedResetTimer.current);
    };
  }, []);

  const lifecycle = useAgentLifecycle(agentId);
  const lifecycleState = lifecycle.query.data;
  const closed = lifecycleState?.desired === "disabled" && lifecycleState.observed === "disabled"
    && lifecycleState.applied_revision === lifecycleState.revision;
  const showLifecycleNotice = lifecycle.query.isError || lifecycle.mutation.isError || (
    lifecycleState?.desired === "disabled" && !closed
  );
  const self = useAuthStore(s => s.user?.id);
  const settings = useAgentSettingsState(agentId);
  const deletion = useAgentDeletion(agentId, closed && !personal && !!self && settings.query.data?.config.owner_id === self);
  const currentDeletion = closed && deletion.query.data?.revision === lifecycleState?.revision;
  const deleting = Boolean(deletion.query.data?.operation);
  const detailQuery = settings.query;
  const canManageRole = !!self && detailQuery.data?.config.owner_id === self;
  const roleEditor = useAgentRoleEditor(agentId, canManageRole && !inactive && activeSection === "config" && !settings.connectionReadOnly && !deleting);
  const confirmationPending = applyPending || !!detailQuery.data?.pendingOperation;
  const readOnly = settings.readOnly || confirmationPending || deleting || roleEditor.saving;
  const settingsReason = confirmationPending && (!settings.reason || settings.reason === 'refreshingEditable') ? 'pending' : settings.reason;

  const capabilities = detailQuery.data?.capabilities;
  useEffect(() => {
    const config = detailQuery.data?.config;
    if (!config) return;
    setDraft(current => {
      if (current && baseConfig.current && !sameEditableConfig(current, baseConfig.current, capabilities, personal) && !sameEditableConfig(current, config, capabilities, personal)) return current;
      baseConfig.current = config;
      return config;
    });
  }, [detailQuery.data?.config, capabilities, personal]);

  const capabilityEditor = useCapabilityEditor(draft, setDraft, capabilities, agentId, personal);
  const owningNode = detailQuery.data?.owningNode ?? null;
  const modelOptions = capabilities?.model_options ?? [];
  const platformDefaultModel = capabilities?.platform_default_model ?? null;
  const normalizedDraft = useMemo(
    () => (draft ? normalizeAgentConfig(draft, capabilities, personal) : null),
    [draft, capabilities, personal],
  );
  const availableModels = useMemo(
    () => resolveModelOptions(capabilities?.model_options, draft?.default_model ?? null, draft?.model_fallbacks),
    [capabilities?.model_options, draft?.default_model, draft?.model_fallbacks]
  );
  const validationErrors = useMemo(() => (normalizedDraft ? validateDraft(normalizedDraft) : {}), [normalizedDraft]);
  const hasValidationErrors = Object.keys(validationErrors).length > 0;
  const hasStaleReasoning = detailQuery.data?.liveCapabilities === true && !readOnly && isStaleReasoningEffort(
    modelOptions,
    effectiveReasoningModel(draft?.default_model ?? null, platformDefaultModel),
    draft?.reasoning_effort ?? null,
  );
  const catalog = useMemo(
    () => capabilityCatalog(capabilities, draft?.work_mode, personal, draft),
    [capabilities, draft, personal],
  );
  const fixedTools = catalog.fixed_tools;
  const absent = (names: string[], options: {name: string}[]) => names.filter(name => !options.some(option => option.name === name));
  const missingModels = absent([draft?.default_model, ...(draft?.model_fallbacks ?? [])].filter((name): name is string => !!name), modelOptions);
  const sanitizedAllowlist = normalizedDraft?.tool_allowlist ?? [];
  const missingTools = absent(sanitizedAllowlist.filter(name => name !== 'memory'), [...(capabilities?.tools ?? []), ...fixedTools.map(name => ({name}))]);
  const effectiveTools = useMemo(
    () => (draft ? effectiveSelectedTools({ ...draft, tool_allowlist: sanitizedAllowlist }, catalog) : []),
    [draft, sanitizedAllowlist, catalog],
  );
  const draftAllowsPluginManager = effectiveTools.includes("plugin_manager");
  const missingSkills = absent(draft?.skills ?? [], capabilities?.skills ?? []);
  const missingAllowedSkills = (draft?.skills_selection_mode ?? ((draft?.skills.length ?? 0) > 0 ? "explicit_allowlist" : "default_discovery")) === "explicit_allowlist" ? missingSkills : [];
  const catalogCurrent = detailQuery.data?.liveCapabilities === true && !readOnly;
  const catalogInvalid = catalogCurrent && (missingModels.length > 0 || missingTools.length > 0 || missingAllowedSkills.length > 0);
  const configDirty = !!(draft && baseConfig.current && !sameEditableConfig(draft, baseConfig.current, capabilities, personal));
  const isDirty = configDirty || roleEditor.dirty;
  useDesktopUnsavedForm(isDirty);
  const versionConflict = configDirty && baseConfig.current?.profile_version !== detailQuery.data?.config.profile_version;
  const queryErrorDetail =
    detailQuery.error instanceof Error
      ? detailQuery.error.message.split(" failed: ").at(-1) ?? detailQuery.error.message
      : "Unable to load this agent.";

  function markSaved() {
    setSaved(true);
    setHasAttemptedSave(false);
    if (savedResetTimer.current) clearTimeout(savedResetTimer.current);
    savedResetTimer.current = setTimeout(() => {
      setSaved(false);
      savedResetTimer.current = null;
    }, 1800);
  }

  const [confirmingScopeWiden, setConfirmingScopeWiden] = useState(false);
  const workerPolicyError = useMemo(
    () =>
      validateWorkerPolicyDraft(
        draft?.worker_policy,
        capabilities?.worker_runtimes ?? [],
        draft?.work_mode,
        zh,
        detailQuery.data?.display.data?.revoked_runtimes,
        draft?.default_model ?? platformDefaultModel,
      ),
    [draft?.worker_policy, capabilities?.worker_runtimes, draft?.work_mode, zh, detailQuery.data?.display.data?.revoked_runtimes, draft?.default_model, platformDefaultModel],
  );
  const activeNodeIdForRefresh = draft?.node_id ?? capabilities?.node_id ?? "";
  const refreshWorkersMutation = useMutation({
    mutationFn: () => refreshNodeWorkers(activeNodeIdForRefresh),
    onSuccess: (res) => {
      setRefreshWorkersError(null);
      queryClient.setQueryData<AgentDetailState>(
        ["settings", "agents", agentId, "detail-state"],
        (prev) =>
          prev
            ? {
                ...prev,
                capabilities: {
                  ...prev.capabilities,
                  worker_runtimes: res.worker_runtimes,
                },
              }
            : prev,
      );
      void detailQuery.refetch();
    },
    onError: (err) => {
      setRefreshWorkersError(err instanceof Error ? err.message : "Failed to refresh worker models");
    },
  });
  const configSaveBlocked = readOnly || detailQuery.isError || !detailQuery.data?.ready || detailQuery.isFetching || versionConflict || catalogInvalid || hasStaleReasoning || Boolean(workerPolicyError);
  const mutation = useMutation({
    mutationFn: (next: AgentConfigFormState & { confirm_scope_widen?: boolean }) => {
      if (settings.readOnly || confirmationPending || deleting || detailQuery.isError || !detailQuery.data?.ready || detailQuery.isFetching || versionConflict) throw new Error(t("agents.settings.refreshing"));
      const {
        updated_at: _updatedAt,
        owner_id: _ownerId,
        agent_id: _agentId,
        workspace_root: _workspaceRoot,
        workspace_is_default: _workspaceIsDefault,
        node_id: _nodeId,
        node_name: _nodeName,
        node_status: _nodeStatus,
        ...payload
      } = next;
      return updateAgentConfig(agentId, payload);
    },
    onSuccess: async (updated) => {
      setConfirmingScopeWiden(false);
      setApplyPending(false);
      setErrorMessage(null);
      markSaved();
      if (updated && capabilities) {
        const nextConfig = {
          ...updated,
          node_id: updated.node_id ?? owningNode?.node_id ?? capabilities.node_id,
          node_name: owningNode?.node_name ?? updated.node_name ?? null,
          node_status: owningNode?.status ?? updated.node_status ?? capabilities.node_status ?? null
        };
        baseConfig.current = nextConfig;
        setDraft(nextConfig);
        queryClient.setQueryData(["settings", "agents", agentId, "detail-state"], {
          ...detailQuery.data, config: nextConfig, ready: false,
        });
        void detailQuery.refetch();
      }
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"], exact: true });
      void queryClient.invalidateQueries({ queryKey: ["chat"] });
      void queryClient.invalidateQueries({ queryKey: ["personal-agent"] });
      void queryClient.invalidateQueries({ queryKey: ["contacts"] });
      void queryClient.invalidateQueries({ queryKey: ["public-agents"] });
    },
    onError: (error) => {
      setSaved(false);
      if (isConfigApplyPendingError(error)) {
        setApplyPending(true);
        setErrorMessage(null);
        return;
      }
      if (error instanceof AgentConfigRequestError && error.code === "scope_widen_confirmation_required") {
        setApplyPending(false);
        setErrorMessage(null);
        setConfirmingScopeWiden(true);
        return;
      }
      setApplyPending(!(error instanceof AgentConfigRequestError));
      void detailQuery.refetch();
      if (capabilityEditor.reject(error)) { setErrorMessage(null); return; }
      const detail = getAgentConfigRequestDetail(error);
      const status = getAgentConfigRequestStatus(error);
      setErrorMessage(
        status === 409 && !(error instanceof AgentConfigRequestError && error.code === "agent_node_offline")
          ? t("agents.form.access.reasoning.saveConflict", { detail: `${status}: ${detail}` })
          : detail,
      );
    }
  });

  useEffect(() => {
    if (!applyPending) return;
    const retryInterval = window.setInterval(() => {
      void detailQuery.refetch().then((result) => {
        if (result.isSuccess && !result.data.pendingOperation) {
          setApplyPending(false);
          return;
        }
        if (result.error && !isConfigApplyPendingError(result.error)) {
          setApplyPending(false);
          setErrorMessage(getAgentConfigRequestDetail(result.error));
        }
      });
    }, 1_000);
    return () => window.clearInterval(retryInterval);
  }, [applyPending, detailQuery.refetch]);

  const openDirectChatMutation = useMutation({
    mutationFn: async () => {
      return createConversation({
        title: draft?.display_name || agentId,
        type: "direct",
        participants: [{ type: "agent", id: agentId }]
      });
    },
    onSuccess: async ({ id: conversationId }) => {
      setErrorMessage(null);
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conversationId}`);
    },
    onError: (error) => {
      // R9-2: surface the failure prominently instead of swallowing it. Older
      // builds left the user staring at an unresponsive button after a 404 on
      // /im/v1/users; that "broken-feeling" silence is now an explicit banner.
      setErrorMessage(
        error instanceof Error ? error.message.split(" failed: ").at(-1) ?? error.message : "Open direct chat failed"
      );
    }
  });

  function markTouched(field: "display_name") {
    setTouched((current) => ({ ...current, [field]: true }));
  }

  function shouldShowError(field: "display_name") {
    return (hasAttemptedSave || touched[field]) && validationErrors[field];
  }

  function selectAgent(nextID: string) {
    if (nextID === agentId || roleEditor.saving || mutation.isPending) return;
    if (isDirty) setPendingAgent(nextID);
    else navigate(`/settings/agents/${encodeURIComponent(nextID)}`);
  }

  function handleDiscard() {
    roleEditor.discard();
    setSaved(false);
    if (detailQuery.data?.config) {
      const config = !readOnly ? detailQuery.data.config : baseConfig.current;
      if (!config) return;
      baseConfig.current = config;
      setDraft(config);
      setErrorMessage(null);
      setHasAttemptedSave(false);
      setTouched({});
    }
  }

  function renderDetailState(content: ReactNode) {
    const statePanel = (
      <div
        data-testid="agent-detail-state-panel"
        className="im-agent-settings flex min-h-0 flex-1 items-start overflow-y-auto bg-white px-4 py-6 sm:px-7"
      >
        {content}
      </div>
    );
    if (isMobile) return statePanel;
    return (
      <div className="flex h-full overflow-hidden">
        <AgentsRailDesktop activeId={agentId} onSelectAgent={selectAgent} />
        {statePanel}
      </div>
    );
  }

  function renderLoadingState() {
    return renderDetailState(
      <section
        data-testid="agent-detail-loading"
        role="status"
        aria-live="polite"
        className="flex items-center gap-3"
      >
        <span
          className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-slate-200 border-t-[var(--im-accent)]"
          aria-hidden="true"
        />
        <p className="m-0 text-sm font-medium text-slate-600">{t("agents.detail.loading")}</p>
      </section>
    );
  }

  if (detailQuery.isLoading && !draft) {
    return renderLoadingState();
  }

  if (detailQuery.isError && !draft) {
    return renderDetailState(
      <section
        data-testid="agent-detail-error"
        className="grid w-full max-w-[520px] gap-3"
      >
        <div className="space-y-1">
          <p className="text-sm font-semibold text-rose-700">{t("agents.loadError")}</p>
          <p className="break-words text-sm text-slate-600">{queryErrorDetail}</p>
        </div>
        <button className="im-btn im-btn-muted w-fit" type="button" onClick={() => void detailQuery.refetch()}>
          {t("agents.retry")}
        </button>
      </section>
    );
  }

  if (!draft || !normalizedDraft || !capabilities) {
    return renderLoadingState();
  }

  const displayedNodeName =
    draft.node_name ?? capabilities.node_name ?? owningNode?.node_name ?? draft.node_id ?? capabilities.node_id ?? "—";
  const displayedNodeId = draft.node_id ?? capabilities.node_id ?? "—";
  const displayedNodeStatusRaw = settings.nodeState;
  const displayedNodeStatus = displayedNodeStatusRaw.toLowerCase();

  let footerStatusClass = "im-agent-footer-status";
  let footerStatusText = t("agents.detail.noChanges");
  if (versionConflict) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = t("agents.settings.conflict");
  } else if (errorMessage) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = errorMessage;
  } else if (hasAttemptedSave && (hasValidationErrors || hasStaleReasoning)) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = hasStaleReasoning
      ? t("agents.form.access.reasoning.staleError")
      : t("agents.form.errors.required");
  } else if (confirmationPending) {
    footerStatusText = t("agents.form.access.reasoning.applyPending");
  } else if (mutation.isPending || roleEditor.saving) {
    footerStatusClass = "im-agent-footer-status";
    footerStatusText = t("agents.detail.saving");
  } else if (saved && !isDirty) {
    footerStatusClass = "im-agent-footer-status saved";
    footerStatusText = t("agents.detail.saved");
  } else if (isDirty) {
    footerStatusClass = "im-agent-footer-status dirty";
    footerStatusText = t("agents.detail.unsavedChanges");
  }
  const saveBlocked = mutation.isPending || roleEditor.saving || applyPending || !isDirty
    || (configDirty && configSaveBlocked)
    || (roleEditor.dirty && (!roleEditor.available || roleEditor.tooLong));
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setHasAttemptedSave(true);
    setErrorMessage(null);
    if (saveBlocked || (configDirty && hasValidationErrors) || !normalizedDraft) return;
    setSaved(false);
    if (roleEditor.dirty) {
      try { await roleEditor.save(); }
      catch { return; } // The role field retains its draft and reports the failure.
    }
    const currentSavedScope = detailQuery.data?.config.collaboration_scope ?? "team";
    if (configDirty && currentSavedScope === "owner_only" && normalizedDraft.collaboration_scope !== "owner_only") {
      setConfirmingScopeWiden(true);
      return;
    }
    if (configDirty) mutation.mutate(normalizedDraft);
    else markSaved();
  }

  const detailPanel = (
    <form
      data-testid="agent-detail"
      className="im-agent-panel im-agent-settings"
      onSubmit={handleSubmit}
    >
      <header className="im-agent-panel-header">
        <div className="im-agent-panel-header-row">
          {isMobile && (
            <button
              type="button"
              aria-label={t("agents.title")}
              onClick={() => navigate("/settings/agents")}
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                border: "none",
                background: "oklch(0.91 0.006 240)",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 16,
                color: "oklch(0.40 0.01 240)",
                flexShrink: 0
              }}
            >
              ‹
            </button>
          )}
          <Avatar id={agentAvatarId(draft.agent_id)} size={32} status={displayedNodeStatus === "online" ? "online" : "offline"} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="im-agent-panel-title-line">
              <h2 className="im-agent-panel-title">{draft.display_name || draft.agent_id}</h2>
              <AgentLifecycleStatus lifecycle={lifecycle} online={displayedNodeStatus === "online"} compact />
            </div>
            <p className="im-agent-panel-subtitle im-agent-panel-node-line">
              <span className="im-agent-panel-agent-id">{draft.agent_id}</span>
              <span
                className={`im-agent-panel-node ${displayedNodeStatus === "online" ? "online" : ""}`}
              >
                <span className="dot" /> {displayedNodeName}
              </span>
            </p>
          </div>
          <div className="im-agent-header-actions">
              <AgentLifecycleAction lifecycle={lifecycle} canManage={!deleting && !!self && draft.owner_id === self} online={displayedNodeStatus === "online"} />
              <button
                type="button"
                className="im-settings-action"
                disabled={openDirectChatMutation.isPending}
                onClick={() => openDirectChatMutation.mutate()}
              >
                {openDirectChatMutation.isPending ? t("agents.detail.openChatPending") : t("agents.detail.openChat")}
              </button>
              {currentDeletion && !personal && !!self && draft.owner_id === self && <AgentDeletionControls deletion={deletion} name={detailQuery.data?.config.display_name || agentId} online={displayedNodeStatus === "online"} active={!inactive} />}
              {activeSection === "config" && isDirty && <span className="im-settings-save-state">{t("agents.detail.unsavedChanges")}</span>}
            </div>
        </div>
        {showLifecycleNotice && <AgentLifecycleStatus lifecycle={lifecycle} online={displayedNodeStatus === "online"} />}
        {!inactive && (currentDeletion || deleting) && !personal && !!self && draft.owner_id === self && <AgentDeletionStatus deletion={deletion} online={displayedNodeStatus === "online"} />}
        {errorMessage ? (
          <p
            data-testid={openDirectChatMutation.isError ? "open-chat-error" : "agent-save-error"}
            role="alert"
            className="im-agent-footer-status error"
            aria-live="polite"
          >
            {errorMessage}
          </p>
        ) : null}
        <nav
          className="im-agent-settings-tabs"
          aria-label={t("agents.detail.sections.navLabel")}
        >
          {([
            ...(draft.work_mode === "global" ? [["work", t("agents.detail.sections.work")]] : []),
            ["overview", t("agents.detail.sections.overview")],
            ["config", t("agents.detail.sections.config")],
            ["channels", t("agents.detail.sections.channels")],
            ["skills", t("agents.detail.sections.skills")],
            ["plugins", t("agents.detail.sections.plugins")],
            ["sessions", t("agents.detail.sections.sessions")],
          ] as Array<[AgentDetailSection, string]>).map(([section, label]) => (
            <button
              key={section}
              type="button"

              aria-pressed={activeSection === section}
              onClick={() => setActiveSection(section)}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>

      {settingsReason && <div className="im-settings-availability" role="status" data-testid="settings-availability">
        <p className="text-sm text-slate-600">{t(`agents.settings.${settingsReason}`)}</p>
        <SettingsReadNotice read={detailQuery.data?.display} />
        {confirmationPending && settingsReason !== "pending" && <p className="im-agent-field-help">{t("agents.settings.pending")}</p>}
        <button type="button" className="im-settings-action" disabled={detailQuery.isFetching} onClick={() => void queryClient.invalidateQueries({queryKey: ["settings", "agents", agentId]})}>{t("agents.settings.retry")}</button>
      </div>}
      <div className={`im-agent-panel-body im-agent-detail-body ${activeSection === "work" ? "im-agent-work-body" : activeSection === "config" ? "im-settings-config" : ""}`}>
        {activeSection === "work" && draft.work_mode === "global" ? (
          <AgentWorkPanel agentId={agentId} agentName={draft.display_name} />
        ) : activeSection === "skills" ? (
          <AgentSkillsUsagePanel agentId={agentId} />
        ) : activeSection === "plugins" ? (
          <AgentPluginsPanel agentId={agentId} readOnly={settings.connectionReadOnly} />
        ) : activeSection === "overview" ? (
          <AgentOverviewPanel config={detailQuery.data!.config} model={platformDefaultModel} nodeName={displayedNodeName} nodeState={displayedNodeStatus} personal={personal} onConfigure={() => setActiveSection("config")} />
        ) : activeSection === "channels" ? (
          <AgentChannelsPanel agentId={agentId} nodeStatus={displayedNodeStatusRaw} readOnly={settings.connectionReadOnly} />
        ) : activeSection === "sessions" ? (
          <AgentSessionsPanel agentId={agentId} />
        ) : (
          <>
        <section className="im-agent-card">
          <div>
            <h3 className="im-agent-card-title">{t("agents.form.identity.title")}</h3>
            <p className="im-settings-section-meta">{tr("工作模式")}：{personal ? t("pa.label") : draft.work_mode === "global" ? tr("全局模式") : tr("单 Thread")} · {tr("创建后固定")}</p>
          </div>
          {/* M19/R11-4: Identity row1 = Agent ID + Display Name (Owner UUID 对用户无意义, 移除). */}
          <div className="im-agent-card-grid-2" data-testid="agent-identity-row1">
            <div className="im-agent-field">
              <Label.Root htmlFor="agent-id">{t("agents.form.identity.agentId")}</Label.Root>
              <input id="agent-id" className="im-input im-agent-input-mono" value={draft.agent_id} disabled />
            </div>
            <div className="im-agent-field">
              <Label.Root htmlFor="display-name">{t("agents.form.identity.displayName")}</Label.Root>
              <input
                disabled={readOnly}
                id="display-name"
                className="im-input"
                value={draft.display_name}
                aria-invalid={Boolean(shouldShowError("display_name"))}

                onBlur={() => markTouched("display_name")}
                onChange={(event) => {
                  setSaved(false);
                  setErrorMessage(null);
                  setDraft({ ...draft, display_name: event.target.value });
                }}
              />
              {shouldShowError("display_name") ? (
                <p className="im-agent-field-error">{validationErrors.display_name}</p>
              ) : null}
            </div>
          </div>
          <div className="im-agent-field">
            <Label.Root htmlFor="description">{t("agents.form.identity.description")}</Label.Root>
            <input
              disabled={readOnly}
              id="description"
              className="im-input"
              value={draft.description ?? ""}

              onChange={(event) => {
                setSaved(false);
                setErrorMessage(null);
                setDraft({ ...draft, description: event.target.value });
              }}
            />
          </div>
        </section>

        <section className="im-agent-card">
          <div><h3 className="im-agent-card-title">{t("agents.redesign.model")}</h3></div>
          <div className="im-settings-model-fields">
          <ModelFallbackField
            label={t("agents.form.access.model")}
            labelHtmlFor="default-model"
            models={availableModels}
            primary={effectiveReasoningModel(draft.default_model, platformDefaultModel)}
            value={draft.model_fallbacks ?? []}
            disabled={readOnly}
            onChange={(modelFallbacks) => {
              setSaved(false);
              setErrorMessage(null);
              setDraft({ ...draft, model_fallbacks: modelFallbacks });
            }}
          >
            <select
              id="default-model"
              className="im-input"
              value={draft.default_model ?? ""}

              disabled={readOnly}
              onChange={(event) => {
                setSaved(false);
                setErrorMessage(null);
                const defaultModel = event.target.value || null;
                const effectiveModel = effectiveReasoningModel(defaultModel, platformDefaultModel);
                setDraft({
                  ...draft,
                  default_model: defaultModel,
                  model_fallbacks: fallbacksAfterPrimaryChange(draft.model_fallbacks ?? [], effectiveModel),
                  reasoning_effort: reasoningEffortAfterModelChange(
                    modelOptions,
                    effectiveModel,
                    draft.reasoning_effort,
                  ),
                });
              }}
            >
              <option value="">
                {platformDefaultModel
                  ? t("agents.form.access.modelPlatformDefault", { model: platformDefaultModel })
                  : t("agents.form.access.modelPlatformDefaultPlain")}
              </option>
              {availableModels.map((model) => {
                const providerName = model.provider_display_name || model.provider;
                const providerSuffix = providerName ? ` · ${providerName}` : "";
                const baseLabel = `${model.display_name || model.name}${providerSuffix}`;
                return (
                  <option key={model.name} value={model.name}>
                    {model.name === platformDefaultModel
                      ? `${baseLabel} ${t("agents.form.access.modelDefaultSuffix")}`
                      : baseLabel}
                  </option>
                );
              })}
            </select>
          </ModelFallbackField>
          {catalogCurrent && missingModels.length > 0 && <p className="im-agent-field-error">{t("agents.settings.catalogUnavailable", {names: missingModels.join(", ")})}</p>}
          <ModelReasoningField
            idPrefix="detail-agent"
            disabled={readOnly}
            capabilitiesKnown={detailQuery.data?.liveCapabilities === true && !readOnly}
            lastKnownValue={detailQuery.data?.display.data?.derived_current ? detailQuery.data.display.data.reasoning?.value : null}
            modelOptions={modelOptions}
            selectedModel={effectiveReasoningModel(draft.default_model, platformDefaultModel)}
            value={draft.reasoning_effort}
            applyPending={applyPending}
            onChange={(reasoningEffort) => {
              setSaved(false);
              setErrorMessage(null);
              setDraft({ ...draft, reasoning_effort: reasoningEffort });
            }}
          />
          <WorkerPolicyField
            workMode={draft.work_mode ?? "global"}
            value={draft.worker_policy ?? null}
            nodeCatalog={capabilities.worker_runtimes ?? []}
            dshModelOptions={availableModels}
            platformDefaultModel={platformDefaultModel}
            agentDefaultModel={draft.default_model ?? null}
            serverRevokedRuntimes={detailQuery.data?.display.data?.revoked_runtimes}
            disabled={readOnly}
            offlineNotice={settings.nodeState === "offline"}
            onChange={(workerPolicy) => {
              setSaved(false);
              setErrorMessage(null);
              setDraft({ ...draft, worker_policy: workerPolicy });
            }}
            onRefreshWorkers={activeNodeIdForRefresh ? () => refreshWorkersMutation.mutateAsync() : undefined}
            refreshing={refreshWorkersMutation.isPending}
            refreshError={refreshWorkersError}
          />
          </div>
        </section>

        {personal && <PersonalAgentSettings agentId={agentId} readOnly={settings.connectionReadOnly} />}

        {/* feat-379-M3: Behavior card replaced with BehaviorCard component */}
        {capabilityEditor.toast}
        <BehaviorCard
          agentId={agentId}
          personal={personal}
          savedScope={detailQuery.data?.config.collaboration_scope ?? "team"}
          draft={draft}
          catalog={catalog}
          roleEditor={canManageRole && <AgentRoleEditor editor={roleEditor} />}
          inheritedRules={capabilities.inherited_approval_rules}
          capabilityFeatures={(capabilities.features ?? []).filter(feat =>
            personal || (feat.modes ? feat.modes.includes(draft.work_mode === "single_thread" ? "single_thread" : "global") : (draft.work_mode === "global" || feat.key !== "proactive_planning")),
          )}
          capabilitiesKnown={detailQuery.data?.liveCapabilities === true}
          readOnly={readOnly}
          unknownFeatures={detailQuery.data?.display.data?.features.filter(feature => feature.enabled === null).map(feature => feature.key)}
          onApprovalModeChange={(value) => {
            setSaved(false);
            setErrorMessage(null);
            setDraft({ ...draft, approval_mode: value });
          }}
          onFeatureToggle={(key, value) => {
            setErrorMessage(null);
            setSaved(false);
            void capabilityEditor.apply([{ kind: "feature", name: key, enabled: value }]);
          }}
          onScopeChange={(value) => {
            setSaved(false);
            setErrorMessage(null);
            setDraft({ ...draft, collaboration_scope: value });
          }}
        />

        {/* feat-394 M9 R6: HeartbeatCard — show cadence/activeHours config panel.
            When heartbeat is in capabilityFeatures (M9+), enable is controlled by
            the Features checkbox list above; the card renders only when enabled. */}
        {(() => {
          const hbInFeatures = capabilities?.features?.some((f: { key: string }) => f.key === "heartbeat") ?? false;
          // When heartbeat is a registered feature, show card only when the feature is on.
          // Otherwise (old Gateway), always show (backward compat).
          if (hbInFeatures && !draft.features?.heartbeat) return null;
          return (
            <HeartbeatCard
              agentId={agentId}
              readOnly={readOnly}
              draft={draft}
              onToggle={(enabled) => {
                // feat-394 M9-E: enable is in features["heartbeat"]; toggle via features only.
                setSaved(false);
                setErrorMessage(null);
                void capabilityEditor.apply([{ kind: "feature", name: "heartbeat", enabled }]);
              }}
              onEveryChange={(every) => {
                setSaved(false);
                setErrorMessage(null);
                setDraft({ ...draft, heartbeat: { ...(draft.heartbeat ?? {}), every } });
              }}
              onActiveHoursChange={(start, end) => {
                setSaved(false);
                setErrorMessage(null);
                // feat-394-M11: no hardcoded "30m" fallback when spreading prev heartbeat.
                const prevHb = draft.heartbeat ?? {};
                const active_hours = start || end
                  ? { ...(prevHb.active_hours ?? {}), start, end }
                  : undefined;
                setDraft({ ...draft, heartbeat: { ...prevHb, active_hours } });
              }}
              hideEnableToggle={hbInFeatures}
            />
          );
        })()}

        {/* feat-394-M2 decision 5: CronCard — per-agent cron enable/disable.
            feat-394 M9 R6: when cron_scheduling is in capabilityFeatures, the enable
            toggle moves to the Features list; card renders only when cron feature is on. */}
        {(() => {
          const cronInFeatures = capabilities?.features?.some((f: { key: string }) => f.key === "cron_scheduling") ?? false;
          if (cronInFeatures && !draft.features?.cron_scheduling) return null;
          return (
            <CronCard
              operationReadOnly={settings.connectionReadOnly}
              agentId={agentId}
              readOnly={readOnly}
              draft={draft}
              onToggle={(enabled) => {
                // feat-394 M9-E: enable is in features["cron_scheduling"]; no draft.cron object.
                setSaved(false);
                setErrorMessage(null);
                void capabilityEditor.apply([{ kind: "feature", name: "cron_scheduling", enabled }]);
              }}
              hideEnableToggle={cronInFeatures}
            />
          );
        })()}

        <section className="im-agent-card">
          <div>
            <h3 className="im-agent-card-title">{t("agents.form.access.title")}</h3>
            <button
              type="button"
              className="im-agent-access-skills-link"
              onClick={() => setActiveSection("skills")}
            >
              {t("agents.redesign.viewSkillStats")}
            </button>
          </div>
          <div className="grid gap-4">
            <SkillSourceSelector
              testId="pill-selector-skills"
              readOnly={readOnly}
              label={t("agents.form.access.skills")}
              selected={draft.skills}
              selectionMode={
                draft.skills_selection_mode ??
                (draft.skills.length > 0 ? "explicit_allowlist" : "default_discovery")
              }
              options={[...capabilities.skills, ...missingSkills.map(name => ({name, description: ""}))]}
              discoveryConfirmed={!!(detailQuery.data?.liveCapabilities || detailQuery.data?.display.data?.derived_current)}
              workspaceRoot={draft.workspace_root ?? ""}
              isLoading={detailQuery.isLoading}
              errorMessage={detailQuery.isError ? queryErrorDetail : null}
              onRetry={() => void detailQuery.refetch()}
              onChange={(skills) => {
                setSaved(false);
                capabilityEditor.skills(skills);
              }}
            />
            {catalogCurrent && missingAllowedSkills.length > 0 && <p className="im-agent-field-error">{t("agents.settings.catalogUnavailable", {names: missingAllowedSkills.join(", ")})}</p>}
            {!detailQuery.data?.liveCapabilities && (!detailQuery.data?.display.data || !detailQuery.data.display.data.derived_current) && <p className="im-agent-field-help">{t("agents.settings.skillsUnknown")}</p>}
            <div className="h-px bg-[var(--im-border)]" aria-hidden="true" />
            <PillSelector
              testId="pill-selector-tools"
              collapsible
              defaultExpanded={false}
              countSummary={(enabled, total) => t("agents.form.access.toolsCount", { enabled, total })}
              readOnly={readOnly}
              label={t("agents.form.access.tools")}
              labelAction={
                <button
                  type="button"
                  className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-sm text-[var(--im-accent)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--im-accent)]"
                  onClick={() => setActiveSection("plugins")}
                >
                  {t("agents.plugins.manage")}
                  <span aria-hidden="true">→</span>
                </button>
              }
              selected={[...new Set([...effectiveTools, ...fixedTools])].filter(name => name !== 'memory')}
              fixed={fixedTools}
              options={[
                ...capabilities.tools.map((tool) =>
                  tool.source_group === "workspace"
                    ? { ...tool, enabled: fixedTools.includes(tool.name) || (draftAllowsPluginManager && tool.enabled !== false) }
                    : tool,
                ),
                ...[...missingTools, ...fixedTools.filter(name => !capabilities.tools.some(tool => tool.name === name))].map(name => ({name})),
              ]}
              isLoading={detailQuery.isLoading}
              errorMessage={detailQuery.isError ? queryErrorDetail : null}
              onRetry={() => void detailQuery.refetch()}
              onToggleOption={(option, nextEnabled) => {
                setSaved(false);
                capabilityEditor.toggleTool(option.name, nextEnabled);
              }}
              onChange={(toolAllowlist) => {
                setSaved(false);
                capabilityEditor.tools([...toolAllowlist, ...draft.tool_allowlist.filter(name => name === 'memory')]);
              }}
            />
            {effectiveTools.includes("computer_use") && displayedNodeId && (
              <BrowserPairingSection
                variant="agent-callout"
                nodeId={displayedNodeId}
                computerName={displayedNodeName || undefined}
                online={displayedNodeStatus === "online"}
              />
            )}
          </div>
          {catalogCurrent && missingTools.length > 0 && <p className="im-agent-field-error">{t("agents.settings.catalogUnavailable", {names: missingTools.join(", ")})}</p>}

        </section>

        <section className="im-agent-card">
          <div>
            <h3 className="im-agent-card-title">{t("agents.form.workspace.title")}</h3>
          </div>
          <div className="im-agent-card-grid-2">
            <div className="im-agent-field">
              <Label.Root htmlFor="workspace-root">{t("agents.form.workspace.workspaceRoot")}</Label.Root>
              <input
                id="workspace-root"
                className="im-input im-agent-input-mono"
                value={draft.workspace_root ?? ""}
                placeholder={t("agents.form.workspace.pending")}
                disabled
              />
            </div>
            <div className="im-agent-field">
              <Label.Root htmlFor="profile-version">{t("agents.form.workspace.profileVersion")}</Label.Root>
              <input
                id="profile-version"
                className="im-input"
                value={t("agents.detail.version", { version: draft.profile_version })}
                disabled
              />
            </div>
          </div>
          <div className="im-agent-card-grid-2">
            <div className="im-agent-field">
              <Label.Root htmlFor="owning-node">{t("agents.form.workspace.owningNode")}</Label.Root>
              <input id="owning-node" className="im-input" value={`${displayedNodeName} (${displayedNodeId})`} disabled />
            </div>
            <div className="im-agent-field">
              <Label.Root htmlFor="last-updated">{t("agents.form.workspace.lastUpdated")}</Label.Root>
              <input id="last-updated" className="im-input" value={formatUpdatedAt(draft.updated_at)} disabled />
            </div>
          </div>
        </section>
          </>
        )}
      </div>

      {activeSection === "config" ? (
        <footer
          className="im-agent-footer im-agent-detail-footer"
          aria-live="polite"
          style={{
            paddingBottom: isMobile ? "calc(14px + env(safe-area-inset-bottom, 0px))" : "14px"
          }}
        >
          <p className={footerStatusClass}>{footerStatusText}</p>
          <div className="im-agent-footer-actions">
            {isDirty && (
              <button
                className="im-btn im-btn-muted"
                type="button"
                disabled={mutation.isPending || roleEditor.saving || applyPending}
                onClick={handleDiscard}
              >
                {t("agents.detail.discard")}
              </button>
            )}
            <button
              className="im-btn im-btn-primary"
              type="submit"
              disabled={saveBlocked}
            >
              {mutation.isPending || roleEditor.saving ? t("agents.detail.saving") : t("agents.detail.saveAgent")}
            </button>
          </div>
        </footer>
      ) : null}
      {confirmingScopeWiden && normalizedDraft && (
        <div className="chat-modal-backdrop" role="presentation">
          <section className="chat-modal" role="dialog" aria-modal="true" aria-labelledby="agent-scope-widen-title">
            <header className="chat-modal-header bg-white">
              <h2 id="agent-scope-widen-title">{t("agents.form.behavior.widenScopeTitle")}</h2>
            </header>
            <div className="chat-modal-body">
              <p className="m-0 text-sm text-slate-600">
                {t(
                  personal
                    ? "agents.form.behavior.widenScopePaBody"
                    : normalizedDraft.work_mode === "global"
                      ? (normalizedDraft.collaboration_scope === "project"
                        ? "agents.form.behavior.widenScopeGlobalToProjectBody"
                        : "agents.form.behavior.widenScopeGlobalToTeamBody")
                      : "agents.form.behavior.widenScopeThreadBody",
                )}
              </p>
            </div>
            <footer className="chat-modal-footer bg-white">
              <button
                className="chat-modal-btn-ghost"
                type="button"
                disabled={mutation.isPending}
                onClick={() => setConfirmingScopeWiden(false)}
              >
                {t("common.cancel")}
              </button>
              <button
                className="chat-modal-btn-primary"
                type="button"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate({ ...normalizedDraft, confirm_scope_widen: true })}
              >
                {t("agents.form.behavior.widenScopeConfirm")}
              </button>
            </footer>
          </section>
        </div>
      )}
      {pendingAgent && (
        <div className="chat-modal-backdrop" role="presentation">
          <section className="chat-modal" role="dialog" aria-modal="true" aria-labelledby="agent-detail-unsaved-title">
            <header className="chat-modal-header bg-white"><h2 id="agent-detail-unsaved-title">{t("agents.create.unsavedExitTitle")}</h2></header>
            <div className="chat-modal-body"><p className="m-0 text-sm text-slate-600">{t("agents.create.unsavedExitBody")}</p></div>
            <footer className="chat-modal-footer bg-white">
              <button className="chat-modal-btn-ghost" type="button" onClick={() => setPendingAgent(null)}>{t("agents.create.keepEditing")}</button>
              <button className="chat-modal-btn-primary" type="button" disabled={roleEditor.saving || mutation.isPending} onClick={() => navigate(`/settings/agents/${encodeURIComponent(pendingAgent)}`)}>{t("agents.create.leaveWithoutSaving")}</button>
            </footer>
          </section>
        </div>
      )}
    </form>
  );

  return (
    <div className="flex h-full overflow-hidden">
      {!isMobile && <AgentsRailDesktop activeId={agentId} onSelectAgent={selectAgent} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[oklch(0.93_0.007_240)]">
        {detailPanel}
      </div>
    </div>
  );
}
