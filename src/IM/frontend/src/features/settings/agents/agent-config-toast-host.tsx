import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { subscribeUserStream } from "../../../realtime/user-stream";
import { useAgentCapabilityQueueStore } from "./agent-capability-queue-store";
import { resolveDesktopPermissionState } from "./agent-desktop-permissions-card";
import { formatAgentConfigError } from "./agent-config-errors";
import { getAgentDetailState } from "./im-agent-config-api";
import {
  notifyAgentConfigUpdated,
  useAgentConfigToastStore,
  type AgentConfigToastItem,
  type AgentDesktopToastContext,
} from "./agent-config-toast-store";

function formatChangedLabel(changedKeys: string[], translate: (key: string, fallback: string) => string, zh: boolean): string {
  if (changedKeys.includes("main_runtime")) {
    return zh ? "「切换主运行引擎」" : '"Main engine switch"';
  }
  if (changedKeys.includes("model")) {
    return zh ? "「模型与推理设置」" : '"Model & reasoning"';
  }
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
  if (changedKeys.includes("profile")) {
    return zh ? "「基本资料」" : '"Profile"';
  }
  return zh ? "设置更改" : "Settings change";
}

function describeDesktopPermissionNotice(
  changedKeys: string[],
  ctx: AgentDesktopToastContext | undefined,
  zh: boolean,
): string | null {
  if (!changedKeys.includes("feature:computer_use")) return null;
  if (ctx?.desiredComputerUse !== true) return null;
  const perms = ctx.desktopPermissions;
  const state = resolveDesktopPermissionState(perms);
  if (state === "unsupported" || state === "ready") return null;
  const appName = perms?.app_name?.trim() || "Cua Driver";
  const host =
    ctx.computerName.trim() ||
    (perms?.platform === "darwin" ? (zh ? "运行电脑" : "your Mac") : (zh ? "运行电脑" : "this computer"));
  if (state === "needs_permissions") {
    const missing: string[] = [];
    if (perms?.screen_recording === false) missing.push(zh ? "屏幕录制" : "Screen Recording");
    if (perms?.accessibility === false) missing.push(zh ? "辅助功能" : "Accessibility");
    if (missing.length > 0) {
      return zh
        ? `还需在 ${host} 上为「${appName}」开启系统权限（${missing.join("、")}）`
        : `Enable ${missing.join(", ")} for ${appName} on ${host}`;
    }
  }
  if (state === "start_failed" || state === "not_installed") {
    return zh
      ? `${host} 上的桌面控制组件暂未启动，可在能力页点击重试`
      : `Desktop control component on ${host} is not running yet. Open Capabilities to retry.`;
  }
  return null;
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
  const permNotice = committed ? describeDesktopPermissionNotice(item.changedKeys, item.desktopContext, zh) : null;
  const headline = !committed
    ? (zh ? `${item.displayName} 的${subject}未生效` : `${subject} did not take effect for ${item.displayName}`)
    : permNotice
      ? (zh ? `${item.displayName} 已允许「电脑操作」` : `Computer Use allowed for ${item.displayName}`)
      : (zh ? `${item.displayName} 的${subject}已生效` : `${subject} is now active for ${item.displayName}`);
  const detail = !committed
    ? formatAgentConfigError({
        code: item.errorCode,
        detail: item.message,
        zh,
        nodeName: item.desktopContext?.computerName,
      }).summary
    : permNotice;
  const toneClass = !committed ? "is-rejected" : permNotice ? "is-needs-permission" : "is-committed";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={`agent-config-toast-${item.operationId}`}
      className={`im-config-toast ${toneClass}`}
    >
      <div className="im-config-toast-copy">
        <p className="im-config-toast-title">{headline}</p>
        {detail && <p className="im-config-toast-detail">{detail}</p>}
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
    const reconcileAgent = (agentId: string) => {
      void getAgentDetailState(agentId)
        .then((fresh) => {
          useAgentCapabilityQueueStore
            .getState()
            .reconcileFromServer(agentId, fresh.config, fresh.pendingOperation, fresh.config.node_status === "online");
        })
        .catch(() => undefined);
    };
    return subscribeUserStream({
      onEvent: (event) => {
        if (event.eventType !== "agent.config.updated") return;
        const agentId = typeof event.payload.agent_id === "string" ? event.payload.agent_id : null;
        if (!agentId) return;
        notifyAgentConfigUpdated(event.payload);
        void queryClient.invalidateQueries({ queryKey: ["settings", "agents", agentId] });
        void queryClient.invalidateQueries({ queryKey: ["settings", "agents"], exact: true });
        // If queued capability changes exist for this agent while the user is away in Chat,
        // reconcile from server and keep draining the queue in the background.
        const store = useAgentCapabilityQueueStore.getState();
        const queued = store.itemsByAgent[agentId];
        if (queued?.length && !store.hasActiveView(agentId)) {
          reconcileAgent(agentId);
        }
      },
      onRecovery: () => {
        const store = useAgentCapabilityQueueStore.getState();
        for (const [agentId, items] of Object.entries(store.itemsByAgent)) {
          if (items.length > 0 && !store.hasActiveView(agentId)) {
            reconcileAgent(agentId);
          }
        }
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
