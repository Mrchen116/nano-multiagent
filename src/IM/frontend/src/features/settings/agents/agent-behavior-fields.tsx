import { PersonalAgentPrivacyNote } from "../../personal-agent/personal-agent-privacy-note";
import { CircleHelp, Link2, Lock, Share2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { bindAnchoredPopover } from "../../chat/components/bind-anchored-popover";
import * as Label from "@radix-ui/react-label";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { openSoloTeamInviteDialog } from "../../team-invite/solo-team-invite-store";
import { useTranslation } from "../../../i18n";
import type { AgentConfigErrorRecoveryAction } from "./agent-config-errors";
import type { AgentConfig, AgentFeature } from "./im-agent-config-api";

export interface FeatureItemStatus {
  phase: "applying" | "waiting_idle" | "verifying" | "error";
  enabled?: boolean;
  message?: string;
  diagnostic?: string;
  recoveryAction?: AgentConfigErrorRecoveryAction;
}

interface FeatureFieldProps {
  features: AgentFeature[];
  enabled: Record<string, boolean>;
  capabilitiesKnown?: boolean;
  unknownFeatures?: string[];
  personal?: boolean;
  readOnly?: boolean;
  liveMode?: boolean;
  itemStates?: Record<string, FeatureItemStatus>;
  needsPermissionKeys?: string[];
  needsRecoveryKeys?: string[];
  onRetryItem?: (key: string) => void;
  onDismissError?: (key: string) => void;
  onViewDeletionStatus?: () => void;
  onToggle: (key: string, enabled: boolean) => void;
}

function PlanningHelp({personal}: {personal?: boolean}) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState<"hover" | "pinned" | null>(null);

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const unbind = bindAnchoredPopover(panel, trigger.current, () => setOpen(null));
    return () => {
      window.clearTimeout(timer.current);
      unbind();
    };
  }, [open]);

  function leave() {
    if (open === "hover") timer.current = window.setTimeout(() => setOpen(null), 200);
  }

  return <>
    <button type="button" ref={trigger} className="signature-help-trigger planning-help-trigger"
      aria-label={t("feature.proactive_planning.about")} aria-expanded={!!open}
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => { window.clearTimeout(timer.current); setOpen(current => current ?? "hover"); }}
      onMouseLeave={leave} onBlur={() => setOpen(null)}
      onClick={() => setOpen(current => current === "pinned" ? null : "pinned")}>
      <CircleHelp size={15} aria-hidden="true" />
    </button>
    {open && createPortal(
      <div ref={panel} id={id} role="tooltip" className="signature-info planning-info"
        onMouseEnter={() => window.clearTimeout(timer.current)} onMouseLeave={leave}>
        <p>{t("feature.proactive_planning.schedule")}</p>
        <p>{t(personal ? "feature.proactive_planning.personalDelivery" : "feature.proactive_planning.globalDelivery")}</p>
        <p>{t("feature.proactive_planning.whenOff")}</p>
      </div>, document.body)}
  </>;
}

export function AgentFeatureField({
  features,
  enabled,
  capabilitiesKnown = true,
  unknownFeatures = [],
  personal,
  readOnly,
  liveMode = false,
  itemStates,
  needsPermissionKeys = [],
  needsRecoveryKeys = [],
  onRetryItem,
  onDismissError,
  onViewDeletionStatus,
  onToggle,
}: FeatureFieldProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  if (capabilitiesKnown && features.length === 0) return null;
  return (
    <div data-testid="features-section" className="im-agent-field">
      <span className="agent-feature-label text-[13px] font-semibold text-slate-900">{t("agents.form.behavior.features")}</span>
      {features.length === 0 ? (
        <p className="im-agent-field-help">{t("agents.settings.featureUnknown")}</p>
      ) : (
        <div className="im-settings-features">
          {features.map((feature) => {
            const { key } = feature;
            const id = `feature-${key}`;
            const unknown = unknownFeatures.includes(key);
            const checked = enabled[key] ?? feature.default_on;
            const unavailable = capabilitiesKnown && feature.available === false;
            const help = key === "proactive_planning" && !personal ? "feature.proactive_planning.globalHelp" : feature.help_i18n;
            const status = itemStates?.[key];
            const isItemWaiting = status?.phase === "waiting_idle" || status?.phase === "verifying";
            const isItemBusy = status?.phase === "applying" || isItemWaiting;
            const needsPermission = checked && !isItemBusy && status?.phase !== "error" && needsPermissionKeys.includes(key);
            const needsRecovery = checked && !isItemBusy && status?.phase !== "error" && !needsPermission && needsRecoveryKeys.includes(key);
            // Never lock the switch while applying/waiting_idle/verifying so users can flip back immediately (Optimistic UI).
            const disabled = Boolean(readOnly || (unavailable && !checked));

            let pillText: string | null = null;
            let pillClass = "";
            if (status?.phase === "applying") {
              pillText = t("agents.settings.itemApplying");
              pillClass = "is-applying";
            } else if (status?.phase === "waiting_idle") {
              pillText = t("agents.settings.itemWaitingIdle");
              pillClass = "is-waiting";
            } else if (status?.phase === "verifying") {
              pillText = t("agents.settings.itemVerifying");
              pillClass = "is-verifying";
            } else if (status?.phase === "error") {
              pillText = t("agents.settings.itemFailed");
              pillClass = "is-error";
            } else if (needsPermission) {
              pillText = t("agents.settings.needsPermission");
              pillClass = "is-warning";
            } else if (needsRecovery) {
              pillText = t("agents.settings.needsRecovery");
              pillClass = "is-warning";
            }
            const showSlot = Boolean(
              liveMode && (status?.phase === "waiting_idle" || status?.phase === "verifying" || status?.phase === "error"),
            );

            return (
              <div
                key={key}
                data-feature-card={key}
                className={`im-settings-feature${liveMode ? " im-settings-feature-live" : ""}${status?.phase ? ` is-${status.phase}` : ""}`}
              >
                <input
                  id={id}
                  type="checkbox"
                  data-feature-key={key}
                  aria-labelledby={`${id}-label`}
                  aria-describedby={unknown ? `${id}-help ${id}-state` : `${id}-help`}
                  disabled={disabled}
                  ref={input => { if (input) input.indeterminate = unknown; }}
                  checked={checked}
                  className="im-feature-checkbox mt-[2px] shrink-0"
                  onChange={event => onToggle(key, event.target.checked)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label htmlFor={id} id={`${id}-label`} className="im-settings-feature-name">{t(feature.label_i18n, key)}</label>
                    {key === "proactive_planning" && <PlanningHelp personal={personal} />}
                    {pillText && (
                      <span
                        data-testid={`feature-status-pill-${key}`}
                        className={`im-feature-status-pill ${pillClass}`}
                      >
                        {pillText}
                      </span>
                    )}
                  </div>
                  <p id={`${id}-help`} className="im-settings-feature-help">{t(help, "")}</p>
                  {key === "dreaming" && feature.missing_tools?.length ? (
                    <p className="im-settings-feature-help">{t("feature.dreaming.unavailable", {tools: feature.missing_tools.join(", ")})}</p>
                  ) : unavailable ? (
                    <p className="im-settings-feature-help" data-feature-unavailable={key}>{t("feature.unavailable")}</p>
                  ) : null}
                  {unknown && <p id={`${id}-state`} className="im-settings-feature-state">{t("agents.settings.featureUnknown")}</p>}
                  {showSlot && (
                    <div
                      className="im-feature-status-slot"
                      data-testid={`feature-status-slot-${key}`}
                      role={status?.phase === "error" ? "alert" : "status"}
                      aria-live="polite"
                    >
                      {status?.phase === "waiting_idle" ? (
                        <span className="im-feature-slot-text is-waiting">{t("agents.settings.itemWaitingIdleHint")}</span>
                      ) : status?.phase === "verifying" ? (
                        <span className="im-feature-slot-text is-verifying">{t("agents.settings.itemVerifyingHint")}</span>
                      ) : status?.phase === "error" ? (
                        <span className="im-feature-slot-error">
                          <span className="im-feature-slot-text is-error">{status.message || t("agents.settings.itemFailedHint")}</span>
                          {status.recoveryAction === "view_deletion" && onViewDeletionStatus && (
                            <button type="button" className="im-feature-slot-btn" onClick={onViewDeletionStatus}>
                              {zh ? "查看删除状态" : "View deletion status"}
                            </button>
                          )}
                          {onRetryItem && (
                            <button type="button" className="im-feature-slot-btn" onClick={() => onRetryItem(key)}>
                              {zh ? "重试" : "Retry"}
                            </button>
                          )}
                          {onDismissError && (
                            <button type="button" className="im-feature-slot-btn is-muted" onClick={() => onDismissError(key)}>
                              {t("common.cancel")}
                            </button>
                          )}
                          {status.diagnostic && (
                            <DiagnosticDisclosure
                              diagnostic={status.diagnostic}
                              zh={zh}
                              testId={`feature-diagnostic-${key}`}
                            />
                          )}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function DiagnosticDisclosure({ diagnostic, zh, testId }: { diagnostic: string; zh: boolean; testId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="im-feature-diagnostic" data-testid={testId}>
      <button
        type="button"
        className="cursor-pointer text-xs text-slate-500 underline"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        {zh ? "查看技术详情" : "Technical details"}
      </button>
      {open && (
        <pre className="mt-1 whitespace-pre-wrap rounded bg-slate-100 p-2 font-mono text-[11px] text-slate-700">
          {diagnostic}
        </pre>
      )}
    </div>
  );
}

type CollaborationScope = AgentConfig["collaboration_scope"];

interface ScopeFieldProps {
  agentId?: string;
  value: CollaborationScope;
  savedScope?: CollaborationScope;
  workMode?: AgentConfig["work_mode"];
  personal?: boolean;
  mainRuntime?: import("@nano/product-contracts/worker-runtimes").MainAgentRuntime;
  guardrail?: import("@nano/product-contracts/im-control-http").GuardrailStatus | null;
  nodeId?: string | null;
  offline?: boolean;
  returnTo?: string;
  onConfigureGuardrailApi?: () => void;
  readOnly?: boolean;
  onChange: (scope: CollaborationScope) => void;
}

export function CollaborationScopeField({
  agentId,
  value,
  savedScope,
  personal,
  workMode,
  mainRuntime = "dsh",
  guardrail,
  nodeId,
  offline,
  returnTo,
  onConfigureGuardrailApi,
  readOnly,
  onChange,
}: ScopeFieldProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { isSoloPersonalOnly, isSoloOwnerSession } = useSoloWorkspaceState();
  const privacy = personal ? (
    <PersonalAgentPrivacyNote
      runtime={mainRuntime}
      privateScope={isSoloPersonalOnly || value === "owner_only"}
      soloMode={isSoloPersonalOnly}
      guardrail={guardrail}
      nodeId={nodeId}
      offline={offline}
      returnTo={returnTo}
      onConfigureGuardrailApi={onConfigureGuardrailApi}
      onSwitchToPrivate={!readOnly ? () => onChange("owner_only") : undefined}
    />
  ) : null;
  const canShareDigitalEmployee = Boolean(agentId && !personal && isSoloOwnerSession);
  if (isSoloPersonalOnly) {
    if (!canShareDigitalEmployee) return null;
    return (
      <div className="im-agent-field" data-testid="solo-agent-share-row">
        <Label.Root>{t("agents.form.behavior.scope")}</Label.Root>
        <div className="im-agent-share-strip">
          <div className="im-agent-share-status">
            <span className="im-agent-scope-pill">
              <Lock size={12} aria-hidden="true" />
              <span>{zh ? "私有" : "Private"}</span>
            </span>
            <span className="im-agent-share-note">
              {zh ? "当前仅自己可见，可随时分享给同事协作" : "Only visible to you. Share anytime to collaborate."}
            </span>
          </div>
          <button
            type="button"
            className="im-agent-share-btn"
            data-testid="agent-share-with-teammates-btn"
            disabled={Boolean(offline)}
            title={offline ? (zh ? "节点离线，暂无法开放共享" : "Node is offline") : undefined}
            onClick={() => openSoloTeamInviteDialog({ agentId })}
          >
            <Share2 size={14} aria-hidden="true" />
            <span>{zh ? "分享给同事" : "Share with teammates"}</span>
          </button>
        </div>
      </div>
    );
  }
  const single = workMode === "single_thread";
  const help = {
    team: personal ? "agents.form.behavior.teamPaHelp"
      : single ? "agents.form.behavior.teamSingleHelp" : "agents.form.behavior.teamHelp",
    project: single ? "agents.form.behavior.projectSingleHelp" : "agents.form.behavior.projectHelp",
    owner_only: personal ? "agents.form.behavior.ownerOnlyPaHelp" : "agents.form.behavior.ownerOnlyHelp",
  };
  return (
    <div className="im-agent-field">
      <Label.Root htmlFor="collaboration-scope">{t("agents.form.behavior.scope")}</Label.Root>
      <div className="im-agent-scope-row">
        <select
          disabled={readOnly}
          id="collaboration-scope"
          className="im-input"
          value={personal && value === "project" ? "team" : value}
          onChange={event => {
            const scope = event.target.value;
            onChange(scope === "owner_only" || (scope === "project" && !personal) ? scope : "team");
          }}
        >
          <option value="team">{t("agents.form.behavior.team")}</option>
          {!personal && <option value="project">{t("agents.form.behavior.project")}</option>}
          <option value="owner_only">{t("agents.form.behavior.ownerOnly")}</option>
        </select>
        {canShareDigitalEmployee && (
          <button
            type="button"
            className="im-agent-share-btn is-input-height"
            data-testid="agent-share-with-teammates-btn"
            disabled={Boolean(offline && value !== "team")}
            onClick={() => openSoloTeamInviteDialog({ agentId })}
          >
            {value === "team" ? <Link2 size={14} aria-hidden="true" /> : <Share2 size={14} aria-hidden="true" />}
            <span>
              {value === "team"
                ? (zh ? "获取分享链接" : "Get share link")
                : (zh ? "分享给同事" : "Share with teammates")}
            </span>
          </button>
        )}
      </div>
      <p className="im-agent-field-help">{t(help[value] ?? help.team)}</p>
      {privacy}
      {savedScope && savedScope !== "owner_only" && value === "owner_only" && (
        <p className="im-settings-feature-help" role="status">{t("agents.form.behavior.tightenScopeNotice")}</p>
      )}
      {savedScope === "team" && value === "project" && (
        <p className="im-settings-feature-help" role="status">{t("agents.form.behavior.tightenToProjectNotice")}</p>
      )}
    </div>
  );
}
