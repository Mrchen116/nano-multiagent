import { presentPermissionRequest } from "@nano/product-contracts/permission-presentation";
import { chatRelayHttp } from "@nano/product-contracts/im-chat-http";
import { workHttp } from "@nano/product-contracts/im-work-http";
import type { TFunction } from "i18next";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Clock, ShieldAlert, Slash } from "lucide-react";
import { useEffect, useState } from "react";

import { authFetch } from "../../auth/auth-fetch";
import { useTranslation } from "../../../i18n";
import { formatWorkerRuntimeName } from "../../settings/agents/agent-work-api";
import type { PermissionOption, PermissionRequest } from "../chat-types";
import { AgentPermissionModeTrigger } from "./agent-permission-mode-pill";
import { PermissionTimeline, type PermissionTimelineProps } from "./permission-timeline";

export { PermissionSource } from "./permission-timeline";

export interface PermissionCardProps {
  request: PermissionRequest;
  conversationId?: string;
  messageId?: string;
  workAgentId?: string;
  disabled?: boolean;
  readOnly?: boolean;
  /** True for standalone worker/CLI permission cards that remain visible as settled audit cards in terminal states. */
  standalone?: boolean;
  /** Opt in only for an isolated approval on the private chat timeline. */
  timeline?: PermissionTimelineProps;
  /** Called with the chosen decision string after a successful POST. */
  onResolved(decision: string): void;
  /** Test seam: override fetch. Defaults to authFetch (injects Authorization header). */
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}

type TransientState =
  | { kind: "idle" }
  | { kind: "submitting"; chosenId: string }
  | { kind: "submitted" | "resolved"; chosenId: string; decisionReason?: string }
  | { kind: "error"; chosenId: string; message: string };

const OPTION_LABEL_KEYS: Record<string, string> = {
  allow_once: "chat.permission.optionAllowOnce",
  allow_session: "chat.permission.optionAllowSession",
  allow_always: "chat.permission.optionAllowAlways",
  deny: "chat.permission.optionDeny",
};

function formatToolInput(input: unknown): string | null {
  if (input == null) return null;
  if (typeof input === "object" && !Array.isArray(input) && Object.keys(input as Record<string, unknown>).length === 0) {
    return null;
  }
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

function formatExpiryCountdown(expiresAt: number, nowMs: number, en: boolean, timelineT?: TFunction): { text: string; expired: boolean } {
  const remainingMs = expiresAt - nowMs;
  if (remainingMs <= 0) {
    return {
      text: en ? "Checking expiration…" : "正在确认超时状态…",
      expired: true,
    };
  }
  if (remainingMs < 60_000) {
    const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
    return {
      text: timelineT ? timelineT("chat.permission.remainingSeconds", { count: seconds }) : en ? `Expires in ~${seconds}s` : `约 ${seconds} 秒内有效`,
      expired: false,
    };
  }
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  return {
    text: timelineT ? timelineT("chat.permission.remainingMinutes", { count: minutes }) : en ? `Expires in ~${minutes}m` : `约 ${minutes} 分钟内有效`,
    expired: false,
  };
}

function StatusIcon({ tone }: { tone: "pending" | "submitted" | "allowed" | "denied" | "timed_out" | "neutral" }) {
  switch (tone) {
    case "allowed":
      return <CheckCircle2 size={14} aria-hidden="true" />;
    case "denied":
      return <AlertCircle size={14} aria-hidden="true" />;
    case "timed_out":
      return <Clock size={14} aria-hidden="true" />;
    case "neutral":
      return <Slash size={14} aria-hidden="true" />;
    case "submitted":
      return <Clock size={14} aria-hidden="true" />;
    default:
      return <ShieldAlert size={14} aria-hidden="true" />;
  }
}

/**
 * Inline permission request card rendered inside agent message bubbles.
 *
 * Uses Crewden's light card design system with ACP-first natural language action titles,
 * highlighted key targets, collapsible technical details, Scheme A lightweight optional
 * denial notes, and compact settled audit cards for standalone approvals in all 5 terminal states.
 */
export function PermissionCard({
  request,
  conversationId,
  messageId,
  workAgentId,
  disabled = false,
  readOnly = false,
  standalone,
  timeline,
  onResolved,
  fetchFn = authFetch,
}: PermissionCardProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith("en") ? "en" : "zh";
  const en = locale === "en";
  const [transient, setTransient] = useState<TransientState>({ kind: "idle" });
  const [showDetails, setShowDetails] = useState(false);
  const [showReasonInput, setShowReasonInput] = useState(false);
  const [reason, setReason] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isStandalone = standalone ?? Boolean(request.worker);
  // Status and decision must come from the same final answer. A submitted choice
  // can still be cancelled before a duplicate POST returns the stored outcome.
  const settled = request.status === "resolved" || request.status === "invalidated";
  const effectiveStatus = settled ? request.status
    : transient.kind === "resolved" ? "resolved"
    : request.status === "submitted" || transient.kind === "submitted" ? "submitted" : "pending";
  const effectiveDecision = settled ? request.decision
    : transient.kind === "resolved" ? transient.chosenId
    : request.decision ?? (transient.kind === "submitted" ? transient.chosenId : undefined);

  useEffect(() => {
    if (effectiveStatus !== "pending" || typeof request.expires_at !== "number") return;
    const now = Date.now();
    setNowMs(now);
    const intervalMs = request.expires_at - now <= 90_000 ? 1_000 : 15_000;
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [effectiveStatus, request.expires_at]);

  // Keep the original member mounted until its own confirmed feedback has been readable.
  // A submitted POST alone never starts the acknowledgement clock.
  const [slowPost, setSlowPost] = useState(false);
  const posting = timeline?.local && transient.kind === "submitting" && effectiveStatus === "pending";
  useEffect(() => {
    if (!posting) { setSlowPost(false); return; }
    const timer = window.setTimeout(() => setSlowPost(true), 180);
    return () => window.clearTimeout(timer);
  }, [posting]);

  const release = timeline?.onRelease;
  const feedback = timeline?.local && (effectiveStatus === "resolved" || effectiveStatus === "invalidated");
  useEffect(() => {
    if (!feedback || !messageId || !release) return;
    const timer = window.setTimeout(() => release(messageId, request.request_id), 620);
    return () => window.clearTimeout(timer);
  }, [feedback, release, messageId, request.request_id]);
  useEffect(() => {
    if (!timeline?.local || !release || !messageId) return;
    if (transient.kind === "error" && effectiveStatus === "pending") release(messageId, request.request_id);
  }, [timeline?.local, release, messageId, request.request_id, transient.kind, effectiveStatus]);
  useEffect(() => {
    if (timeline?.local && release && messageId) return () => release(messageId, request.request_id);
  }, [timeline?.local, release, messageId, request.request_id]);

  // Single-thread embedded approvals fold into the ToolCallsPanel gate region once resolved.
  if (effectiveStatus === "resolved" && !isStandalone && !timeline) {
    return null;
  }

  const localReason = timeline
    ? (transient.kind === "resolved" || transient.kind === "submitted" ? transient.decisionReason : undefined)
    : (effectiveStatus === "submitted" && effectiveDecision === "deny" ? reason.trim() || undefined : undefined);
  const effectiveRequest: PermissionRequest = {
    ...request,
    status: effectiveStatus,
    decision: effectiveDecision ?? undefined,
    decided_by: request.decided_by ?? undefined,
    decision_reason: request.decision_reason ?? localReason,
    // The relay can retain the original trigger in reason when a denial has no note.
    reason: timeline && request.reason === request.request_reason ? undefined : request.reason,
  };
  const presentation = presentPermissionRequest(effectiveRequest, locale);

  const workerMeta = request.worker;
  const workerBadge = workerMeta?.runtime
    ? `${formatWorkerRuntimeName(workerMeta.runtime, workerMeta.runtime_display_name ?? workerMeta.runtimeDisplayName)}${
        workerMeta.label && !workerMeta.isMainAgent ? ` · ${workerMeta.label}` : ""
      }`
    : null;
  const formattedInput = formatToolInput(request.tool_input);
  const hasDetails = Boolean(request.tool_name || formattedInput || workerMeta?.workerId);

  const expiry =
    effectiveStatus === "pending" && typeof request.expires_at === "number"
      ? formatExpiryCountdown(request.expires_at, nowMs, en, timeline ? t : undefined)
      : null;

  const isSubmitting = transient.kind === "submitting";
  const isLocallyExpired = Boolean(expiry?.expired);
  const isTerminal = effectiveStatus === "resolved" || effectiveStatus === "invalidated";
  const errorMessage = transient.kind === "error" ? transient.message : null;

  async function handleChoice(option: PermissionOption) {
    if (readOnly || disabled || isLocallyExpired || isSubmitting) return;
    timeline?.onStart?.(request.request_id);
    setTransient({ kind: "submitting", chosenId: option.id });
    const trimmedReason = reason.trim();
    const carriesReason = option.id === "deny" && trimmedReason.length > 0;
    try {
      const body = { decision: option.id, ...(carriesReason ? { reason: trimmedReason } : {}) };
      const work = workAgentId
        ? workHttp.permission.request({ params: { agent_id: workAgentId, request_id: request.request_id }, body })
        : undefined;
      const chat = work
        ? undefined
        : chatRelayHttp.permission.request({
            params: { conversation_id: conversationId!, request_id: request.request_id },
            body: { message_id: messageId!, ...body },
          });
      const op = work ?? chat!;
      const resp = await fetchFn(op.path, op.init);
      if (!resp.ok) {
        const text = await resp.text().catch(() => "Unknown error");
        throw new Error(
          text.includes("decision_unconfirmed")
            ? t("chat.permission.decisionUnconfirmed")
            : text.includes("permission_decision_failed")
              ? t("chat.permission.submitError")
              : text || `HTTP ${resp.status}`,
        );
      }
      const value = await resp.json();
      if (work) {
        work.decode(value);
        setTransient({ kind: "submitted", chosenId: option.id });
        onResolved(option.id);
      } else {
        const result = chat!.decode(value);
        setTransient({
          kind: result.status, chosenId: result.decision,
          decisionReason: typeof result.decision_reason === "string" ? result.decision_reason : undefined,
        });
        if (result.status === "resolved") timeline?.onConfirmed(result.request_id);
        onResolved(result.decision);
      }
    } catch (err) {
      const message = err instanceof Error && !(timeline && err instanceof TypeError) ? err.message : t("chat.permission.submitError");
      setTransient({ kind: "error", chosenId: option.id, message });
    }
  }

  const submittedNote = effectiveStatus === "submitted" && (
    <p className="chat-permission-submitted-note" data-testid="permission-submitted-note">
      {t("chat.permission.submitted")}
      {effectiveDecision
        ? ` · ${OPTION_LABEL_KEYS[effectiveDecision] ? t(OPTION_LABEL_KEYS[effectiveDecision]) : effectiveDecision}`
        : ""}
    </p>
  );
  const controls = (
    <>
      {errorMessage && (
        <div role="alert" className="chat-permission-error">
          {errorMessage}
        </div>
      )}

      {effectiveStatus === "pending" && !readOnly && (
        <>
          {showReasonInput && (
            <input
              type="text"
              data-testid="permission-reason-input"
              className="chat-permission-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                // Prevent accidental Enter submit during IME composition; user clicks the explicit Deny button.
                if (e.key === "Enter") e.preventDefault();
              }}
              disabled={disabled || isSubmitting || isLocallyExpired}
              placeholder={t("chat.permission.reasonPlaceholder")}
              aria-label={t("chat.permission.reasonLabel")}
            />
          )}
          <div className="chat-permission-actions-row">
            <div className="chat-permission-options" role="group" aria-label={t("chat.permission.ariaOptions")}>
              {(request.options ?? []).map((opt) => {
                const isChosen = isSubmitting && transient.kind === "submitting" && transient.chosenId === opt.id;
                const variant =
                  opt.id === "allow_once"
                    ? " chat-permission-btn--primary"
                    : opt.id === "deny"
                      ? " chat-permission-btn--danger"
                      : "";
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`chat-permission-btn${variant}`}
                    onClick={() => handleChoice(opt)}
                    disabled={disabled || isSubmitting || isLocallyExpired}
                    aria-busy={isChosen}
                    title={opt.description}
                  >
                    {isChosen && posting && slowPost ? t("chat.permission.sending") : OPTION_LABEL_KEYS[opt.id] ? t(OPTION_LABEL_KEYS[opt.id]) : opt.label ?? opt.id}
                  </button>
                );
              })}
            </div>
            {(request.options ?? []).some((opt) => opt.id === "deny") && (
              <button
                type="button"
                className="chat-permission-reason-toggle"
                data-testid="permission-reason-toggle"
                aria-expanded={showReasonInput}
                disabled={disabled || isSubmitting || isLocallyExpired}
                onClick={() => setShowReasonInput((prev) => !prev)}
              >
                {showReasonInput ? t("chat.permission.hideReasonInput") : t("chat.permission.addReasonInput")}
              </button>
            )}
          </div>
          {request.agent_id && (
            <AgentPermissionModeTrigger
              agentId={request.agent_id}
              variant="card-link"
              disabled={disabled || isSubmitting}
            />
          )}
        </>
      )}
    </>
  );

  if (timeline) {
    return (
      <PermissionTimeline
        request={effectiveRequest}
        presentation={presentation}
        timeline={timeline}
        expiry={expiry}
        icon={<StatusIcon tone={presentation.statusTone} />}
        formattedInput={formattedInput}
      >
        {submittedNote && <div className="chat-permission-actions-row">{submittedNote}</div>}
        {effectiveStatus === "pending" && controls}
      </PermissionTimeline>
    );
  }

  const cardStateClass = isTerminal
    ? `chat-permission-card--settled chat-permission-card--${presentation.statusTone}`
    : effectiveStatus === "submitted"
      ? "chat-permission-card--submitted"
      : "chat-permission-card--pending";

  return (
    <div
      className={`chat-permission-card ${cardStateClass}${effectiveStatus === "invalidated" ? " chat-permission-card--invalidated" : ""}`}
      role={isTerminal || effectiveStatus === "submitted" ? "status" : "region"}
      data-testid="permission-card"
      data-permission-status={effectiveStatus}
      data-permission-outcome={presentation.terminalOutcome ?? effectiveStatus}
      aria-label={t("chat.permission.ariaCard", { toolName: presentation.title })}
    >
      <div className="chat-permission-header">
        <div className="chat-permission-title-group">
          <span className={`chat-permission-lead-icon chat-permission-lead-icon--${presentation.statusTone}`}>
            <StatusIcon tone={presentation.statusTone} />
          </span>
          <div className="chat-permission-heading">
            <span className="chat-permission-title" data-testid="permission-title">
              {presentation.title}
            </span>
            {workerBadge && (
              <span className="chat-permission-worker-badge" data-testid="permission-worker-runtime">
                {workerBadge}
              </span>
            )}
          </div>
        </div>
        <span
          className={`chat-permission-badge chat-permission-badge--${presentation.statusTone}`}
          data-testid="permission-status-badge"
        >
          {effectiveStatus === "pending" && !isLocallyExpired && (
            <span className="chat-permission-pulse" aria-hidden="true" />
          )}
          {presentation.statusLabel}
        </span>
      </div>

      {presentation.target && (
        <div className="chat-permission-target" data-testid="permission-target">
          <span className="chat-permission-target-label">
            {t("chat.permission.targetLabel")}
          </span>
          <code className="chat-permission-target-value">{presentation.target}</code>
        </div>
      )}

      {presentation.contextReason && (
        <p data-testid="permission-description" className="chat-permission-desc">
          {presentation.contextReason}
        </p>
      )}

      {presentation.decisionReason && (
        <div className="chat-permission-decision-note" data-testid="permission-decision-reason">
          <span className="chat-permission-decision-note-label">
            {t("chat.permission.decisionReasonLabel")}
          </span>
          <span>{presentation.decisionReason}</span>
        </div>
      )}

      {expiry && (
        <p
          className={`chat-permission-expiry${expiry.expired ? " chat-permission-expiry--expired" : ""}`}
          data-testid="permission-expiry"
        >
          {expiry.text}
        </p>
      )}

      {submittedNote}

      {hasDetails && (
        <div className="chat-permission-details">
          <button
            type="button"
            className="chat-permission-details-toggle"
            data-testid="permission-details-toggle"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((prev) => !prev)}
          >
            {showDetails ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            <span>{showDetails ? t("chat.permission.hideDetails") : t("chat.permission.showDetails")}</span>
          </button>
          {showDetails && (
            <div className="chat-permission-details-body" data-testid="permission-details-body">
              <div className="chat-permission-meta-row">
                {request.tool_name && (
                  <span className="chat-permission-tool-name" data-testid="permission-tool-name">
                    {t("chat.permission.detailTool")}: {request.tool_name}
                  </span>
                )}
                {workerMeta?.workerId && (
                  <span className="chat-permission-meta-id">
                    ID: {workerMeta.workerId}
                  </span>
                )}
              </div>
              {formattedInput && (
                <pre data-testid="permission-tool-input" className="chat-permission-cmd">
                  {formattedInput}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {controls}
    </div>
  );
}
