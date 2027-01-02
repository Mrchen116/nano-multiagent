import { ExecutionModeField } from "./execution-mode-field";
import { MessageCircle } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { AgentIdentity, AgentNavigation, AgentSettingsButton, OverviewSignature, SettingsIndex, overviewPath, type AgentDetailSection } from "./agent-detail-navigation";
import { isBlockingAgentDeletionOperation } from "@nano/product-contracts/agent-deletion";
import { formatAgentConfigError, type AgentConfigErrorRecoveryAction } from "./agent-config-errors";
import { AgentDeletionCard, AgentDeletionDialog, AgentDeletionStatus, deletionUnavailableReason, useAgentDeletion } from "./agent-deletion";
import { formatSchedule, isVisibleScheduleStatus, showsNextRun } from "./schedule-display";
import { AgentLifecycleAction, AgentLifecycleStatus, useAgentLifecycle } from './agent-lifecycle';
import { ownerIdForUser } from './agent-ownership';
import { useAuthStore } from '../../auth/auth-store';
import "./agent-settings.css";
import {AgentOverviewPanel, AgentSessionsPanel} from "./agent-summary-panels";
import {
  effectiveCapabilityFeatures,
  effectiveSelectedTools,
  type CapabilityAction,
  type CapabilityCatalog,
  type CapabilityDraft,
} from "@nano/product-contracts/capabilities";
import { agentToolChoices, capabilityCatalog, useCapabilityEditor } from "./capability-editor";
import { PersonalAgentSettings } from '../../personal-agent/personal-agent-settings';
import { AgentFeatureField, CollaborationScopeField, type FeatureItemStatus } from "./agent-behavior-fields";
import {
  AgentDesktopPermissionsCard,
  desktopPermissionsBadgeKind,
} from "./agent-desktop-permissions-card";
import {
  projectOptimisticCapabilityConfig,
  useAgentCapabilityQueueStore,
  type CapabilityQueueItem,
} from "./agent-capability-queue-store";
import { useAgentConfigToastStore } from "./agent-config-toast-store";
import { PreviewDisclosure, PreviewText, schedulePromptPreview } from "./agent-preview";
import { tr } from "./agent-work-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AgentSettingsComparison } from "./agent-settings-comparison";
import * as Label from "@radix-ui/react-label";
import type { FocusEvent, FormEvent, MouseEvent, ReactNode } from "react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useTranslation } from "../../../i18n";
import { createConversation } from "../../chat/chat-api";
import { Avatar, agentAvatarId } from "../../chat/components/avatar";
import { avatarDotForStatus, lifecycleFlagsFromSnapshot, resolveAgentStatus } from "../../chat/agent-presence";
import { AgentsRailDesktop } from "./agents-rail-desktop";
import {
  effectiveReasoningModel,
  isStaleReasoningEffort,
} from "./model-reasoning-field";
import { AgentSignatureField, supportsSignatureGeneration, invalidSignature, type SignatureIntent } from "./agent-signature-field";
import { normalizedAgentFields, patchForMainRuntimeChange } from "./agent-draft-fields";
import { AgentRuntimeSummaryBar, useRuntimeVerification, RuntimeFeedback, runtimeLabel, knownRuntimeRecoveryReason } from "./runtime-verification";
import { AgentModelField } from "./agent-model-field";
import { RuntimeModePicker, resolveModeOptionsForRuntime } from "../shared/runtime-mode-picker";
import { consumerRuntimeDisplayName } from "../nodes/node-runtime-status";
import { AgentPluginsPanel } from "./agent-plugins-panel";
import { BrowserPairingSection } from "../nodes/browser-pairing-section";
import { AgentRoleEditor, useAgentRoleEditor } from "./agent-role-editor";
import { PillSelector } from "./pill-selector";
import { SkillSourceSelector } from "./skill-source-selector";
import { AgentWorkPanel } from "./agent-work-panel";
import { AgentChannelsPanel } from "./agent-channels-panel";
import { AgentEventSourcesPanel } from "./agent-event-sources-panel";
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
  type RuntimeVerification, updateAgentConfig
} from "./im-agent-config-api";

type AgentConfigFormState = AgentConfig & {signatureIntent?: SignatureIntent};

function normalizeAgentConfig(config: AgentConfigFormState, capabilities?: CapabilitySnapshot, personal = false): AgentConfigFormState {
  return {
    ...config,
    ...normalizedAgentFields(config, capabilities, personal),
    ...(config.work_mode === "global" || personal ? {execution_mode: config.execution_mode ?? "super"} : {}),
    description: config.description,
    reasoning_effort: config.reasoning_effort,
    worker_policy: config.work_mode === "single_thread" ? null : (config.worker_policy ?? null),
  };
}

// Presence, timestamps and server revisions never turn an untouched form into a draft.
function hasCapabilityOrEnvironmentDiff(
  a: AgentConfigFormState | null | undefined,
  b: AgentConfigFormState | null | undefined,
  capabilities?: CapabilitySnapshot,
  personal = false,
): boolean {
  if (!a || !b) return false;
  const pickCap = (config: AgentConfigFormState) => {
    const editable = normalizeAgentConfig(config, capabilities, personal);
    const catalog = capabilityCatalog(capabilities, config.work_mode, personal, config);
    const features = effectiveCapabilityFeatures(editable, catalog.features, catalog);
    return {
      features,
      tool_allowlist: [...editable.tool_allowlist].sort(),
      skills: [...editable.skills].sort(),
      skills_selection_mode: editable.skills_selection_mode ?? "explicit_denylist",
      workspace_root: config.workspace_root ?? null,
      execution_mode: config.execution_mode ?? "super",
      main_runtime: config.main_runtime ?? "dsh",
    };
  };
  return JSON.stringify(pickCap(a)) !== JSON.stringify(pickCap(b));
}

function sameEditableConfig(
  a: AgentConfig,
  b: AgentConfig,
  capabilities?: CapabilitySnapshot,
  personal = false,
): boolean {
  if (a === b) return true;
  const fields = (config: AgentConfigFormState) => {
    const {node_id, node_name, node_status, updated_at, profile_version, approval_mode,
      effective_runtime_mode, effective_runtime_mode_label, effective_runtime_mode_risk, mode_apply_timing,
      signature, signature_source, signature_status, signatureIntent, ...editable} =
      normalizeAgentConfig(config, capabilities, personal);
    // Toggling back may materialize defaults and reorder sets. Model fallback order still matters.
    const catalog = capabilityCatalog(capabilities, config.work_mode, personal, config);
    const features = effectiveCapabilityFeatures(editable, catalog.features, catalog);
    const sameSignature = signatureIntent?.mode === signature_source &&
      (signatureIntent?.mode !== "manual" || signatureIntent.text === (signature ?? ""));
    const {every, active_hours} = editable.heartbeat ?? {};
    return {...editable,
      heartbeat: every || active_hours ? {every: every || undefined, active_hours} : undefined,
      signatureIntent: sameSignature ? undefined : signatureIntent,
      features: Object.entries(features).sort(), skills: [...editable.skills].sort(),
      tool_allowlist: [...editable.tool_allowlist].sort()};
  };
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b));
}

function hasGroupedConfigFormDiff(
  a: AgentConfigFormState | null | undefined,
  b: AgentConfigFormState | null | undefined,
  capabilities?: CapabilitySnapshot,
  personal = false,
): boolean {
  if (!a || !b) return false;
  const pickForm = (config: AgentConfigFormState) => {
    const {
      node_id, node_name, node_status, updated_at, profile_version, approval_mode,
      effective_runtime_mode, effective_runtime_mode_label, effective_runtime_mode_risk, mode_apply_timing,
      signature, signature_source, signature_status, signatureIntent,
      features: _f, skills: _s, skills_selection_mode: _sm, tool_allowlist: _t,
      heartbeat: _hb,
      ...rest
    } = normalizeAgentConfig(config, capabilities, personal);
    const sameSignature = signatureIntent?.mode === signature_source &&
      (signatureIntent?.mode !== "manual" || signatureIntent.text === (signature ?? ""));
    return {
      ...rest,
      signatureIntent: sameSignature ? undefined : signatureIntent,
    };
  };
  return JSON.stringify(pickForm(a)) !== JSON.stringify(pickForm(b));
}

function hasHeartbeatCadenceDiff(
  a: AgentConfigFormState | null | undefined,
  b: AgentConfigFormState | null | undefined,
): boolean {
  if (!a || !b) return false;
  const norm = (config: AgentConfigFormState) => {
    const { every, active_hours } = config.heartbeat ?? {};
    return every || active_hours ? { every: every || undefined, active_hours } : undefined;
  };
  return JSON.stringify(norm(a)) !== JSON.stringify(norm(b));
}

const EMPTY_CAP_QUEUE: CapabilityQueueItem[] = [];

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
    if (
      capabilityFeatures.some(feat => feat.key === "computer_use") &&
      draft.features?.computer_use === undefined &&
      draft.tool_allowlist?.includes("computer_use") &&
      (draft.skills_selection_mode !== "explicit_denylist" || !draft.skills?.includes("nano-computer-use"))
    ) {
      result.computer_use = true;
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

function AgentPromptPreview({ agentId, draft, catalog, effectiveFeatures, readOnly }: {
  agentId: string;
  draft: AgentConfig;
  catalog: CapabilityCatalog;
  effectiveFeatures: Record<string, boolean>;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewCapturedAt, setPreviewCapturedAt] = useState<string | null>(null);
  const [previewStale, setPreviewStale] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewAbort = useRef<AbortController | null>(null);
  useEffect(() => { if (readOnly) { previewAbort.current?.abort(); setPreviewLoading(false); setPreviewStale(true); } return () => previewAbort.current?.abort(); }, [readOnly]);

  async function fetchPreview() {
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
        ...(draft.work_mode === "global" ? { work_mode: "global" as const, execution_mode: draft.execution_mode ?? "super" } : {}),
        ...(draft.main_runtime && draft.main_runtime !== "dsh" ? { main_runtime: draft.main_runtime } : {}),
        skill_ids: draft.skills,
        skills_selection_mode: "explicit_denylist"
      }, controller.signal);
      if (!controller.signal.aborted) { setPreviewText(text); setPreviewCapturedAt(new Date().toISOString()); setPreviewStale(false); }
    } catch (err) {
      if (!controller.signal.aborted) { setPreviewError(err instanceof Error ? err.message : "Preview failed"); setPreviewStale(true); }
    } finally {
      setPreviewLoading(false);
    }
  }

  useEffect(() => {
    if (previewOpen && !readOnly) return schedulePromptPreview(fetchPreview);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, previewOpen, draft.features, draft.work_mode, draft.execution_mode, draft.main_runtime, draft.tool_allowlist, draft.skills, draft.skills_selection_mode]);

  return (
    <PreviewDisclosure
      title={t("agents.form.behavior.previewToggle")}
      open={previewOpen}
      setOpen={setPreviewOpen}
      onOpen={fetchPreview}
      disabled={readOnly && previewText === null}
      loadingText={previewLoading ? t("agents.form.behavior.previewLoading") : undefined}
    >
      {!previewLoading && <SettingsReadNotice read={{
        source: previewText === null ? "unavailable" : previewStale ? "last_known" : "current",
        captured_at: previewCapturedAt, data: previewText,
        error: previewError ? {code: "read_failed", message: previewError} : null,
      }} />}
      {!previewLoading && previewText !== null && (
        <>
          <PreviewText>{previewText}</PreviewText>
          <p style={{ fontSize: "0.70rem", color: "var(--im-muted, oklch(0.55 0.01 240))", marginTop: 4, marginBottom: 0 }}>
            {t("agents.form.behavior.previewHelp")}
          </p>
        </>
      )}
    </PreviewDisclosure>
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

  async function fetchHeartbeatMd() {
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

          <PreviewDisclosure
            title={t("agents.form.heartbeat.heartbeatMdToggle", "View HEARTBEAT.md")}
            open={hbMdOpen}
            setOpen={setHbMdOpen}
            onOpen={fetchHeartbeatMd}
            loadingText={hbMdLoading ? t("agents.form.heartbeat.heartbeatMdLoading", "Loading...") : undefined}
          >
            {!hbMdLoading && <SettingsReadNotice read={{
              source: hbMdContent === null ? "unavailable" : hbMdStale ? "last_known" : "current",
              captured_at: hbMdCapturedAt, data: hbMdContent, error: hbMdError,
            }} />}
            {!hbMdLoading && hbMdContent === "" && (
              <p className="text-[11px] text-slate-400 italic">{t("agents.form.heartbeat.heartbeatMdEmpty", "HEARTBEAT.md not found")}</p>
            )}
            {!hbMdLoading && hbMdContent !== null && hbMdContent !== "" && <PreviewText>{hbMdContent}</PreviewText>}
          </PreviewDisclosure>
        </>
      )}
    </section>
  );
}

function ScheduleIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="4" /><path d="M7 3v4M17 3v4M3 11h18M8 15h3M8 18h6" /></svg>;
}

export function CronCard({ agentId, operationReadOnly, arrange }: {
  agentId: string;
  operationReadOnly: boolean;
  arrange?: { enabled: boolean; pending: boolean; openChat(): void };
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const jobsQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "cron"],
    queryFn: ({signal}) => getAgentSettingsSection(agentId, "cron", signal),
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

  const jobs = (jobsQuery.data?.data ?? []).filter(job => isVisibleScheduleStatus(job.status));

  return (
    <section className="im-plans-section">
      <h3>{t("agents.form.cron.title")}{jobs.length > 0 && <span className="im-plans-count">{jobs.length}</span>}</h3>
        <div className="im-agent-field" data-testid="cron-jobs-list">
          <SettingsReadNotice read={jobsQuery.data} />
          {jobsQuery.isPending && <p role="status" className="im-agent-field-help">{i18n.language.startsWith("zh") ? "正在加载计划…" : "Loading plans…"}</p>}
          {!jobsQuery.isPending && (jobsQuery.isError || jobsQuery.data?.source !== "current" || deleteMutation.isError) && <button type="button" className="im-btn im-btn-muted" disabled={jobsQuery.isFetching} onClick={() => {deleteMutation.reset(); void jobsQuery.refetch();}}>{t("agents.settings.retry")}</button>}
          {deleteMutation.isError && <p role="alert" className="im-agent-field-error">{t("agents.settings.pending")}</p>}
          {jobsQuery.isError && (
            <p className="text-[12px] text-red-500">{t("agents.form.cron.loadError")}</p>
          )}
          {!jobsQuery.isError && jobsQuery.data?.data !== null && jobsQuery.data !== undefined && jobs.length === 0 && (
            <div className="im-plans-empty">
              <span className="im-plan-icon"><ScheduleIcon /></span>
              <span>{t("agents.form.cron.noJobs")}</span>
              {arrange && jobsQuery.data.source === "current" && !operationReadOnly && (
                arrange.enabled ? (
                  <button type="button" className="im-settings-action" disabled={arrange.pending} onClick={arrange.openChat}>
                    {i18n.language.startsWith("zh") ? "让助手安排" : "Schedule in chat"}
                  </button>
                ) : <span>{i18n.language.startsWith("zh") ? "开启并保存「定时任务」后，可在聊天中安排。" : "Enable and save Scheduled tasks to schedule in chat."}</span>
              )}
            </div>
          )}
          {jobs.length > 0 && (
            <ul className="im-plans-list" role="list" aria-label={t("agents.form.cron.jobsListLabel")}>
              {jobs.map((job: CronJobSummary) => {
                const timing = formatSchedule(job.schedule, i18n.language, t);
                const paused = !showsNextRun(job.status);
                return <li key={job.id} className={`im-plan${paused ? " im-plan-paused" : ""}`} data-testid={`cron-job-${job.id}`} data-status={job.status}>
                  <div className="im-plan-main">
                    <span className="im-plan-icon"><ScheduleIcon /></span>
                    <div className="im-plan-content">
                      <div className="im-plan-title-row">
                        <h4>{job.name}</h4>
                        <span className={`im-plan-status ${paused ? "im-plan-status-paused" : "im-plan-status-active"}`}>
                          {t(`agents.form.cron.${paused ? "statusPaused" : "statusActive"}`)}
                        </span>
                        <span className="im-plan-kind">{t(`agents.form.cron.${timing.recurring ? "recurring" : "once"}`)}</span>
                      </div>
                      {timing.recurring && <p className="im-plan-rule">{timing.rule}</p>}
                    </div>
                    {paused ? (
                      <p className="im-plan-next im-plan-next-paused" data-testid={`cron-job-paused-note-${job.id}`}>
                        <span>{t("agents.form.cron.pausedNote")}</span>
                      </p>
                    ) : (
                      <p className="im-plan-next">
                        <span>{t("agents.form.cron.nextLabel")}</span>
                        <time dateTime={String(job.schedule.scheduledAt)}>{timing.next}</time>
                      </p>
                    )}
                  </div>
                  <details className="im-plan-details">
                    <summary>{t("agents.form.cron.details")}<span className="im-plan-chevron" aria-hidden="true">⌄</span></summary>
                    <div className="im-plan-detail-body">
                      <p className="im-plan-detail-label">{t("agents.form.cron.instructionLabel")}</p>
                      <p className="im-plan-instruction">{job.instruction}</p>
                      {timing.rawRule && (
                        <>
                          <p className="im-plan-detail-label im-plan-detail-rule-label">{t("agents.form.cron.rule")}</p>
                          <pre className="im-plan-raw-rule">{timing.rawRule}</pre>
                        </>
                      )}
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
    </section>
  );
}

type SkillsUsageView = "list" | "agent" | "health";
type EditorProps = {
  checkingChannelOwner?: boolean;
  personal?: boolean;
};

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

export function AgentDetailPage(props: EditorProps = {}) {
  const { agentId = "" } = useParams();
  return <AgentDetailPageContent key={agentId} agentId={agentId} {...props} />;
}

function AgentDetailPageContent({agentId, personal=false, checkingChannelOwner}: EditorProps & {agentId: string}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const isMobile = useIsMobile();
  const [refreshWorkersError, setRefreshWorkersError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AgentConfigFormState | null>(null);
  const [leavingForChat, setLeavingForChat] = useState(false);
  const baseConfig = useRef<AgentConfigFormState | null>(null);
  const [saved, setSaved] = useState(false);
  const location = useLocation();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDiagnostic, setErrorDiagnostic] = useState<string | null>(null);
  const [errorDiagnosticOpen, setErrorDiagnosticOpen] = useState(false);
  const [errorRecoveryAction, setErrorRecoveryAction] = useState<AgentConfigErrorRecoveryAction | null>(null);
  useEffect(() => { setErrorDiagnosticOpen(false); }, [errorDiagnostic]);
  const [chatError, setChatError] = useState<string | null>(() => location.state?.chatOpenFailed ? t("cooperation.chatOpenFailed", { action: t("chat.contacts.message") }) : null);
  const [applyPending, setApplyPending] = useState(false);
  const capQueueItems = useAgentCapabilityQueueStore(s => s.itemsByAgent[agentId]) ?? EMPTY_CAP_QUEUE;
  const [hasAttemptedSave, setHasAttemptedSave] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("view");
  const activeSection: AgentDetailSection = requested === "work" || requested === "events" ? (draft?.work_mode === "global" ? requested : "overview")
    : requested === "plugins" ? ((draft?.main_runtime ?? "dsh") === "dsh" ? "plugins" : "overview")
    : requested === "abilities" || requested === "automation" || requested === "overview" || requested === "sessions" || requested === "skills" || requested === "channels" ? requested
    : "config";
  const editing = activeSection === "config" || activeSection === "abilities" || activeSection === "automation";
  const setActiveSection = (section: AgentDetailSection) => setSearchParams({ view: section }, { replace: true });
  const bodyRef=useRef<HTMLDivElement>(null);
  const jumpTarget=useRef<string | undefined>(undefined);
  useEffect(()=>{
    setSaved(false);
    setHasAttemptedSave(false);
    setTouched({});
    // Navigation has already resolved any edits. Never carry normalized form values to another page,
    // but preserve optimistic capability toggle state while an async capability change is settling.
    if (baseConfig.current && !localCapBusy) setDraft(baseConfig.current);
    if(!jumpTarget.current)return;
    const wanted = jumpTarget.current;
    jumpTarget.current=undefined;
    if (wanted === "delete") {
      const banner = document.querySelector<HTMLElement>('[data-testid="agent-deletion-status"]');
      if (banner) {
        banner.scrollIntoView?.({ behavior: "smooth", block: "center" });
        banner.focus?.({ preventScroll: true });
        return;
      }
    }
    const target=bodyRef.current?.querySelector<HTMLElement>(`[data-group="${wanted}"]`);
    target?.scrollIntoView?.({block:"start"});
    target?.focus({preventScroll:true});
  },[activeSection]);
  const savedResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (savedResetTimer.current) clearTimeout(savedResetTimer.current);
      useAgentCapabilityQueueStore.getState().detachCallbacks(agentId);
    };
  }, [agentId]);

  useEffect(() => {
    const store = useAgentConfigToastStore.getState();
    store.setActiveView({ agentId, section: activeSection });
    return () => {
      const current = useAgentConfigToastStore.getState().activeView;
      if (current?.agentId === agentId && current.section === activeSection) {
        useAgentConfigToastStore.getState().setActiveView(null);
      }
    };
  }, [agentId, activeSection]);

  const lifecycle = useAgentLifecycle(agentId);
  const lifecycleState = lifecycle.query.data;
  const closed = lifecycleState?.desired === "disabled" && lifecycleState.observed === "disabled"
    && lifecycleState.applied_revision === lifecycleState.revision;
  const showLifecycleNotice = lifecycle.restartMessage || lifecycle.query.isError || lifecycle.mutation.isError || (
    lifecycleState?.desired === "disabled" && !closed
  );
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const selfOwner = useAuthStore(s => ownerIdForUser(s.user));
  const settings = useAgentSettingsState(agentId);
  const canManageOwner = !checkingChannelOwner && Boolean(selfOwner && settings.query.data?.config.owner_id === selfOwner);
  const deletion = useAgentDeletion(agentId, canManageOwner, true);
  const hasDeletionOperation = Boolean(deletion.query.data?.operation);
  const deleting = isBlockingAgentDeletionOperation(deletion.query.data?.operation);
  const scrollToDeletionStatus = () => {
    void deletion.query.refetch();
    const banner = document.querySelector<HTMLElement>('[data-testid="agent-deletion-status"]');
    if (banner) {
      banner.scrollIntoView?.({ behavior: "smooth", block: "center" });
      banner.focus?.();
      return;
    }
    if (activeSection !== "config") {
      jumpTarget.current = "delete";
      setActiveSection("config");
      return;
    }
    const card = document.querySelector<HTMLElement>('[data-group="delete"]');
    card?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    card?.focus?.();
  };
  const detailQuery = settings.query;
  const syncedDesktopPerms = detailQuery.data?.capabilities?.desktop_permissions ?? null;
  const syncedNodeName =
    detailQuery.data?.config.node_name
    ?? detailQuery.data?.capabilities?.node_name
    ?? detailQuery.data?.owningNode?.node_name
    ?? detailQuery.data?.config.node_id
    ?? "";
  useEffect(() => {
    if (!syncedDesktopPerms && !syncedNodeName) return;
    useAgentConfigToastStore.getState().setDesktopContext(agentId, {
      computerName: syncedNodeName,
      desktopPermissions: syncedDesktopPerms,
    });
  }, [agentId, syncedDesktopPerms, syncedNodeName]);
  const canManageRole = canManageOwner;
  const roleEditor = useAgentRoleEditor(agentId, canManageRole && activeSection === "config" && !settings.connectionReadOnly && !deleting);
  const serverPendingOp = detailQuery.data?.pendingOperation ?? null;
  const localCapBusy = capQueueItems.some(item => item.phase !== "error");
  const confirmationPending = applyPending || !!serverPendingOp;
  const basicReadOnly = settings.basicReadOnly || confirmationPending || deleting || roleEditor.saving;
  const capabilitiesReadOnly = settings.capabilitiesReadOnly || deleting || roleEditor.saving;
  // Never lock Tools/Skills or sibling switches while capability items are queued or waiting_idle.
  const capabilityActionLocked = capabilitiesReadOnly;
  const readOnly = basicReadOnly || (!detailQuery.data?.ready && !settings.liveModelsReady && settings.readOnly);
  const testDisabled = !canManageRole || lifecycleState?.desired === "disabled" || settings.connectionReadOnly || confirmationPending || deleting || roleEditor.saving;
  // Never raise a full-page yellow pending banner when live capabilities are available;
  // pending capability changes are shown directly in-place on the affected switch.
  const settingsReason = settings.reason === "pending" && detailQuery.data?.liveCapabilities
    ? null
    : settings.reason;

  const capabilities = detailQuery.data?.capabilities;
  useEffect(() => {
    const config = detailQuery.data?.config;
    if (!config) return;
    setDraft(current => {
      if (current && baseConfig.current && config.profile_version < baseConfig.current.profile_version) {
        return current;
      }
      if (!current || !baseConfig.current) {
        baseConfig.current = config;
        const projected = projectOptimisticCapabilityConfig(config, capQueueItems, capabilities, personal);
        return { ...config, ...projected };
      }
      // Keep optimistic capability projections while queued/waiting capability changes are settling.
      if (localCapBusy) {
        if (config.profile_version >= baseConfig.current.profile_version) {
          baseConfig.current = config;
        }
        const latestBase = baseConfig.current;
        const projected = projectOptimisticCapabilityConfig(latestBase, capQueueItems, capabilities, personal);
        return {
          ...current,
          ...projected,
          profile_version: latestBase.profile_version,
          updated_at: latestBase.updated_at,
        };
      }
      if (config.profile_version < baseConfig.current.profile_version) {
        return current;
      }
      if (!sameEditableConfig(current, baseConfig.current, capabilities, personal) && !sameEditableConfig(current, config, capabilities, personal)) {
        // Rebase external collaboration_scope updates (e.g. from SoloTeamInviteDialog) without dropping unrelated local draft edits.
        if (
          config.profile_version > baseConfig.current.profile_version &&
          current.collaboration_scope === baseConfig.current.collaboration_scope &&
          config.collaboration_scope !== baseConfig.current.collaboration_scope
        ) {
          baseConfig.current = config;
          return {
            ...current,
            collaboration_scope: config.collaboration_scope,
            profile_version: config.profile_version,
            updated_at: config.updated_at,
          };
        }
        return current;
      }
      baseConfig.current = config;
      return config;
    });
  }, [detailQuery.data?.config, capabilities, personal, localCapBusy, capQueueItems]);

  // Reconcile pending operation settlement (via WS agent.config.updated or fallback 5s poll).
  useEffect(() => {
    if (!detailQuery.data) return;
    useAgentCapabilityQueueStore
      .getState()
      .reconcileFromServer(agentId, detailQuery.data.config, serverPendingOp, settings.nodeState === "online");
    if (!serverPendingOp && applyPending) {
      const requested = mutation.variables;
      if (requested?.runtime_verification) {
        const confirmed = detailQuery.data.config;
        if (detailQuery.data.ready && confirmed.profile_version > requested.profile_version &&
            (confirmed.execution_mode ?? "super") === (requested.execution_mode ?? "super") &&
            (confirmed.main_runtime ?? "dsh") === (requested.main_runtime ?? "dsh") &&
            (confirmed.default_model ?? null) === requested.default_model) {
          setSwitched((zh ? "已切换至 " : "Switched to ") + runtimeLabel(confirmed, mainRuntimes, platformDefaultModel));
          setErrorMessage(null);
          markSaved();
        } else {
          setErrorMessage(zh ? "尚未确认切换结果，请刷新设置核实。" : "Switch not confirmed. Refresh settings to check.");
        }
      }
      const savedCfg = detailQuery.data.config;
      setDraft(current => {
        if (!current?.signatureIntent || savedCfg.profile_version <= current.profile_version) return current;
        const {signatureIntent, ...fields} = current;
        if (savedCfg.signature_source !== signatureIntent.mode) return current;
        if (signatureIntent.mode === "manual") fields.description = signatureIntent.text.trim();
        if (!sameEditableConfig(fields, savedCfg, capabilities, personal)) return current;
        baseConfig.current = savedCfg;
        return savedCfg;
      });
      setApplyPending(false);
    }
  }, [agentId, serverPendingOp, detailQuery.data?.config, detailQuery.data?.ready, settings.nodeState]);

  function commitCapabilityChange(_nextCapDraft: CapabilityDraft, actions: CapabilityAction[]) {
    if (activeSection !== "abilities" && activeSection !== "automation") return;
    useAgentCapabilityQueueStore.getState().enqueue(agentId, actions);
  }

  const capabilityEditor = useCapabilityEditor(
    draft,
    setDraft,
    capabilities,
    agentId,
    personal,
    activeSection,
    activeSection === "abilities" || activeSection === "automation" ? commitCapabilityChange : undefined,
  );

  useEffect(() => {
    const queryConfig = detailQuery.data?.config;
    const serverBase =
      queryConfig && (!baseConfig.current || queryConfig.profile_version >= baseConfig.current.profile_version)
        ? queryConfig
        : (baseConfig.current ?? queryConfig);
    if (!serverBase) return;
    useAgentCapabilityQueueStore.getState().syncContext(agentId, {
      serverBase,
      capabilities: capabilities ?? null,
      personal,
      zh,
      pendingOperation: serverPendingOp,
      onConfirmed: (confirmed) => {
        const wasComputerUse = baseConfig.current?.features?.computer_use === true;
        baseConfig.current = confirmed;
        void queryClient.cancelQueries({ queryKey: ["settings", "agents", agentId] });
        const remaining = useAgentCapabilityQueueStore.getState().itemsByAgent[agentId] ?? EMPTY_CAP_QUEUE;
        const projected = projectOptimisticCapabilityConfig(confirmed, remaining, capabilities, personal);
        setDraft(current => current ? {
          ...current,
          ...projected,
          profile_version: confirmed.profile_version,
          updated_at: confirmed.updated_at,
        } : { ...confirmed, ...projected });
        queryClient.setQueryData<AgentDetailState | undefined>(
          ["settings", "agents", agentId, "detail-state"],
          prev => prev ? {
            ...prev,
            config: confirmed,
            pendingOperation: null,
            ...(capabilities ? { capabilities, liveCapabilities: true, liveModelsReady: true, ready: true } : {}),
          } : prev,
        );
        queryClient.setQueryData<AgentDetailState | undefined>(
          ["settings", "agents", agentId, "saved"],
          prev => prev ? { ...prev, config: confirmed, pendingOperation: null } : prev,
        );
        queryClient.setQueryData<AgentDetailState | undefined>(
          ["settings", "agents", agentId, "models"],
          prev => prev ? { ...prev, config: confirmed, pendingOperation: null } : prev,
        );
        void queryClient.invalidateQueries({ queryKey: ["settings", "agents"], exact: true });
        void queryClient.invalidateQueries({ queryKey: ["chat"] });
        void queryClient.invalidateQueries({ queryKey: ["personal-agent"] });
        if (
          !wasComputerUse &&
          confirmed.features?.computer_use === true &&
          (capabilities?.desktop_permissions?.platform === "darwin" ||
            capabilities?.desktop_permissions?.platform === "win32") &&
          capabilities.desktop_permissions.available === false
        ) {
          void settings.refreshCapabilitiesNow();
        }
      },
      onPending: (pendingOp) => {
        queryClient.setQueryData<AgentDetailState | undefined>(
          ["settings", "agents", agentId, "detail-state"],
          prev => prev ? { ...prev, pendingOperation: pendingOp } : prev,
        );
      },
      onBlocksRejected: (error) => capabilityEditor.reject(error),
      onVerifyNeeded: () => { void detailQuery.refetch(); },
      onStateChanged: (latestBase) => {
        baseConfig.current = latestBase;
        const latestItems = useAgentCapabilityQueueStore.getState().itemsByAgent[agentId] ?? EMPTY_CAP_QUEUE;
        const projected = projectOptimisticCapabilityConfig(latestBase, latestItems, capabilities, personal);
        setDraft(current =>
          current
            ? { ...current, ...projected, profile_version: latestBase.profile_version, updated_at: latestBase.updated_at }
            : { ...latestBase, ...projected },
        );
      },
    });
  }, [agentId, detailQuery.data?.config, serverPendingOp, capabilities, personal, zh, queryClient]);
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
  const isExternalCli = (draft?.main_runtime ?? "dsh") !== "dsh";
  const mainRuntimes = capabilities?.main_runtimes ?? capabilities?.worker_runtimes ?? [];
  const liveCapabilitiesConfirmed = detailQuery.data?.liveCapabilities === true;
  const modelsReady = Boolean(liveCapabilitiesConfirmed || settings.liveModelsReady);
  const hasStaleReasoning = !isExternalCli && modelsReady && !basicReadOnly && isStaleReasoningEffort(
    modelOptions,
    effectiveReasoningModel(draft?.default_model ?? null, platformDefaultModel),
    draft?.reasoning_effort ?? null,
    !liveCapabilitiesConfirmed,
  );
  const catalog = useMemo(
    () => capabilityCatalog(capabilities, draft?.work_mode, personal, draft),
    [capabilities, draft, personal],
  );
  const fixedTools = catalog.fixed_tools;
  const absent = (names: string[], options: {name: string}[]) => names.filter(name => !options.some(option => option.name === name));
  const missingModels = isExternalCli ? [] : absent([draft?.default_model, ...(draft?.model_fallbacks ?? [])].filter((name): name is string => !!name), modelOptions);
  const switchingMainRuntime = Boolean(
    draft && baseConfig.current && (draft.main_runtime ?? "dsh") !== (baseConfig.current.main_runtime ?? "dsh"),
  );
  const sanitizedAllowlist = normalizedDraft?.tool_allowlist ?? [];
  const missingTools = switchingMainRuntime
    ? []
    : absent(sanitizedAllowlist.filter(name => name !== 'memory'), [...(capabilities?.tools ?? []), ...fixedTools.map(name => ({name}))]);
  const effectiveTools = useMemo(
    () => (draft ? effectiveSelectedTools({ ...draft, tool_allowlist: sanitizedAllowlist }, catalog) : []),
    [draft, sanitizedAllowlist, catalog],
  );
  const missingSkills = absent(draft?.skills ?? [], capabilities?.skills ?? []);
  const catalogCurrent = detailQuery.data?.liveCapabilities === true && !capabilitiesReadOnly;
  const modelCatalogCurrent = modelsReady && !basicReadOnly;
  const catalogInvalid = (catalogCurrent && missingTools.length > 0) || (modelCatalogCurrent && missingModels.length > 0);
  const capabilityChanges = hasCapabilityOrEnvironmentDiff(draft, baseConfig.current, capabilities, personal);
  const configFormDirty = hasGroupedConfigFormDiff(draft, baseConfig.current, capabilities, personal) || roleEditor.dirty;
  const heartbeatFormDirty = hasHeartbeatCadenceDiff(draft, baseConfig.current);
  const configDirty = activeSection === "config"
    ? hasGroupedConfigFormDiff(draft, baseConfig.current, capabilities, personal)
    : activeSection === "automation"
      ? heartbeatFormDirty
      : false;
  const isDirty = activeSection === "config"
    ? configFormDirty
    : activeSection === "automation"
      ? heartbeatFormDirty
      : false;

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
  const [confirmingRuntimeSwitch, setConfirmingRuntimeSwitch] = useState(false);
  const workerPolicyError = useMemo(
    () =>
      draft?.execution_mode === "native" ? null : validateWorkerPolicyDraft(
        draft?.worker_policy,
        capabilities?.worker_runtimes,
        draft?.work_mode,
        zh,
        detailQuery.data?.display.data?.revoked_runtimes,
        draft?.default_model ?? platformDefaultModel,
        draft?.main_runtime ?? "dsh",
      ),
    [draft?.execution_mode, draft?.worker_policy, capabilities?.worker_runtimes, draft?.work_mode, zh, detailQuery.data?.display.data?.revoked_runtimes, draft?.default_model, platformDefaultModel, draft?.main_runtime],
  );
  const activeNodeIdForRefresh = draft?.node_id ?? capabilities?.node_id ?? "";
  const [testingModel, setTestingModel] = useState(false);
  const modelTest = useRuntimeVerification(activeNodeIdForRefresh, JSON.stringify([agentId, activeSection, detailQuery.data?.config.profile_version, deleting, closed]));
  const [switched, setSwitched] = useState<string | null>(null);
  const check = useRuntimeVerification(activeNodeIdForRefresh, JSON.stringify([activeSection, draft, roleEditor.content, detailQuery.data?.config.profile_version, deleting, closed]));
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
  const lightweightSaveAllowed = !capabilityChanges && !basicReadOnly && !versionConflict && (detailQuery.data?.ready === true || settings.liveModelsReady || !settings.readOnly);
  const configSaveBlocked = (capabilityChanges
    ? (capabilitiesReadOnly || detailQuery.isError || !detailQuery.data?.ready || detailQuery.isFetching)
    : !lightweightSaveAllowed)
    || versionConflict || catalogInvalid || hasStaleReasoning || Boolean(workerPolicyError);
  const mutation = useMutation({
    mutationFn: (next: AgentConfigFormState & { confirm_scope_widen?: boolean; runtime_verification?: RuntimeVerification }) => {
      const nextHasCapabilityChanges = hasCapabilityOrEnvironmentDiff(next, baseConfig.current, capabilities, personal);
      if (settings.basicReadOnly || confirmationPending || deleting || versionConflict) throw new Error(t("agents.settings.refreshing"));
      if (nextHasCapabilityChanges && (settings.capabilitiesReadOnly || detailQuery.isError || !detailQuery.data?.ready || detailQuery.isFetching)) {
        throw new Error(t("agents.settings.refreshing"));
      }
      const {
        updated_at: _updatedAt,
        owner_id: _ownerId,
        agent_id: _agentId,
        workspace_root: _workspaceRoot,
        workspace_is_default: _workspaceIsDefault,
        node_id: _nodeId,
        node_name: _nodeName,
        node_status: _nodeStatus,
        signature: _signature,
        signature_source: _mode,
        signature_status: _status,
        signatureIntent,
        ...payload
      } = next;
      return updateAgentConfig(agentId, {
        ...payload,
        ...(signatureIntent && !personal && (signatureIntent.mode === "manual" || supportsSignatureGeneration(next)) ? { signature_mode: signatureIntent.mode } : {}),
        description: signatureIntent?.mode === "manual" && !personal ? signatureIntent.text.trim() : next.description,
      });
    },
    onSettled: () => check.cancel(),
    onSuccess: async (updated, next) => {
      const switchedModeLabel = updated.effective_runtime_mode_label ?? updated.effective_runtime_mode;
      setSwitched(
        next.runtime_verification
          ? (zh ? "已切换至 " : "Switched to ") + runtimeLabel(updated, mainRuntimes, platformDefaultModel)
            + (next.runtime_verification.allow_unverified ? (zh ? "（未验证）" : " (unverified)") : "")
            + (switchedModeLabel
              ? (zh ? ` · 权限模式已重置为「${switchedModeLabel}」` : ` · Permission mode reset to "${switchedModeLabel}"`)
              : "")
          : updated.mode_apply_timing === "next_turn"
            ? (zh ? "权限模式已保存，当前轮次结束后生效" : "Permission mode saved; takes effect next turn")
            : null,
      );
      setConfirmingScopeWiden(false);
      setConfirmingRuntimeSwitch(false);
      setApplyPending(false);
      setErrorMessage(null);
      setErrorDiagnostic(null);
      setErrorRecoveryAction(null);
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
        queryClient.setQueryData<AgentDetailState | undefined>(["settings", "agents", agentId, "saved"], prev => prev ? { ...prev, config: nextConfig } : prev);
        queryClient.setQueryData<AgentDetailState | undefined>(["settings", "agents", agentId, "models"], prev => prev ? { ...prev, config: nextConfig } : prev);
        void detailQuery.refetch();
      }
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"], exact: true });
      void queryClient.invalidateQueries({ queryKey: ["chat"] });
      void queryClient.invalidateQueries({ queryKey: ["personal-agent"] });
    },
    onError: (error, next) => {
      setSaved(false);
      if (isConfigApplyPendingError(error)) {
        const reqErr = error instanceof AgentConfigRequestError ? error : null;
        setApplyPending(true);
        setErrorMessage(null);
        setErrorDiagnostic(null);
        setErrorRecoveryAction(null);
        queryClient.setQueryData<AgentDetailState | undefined>(
          ["settings", "agents", agentId, "detail-state"],
          prev => prev ? {
            ...prev,
            pendingOperation: {
              operation_id: reqErr?.operationId ?? "pending",
              status: "pending",
              changed_keys: reqErr?.changedKeys ?? [],
              reason: reqErr?.reason ?? "waiting_idle",
              started_at: reqErr?.startedAt ?? new Date().toISOString(),
            },
          } : prev,
        );
        return;
      }
      if (error instanceof AgentConfigRequestError && error.code === "scope_widen_confirmation_required") {
        setApplyPending(false);
        setErrorMessage(null);
        setErrorDiagnostic(null);
        setErrorRecoveryAction(null);
        setConfirmingScopeWiden(true);
        return;
      }
      setApplyPending(!(error instanceof AgentConfigRequestError));
      void detailQuery.refetch();
      if (capabilityEditor.reject(error)) { setErrorMessage(null); setErrorDiagnostic(null); setErrorRecoveryAction(null); return; }
      const detail = getAgentConfigRequestDetail(error);
      const status = getAgentConfigRequestStatus(error);
      const code = error instanceof AgentConfigRequestError ? error.code : null;
      const formattedError = formatAgentConfigError({ code, detail, zh, nodeName: syncedNodeName });
      if (code === "agent_busy" && next.execution_mode && next.execution_mode !== (detailQuery.data?.config.execution_mode ?? "super")) {
        setErrorMessage(zh
          ? "执行架构未切换。请等待助手完成当前任务，结束后台工作或收回已交给 Worker 的话题后重试。"
          : "Execution mode unchanged. Wait for the assistant to finish, stop background work or reclaim delegated topics, then retry.");
        setErrorDiagnostic(formattedError.diagnostic ?? null);
        setErrorRecoveryAction(null);
        return;
      }
      if (code === "catalog_timeout") {
        setErrorMessage(zh
          ? "节点响应超时，未能完成配置校验。修改未保存，请稍后重试。"
          : "The node timed out while validating settings. Changes were not saved. Try again shortly.");
        setErrorDiagnostic(formattedError.diagnostic ?? null);
        setErrorRecoveryAction(null);
        return;
      }
      if (code === "catalog_busy") {
        setErrorMessage(zh
          ? "节点当前较忙，未能完成配置校验。修改未保存，请稍后重试。"
          : "The node is busy validating capabilities. Changes were not saved. Try again shortly.");
        setErrorDiagnostic(formattedError.diagnostic ?? null);
        setErrorRecoveryAction(null);
        return;
      }
      if (code === "capability_usage_unavailable") {
        setErrorMessage(zh
          ? "暂时无法确认助手正在使用哪些功能。修改未保存，请稍后再试。"
          : "Couldn't check which features are in use. Changes not saved. Try saving again shortly.");
        setErrorDiagnostic(formattedError.diagnostic ?? null);
        setErrorRecoveryAction(null);
        return;
      }
      if (status === 409 && (code === "profile_version_conflict" || detail === "profile_version conflict")) {
        setErrorMessage(zh ? "本次修改未保存，请核对最新设置。" : "Changes not saved. Review the latest settings.");
        setErrorDiagnostic(formattedError.diagnostic ?? null);
        setErrorRecoveryAction(null);
        return;
      }
      if (next.runtime_verification) {
        const current = runtimeLabel(detailQuery.data!.config, mainRuntimes, platformDefaultModel);
        const reason = (code && code !== "invalid_agent_config" ? knownRuntimeRecoveryReason(code) : null)
          ?? formattedError.summary;
        setErrorMessage(status && status < 500
          ? (zh ? `切换未生效，仍使用 ${current}。` : `Switch declined. Still using ${current}. `) + reason
          : (zh ? "尚未确认切换结果，请刷新设置核实。" : "Switch not confirmed. Refresh settings to check."));
        setErrorDiagnostic(formattedError.diagnostic ?? null);
        setErrorRecoveryAction(formattedError.recoveryAction ?? null);
        return;
      }
      setErrorMessage(
        code && ["agent_deletion_requested", "agent_deletion_cleanup_incomplete", "agent_configuration_pending_unsafe"].includes(code)
          ? formattedError.summary
          : status === 409 && !(error instanceof AgentConfigRequestError && error.code === "agent_node_offline")
            ? t("agents.form.access.reasoning.saveConflict", { detail: `${status}: ${detail}` })
            : detail,
      );
      setErrorDiagnostic(formattedError.diagnostic ?? null);
      setErrorRecoveryAction(formattedError.recoveryAction ?? null);
    }
  });

  // Pending confirmation convergence is handled by WS `agent.config.updated` + 5s fallback in useAgentSettingsState.

  const openDirectChatMutation = useMutation({
    mutationFn: async () => {
      return createConversation({
        title: detailQuery.data?.config.display_name || agentId,
        type: "direct",
        participants: [{ type: "agent", id: agentId }]
      });
    },
    onSuccess: async ({ id: conversationId }) => {
      setChatError(null);
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conversationId}`);
    },
    onError: (error) => {
      // R9-2: surface the failure prominently instead of swallowing it. Older
      // builds left the user staring at an unresponsive button after a 404 on
      // /im/v1/users; that "broken-feeling" silence is now an explicit banner.
      setChatError(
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

  const saving = roleEditor.saving || mutation.isPending;
  // Navigation is ONLY guarded for unsaved form drafts (Settings / Heartbeat cadence).
  // Pending async apply or immediate capability switches NEVER block leaving to Chat or switching tabs/agents.
  const protectedEdit = isDirty;
  useDesktopUnsavedForm(protectedEdit);
  const blocker = useBlocker(({currentLocation, nextLocation}) => {
    if (!protectedEdit || deleting || nextLocation.pathname === "/login") return false;
    if (currentLocation.pathname !== nextLocation.pathname) return true;
    const view = (search: string) => new URLSearchParams(search).get("view") || "config";
    return view(currentLocation.search) !== view(nextLocation.search);
  });
  useEffect(() => {
    if (!protectedEdit && blocker.state === "blocked") blocker.reset();
    if (!protectedEdit) setLeavingForChat(false);
  }, [blocker, protectedEdit]);
  useEffect(() => {
    if (!protectedEdit) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [protectedEdit]);

  function selectAgent(nextID: string) {
    if (nextID !== agentId && !(activeSection === "config" && saving)) navigate(overviewPath(nextID));
  }

  // Opening a chat writes a conversation before navigation, so guard that action up front.
  function openChat() {
    if (protectedEdit) setLeavingForChat(true);
    else openDirectChatMutation.mutate();
  }
  function stay() {
    setLeavingForChat(false);
    blocker.reset?.();
  }
  function leave() {
    handleDiscard();
    setApplyPending(false);
    setLeavingForChat(false);
    if (blocker.state === "blocked") blocker.proceed();
    else if (leavingForChat) openDirectChatMutation.mutate();
  }

  function handleDiscard() {
    capabilityEditor.cancelChecks();
    // The role document is versioned and saved independently of the configuration.
    if (!versionConflict) roleEditor.discard();
    setConfirmingRuntimeSwitch(false);
    setConfirmingScopeWiden(false);
    setSaved(false);
    if (detailQuery.data?.config) {
      const config = detailQuery.data.config;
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
          className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-slate-200 border-t-[var(--im-action)]"
          aria-hidden="true"
        />
        <p className="m-0 text-sm font-medium text-slate-600">{t("agents.detail.loading")}</p>
      </section>
    );
  }

  if (deleting && !draft) {
    return renderDetailState(
      <AgentDeletionStatus deletion={deletion} online={settings.nodeState.toLowerCase() === "online"} />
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
    footerStatusText = mutation.variables?.runtime_verification
      ? (zh ? "等待电脑确认切换结果，请稍后刷新核实。" : "Waiting for confirmation. Refresh settings shortly to check.")
      : t("agents.form.access.reasoning.applyPending");
  } else if (mutation.isPending || roleEditor.saving) {
    footerStatusClass = "im-agent-footer-status";
    footerStatusText = t("agents.detail.saving");
  } else if (activeSection !== "config" && (workerPolicyError || missingModels.length || hasStaleReasoning) && catalogCurrent) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = zh ? "请先在助手设置中检查模型与引擎。" : "Review models and engines in Settings first.";
  } else if (activeSection === "automation" && catalogCurrent && missingTools.length) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = t("agents.settings.catalogUnavailable", {names: missingTools.join(", ")});
  } else if (saved && !isDirty) {
    footerStatusClass = "im-agent-footer-status saved";
    footerStatusText = switched ?? t("agents.detail.saved");
  } else if (isDirty) {
    footerStatusClass = "im-agent-footer-status dirty";
    footerStatusText = t("agents.detail.unsavedChanges");
  }
  const savedConfig = detailQuery.data!.config;
  const globalEngine = personal || draft.work_mode === "global";
  const switchEngine = globalEngine && (switchingMainRuntime || (savedConfig.default_model ?? null) !== normalizedDraft.default_model);
  const current = runtimeLabel(savedConfig, mainRuntimes, platformDefaultModel);
  const target = runtimeLabel(normalizedDraft, mainRuntimes, platformDefaultModel);
  const showSaveBar = (activeSection === "config" && (isDirty || applyPending || saving || Boolean(errorMessage) || versionConflict))
    || (activeSection === "automation" && (heartbeatFormDirty || saving));
  const saveBlocked = modelTest.busy || check.busy || saving || applyPending || !isDirty
    || (draft.signatureIntent?.mode === "manual" && invalidSignature(draft.signatureIntent.text))
    || (configDirty && configSaveBlocked)
    || (roleEditor.dirty && (!roleEditor.available || roleEditor.tooLong));
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setHasAttemptedSave(true);
    setErrorMessage(null);
    if (!editing || saveBlocked || (configDirty && hasValidationErrors) || !normalizedDraft) return;
    setSaved(false);
    if (!globalEngine && configDirty && switchingMainRuntime) {
      setConfirmingRuntimeSwitch(true);
      return;
    }
    submitConfig();
  }
  function submitConfig(widen = false) {
    if (!normalizedDraft || saveBlocked) return;
    if (!widen && configDirty && savedConfig.collaboration_scope === "owner_only" && normalizedDraft.collaboration_scope !== "owner_only") {
      setConfirmingScopeWiden(true);
      return;
    }
    setConfirmingScopeWiden(false);
    modelTest.cancel();
    setTestingModel(false);
    const apply = async (receipt?: RuntimeVerification) => {
      if (roleEditor.dirty) {
        try { await roleEditor.save(); }
        catch { check.cancel(); return; }
      }
      if (configDirty) mutation.mutate({ ...normalizedDraft, ...(widen ? {confirm_scope_widen:true} : {}), ...(receipt ? {runtime_verification:receipt} : {}) });
      else markSaved();
    };
    if (switchEngine) void check.start(normalizedDraft, apply);
    else void apply();
  }

  const scheduled = (key: string) => key === "heartbeat" || key === "cron_scheduling";
  const features = (capabilities.features ?? []).filter(feature =>
    (!isExternalCli || feature.key !== "plugin_management") && (
      personal || (feature.modes
        ? feature.modes.includes(draft.work_mode === "single_thread" ? "single_thread" : "global")
        : draft.work_mode === "global" || feature.key !== "proactive_planning")
    ),
  );
  const capabilitiesKnown = detailQuery.data?.liveCapabilities === true;
  const effectiveFeatures = resolveEffectiveFeatures(draft, features, catalog, capabilitiesKnown);
  const desktopPermissions = capabilities.desktop_permissions ?? null;
  const computerUseEnablingInFlight = capQueueItems.some(
    item => item.targetKey === "feature:computer_use" && item.desiredEnabled === true && item.phase !== "error",
  );
  const effectiveDesktopPermissions =
    desktopPermissions &&
    (desktopPermissions.platform === "darwin" || desktopPermissions.platform === "win32") &&
    desktopPermissions.available === false &&
    computerUseEnablingInFlight
      ? { ...desktopPermissions, state: "starting" as const }
      : desktopPermissions;
  const computerUseEnabled = features.some(f => f.key === "computer_use")
    ? effectiveFeatures.computer_use === true
    : effectiveTools.includes("computer_use");
  const desktopPermissionsBadge = desktopPermissionsBadgeKind(effectiveDesktopPermissions);
  const computerUseNeedsPermission =
    computerUseEnabled && displayedNodeStatus === "online" && desktopPermissionsBadge === "needs_permissions";
  const computerUseNeedsRecovery =
    computerUseEnabled && displayedNodeStatus === "online" && desktopPermissionsBadge === "needs_recovery";
  const hasWaitingIdle =
    capQueueItems.some(item => item.phase === "waiting_idle") ||
    Boolean(serverPendingOp && serverPendingOp.reason !== "applying");
  const derivedFeatureStates: Record<string, FeatureItemStatus> = {};
  for (const item of capQueueItems) {
    if (item.kind !== "feature") continue;
    const isSupersedingQueued =
      item.phase === "queued" &&
      capQueueItems.some(
        other =>
          other.itemId !== item.itemId &&
          other.targetKey === item.targetKey &&
          (other.phase === "applying" || other.phase === "waiting_idle" || other.phase === "verifying"),
      );
    if (!item.showBusy && item.phase !== "error" && !isSupersedingQueued) continue;
    // Later items for the same feature (e.g. a queued flip-back while waiting_idle) override earlier in-flight status.
    derivedFeatureStates[item.name] = {
      phase: isSupersedingQueued
        ? "applying"
        : item.phase === "queued"
          ? (hasWaitingIdle ? "waiting_idle" : "applying")
          : item.phase,
      enabled: item.desiredEnabled,
      message: item.message,
      diagnostic: item.diagnostic,
      recoveryAction: item.recoveryAction,
    };
  }
  const localTrackedKeys = new Set(capQueueItems.map(item => item.targetKey));
  if (serverPendingOp) {
    const pendingPhase: FeatureItemStatus["phase"] = serverPendingOp.reason === "applying" ? "applying" : "waiting_idle";
    for (const changed of serverPendingOp.changed_keys ?? []) {
      if (pendingPhase === "applying" && localTrackedKeys.has(changed)) continue;
      if (changed.startsWith("feature:")) {
        const featureKey = changed.slice("feature:".length);
        if (!derivedFeatureStates[featureKey]) {
          derivedFeatureStates[featureKey] = { phase: pendingPhase };
        }
      }
    }
  }
  let toolsSkillsStatus: { targetKey?: string; phase: FeatureItemStatus["phase"]; label: string; message?: string } | null = null;
  const visibleToolSkillItem = capQueueItems.find(
    item => (item.kind === "tool" || item.kind === "skill") && (item.showBusy || item.phase === "error"),
  );
  if (visibleToolSkillItem) {
    toolsSkillsStatus = {
      targetKey: visibleToolSkillItem.targetKey,
      phase: visibleToolSkillItem.phase === "queued" ? (hasWaitingIdle ? "waiting_idle" : "applying") : visibleToolSkillItem.phase,
      label: visibleToolSkillItem.name,
      message: visibleToolSkillItem.message,
    };
  } else if (serverPendingOp) {
    const pendingPhase: FeatureItemStatus["phase"] = serverPendingOp.reason === "applying" ? "applying" : "waiting_idle";
    const hit = (serverPendingOp.changed_keys ?? []).find(
      k => (k.startsWith("tool:") || k.startsWith("skill:")) && !(pendingPhase === "applying" && localTrackedKeys.has(k)),
    );
    if (hit) {
      toolsSkillsStatus = {
        targetKey: hit,
        phase: pendingPhase,
        label: hit.slice(hit.indexOf(":") + 1),
      };
    }
  }
  const featureControls = (automation?: boolean) => (
    <AgentFeatureField
      features={automation === undefined ? features : features.filter(feature => scheduled(feature.key) === automation)}
      enabled={effectiveFeatures}
      personal={personal}
      readOnly={capabilitiesReadOnly}
      liveMode={activeSection === "abilities" || activeSection === "automation"}
      itemStates={derivedFeatureStates}
      needsPermissionKeys={computerUseNeedsPermission ? ["computer_use"] : []}
      needsRecoveryKeys={computerUseNeedsRecovery ? ["computer_use"] : []}
      capabilitiesKnown={capabilitiesKnown}
      unknownFeatures={detailQuery.data?.display.data?.features.filter(feature => feature.enabled === null).map(feature => feature.key)}
      onRetryItem={(key) => {
        useAgentCapabilityQueueStore.getState().retryItem(agentId, `feature:${key}`);
      }}
      onDismissError={(key) => {
        useAgentCapabilityQueueStore.getState().dismissItem(agentId, `feature:${key}`);
      }}
      onViewDeletionStatus={scrollToDeletionStatus}
      onToggle={(key, value) => {
        setErrorMessage(null);
        setSaved(false);
        void capabilityEditor.apply([{ kind: "feature", name: key, enabled: value }]);
      }}
    />
  );
  const showCapabilityInPlaceNotice = settings.streamReady
    && settings.nodeState === "online"
    && !confirmationPending
    && !settingsReason
    && settings.capabilityStatus !== "current";
  const capabilityInPlaceNotice = showCapabilityInPlaceNotice ? (
    <div className="im-settings-availability mb-3" role="status" data-testid="capabilities-availability-notice">
      <p className="text-sm text-slate-600">
        {settings.capabilityStatus === "timeout_retrying"
          ? t("agents.settings.capabilityTimeoutRetrying")
          : settings.capabilityStatus === "timeout_exhausted"
            ? t("agents.settings.capabilityTimeoutExhausted")
            : settings.capabilityStatus === "refreshing"
              ? t("agents.settings.capabilityRefreshing")
              : t("agents.settings.capabilityFailed")}
      </p>
      <SettingsReadNotice read={detailQuery.data?.display} showError={false} />
      {!detailQuery.isFetching && (
        <button type="button" className="im-settings-action" onClick={settings.retryCapabilities}>
          {t("agents.settings.retry")}
        </button>
      )}
    </div>
  ) : null;
  const editDraft = (patch: Partial<AgentConfigFormState>) => {
    setSaved(false);
    setErrorMessage(null);
    const next = { ...draft, ...patch };
    if (next.signatureIntent?.mode === "auto" && !supportsSignatureGeneration(next)) delete next.signatureIntent;
    setDraft(next);
  };

  const savedName = detailQuery.data!.config.display_name || agentId;
  const overviewSignature = activeSection === "overview" && !personal && detailQuery.data?.config.signature?.trim();
  const detailLifecycleFlags = lifecycle.query.data
    ? lifecycleFlagsFromSnapshot(lifecycle.query.data)
    : {
        lifecycle_disabled: detailQuery.data?.config.lifecycle_disabled,
        lifecycle_stopping: detailQuery.data?.config.lifecycle_stopping,
      };
  const detailDisplayStatus = resolveAgentStatus({
    node_status: displayedNodeStatus,
    health: draft.health ?? detailQuery.data?.config.health ?? null,
    lifecycle_disabled: detailLifecycleFlags.lifecycle_disabled,
    lifecycle_stopping: detailLifecycleFlags.lifecycle_stopping,
    runtime_unavailable: detailQuery.data?.config.runtime_unavailable,
  });
  const detailPanel = (
    <form
      data-testid="agent-detail"
      className="im-agent-panel im-agent-settings agent-home"
      onSubmit={handleSubmit}
    >
      <header className="im-agent-panel-header">
        <AgentIdentity
          avatar={<Avatar id={agentAvatarId(draft.agent_id)} size={46} status={avatarDotForStatus(detailDisplayStatus)} />}
          name={savedName}
          badge={<AgentLifecycleStatus lifecycle={lifecycle} online={displayedNodeStatus === "online"} compact />}
          agentStatus={detailDisplayStatus}
          device={displayedNodeName} status={displayedNodeStatus} showStatus onBack={()=>navigate("/settings/agents")}>
          <AgentSettingsButton active={activeSection==="config" || activeSection==="channels"} onClick={()=>setActiveSection("config")} />
              <button
                type="button"
                className="im-settings-action agent-chat"
                disabled={checkingChannelOwner || saving || openDirectChatMutation.isPending}
                onClick={openChat}
              >
                <MessageCircle size={17} aria-hidden="true"/>{openDirectChatMutation.isPending ? t("agents.detail.openChatPending") : t("chat.contacts.message")}
              </button>

        </AgentIdentity>
        {overviewSignature && <OverviewSignature key={overviewSignature} text={overviewSignature} />}
        {showLifecycleNotice && !deleting && <AgentLifecycleStatus lifecycle={lifecycle} online={displayedNodeStatus === "online"} />}
        {hasDeletionOperation && canManageOwner && <AgentDeletionStatus deletion={deletion} online={displayedNodeStatus === "online"} />}
        {chatError && <p data-testid="open-chat-error" role="alert" className="im-agent-footer-status error">{chatError}</p>}
        <AgentNavigation owner work={draft.work_mode==="global"} plugins={!isExternalCli}
          active={activeSection} select={section=>{if(section!=="profile")setActiveSection(section);}}
          trailing={
            <AgentLifecycleAction
              lifecycle={lifecycle}
              supportsRestart={personal || savedConfig.work_mode === "global"}
              canManage={canManageOwner && !deleting}
              online={displayedNodeStatus === "online"}
              name={savedName}
              deletion={canManageOwner ? {
                canDelete: true,
                deleting,
                disabledReason: deletionUnavailableReason(
                  deletion.query.data,
                  displayedNodeStatus === "online",
                  zh,
                  deletion.query.isError,
                ),
                onDelete: () => setDeleteDialogOpen(true),
              } : undefined}
            />
          } />
      </header>

      {!settings.streamReady ? <>
        {editing && <SettingsReadNotice read={detailQuery.data?.display} showError={false} />}
        {confirmationPending && <p className="im-agent-field-help">{t("agents.settings.pending")}</p>}
      </> : settingsReason && (editing || settings.connectionReadOnly) && <div className="im-settings-availability" role="status" data-testid="settings-availability">
        <p className="text-sm text-slate-600">{t(`agents.settings.${settingsReason}`)}</p>
        <SettingsReadNotice read={detailQuery.data?.display} showError={false} />
        {confirmationPending && settingsReason === "offline" && <p className="im-agent-field-help">{t("agents.settings.pending")}</p>}
        <button
          type="button"
          className="im-settings-action"
          disabled={detailQuery.isFetching}
          onClick={() => void queryClient.invalidateQueries({queryKey: ["settings", "agents", agentId]})}
        >
          {t("agents.settings.retry")}
        </button>
      </div>}
      <div ref={bodyRef} key={activeSection} className={`im-agent-panel-body im-agent-detail-body ${activeSection === "work" ? "im-agent-work-body" : editing ? "im-settings-config" : ""}`}>
        {activeSection === "work" && draft.work_mode === "global" ? (
          <AgentWorkPanel agentId={agentId} agentName={draft.display_name} agentStatus={detailDisplayStatus} canManage />
        ) : activeSection === "skills" ? (
          <AgentSkillsUsagePanel agentId={agentId} />
        ) : activeSection === "plugins" && !isExternalCli ? (
          <AgentPluginsPanel agentId={agentId} readOnly={settings.connectionReadOnly} />
        ) : activeSection === "overview" ? (
          <AgentOverviewPanel
            onOpen={setActiveSection}
            config={detailQuery.data!.config}
            model={platformDefaultModel}
            runtimes={mainRuntimes}
            nodeName={displayedNodeName}
            nodeState={displayedNodeStatus}
            agentStatus={detailDisplayStatus}
            personal={personal}
            guardrail={detailQuery.data?.capabilities?.guardrail ?? detailQuery.data?.display.data?.guardrail ?? null}
            nodeId={displayedNodeId}
            onConfigure={group => {jumpTarget.current=group; setActiveSection("config");}}
          >
            {detailQuery.data!.config.features?.cron_scheduling && (
              <CronCard agentId={agentId} operationReadOnly={settings.connectionReadOnly} />
            )}
          </AgentOverviewPanel>
        ) : activeSection === "channels" ? (
          <AgentChannelsPanel checkingOwner={checkingChannelOwner} nodeId={displayedNodeId} agentId={agentId} nodeStatus={displayedNodeStatusRaw} readOnly={settings.connectionReadOnly} />
        ) : activeSection === "events" && draft.work_mode === "global" ? (
          <AgentEventSourcesPanel agentId={agentId} agentName={detailQuery.data?.config.display_name || agentId} nodeStatus={displayedNodeStatusRaw} readOnly={settings.connectionReadOnly} />
        ) : activeSection === "sessions" ? (
          <AgentSessionsPanel agentId={agentId} onOpen={path=>navigate(path)} />
        ) : (
          <div className={activeSection==="config" ? "agent-settings-layout" : "agent-collection"}>
            {activeSection==="config" && <SettingsIndex personal={personal}/>}
            <div className="agent-settings-fields">
            {capabilityEditor.toast}
            {activeSection==="config" ? <>
        <section className="im-agent-card" tabIndex={-1} data-group="identity">
          <div>
            <h3 className="im-agent-card-title">{zh?"基本资料":t("agents.form.identity.title")}</h3>
            {draft.work_mode === "single_thread" && <p className="im-settings-section-meta">{zh ? "独立对话" : t("agents.threadMode")}</p>}
          </div>
          <div className="im-agent-card-grid-2" data-testid="agent-identity-row1">
            <div className="im-agent-field">
              <Label.Root htmlFor="display-name">{zh?"名字":t("agents.form.identity.displayName")}</Label.Root>
              <input
                disabled={readOnly}
                id="display-name"
                className="im-input"
                value={draft.display_name}
                aria-invalid={Boolean(shouldShowError("display_name"))}

                onBlur={() => markTouched("display_name")}
                onChange={event => editDraft({ display_name: event.target.value })}
              />
              {shouldShowError("display_name") ? (
                <p className="im-agent-field-error">{validationErrors.display_name}</p>
              ) : null}
            </div>
            {!personal && <AgentSignatureField saved={detailQuery.data?.config} intent={draft.signatureIntent}
              canGenerate={supportsSignatureGeneration(draft)} disabled={readOnly || mutation.isPending}
              onChange={signatureIntent => editDraft({signatureIntent})} />}
          </div>
          {canManageRole && <AgentRoleEditor editor={roleEditor} />}
        </section>

        <section className="im-agent-card" tabIndex={-1} data-group="model">
          <div><h3 className="im-agent-card-title">{zh?"模型与推理":t("agents.redesign.model")}</h3></div>
          {globalEngine && <>
            <AgentRuntimeSummaryBar
              candidate={savedConfig}
              entries={mainRuntimes}
              platformDefault={platformDefaultModel}
              showTestButton={!closed && !deleting && !testingModel}
              testDisabled={testDisabled || mutation.isPending || check.busy}
              onStartTest={() => setTestingModel(true)}
              zh={zh}
            />
            {testingModel && !closed && !deleting && <div className="space-y-2">
              <RuntimeFeedback check={modelTest} intent="test" target={current}/>
              {!modelTest.busy && <div className="flex items-center gap-3">
                <button type="button" disabled={testDisabled || mutation.isPending || check.busy} className="im-btn im-btn-muted" onClick={() => void modelTest.start(savedConfig)}>
                  {zh ? "开始测试" : "Start test"}
                </button>
                <button type="button" className="text-sm" onClick={() => { modelTest.cancel(); setTestingModel(false); }}>
                  {modelTest.status ? (zh ? "关闭" : "Close") : t("common.cancel")}
                </button>
              </div>}
            </div>}
          </>}
          <AgentModelField
            draft={draft}
            models={availableModels}
            platformDefaultModel={platformDefaultModel}
            reasoningModels={modelOptions}
            mainRuntimes={mainRuntimes}
            personal={personal}
            onMainRuntimeChange={(nextRuntime) => {
              editDraft(patchForMainRuntimeChange(draft, nextRuntime, personal, capabilities));
            }}
            disabled={basicReadOnly}
            mainRuntimeDisabled={capabilitiesReadOnly}
            reasoning={{
              idPrefix: "detail-agent", applyPending, capabilitiesKnown: modelsReady && !basicReadOnly,
              reasoningProbed: liveCapabilitiesConfirmed,
              lastKnownValue: detailQuery.data?.display.data?.derived_current ? detailQuery.data.display.data.reasoning?.value : null,
            }}
            catalogNotice={modelCatalogCurrent && missingModels.length > 0 && <p className="im-agent-field-error">{t("agents.settings.catalogUnavailable", {names: missingModels.join(", ")})}</p>}
            onChange={editDraft}
          >
            {globalEngine && <ExecutionModeField
              value={draft.execution_mode ?? "super"}
              saved={savedConfig.execution_mode ?? "super"} disabled={capabilitiesReadOnly}
              onChange={execution_mode => editDraft({execution_mode})}
            />}
            {(() => {
              const activeRuntime = draft.main_runtime ?? "dsh";
              const activeCatalog = mainRuntimes.find((item) => item.runtime === activeRuntime);
              const rtLabel = consumerRuntimeDisplayName(activeRuntime, zh, activeCatalog?.display_name);
              return (
                <div className="im-agent-field rt-mode-field-full" data-testid="detail-agent-runtime-mode-section">
                  <div className="rt-mode-field-head">
                    <span className="rt-mode-field-label">{zh ? "权限模式" : "Permission mode"}</span>
                    <span className="rt-mode-field-hint">
                      {zh ? "同引擎切换保留会话上下文；运行中切换于下一轮生效" : "Preserves session context on the same engine; takes effect next turn if busy"}
                    </span>
                  </div>
                  <RuntimeModePicker
                    scope="agent"
                    runtime={activeRuntime}
                    runtimeDisplayName={rtLabel}
                    agentDisplayName={draft.display_name}
                    catalogItem={activeCatalog}
                    value={draft.runtime_mode ?? null}
                    legacyApprovalMode={draft.approval_mode ?? null}
                    collaborationScope={draft.collaboration_scope}
                    zh={zh}
                    disabled={basicReadOnly}
                    onChange={(runtime_mode) => editDraft({ runtime_mode })}
                  />
                </div>
              );
            })()}
            {globalEngine && draft.execution_mode !== "native" && <WorkerPolicyField compact
              workMode={draft.work_mode ?? "global"}
              mainRuntime={draft.main_runtime ?? "dsh"}
              value={draft.worker_policy ?? null}
              nodeCatalog={capabilities.worker_runtimes}
              dshModelOptions={availableModels}
              platformDefaultModel={platformDefaultModel}
              agentDefaultModel={draft.default_model ?? null}
              serverRevokedRuntimes={detailQuery.data?.display.data?.revoked_runtimes}
              disabled={basicReadOnly}
              offlineNotice={settings.nodeState === "offline"}
              onChange={(workerPolicy) => {
                setSaved(false);
                setErrorMessage(null);
                setDraft({ ...draft, worker_policy: workerPolicy });
              }}
              onRefreshWorkers={activeNodeIdForRefresh ? () => refreshWorkersMutation.mutateAsync() : undefined}
              refreshing={refreshWorkersMutation.isPending}
              refreshError={refreshWorkersError}
            />}
          </AgentModelField>
          {catalogCurrent && missingTools.length > 0 && (
            <div className="grid gap-2">
              {features.some(f => effectiveFeatures[f.key] && f.requires.tools.some(name => missingTools.includes(name))) && (
                <>
                  <p className="im-agent-field-help">{zh ? "请先关闭依赖失效工具的能力，再移除工具。" : "Turn off features that require unavailable tools before removing them."}</p>
                  {featureControls()}
                </>
              )}
              {missingTools.map(name => (
                <button type="button" key={name} className="im-settings-action w-fit"
                  onClick={() => capabilityEditor.toggleTool(name, false)}>
                  {zh ? "移除失效工具：" : "Remove unavailable tool: "}{name}
                </button>
              ))}
            </div>
          )}
        </section>

        {personal && <div tabIndex={-1} data-group="personal"><PersonalAgentSettings agentId={agentId} readOnly={settings.connectionReadOnly} /></div>}

        <section className="im-agent-card" tabIndex={-1} data-group="behavior">
          <div><h3 className="im-agent-card-title">{zh?"协作与权限":t("agents.form.behavior.title")}</h3></div>
          <CollaborationScopeField
            agentId={agentId}
            workMode={draft.work_mode}
            value={draft.collaboration_scope}
            savedScope={detailQuery.data?.config.collaboration_scope ?? "team"}
            personal={personal}
            mainRuntime={draft.main_runtime ?? "dsh"}
            guardrail={detailQuery.data?.capabilities?.guardrail ?? detailQuery.data?.display.data?.guardrail ?? null}
            nodeId={displayedNodeId}
            offline={settings.nodeState === "offline"}
            returnTo={`/settings/agents/${encodeURIComponent(agentId)}`}
            readOnly={readOnly}
            onChange={collaboration_scope => editDraft({ collaboration_scope })}
          />
          <AgentPromptPreview agentId={agentId} draft={draft} catalog={catalog} effectiveFeatures={effectiveFeatures} readOnly={capabilitiesReadOnly} />
        </section>
        <section className="im-agent-card" tabIndex={-1} data-group="workspace">
          <div>
            <h3 className="im-agent-card-title">{zh?"设备与路径":t("agents.form.workspace.title")}</h3>
          </div>
          <div className="agent-device-summary">
            <span>{zh ? "运行电脑" : "Computer"}</span>
            <strong>{displayedNodeName || displayedNodeId}</strong>
            <span>{zh ? "工作区" : t("agents.form.workspace.workspaceRoot")}</span>
            <code>{draft.workspace_root || t("agents.form.workspace.pending")}</code>
          </div>
          <details className="agent-device-details">
            <summary>{zh ? "查看技术信息" : "Technical information"}</summary>
            <dl className="agent-device-summary">
              <dt>{t("agents.form.identity.agentId")}</dt><dd>{draft.agent_id}</dd>
              <dt>{zh ? "电脑 ID" : "Computer ID"}</dt><dd>{displayedNodeId}</dd>
              <dt>{zh ? "配置版本" : t("agents.form.workspace.profileVersion")}</dt>
              <dd>{t("agents.detail.version", {version: draft.profile_version})}</dd>
              <dt>{t("agents.form.workspace.lastUpdated")}</dt><dd>{formatUpdatedAt(draft.updated_at)}</dd>
            </dl>
          </details>
        </section>
            {canManageOwner && (
              <AgentDeletionCard
                deletion={deletion}
                online={displayedNodeStatus === "online"}
                personal={personal}
                onOpenDelete={() => setDeleteDialogOpen(true)}
              />
            )}
            </> : activeSection==="abilities" ? <>
        {capabilityInPlaceNotice}
        <section className="im-agent-card" tabIndex={-1} data-group="features">
          <h3 className="im-agent-card-title">{zh?"助手能做什么":"Features"}</h3>
          {featureControls(false)}
          {computerUseEnabled && displayedNodeStatus === "online" && (
            <AgentDesktopPermissionsCard
              agentName={savedName || draft.display_name}
              nodeId={displayedNodeId}
              computerName={displayedNodeName}
              perms={effectiveDesktopPermissions}
              refreshing={settings.refreshingPermissions}
              onRefresh={settings.refreshCapabilitiesNow}
            />
          )}
          {displayedNodeId && computerUseEnabled && (
              <BrowserPairingSection
                variant="agent-callout"
                nodeId={displayedNodeId}
                computerName={displayedNodeName || undefined}
                online={displayedNodeStatus === "online"}
              />
            )}
        </section>

        <section className="im-agent-card" tabIndex={-1} data-group="access">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="im-agent-card-title">{zh?"技能与工具":t("agents.form.access.title")}</h3>
            <div
              className="im-capability-inline-slot"
              data-testid="tools-skills-status-slot"
              role={toolsSkillsStatus?.phase === "error" ? "alert" : toolsSkillsStatus?.phase ? "status" : undefined}
              aria-live={toolsSkillsStatus?.phase ? "polite" : undefined}
            >
              {toolsSkillsStatus?.phase === "applying" ? (
                <span className="im-feature-status-pill is-applying">{t("agents.settings.itemApplying")}</span>
              ) : toolsSkillsStatus?.phase === "waiting_idle" ? (
                <>
                  <span className="im-feature-status-pill is-waiting">{t("agents.settings.itemWaitingIdle")}</span>
                  <span className="im-feature-slot-text is-waiting">{t("agents.settings.itemWaitingIdleHint")}</span>
                </>
              ) : toolsSkillsStatus?.phase === "verifying" ? (
                <>
                  <span className="im-feature-status-pill is-verifying">{t("agents.settings.itemVerifying")}</span>
                  <span className="im-feature-slot-text is-verifying">{t("agents.settings.itemVerifyingHint")}</span>
                </>
              ) : toolsSkillsStatus?.phase === "error" ? (
                <span className="im-feature-slot-error">
                  <span className="im-feature-status-pill is-error">{t("agents.settings.itemFailed")}</span>
                  <span className="im-feature-slot-text is-error">{toolsSkillsStatus.message || t("agents.settings.itemFailedHint")}</span>
                  {toolsSkillsStatus.targetKey && (
                    <>
                      <button
                        type="button"
                        className="im-feature-slot-btn"
                        onClick={() => useAgentCapabilityQueueStore.getState().retryItem(agentId, toolsSkillsStatus!.targetKey!)}
                      >
                        {zh ? "重试" : "Retry"}
                      </button>
                      <button
                        type="button"
                        className="im-feature-slot-btn is-muted"
                        onClick={() => useAgentCapabilityQueueStore.getState().dismissItem(agentId, toolsSkillsStatus!.targetKey!)}
                      >
                        {t("common.cancel")}
                      </button>
                    </>
                  )}
                </span>
              ) : null}
            </div>
          </div>
          <div className="grid gap-4">
            <SkillSourceSelector
              labelAction={<button type="button" className="im-agent-access-skills-link" onClick={() => setActiveSection("skills")}>
                {t("agents.redesign.viewSkillStats")} <span aria-hidden="true">→</span>
              </button>}
              testId="pill-selector-skills"
              readOnly={capabilityActionLocked}
              label={t("agents.form.access.skills")}
              selected={draft.skills}
              selectionMode="explicit_denylist"
              options={[...capabilities.skills, ...missingSkills.map(name => ({name, description: ""}))].filter(
                skill => skill.name !== "nano-computer-use" || effectiveFeatures.computer_use === true,
              )}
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
            {!detailQuery.data?.liveCapabilities && (!detailQuery.data?.display.data || !detailQuery.data.display.data.derived_current) && <p className="im-agent-field-help">{t("agents.settings.skillsUnknown")}</p>}
            <div className="h-px bg-[var(--im-border)]" aria-hidden="true" />
            <PillSelector
              testId="pill-selector-tools"
              discoveryConfirmed={!!(detailQuery.data?.liveCapabilities || detailQuery.data?.display.data?.derived_current)}
              readOnly={capabilityActionLocked}
              label={t("agents.form.access.tools")}
              labelAction={
                !isExternalCli ? (
                  <button
                    type="button"
                    className="im-agent-access-skills-link"
                    onClick={() => setActiveSection("plugins")}
                  >
                    {t("agents.plugins.manage")}
                    <span aria-hidden="true">→</span>
                  </button>
                ) : undefined
              }
              {...agentToolChoices(capabilities.tools, effectiveTools, fixedTools, missingTools, features, effectiveFeatures)}
              isLoading={detailQuery.isLoading}
              errorMessage={detailQuery.isError ? queryErrorDetail : null}
              onRetry={() => void detailQuery.refetch()}
              onToggleOption={(option, nextEnabled) => {
                setSaved(false);
                capabilityEditor.toggleTool(option.name, nextEnabled);
              }}
            />
          </div>
          {catalogCurrent && missingTools.length > 0 && <p className="im-agent-field-error">{t("agents.settings.catalogUnavailable", {names: missingTools.join(", ")})}</p>}

        </section>

            </> : <>
              {capabilityInPlaceNotice}
              <CronCard agentId={agentId} operationReadOnly={settings.connectionReadOnly}
                arrange={{enabled: Boolean(effectiveFeatures.cron_scheduling && detailQuery.data?.config.features?.cron_scheduling),
                  pending: saving || openDirectChatMutation.isPending, openChat}} />
              <section className="im-agent-card">
                <h3 className="im-agent-card-title">{zh ? "主动工作" : "Proactive work"}</h3>
          {featureControls(true)}
          {!capabilities.features?.some(feature => feature.key === "cron_scheduling") && (
            <label className="flex items-center gap-3">
              <input type="checkbox" disabled={capabilityActionLocked} data-testid="cron-enabled-toggle"
                checked={draft.features?.cron_scheduling ?? false} className="im-feature-checkbox"
                onChange={event => {
                  setSaved(false);
                  setErrorMessage(null);
                  void capabilityEditor.apply([{kind:"feature", name:"cron_scheduling", enabled:event.target.checked}]);
                }} />
              {zh ? "定时任务" : "Scheduled tasks"}
            </label>
          )}
              </section>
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
              readOnly={capabilityActionLocked}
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

            </>}
            </div>
          </div>
        )}
      </div>

      {editing && !showSaveBar && !errorMessage && (saved || footerStatusClass.endsWith(" error")) && (
        <p role="status" className={footerStatusClass}>{footerStatusText}</p>
      )}
      {showSaveBar ? (
        <footer
          className="im-agent-footer im-agent-detail-footer"
          aria-live="polite"
          style={{
            paddingBottom: isMobile ? "calc(14px + env(safe-area-inset-bottom, 0px))" : "14px"
          }}
        >
          {switchEngine && !errorMessage && !confirmationPending && !versionConflict && !hasValidationErrors
            ? <div className="min-w-0">
                <RuntimeFeedback check={check} intent="switch" target={target} current={current}/>
                {switchingMainRuntime && !check.status && <p className="text-xs text-slate-600">
                  {zh ? "新引擎将从近期对话摘要开始，保留历史记录。" : "The new engine starts from a recent summary. Your history is preserved."}
                </p>}
              </div>
            : <div className="min-w-0">
                <p className={footerStatusClass} data-testid={versionConflict || errorMessage ? "agent-save-error" : undefined}>{footerStatusText}</p>
                {errorMessage && (errorRecoveryAction === "view_deletion" || errorDiagnostic) && (
                  <div className="mt-1 space-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      {errorRecoveryAction === "view_deletion" && (
                        <button
                          type="button"
                          className="im-feature-slot-btn"
                          data-testid="agent-save-view-deletion"
                          onClick={scrollToDeletionStatus}
                        >
                          {zh ? "查看删除状态" : "View deletion status"}
                        </button>
                      )}
                      {errorDiagnostic && (
                        <button
                          type="button"
                          className="cursor-pointer text-slate-500 underline"
                          aria-expanded={errorDiagnosticOpen}
                          onClick={() => setErrorDiagnosticOpen(open => !open)}
                        >
                          {zh ? "查看技术详情" : "Technical details"}
                        </button>
                      )}
                    </div>
                    {errorDiagnostic && errorDiagnosticOpen && (
                      <div data-testid="agent-save-diagnostic">
                        <pre className="whitespace-pre-wrap rounded bg-slate-100 p-2 font-mono text-[11px] text-slate-700">
                          {errorDiagnostic}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>}
          {versionConflict ? (
            <AgentSettingsComparison
              latest={savedConfig}
              draft={normalizedDraft}
              capabilities={capabilities}
              disabled={readOnly || detailQuery.isFetching || mutation.isPending || check.busy}
              onDiscard={handleDiscard}
            />
          ) : (
            <div className="im-agent-footer-actions">
              {isDirty && (
                <button
                  className="im-btn im-btn-muted"
                  type="button"
                  disabled={mutation.isPending || roleEditor.saving || applyPending || check.busy}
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
                {mutation.isPending || roleEditor.saving ? t("agents.detail.saving") : switchEngine && check.status?.phase === "failed"
                  ? (zh ? "重新验证并保存" : "Verify again and save") : zh ? "保存修改" : t("agents.detail.saveAgent")}
              </button>
            </div>
          )}
        </footer>
      ) : null}
      {confirmingRuntimeSwitch && normalizedDraft && (
        <div className="chat-modal-backdrop" role="presentation">
          <section
            className="chat-modal"
            role="dialog"
            aria-modal="true"
            data-testid="runtime-switch-confirm-modal"
            aria-labelledby="agent-runtime-switch-title"
          >
            <header className="chat-modal-header bg-white">
              <h2 id="agent-runtime-switch-title">{t("agents.form.behavior.runtimeSwitchTitle")}</h2>
            </header>
            <div className="chat-modal-body">
              <p className="m-0 text-sm text-slate-600">
                {t("agents.form.behavior.runtimeSwitchBody")}
              </p>
              <p className="mt-3 text-sm font-medium [overflow-wrap:anywhere]">{current} → {target}</p>
              {(() => {
                const targetRt = normalizedDraft.main_runtime ?? "dsh";
                const targetEntry = mainRuntimes.find((item) => item.runtime === targetRt);
                const resolved = resolveModeOptionsForRuntime(targetRt, targetEntry);
                const targetModeOpt = resolved.defaultMode
                  ? resolved.modes.find((m) => m.id === resolved.defaultMode)
                  : undefined;
                const targetModeLabel = targetModeOpt?.name ?? resolved.defaultMode ?? (zh ? "引擎默认" : "engine default");
                return (
                  <p className="mt-2 text-xs text-slate-500" data-testid="runtime-switch-mode-reset-note">
                    {zh
                      ? `跨引擎切换后，权限模式将自动重置为目标引擎的电脑默认（${targetModeLabel}）。`
                      : `Switching engines resets permission mode to the target engine's computer default (${targetModeLabel}).`}
                  </p>
                );
              })()}
            </div>
            <footer className="chat-modal-footer bg-white">
              <button
                className="chat-modal-btn-ghost"
                type="button"
                disabled={mutation.isPending}
                onClick={() => setConfirmingRuntimeSwitch(false)}
              >
                {t("common.cancel")}
              </button>
              <button
                className="chat-modal-btn-primary"
                type="button"
                disabled={mutation.isPending}
                onClick={() => {
                  setConfirmingRuntimeSwitch(false);
                  submitConfig();
                }}
              >
                {t("agents.form.behavior.runtimeSwitchConfirm")}
              </button>
            </footer>
          </section>
        </div>
      )}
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
                onClick={() => submitConfig(true)}
              >
                {t("agents.form.behavior.widenScopeConfirm")}
              </button>
            </footer>
          </section>
        </div>
      )}
      <Dialog.Root open={!saving && (leavingForChat || blocker.state === "blocked")}
        onOpenChange={open => { if (!open) stay(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className={isMobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"}>
            <Dialog.Content className="chat-modal">
              <header className="chat-modal-header">
                <Dialog.Title>{confirmationPending ? t("agents.detail.confirmingTitle") : t("agents.detail.leaveTitle", {
                  page: t(`agents.detail.editPages.${activeSection}`),
                })}</Dialog.Title>
              </header>
              <div className="chat-modal-body">
                <Dialog.Description>{t(confirmationPending ? "agents.detail.confirmingBody" : "agents.detail.leaveBody")}</Dialog.Description>
              </div>
              <footer className="chat-modal-footer">
                <button type="button" className="chat-modal-btn-primary" onClick={stay}>
                  {t(confirmationPending ? "agents.detail.waitHere" : "agents.create.keepEditing")}
                </button>
                <button type="button" className="chat-modal-btn-ghost" onClick={leave}>
                  {t(confirmationPending ? "agents.detail.leavePending" : "agents.detail.discardAndLeave")}
                </button>
              </footer>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
      {canManageOwner && (
        <AgentDeletionDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          deletion={deletion}
          name={savedName}
          online={displayedNodeStatus === "online"}
          personal={personal}
        />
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
