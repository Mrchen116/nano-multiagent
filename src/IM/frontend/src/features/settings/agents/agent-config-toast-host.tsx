import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { subscribeUserStream } from "../../../realtime/user-stream";
import { notifyAgentConfigUpdated, useAgentConfigToastStore, type AgentConfigToastItem } from "./agent-config-toast-store";

function formatChangedLabel(changedKeys: string[], translate: (key: string, fallback: string) => string, zh: boolean): string {
  const firstFeature = changedKeys.find((key) => key.startsWith("feature:"));
  if (firstFeature) {
    const featureKey = firstFeature.slice("feature:".length);
    const label = translate(`feature.${featureKey}.label`, featureKey);
    return zh ? `「${label}」` : `"${label}"`;
  }
  const firstTool = changedKeys.find((key) => key.startsWith("tool:"));
  if (firstTool) {
    const name = firstTool.slice("tool:".length);
    return zh ? `工具「${name}」` : `tool "${name}"`;
  }
  const firstSkill = changedKeys.find((key) => key.startsWith("skill:"));
  if (firstSkill) {
    const name = firstSkill.slice("skill:".length);
    return zh ? `技能「${name}」` : `skill "${name}"`;
  }
  return zh ? "设置更改" : "Settings change";
}

function ToastCard({ item, onDismiss, onInspect }: {
  item: AgentConfigToastItem;
  onDismiss: () => void;
  onInspect: () => void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const subject = formatChangedLabel(item.changedKeys, (key, fallback) => t(key, fallback), zh);
  const committed = item.status === "committed";
  const headline = committed
    ? (zh ? `${item.displayName} 的${subject}已生效` : `${subject} is now active for ${item.displayName}`)
    : (zh ? `${item.displayName} 的${subject}未生效` : `${subject} did not take effect for ${item.displayName}`);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={`agent-config-toast-${item.operationId}`}
      className={`im-config-toast ${committed ? "is-committed" : "is-rejected"}`}
    >
      <div className="im-config-toast-copy">
        <p className="im-config-toast-title">{headline}</p>
        {!committed && item.message && <p className="im-config-toast-detail">{item.message}</p>}
      </div>
      <div className="im-config-toast-actions">
        <button type="button" className="im-config-toast-link" onClick={onInspect}>
          {zh ? "查看" : "View"}
        </button>
        <button
          type="button"
          className="im-config-toast-close"
          aria-label={zh ? "关闭通知" : "Dismiss"}
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
    </div>
  );
}

/** Global floating toast host for asynchronous agent configuration settlement events. */
export function AgentConfigToastHost() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toasts = useAgentConfigToastStore((s) => s.toasts);
  const dismissToast = useAgentConfigToastStore((s) => s.dismissToast);

  useEffect(() => {
    return subscribeUserStream({
      onEvent: (event) => {
        if (event.eventType !== "agent.config.updated") return;
        const agentId = typeof event.payload.agent_id === "string" ? event.payload.agent_id : null;
        if (!agentId) return;
        notifyAgentConfigUpdated(event.payload);
        void queryClient.invalidateQueries({ queryKey: ["settings", "agents", agentId] });
        void queryClient.invalidateQueries({ queryKey: ["settings", "agents"], exact: true });
      },
    });
  }, [queryClient]);

  if (toasts.length === 0) return null;
  return (
    <div className="im-config-toast-host" data-testid="agent-config-toast-host">
      {toasts.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          onDismiss={() => dismissToast(item.id)}
          onInspect={() => {
            dismissToast(item.id);
            navigate(`/settings/agents/${encodeURIComponent(item.agentId)}?view=abilities`);
          }}
        />
      ))}
    </div>
  );
}
