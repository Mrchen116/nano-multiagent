import {useOnboardingUsage} from '../features/usage/usage-consent';
import type { DesktopLocalInspectResponse } from "@nano/product-contracts/desktop-local";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ChevronRight, MessageCircle, Monitor } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { accountEnabled, useAuthStore } from "../features/auth/auth-store";
import { useTranslation } from "../i18n";
import {
  connectDesktopLocalNode,
  DesktopTransferRequiredError,
  DesktopApiError,
  inspectDesktopLocalNode,
  LOGS_ONLY_LOCAL_INSPECT_OPTIONS,
  mergeDesktopLocalInspect,
  STATUS_ONLY_LOCAL_INSPECT_OPTIONS,
  type ScopedDesktopLocalInspect,
} from "./desktop-api";
import { desktopScopedKey, getDesktopImOrigin, isDesktopClient } from "./desktop-context";
import "./desktop.css";

function dismissalKey(userId: string): string {
  return desktopScopedKey(`desktop-bind-dismissed:${userId}`);
}

/** Post-login in-app computer binding, same-owner takeover, and foreign-owner transfer guard.
 *
 * Args:
 *   inline: Render inline inside `/onboarding` or `/settings/nodes` instead of a modal overlay.
 *   onConnected: Optional callback with the bound node ID once its Gateway has started.
 */
export function DesktopNodeOnboardingBanner({
  inline = false,
  onConnected,
}: {
  inline?: boolean;
  onConnected?(nodeId: string): void;
}) {
  const { i18n } = useTranslation();
  const location = useLocation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const client = useQueryClient();
  const imOrigin = getDesktopImOrigin();
  const enabled = isDesktopClient() && Boolean(user && accessToken && accountEnabled(user));

  const [dismissed, setDismissed] = useState(() =>
    user ? window.sessionStorage.getItem(dismissalKey(user.id)) === "1" : false,
  );
  const [confirmingTransfer, setConfirmingTransfer] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const [bindingReceipt, setBindingReceipt] = useState<{ nodeId: string; ownerId: string; origin: string | null } | null>(null);
  const awaitingNode = bindingReceipt && bindingReceipt.ownerId === user?.id && bindingReceipt.origin === imOrigin
    ? bindingReceipt.nodeId : null;
  const inspectQuery = useQuery({
    queryKey: ["desktop", "local-node", user?.id],
    queryFn: async () => {
      const next = await inspectDesktopLocalNode(STATUS_ONLY_LOCAL_INSPECT_OPTIONS);
      const prev = client.getQueryData<ScopedDesktopLocalInspect>(["desktop", "local-node", user?.id]);
      return mergeDesktopLocalInspect(prev, next);
    },
    enabled,
    staleTime: 4_000,
    refetchInterval: (query) => {
      const local = query.state.data;
      if (!local) return awaitingNode ? 4_000 : false;
      return (inline || awaitingNode) && local.ownership === "managed_online" && !local.connected ? 4_000 : false;
    },
  });

  const inspect = inspectQuery.data;
  const startupFailedState = Boolean(
    awaitingNode &&
      inspect &&
      (inspect.ownership === "managed_online" || inspect.ownership === "managed_stopped") &&
      awaitingNode === inspect.node_id &&
      !inspect.running,
  );
  const startupLogsQuery = useQuery({
    queryKey: ["desktop", "local-node", user?.id, "logs", "startup"],
    queryFn: () => inspectDesktopLocalNode(LOGS_ONLY_LOCAL_INSPECT_OPTIONS),
    enabled: enabled && startupFailedState,
    refetchInterval: false,
  });
  const usage = useOnboardingUsage(false, !inline && !dismissed && inspect?.ownership === 'unbound');
  useEffect(() => {
    if (inspect?.connected && inspect.ready) setBindingReceipt(null);
  }, [inspect?.connected, inspect?.ready]);

  const connectMutation = useMutation({
    mutationFn: (confirmTransfer: boolean) => connectDesktopLocalNode({ confirmTransfer }),
    onMutate: () => ({ ownerId: user?.id, origin: imOrigin }),
    onSuccess: async (result, _confirmTransfer, attempt) => {
      if (!attempt?.ownerId || useAuthStore.getState().user?.id !== attempt.ownerId || getDesktopImOrigin() !== attempt.origin) return;
      setConnectError(null);
      setBindingReceipt({nodeId: result.node_id, ownerId: attempt.ownerId, origin: attempt.origin});
      setConfirmingTransfer(false);
      const filter = {queryKey: ["desktop", "local-node", attempt.ownerId], exact: true};
      const previous = client.getQueryData<DesktopLocalInspectResponse>(filter.queryKey);
      const managed = previous?.node_id === result.node_id &&
        (previous.ownership === "managed_online" || previous.ownership === "managed_stopped");
      // Only a full inspection can supply editable settings. Discard a pre-bind/transfer snapshot.
      await Promise.all([
        managed ? client.invalidateQueries(filter) : client.resetQueries(filter),
        client.invalidateQueries({ queryKey: ["onboarding"] }),
        client.invalidateQueries({ queryKey: ["settings", "nodes"] }),
        client.invalidateQueries({ queryKey: ["chat", "nodes"] }),
      ]);
      onConnected?.(result.node_id);
    },
    onError: (err) => {
      if (err instanceof DesktopTransferRequiredError) {
        setConfirmingTransfer(true);
        setConnectError(null);
        return;
      }
      setConnectError(err instanceof Error ? err.message : text("无法连接本机节点，请稍后重试。", "Could not connect this node. Please retry."));
    },
  });

  if (!enabled || !user) return null;
  const computerSettings = location.pathname.startsWith("/settings/nodes");
  if (!inline && (dismissed || computerSettings)) return null;
  if (!inspect) {
    if (!inline && !awaitingNode) return null;
    return inspectQuery.isError ? (
      <div className="desktop-bind-card desktop-bind-card--inline" role="alert">
        <p>{awaitingNode
          ? text("本机节点已绑定，暂时无法刷新状态。", "This node is bound. Its local status could not be refreshed.")
          : text("无法检查本机节点的状态。", "Could not check this node’s status.")}
          {inspectQuery.error instanceof DesktopApiError && ` (HTTP ${inspectQuery.error.status})`}</p>
        {!computerSettings && <Link className="desktop-btn" to="/settings/nodes">{text("管理本机节点", "Manage local node")}</Link>}
        <button type="button" className="desktop-btn" onClick={() => void inspectQuery.refetch()}>
          {awaitingNode ? text("重新检查", "Check again") : text("重试", "Retry")}
        </button>
      </div>
    ) : <p role="status">{awaitingNode
      ? text("本机节点已绑定，正在检查状态…", "This node is bound. Checking its status…")
      : text("正在检查本机节点…", "Checking local node…")}</p>;
  }
  if (inspect.ownership === "managed_online" || inspect.ownership === "managed_stopped") {
    const ourAttempt = Boolean(awaitingNode && awaitingNode === inspect.node_id);
    if (inspect.ready && inspect.connected) return null;
    if ((!inline || computerSettings) && !ourAttempt && !connectError) return null;
    if (computerSettings && inspect.running) return null;
    const startupFailed = ourAttempt && !inspect.running;
    return <div className="desktop-bind-card desktop-bind-card--inline">
      {inspectQuery.isError && <div role="status">
        <p>{text("本机节点已绑定，暂时无法刷新状态。", "This node is bound. Its local status could not be refreshed.")}</p>
        <button type="button" className="desktop-btn" onClick={() => void inspectQuery.refetch()}>{text("重新检查", "Check again")}</button>
      </div>}
      {startupFailed ? <div role="alert">
        <strong>{text("本机服务在连接 IM 前已停止。", "The local service stopped before connecting to IM.")}</strong>
        {(() => {
          const startupLogs = startupLogsQuery.data?.logs ?? inspect.logs;
          return startupLogs && startupLogs.length > 0 ? (
            <details open><summary>{text("最近的启动日志", "Recent startup logs")}</summary><pre>{startupLogs.slice(-12).join("\n")}</pre></details>
          ) : null;
        })()}
      </div> : <p role="status">{inspect.running
        ? (inspect.ready ? text("正在连接 IM…", "Connecting to IM…") : text("本机节点已绑定，正在启动运行环境…", "This node is bound. Starting its runtime…"))
        : text("本机节点已绑定，当前已停止。", "This node is bound and stopped.")}</p>}
      {connectError && <p role="alert">{connectError}</p>}
      {!inspect.running && <button type="button" className="desktop-btn" disabled={connectMutation.isPending} onClick={() => connectMutation.mutate(false)}>{text("重试连接", "Retry connection")}</button>}
      {!computerSettings && <Link to="/settings/nodes" className="desktop-btn">{text("管理本机节点", "Manage local node")}</Link>}
    </div>;
  }

  function dismissForSession() {
    if (!user) return;
    window.sessionStorage.setItem(dismissalKey(user.id), "1");
    setDismissed(true);
    setConfirmingTransfer(false);
  }

  const cardClass = inline ? "desktop-bind-card desktop-bind-card--inline" : "desktop-bind-card";

  let content: React.ReactNode;
  if (inspect.ownership === "foreign_owner" || confirmingTransfer) {
    content = (
      <div className={cardClass} data-testid="desktop-bind-foreign">
        <span className="desktop-chip warn">{text("本机节点已绑定其他账号", "Bound to another account")}</span>
        <h2>{text("确认是否执行节点转移？", "Transfer this node to your account?")}</h2>
        <p style={{ margin: "0 0 12px", color: "var(--im-text-muted)", fontSize: 13 }}>
          {text(
            `本机现有节点 ${inspect.node_name} 归属于另一账号，当前登录账号无权读取其本机配置、日志或私人工作区。`,
            `Existing local node ${inspect.node_name} belongs to another account. Your account cannot read its local settings, logs, or private workspace.`,
          )}
        </p>
        <div className="desktop-server-callout warn">
          <strong>{text("设备归属保护说明：", "Device ownership protection:")}</strong>
          <div style={{ fontSize: 12.5, color: "var(--im-text-muted)" }}>
            {confirmingTransfer
              ? text(
                  `二次确认：将节点「${inspect.node_name}」及普通助手移交给 @${user.username}？原主人的私人助手不会转移。`,
                  `Final confirmation: transfer "${inspect.node_name}" and its standard assistants to @${user.username}? The previous owner's personal assistant will not transfer.`,
                )
              : text(
                  "默认你可以直接进入聊天（不触碰本机现有节点）。仅当确认将此节点及普通助手移交给当前账号时才执行转移。",
                  "By default you can use chat directly without touching the existing local node. Only confirm transfer if you intend to move this node to your account.",
                )}
          </div>
        </div>
        {connectError && (
          <p className="node-form-error" role="alert">
            {connectError}
          </p>
        )}
        <div className="desktop-action-row">
          {!confirmingTransfer ? (
            <>
              {inline ? (
                <a href="/chat" className="desktop-btn primary">
                  {text("仅使用聊天（推荐）", "Chat only (Recommended)")}
                </a>
              ) : (
                <button type="button" className="desktop-btn primary" style={{ flex: 1 }} onClick={dismissForSession}>
                  {text("仅使用聊天（推荐）", "Chat only (Recommended)")}
                </button>
              )}
              <button
                type="button"
                className="desktop-btn"
                disabled={connectMutation.isPending}
                onClick={() => setConfirmingTransfer(true)}
              >
                {text("确认整机转移…", "Transfer this computer…")}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="desktop-btn primary"
                disabled={connectMutation.isPending}
                onClick={() => connectMutation.mutate(true)}
              >
                {connectMutation.isPending
                  ? text("正在转移并接管…", "Transferring…")
                  : text("确认转移并接管", "Confirm transfer and take over")}
              </button>
              <button
                type="button"
                className="desktop-btn"
                disabled={connectMutation.isPending}
                onClick={() => {
                  setConfirmingTransfer(false);
                  if (!inline) dismissForSession();
                }}
              >
                {text("取消，仅使用聊天", "Cancel, chat only")}
              </button>
            </>
          )}
        </div>
      </div>
    );
  } else if (inspect.ownership === "takeover_available") {
    content = (
      <div className={cardClass} data-testid="desktop-bind-takeover">
        <span className="desktop-chip online">{text("检测到当前账号的本机节点", "Existing local node detected")}</span>
        <h2>{text("接管本机已有的助手与工作区", "Take over your existing local node")}</h2>
          <p style={{ margin: "0 0 12px", color: "var(--im-text-muted)", fontSize: 13 }}>
          {text(
            `本机节点此前已绑定至你当前的账号 @${user.username}。`,
            `This node is already bound to your current account @${user.username}.`,
          )}
        </p>
        <div className="desktop-server-callout">
          <strong>{text("平滑接管将保留以下全部内容：", "Smooth takeover preserves:")}</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: "var(--im-text-muted)", fontSize: 12.5 }}>
            <li>{text(`原节点身份 ${inspect.node_name} 与已连接模型凭据`, `Node identity ${inspect.node_name} and model credentials`)}</li>
            <li>{text("已有助手及原会话历史", "Existing assistants and conversation history")}</li>
            <li>{text("全部本地工作区文件；旧后台启动入口自动停用移交，不产生双实例冲突", "All local workspace files; standalone background launcher is cleanly handed over without dual-instance conflict")}</li>
          </ul>
        </div>
        {connectError && (
          <p className="node-form-error" role="alert">
            {connectError}
          </p>
        )}
        <div className="desktop-action-row">
          <button
            type="button"
            className="desktop-btn primary"
            style={{ flex: 1 }}
            disabled={connectMutation.isPending}
            onClick={() => connectMutation.mutate(false)}
          >
            {connectMutation.isPending
              ? text("正在接管本机节点…", "Taking over…")
              : text("接管并进入工作台", "Take over and continue")}
          </button>
          {!inline && (
            <button type="button" className="desktop-btn" disabled={connectMutation.isPending} onClick={dismissForSession}>
              {text("暂不接管", "Not now")}
            </button>
          )}
        </div>
      </div>
    );
  } else {
    const connectLabel = connectMutation.isPending
      ? text("正在连接…", "Connecting…")
      : connectError ? text("重试连接", "Retry connection") : inline
        ? text("连接本机节点", "Connect local node")
        : text("聊天并运行自己的助手", "Chat and run your own assistants");
    const team = user.team?.name || imOrigin;
    content = (
      <div className={cardClass} data-testid="desktop-bind-fresh">
        <h2 id="desktop-bind-title">{inline
          ? text("在本机节点上运行助手", "Run assistants on this node")
          : <>{text("欢迎来到", "Welcome to ")}<bdi>{team}</bdi></>}</h2>
        <p className="desktop-bind-account">
          {inline ? <><bdi>{team}</bdi> · <bdi>@{user.username}</bdi> · {inspect.node_name}</>
            : text("你希望如何使用这个团队？", "How would you like to use this crew?")}
        </p>
        {inline ? (
          <>
            <p className="desktop-bind-detail">{text(
              "连接本机节点，让自己的助手在这里执行任务。后台服务会在你登录系统时自动启动。",
              "Connect this computer to run tasks for your own assistants. The background service starts when you sign in to your computer.",
            )}</p>
            <button className="desktop-btn primary" type="button" disabled={connectMutation.isPending}
              onClick={() => connectMutation.mutate(false)}>
              {connectLabel}
            </button>
          </>
        ) : (
          <div className="desktop-bind-choices">
            <button type="button" className="desktop-bind-choice" disabled={connectMutation.isPending}
              aria-labelledby="desktop-chat-label" aria-describedby="desktop-chat-detail" onClick={() => { usage.confirm(); dismissForSession(); }}>
              <MessageCircle aria-hidden="true" />
              <span>
                <strong id="desktop-chat-label">{text("直接聊天", "Go straight to chat")}</strong>
                <span id="desktop-chat-detail">{text(
                  "像使用网页版一样，和同事、团队里的助手聊天，无需额外设置。",
                  "Chat with teammates and existing assistants, just like on the web. No setup needed.",
                )}</span>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
            <button type="button" className="desktop-bind-choice" disabled={connectMutation.isPending}
              aria-labelledby="desktop-connect-label" aria-describedby="desktop-connect-detail" onClick={() => { usage.confirm(); connectMutation.mutate(false); }}>
              <Monitor aria-hidden="true" />
              <span>
                <strong id="desktop-connect-label">{connectLabel}</strong>
                <span id="desktop-connect-detail">{text(
                  "你可以创建自己的助手，让它在本机节点上运行。",
                  "Create your own assistants and run them on this computer.",
                )}</span>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}
        {connectError && <p className="node-form-error" role="alert">{connectError}</p>}
        {!inline && usage.choice}
        <p className="desktop-bind-note">{inline
          ? text("连接不会迁移其他团队的助手或聊天记录。", "Connecting won’t move assistants or chats from other crews.")
          : text("两种方式都不会迁移其他团队的助手或聊天记录。你也可以稍后在「节点」中连接本机节点。",
            "Neither option moves assistants or chats from other crews. You can connect later in Nodes.")}</p>
      </div>
    );
  }

  if (inline) return content;
  return (
    <div className="desktop-bind-overlay" role="dialog" aria-modal="true"
      aria-labelledby={inspect.ownership === "unbound" && !confirmingTransfer ? "desktop-bind-title" : undefined}
      aria-label={text("本机节点接入", "Connect local node")}>
      {content}
    </div>
  );
}
