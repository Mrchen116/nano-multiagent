import { useState } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../../i18n";
import type { AgentHealthSummary, Message } from "../chat-types";
import { failureCategoryLabel } from "../system-notice";

export interface BannerAgentHealth {
  agent_id: string;
  display_name: string;
  status: "online" | "offline";
  health?: AgentHealthSummary | null;
  isOwner: boolean;
}

/**
 * Top degraded health banner rendered in direct-agent and AI-collaboration chats
 * when at least one participating Agent is online but reporting degraded health.
 */
export function AgentHealthBanner({ agents }: { agents: BannerAgentHealth[] }) {
  const { t } = useTranslation();
  const degraded = agents.filter(
    (agent) => agent.status === "online" && agent.health?.state === "degraded",
  );
  if (degraded.length === 0) return null;

  return (
    <div className="chat-agent-health-banner-stack" data-testid="agent-health-banner">
      {degraded.map((agent) => {
        const health = agent.health!;
        const reason = failureCategoryLabel(t, health.failure_category);
        const ownerView =
          agent.isOwner ||
          health.failed_model !== undefined ||
          health.detail !== undefined;
        const isCliHealth =
          health.failure_category === "cli_auth_required" ||
          health.failure_category === "cli_rate_limited";
        const cliGuidance =
          health.failure_category === "cli_auth_required"
            ? t("chat.messagePane.agentHealth.cliAuthGuidance")
            : health.failure_category === "cli_rate_limited"
              ? t("chat.messagePane.agentHealth.cliRateLimitedGuidance")
              : null;
        const metaParts: string[] = [];
        if (ownerView && cliGuidance) {
          metaParts.push(cliGuidance);
        }
        if (ownerView && health.failed_model) {
          metaParts.push(t("chat.messagePane.agentHealth.ownerMetaModel", { model: health.failed_model }));
        }
        if (ownerView && typeof health.consecutive_failures === "number" && health.consecutive_failures >= 2) {
          metaParts.push(
            t("chat.messagePane.agentHealth.ownerMetaFailures", { count: health.consecutive_failures }),
          );
        }
        const configHref = `/settings/agents/${encodeURIComponent(agent.agent_id)}`;
        const workHref = `/settings/agents/${encodeURIComponent(agent.agent_id)}?view=work`;

        return (
          <div
            key={agent.agent_id}
            className="chat-agent-health-banner"
            role="status"
            data-testid={`agent-health-banner-${agent.agent_id}`}
          >
            <div className="chat-agent-health-banner__main">
              <span className="chat-agent-health-banner__dot" aria-hidden="true" />
              <div className="chat-agent-health-banner__text">
                <span className="chat-agent-health-banner__title">
                  {ownerView
                    ? t("chat.messagePane.agentHealth.ownerSummary", {
                        agent: agent.display_name,
                        reason,
                      })
                    : t("chat.messagePane.agentHealth.peerSummary", {
                        agent: agent.display_name,
                        reason,
                      })}
                </span>
                {ownerView && metaParts.length > 0 && (
                  <span className="chat-agent-health-banner__meta">{metaParts.join(" · ")}</span>
                )}
              </div>
            </div>
            {ownerView && (
              <div className="chat-agent-health-banner__actions">
                <Link className="chat-agent-health-banner__link" to={configHref}>
                  {isCliHealth
                    ? t("chat.messagePane.agentHealth.switchEngine")
                    : t("chat.messagePane.agentHealth.switchModel")}
                </Link>
                <Link className="chat-agent-health-banner__link" to={workHref}>
                  {t("chat.messagePane.agentHealth.openWork")}
                </Link>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Structured inline system notice for `agent_processing_failed`.
 * Server-side privacy projection strips owner-only fields (`failed_model`, `turn_id`,
 * `detail`) and sets `can_retry = false` for non-owners; this renderer honors that
 * projection and never renders management controls for non-owner viewers.
 */
export function AgentProcessingFailedNotice({
  message,
  onRetryProcessing,
}: {
  message: Message;
  onRetryProcessing?: (noticeMessageId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [submitting, setSubmitting] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const notice = message.system_notice;
  if (!notice || notice.kind !== "agent_processing_failed") return null;

  const agentId = typeof notice.agent_id === "string" ? notice.agent_id : "";
  const agentName =
    (typeof notice.agent_display_name === "string" && notice.agent_display_name.trim()) ||
    agentId ||
    "Agent";
  const reason = failureCategoryLabel(t, notice.failure_category);
  const retryState = notice.retry_state ?? "failed";
  const isRecovered = retryState === "recovered";
  const isRetrying = submitting || retryState === "retrying";

  const hasTechDetails = Boolean(notice.failed_model || notice.turn_id || notice.detail);
  const isOwnerView = notice.can_retry === true || hasTechDetails;

  const timeLabel = (() => {
    const raw = notice.failed_at ?? message.created_at;
    const d = new Date(raw);
    return Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  })();

  async function handleRetry() {
    if (!onRetryProcessing || isRetrying || isRecovered) return;
    setSubmitting(true);
    setRetryError(null);
    try {
      await onRetryProcessing(message.id);
    } catch {
      setRetryError(t("chat.messagePane.failureNotice.retryFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className={`chat-failure-notice${isRecovered ? " chat-failure-notice--recovered" : ""}`}
      role="status"
      data-testid={`agent-failure-notice-${message.id}`}
      data-retry-state={retryState}
    >
      <div className="chat-failure-notice__header">
        <span className="chat-failure-notice__title-row">
          <span className="chat-failure-notice__dot" aria-hidden="true" />
          <span>
            {isRecovered
              ? t("chat.messagePane.failureNotice.recovered", { agent: agentName })
              : t("chat.messagePane.failureNotice.title", { agent: agentName })}
          </span>
        </span>
        {timeLabel && (
          <time className="chat-failure-notice__time" dateTime={notice.failed_at ?? message.created_at}>
            {timeLabel}
          </time>
        )}
      </div>

      {!isRecovered && (
        <p className="chat-failure-notice__reason">
          {notice.retry_interrupted && !isRetrying
            ? t("chat.messagePane.failureNotice.interrupted")
            : t("chat.messagePane.failureNotice.reason", { reason })}
        </p>
      )}

      {hasTechDetails && (
        <details className="chat-failure-notice__details">
          <summary>{t("chat.messagePane.failureNotice.detailsToggle")}</summary>
          <div className="chat-failure-notice__details-body">
            {notice.failed_model && (
              <span>
                {t("chat.messagePane.failureNotice.modelLabel")}: {notice.failed_model}
              </span>
            )}
            {notice.turn_id && (
              <span>
                {t("chat.messagePane.failureNotice.turnLabel")}: {notice.turn_id}
              </span>
            )}
            {notice.detail && (
              <span>
                {t("chat.messagePane.failureNotice.detailLabel")}: {notice.detail}
              </span>
            )}
          </div>
        </details>
      )}

      {isOwnerView && (
        <div className="chat-failure-notice__actions">
          {!isRecovered && notice.can_retry && onRetryProcessing && (
            <button
              type="button"
              className="chat-failure-notice__btn"
              disabled={isRetrying}
              onClick={() => void handleRetry()}
            >
              {isRetrying
                ? t("chat.messagePane.failureNotice.retrying")
                : t("chat.messagePane.failureNotice.retry")}
            </button>
          )}
          {agentId && (
            <>
              {!isRecovered && (
                <Link
                  className="chat-failure-notice__link"
                  to={`/settings/agents/${encodeURIComponent(agentId)}`}
                >
                  {notice.failure_category === "cli_auth_required" || notice.failure_category === "cli_rate_limited"
                    ? t("chat.messagePane.agentHealth.switchEngine")
                    : t("chat.messagePane.agentHealth.switchModel")}
                </Link>
              )}
              <Link
                className="chat-failure-notice__link"
                to={`/settings/agents/${encodeURIComponent(agentId)}?view=work`}
              >
                {t("chat.messagePane.agentHealth.openWork")}
              </Link>
            </>
          )}
        </div>
      )}

      {retryError && (
        <p className="chat-failure-notice__error" role="alert">
          {retryError}
        </p>
      )}
    </div>
  );
}
