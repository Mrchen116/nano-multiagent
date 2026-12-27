import { workHttp, type WorkStopTarget } from "@nano/product-contracts/im-work-http";
import { AlertCircle, CheckCircle2, Clock, LoaderCircle, ShieldAlert, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useInRouterContext } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import type { Conversation, PermissionRequest } from "../../chat/chat-types";
import { workRequest, WorkRequestError } from "./agent-work-api";

export type WorkStopFeedbackState =
  | "idle"
  | "stopping"
  | "stopped"
  | "ended"
  | "stale"
  | "pending"
  | "forbidden";

interface FrozenStopTargetSnapshot {
  operationId: string;
  stopTarget?: WorkStopTarget;
  sessionId?: string;
  turnId?: string;
}

function sameStopTarget(a?: WorkStopTarget, b?: WorkStopTarget): boolean {
  if (!a || !b) return a === b;
  return (
    a.session_id === b.session_id &&
    a.turn_id === b.turn_id &&
    a.native_turn === b.native_turn &&
    a.segment_id === b.segment_id &&
    a.node_epoch === b.node_epoch
  );
}

/** Check whether a conversation is strictly the current user's 1:1 native non-external DM with `agentId`. */
export function isStrictDirectAgentConversation(
  conversation:
    | Pick<
        Conversation,
        "id" | "type" | "direct_kind" | "external_source" | "dissolved_at" | "is_observer" | "participants"
      >
    | null
    | undefined,
  selfUserId: string | null | undefined,
  agentId: string,
): boolean {
  if (!conversation || !selfUserId || !agentId) return false;
  if (conversation.type !== "direct") return false;
  if (conversation.external_source || conversation.dissolved_at || conversation.is_observer) return false;
  if (
    conversation.direct_kind === "agent-agent" ||
    conversation.direct_kind === "user-user" ||
    conversation.direct_kind === "user" ||
    conversation.direct_kind === "human"
  ) {
    return false;
  }
  const participants = conversation.participants ?? [];
  if (participants.length !== 2) return false;
  const hasSelf = participants.some(
    (p) => p.type === "user" && !p.is_deleted && (p.user_id === selfUserId || p.id === selfUserId),
  );
  const hasAgent = participants.some(
    (p) => p.type === "agent" && !p.is_deleted && p.id === agentId,
  );
  return hasSelf && hasAgent;
}

/** Locate the current user's strict 1:1 native non-external non-dissolved DM with `agentId`. */
export function findOwnerDirectAgentConversationId(
  conversations: readonly Conversation[] | undefined,
  selfUserId: string | null | undefined,
  agentId: string,
): string | null {
  if (!conversations || !selfUserId || !agentId) return null;
  const match = conversations.find((c) => isStrictDirectAgentConversation(c, selfUserId, agentId));
  return match?.id ?? null;
}

/** Shared guard distinguishing active pending approvals from stale historical or offline `pending` items. */
export function isActiveWorkPermissionTurn(online: boolean | undefined, turnStatus: string | undefined): boolean {
  return Boolean(online && (turnStatus === "running" || turnStatus === "waiting_permission"));
}

export interface UseWorkStopActionOptions {
  agentId: string;
  isWorking: boolean;
  stopTarget?: WorkStopTarget;
  sessionId?: string;
  turnId?: string;
  onRefresh(): void;
}

export interface WorkStopActionController {
  stopDialogOpen: boolean;
  stopState: WorkStopFeedbackState;
  stopBannerText: string;
  openStopConfirm(): void;
  closeStopConfirm(): void;
  confirmStopFromDialog(): Promise<void>;
  checkPendingStopResult(): Promise<void>;
}

/** Shared Owner stop state machine (frozen target snapshot, workHttp.stop/cancel, 6-state feedback banner, confirm modal). */
export function useWorkStopAction({
  agentId,
  isWorking,
  stopTarget,
  sessionId,
  turnId,
  onRefresh,
}: UseWorkStopActionOptions): WorkStopActionController {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [stopState, setStopState] = useState<WorkStopFeedbackState>("idle");
  const frozenStopTargetRef = useRef<FrozenStopTargetSnapshot | null>(null);
  const pendingStopOpRef = useRef<FrozenStopTargetSnapshot | null>(null);

  useEffect(() => {
    if (!stopDialogOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setStopDialogOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [stopDialogOpen]);

  useEffect(() => {
    setStopDialogOpen(false);
    frozenStopTargetRef.current = null;
    pendingStopOpRef.current = null;
    setStopState("idle");
  }, [agentId]);

  useEffect(() => {
    if (stopState !== "stopped" && stopState !== "ended" && stopState !== "stale" && stopState !== "forbidden") {
      return;
    }
    const timer = window.setTimeout(() => {
      setStopState("idle");
      pendingStopOpRef.current = null;
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [stopState]);

  const openStopConfirm = useCallback(() => {
    frozenStopTargetRef.current = {
      operationId: randomUuid(),
      stopTarget,
      sessionId,
      turnId,
    };
    setStopDialogOpen(true);
  }, [stopTarget, sessionId, turnId]);

  const closeStopConfirm = useCallback(() => {
    setStopDialogOpen(false);
  }, []);

  const dispatchFrozenStopRequest = useCallback(
    async (frozen: FrozenStopTargetSnapshot) => {
      setStopState("stopping");
      try {
        if (frozen.stopTarget) {
          const res = await workRequest(
            workHttp.stop.request({
              params: { agent_id: agentId },
              body: { operation_id: frozen.operationId, target: frozen.stopTarget },
            }),
          );
          if (res.status === "pending") {
            pendingStopOpRef.current = frozen;
          } else {
            pendingStopOpRef.current = null;
          }
          setStopState(res.status);
        } else {
          const res = await workRequest(
            workHttp.cancel.request({
              params: { agent_id: agentId },
              body: {
                operation_id: frozen.operationId,
                ...(frozen.sessionId ? { session_id: frozen.sessionId } : {}),
                ...(frozen.turnId ? { turn_id: frozen.turnId } : {}),
              },
            }),
          );
          const nextStatus = res.status === "idle" ? "ended" : res.status;
          if (nextStatus === "pending") {
            pendingStopOpRef.current = frozen;
          } else {
            pendingStopOpRef.current = null;
          }
          setStopState(nextStatus);
        }
      } catch (err) {
        if (err instanceof WorkRequestError && (err.status === 403 || err.status === 404)) {
          pendingStopOpRef.current = null;
          setStopState("forbidden");
        } else if (err instanceof WorkRequestError && err.status === 409) {
          pendingStopOpRef.current = null;
          setStopState("stale");
        } else {
          pendingStopOpRef.current = frozen;
          setStopState("pending");
        }
      }
      onRefresh();
    },
    [agentId, onRefresh],
  );

  const confirmStopFromDialog = useCallback(async () => {
    const frozen = frozenStopTargetRef.current;
    frozenStopTargetRef.current = null;
    setStopDialogOpen(false);
    if (!frozen) return;

    const stillMatches = (() => {
      if (!isWorking) return false;
      if (frozen.stopTarget) {
        if (stopTarget) return sameStopTarget(frozen.stopTarget, stopTarget);
        return Boolean(
          turnId &&
            sessionId === frozen.stopTarget.session_id &&
            turnId === frozen.stopTarget.turn_id,
        );
      }
      if (frozen.turnId) {
        if (!turnId || turnId !== frozen.turnId) return false;
        if (frozen.sessionId && sessionId !== frozen.sessionId) return false;
        return true;
      }
      if (frozen.sessionId && sessionId && sessionId !== frozen.sessionId) return false;
      return true;
    })();

    if (!stillMatches) {
      setStopState("ended");
      return;
    }

    pendingStopOpRef.current = frozen;
    await dispatchFrozenStopRequest(frozen);
  }, [dispatchFrozenStopRequest, isWorking, sessionId, stopTarget, turnId]);

  const checkPendingStopResult = useCallback(async () => {
    const pending = pendingStopOpRef.current;
    if (!pending) return;
    await dispatchFrozenStopRequest(pending);
  }, [dispatchFrozenStopRequest]);

  const stopBannerText =
    stopState === "stopping"
      ? zh ? "正在停止本轮执行…" : "Stopping current turn…"
      : stopState === "stopped"
        ? zh ? "本轮已停止" : "Turn stopped"
        : stopState === "ended"
          ? zh ? "本轮已结束" : "This turn has ended"
          : stopState === "stale"
            ? zh ? "执行状态已变化，未停止" : "Execution state changed. Turn was not stopped."
            : stopState === "forbidden"
              ? zh ? "当前无权停止该助手的执行" : "No permission to stop this agent"
              : stopState === "pending"
                ? zh ? "停止结果待确认" : "Stop result unconfirmed"
                : "";

  return {
    stopDialogOpen,
    stopState,
    stopBannerText,
    openStopConfirm,
    closeStopConfirm,
    confirmStopFromDialog,
    checkPendingStopResult,
  };
}

/** Shared confirmation modal for stopping the current work turn without disabling the assistant. */
export function WorkStopConfirmDialog({
  open,
  agentName,
  variant = "sidebar",
  dialogTestId = "work-stop-dialog",
  confirmTestId = "work-confirm-stop",
  onCancel,
  onConfirm,
}: {
  open: boolean;
  agentName: string;
  variant?: "sidebar" | "turn";
  dialogTestId?: string;
  confirmTestId?: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  if (!open || typeof document === "undefined") return null;
  const title =
    variant === "turn"
      ? zh ? `停止「${agentName}」本轮执行？` : `Stop current turn for ${agentName}?`
      : zh ? `停止 ${agentName} 当前工作？` : `Stop ${agentName}'s current work?`;
  return createPortal(
    <div
      className="chat-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="chat-modal"
        data-testid={dialogTestId}
        tabIndex={-1}
      >
        <header className="chat-modal-header">
          <h2>{title}</h2>
        </header>
        <div className="chat-modal-body">
          <p>
            {zh
              ? `将立即中断 ${agentName} 正在进行的这一轮操作，它当前排队等待的其他消息也会一并暂停，直到下次重新触发。已经发出的消息或完成的操作不会被撤销。助手保持在线状态，不会停用该助手。`
              : `This will interrupt what ${agentName} is currently working on and pause any other queued messages until it is triggered again. Messages already sent and completed actions will not be undone. The assistant stays online and will not be disabled.`}
          </p>
        </div>
        <footer className="chat-modal-footer">
          <button type="button" className="chat-modal-btn-ghost" onClick={onCancel}>
            {zh ? "继续运行" : "Keep running"}
          </button>
          <button
            type="button"
            className="chat-modal-btn-primary im-work-confirm-stop"
            data-testid={confirmTestId}
            onClick={onConfirm}
          >
            {variant === "turn" ? (zh ? "确认停止本轮" : "Confirm stop turn") : zh ? "确认停止" : "Confirm stop"}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Shared 6-state stop status feedback banner with retryable `pending` check. */
export function WorkStopBanner({
  stopState,
  stopBannerText,
  onCheckPending,
  testId = "full-work-stop-status",
  className = "im-work-stop-banner",
}: {
  stopState: WorkStopFeedbackState;
  stopBannerText: string;
  onCheckPending(): void;
  testId?: string;
  className?: string;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  if (!stopBannerText) return null;
  return (
    <div
      className={`${className}${stopState === "forbidden" ? " is-error" : ""}`}
      role="status"
      data-testid={testId}
    >
      {stopState === "stopping" && <LoaderCircle size={13} className="saw-spin" aria-hidden="true" />}
      <span>{stopBannerText}</span>
      {stopState === "pending" && (
        <button type="button" className="im-work-stop-banner-action" onClick={onCheckPending}>
          {zh ? "查询结果" : "Check result"}
        </button>
      )}
    </div>
  );
}

/** Full Work toolbar button labeled 「停止本轮」 (Stop turn), distinct from header 「停用」 (Disable). */
export function WorkOwnerStopControl({
  agentName,
  controller,
}: {
  agentName: string;
  controller: WorkStopActionController;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const stopping = controller.stopState === "stopping";
  return (
    <>
      <button
        type="button"
        className="im-work-toolbar-stop"
        data-testid="full-work-stop-btn"
        disabled={stopping}
        onClick={controller.openStopConfirm}
      >
        <Square size={10} fill="currentColor" aria-hidden="true" />
        <span>{stopping ? (zh ? "停止中…" : "Stopping…") : zh ? "停止本轮" : "Stop turn"}</span>
      </button>
      <WorkStopConfirmDialog
        open={controller.stopDialogOpen}
        agentName={agentName}
        variant="turn"
        dialogTestId="full-work-stop-dialog"
        confirmTestId="full-work-confirm-stop"
        onCancel={controller.closeStopConfirm}
        onConfirm={() => void controller.confirmStopFromDialog()}
      />
    </>
  );
}

function summarizePermissionAction(request: PermissionRequest): string {
  const question = typeof request.question === "string" ? request.question.trim() : "";
  const input =
    request.tool_input && typeof request.tool_input === "object"
      ? (request.tool_input as Record<string, unknown>)
      : null;
  if (input) {
    const desc = typeof input.description === "string" ? input.description.trim() : "";
    if (desc) return desc;
    const cmd = typeof input.command === "string" ? input.command.trim() : "";
    if (cmd) return cmd;
    const path = typeof input.path === "string" ? input.path.trim() : "";
    if (path) return path;
  }
  return question;
}

/** Compact read-only approval status bar for Full Work, replacing disabled PermissionCard controls. */
export function WorkPermissionNotice({
  request,
  agentId,
  online,
  turnStatus,
  canManage,
  conversations,
  selfUserId,
}: {
  request: PermissionRequest;
  agentId: string;
  online: boolean;
  turnStatus: string;
  canManage: boolean;
  conversations?: readonly Conversation[];
  selfUserId?: string | null;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const inRouter = useInRouterContext();
  const toolName = request.tool_name?.trim() || (zh ? "工具授权" : "Tool approval");
  const actionSummary = summarizePermissionAction(request);
  const status: string = request.status ?? "pending";
  const activePending = status === "pending" && isActiveWorkPermissionTurn(online, turnStatus);
  const historicalPending = status === "pending" && !activePending;

  const extra = request as PermissionRequest & { conversation_id?: string | null; message_id?: string | null };
  const targetConversationId = activePending && canManage
    ? (typeof extra.conversation_id === "string" && extra.conversation_id.trim()
        ? extra.conversation_id.trim()
        : findOwnerDirectAgentConversationId(conversations, selfUserId, agentId))
    : null;
  const targetHref = targetConversationId
    ? `/chat/${encodeURIComponent(targetConversationId)}${
        typeof extra.message_id === "string" && extra.message_id.trim()
          ? `?message_id=${encodeURIComponent(extra.message_id.trim())}`
          : ""
      }`
    : null;

  const decision = typeof request.decision === "string" ? request.decision.trim().toLowerCase() : "";
  const isExplicitAllow =
    status === "resolved" &&
    (decision === "allow" ||
      decision === "allow_once" ||
      decision === "allow_session" ||
      decision === "allow_always" ||
      decision === "allowed" ||
      decision === "allowed-once");
  const isExplicitDeny =
    status === "resolved" && (decision === "deny" || decision === "denied" || decision === "rejected");

  const settledStatusLabel = (() => {
    if (status === "resolved") {
      if (isExplicitAllow) return zh ? "已允许" : "Approved";
      if (isExplicitDeny) return zh ? "已拒绝" : "Denied";
      if (decision === "timed_out" || decision === "timeout" || decision === "expired") {
        return zh ? "已过期" : "Expired";
      }
      if (decision === "cancelled" || decision === "canceled") {
        return zh ? "已取消" : "Cancelled";
      }
      if (decision === "unavailable" || decision === "invalidated") {
        return zh ? "审批不可用" : "Unavailable";
      }
      return zh ? "已处理" : "Handled";
    }
    if (status === "expired" || status === "timeout") return zh ? "已过期" : "Expired";
    if (status === "cancelled" || status === "canceled") return zh ? "已取消" : "Cancelled";
    if (status === "invalidated") return zh ? "已失效" : "Invalidated";
    return zh ? "已处理" : "Handled";
  })();

  const variantClass = activePending
    ? "is-active-pending"
    : historicalPending
      ? "is-historical"
      : isExplicitDeny
        ? "is-denied"
        : isExplicitAllow
          ? "is-settled"
          : "is-historical";

  return (
    <div
      className={`im-work-perm-notice ${variantClass}`}
      data-testid="work-permission-notice"
      data-permission-state={activePending ? "active-pending" : historicalPending ? "historical-pending" : status}
    >
      <div className="im-work-perm-main">
        <div className="im-work-perm-head">
          <span className={`im-work-perm-badge ${variantClass}`}>
            {activePending ? (
              <ShieldAlert size={12} aria-hidden="true" />
            ) : historicalPending ? (
              <Clock size={12} aria-hidden="true" />
            ) : isExplicitAllow ? (
              <CheckCircle2 size={12} aria-hidden="true" />
            ) : isExplicitDeny ? (
              <AlertCircle size={12} aria-hidden="true" />
            ) : (
              <Clock size={12} aria-hidden="true" />
            )}
            <span>
              {activePending
                ? zh ? "等待审批" : "Awaiting approval"
                : historicalPending
                  ? zh ? "历史未结算审批记录" : "Unsettled historical approval record"
                  : settledStatusLabel}
            </span>
          </span>
          <strong className="im-work-perm-tool">{toolName}</strong>
        </div>
        {actionSummary && <p className="im-work-perm-detail">{actionSummary}</p>}
      </div>

      <div className="im-work-perm-trailing">
        {activePending ? (
          canManage ? (
            targetHref ? (
              inRouter ? (
                <Link to={targetHref} className="im-work-perm-link" data-testid="work-permission-go-chat">
                  {zh ? "前往聊天处理 →" : "Go to chat →"}
                </Link>
              ) : (
                <a href={targetHref} className="im-work-perm-link" data-testid="work-permission-go-chat">
                  {zh ? "前往聊天处理 →" : "Go to chat →"}
                </a>
              )
            ) : (
              <span className="im-work-perm-hint" data-testid="work-permission-dm-hint">
                {zh ? "请前往与该助手的 1:1 私聊处理" : "Open your 1:1 direct chat with this assistant to respond"}
              </span>
            )
          ) : (
            <span className="im-work-perm-visitor-badge" data-testid="work-permission-manager-hint">
              {zh ? "等待管理者确认" : "Waiting for manager confirmation"}
            </span>
          )
        ) : historicalPending ? (
          <span className="im-work-perm-meta">
            {!online ? (zh ? "节点离线" : "Node offline") : zh ? "该轮已结束" : "Turn ended"}
          </span>
        ) : null}
      </div>
    </div>
  );
}
