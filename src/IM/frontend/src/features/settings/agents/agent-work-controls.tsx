import { presentPermissionRequest } from "@nano/product-contracts/permission-presentation";
import { workHttp, type WorkStopTarget } from "@nano/product-contracts/im-work-http";
import { AlertCircle, CheckCircle2, Clock, LoaderCircle, ShieldAlert, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useInRouterContext } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import { useAuthStore } from "../../auth/auth-store";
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
  agentId: string;
  operationId: string;
  stopTarget?: WorkStopTarget;
  sessionId?: string;
  turnId?: string;
}

interface WorkStopReceiptEntry {
  stopState: WorkStopFeedbackState;
  pendingStopOp: FrozenStopTargetSnapshot | null;
  latestSeq: number;
  clearTimer: number | null;
  observedTerminal: boolean;
}

type WorkStopListener = (settled: boolean) => void;

const workStopReceipts = new Map<string, WorkStopReceiptEntry>();
const workStopListeners = new Map<string, Set<WorkStopListener>>();
let nextWorkStopSeq = 0;

function isTerminalStopState(state: WorkStopFeedbackState): boolean {
  return state === "stopped" || state === "ended" || state === "stale" || state === "forbidden";
}

function workStopScopeKey(userId: string | null | undefined, agentId: string): string {
  return `${userId ?? ""}::${agentId}`;
}

function notifyWorkStopListeners(key: string, settled: boolean): void {
  const listeners = workStopListeners.get(key);
  if (!listeners) return;
  for (const listener of [...listeners]) {
    listener(settled);
  }
}

function subscribeWorkStopScope(key: string, listener: WorkStopListener): () => void {
  let listeners = workStopListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    workStopListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = workStopListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      workStopListeners.delete(key);
    }
  };
}

function deleteWorkStopEntry(key: string): void {
  const existing = workStopReceipts.get(key);
  if (existing?.clearTimer != null) {
    window.clearTimeout(existing.clearTimer);
  }
  workStopReceipts.delete(key);
}

function scheduleTerminalClear(key: string, expectedSeq: number): number {
  return window.setTimeout(() => {
    const current = workStopReceipts.get(key);
    if (!current || current.latestSeq !== expectedSeq) return;
    workStopReceipts.delete(key);
    notifyWorkStopListeners(key, false);
  }, 6000);
}

/** Clear cached per-agent stop receipts (for test isolation or session reset). */
export function resetWorkStopReceipts(): void {
  nextWorkStopSeq += 1;
  for (const key of [...workStopReceipts.keys()]) {
    deleteWorkStopEntry(key);
  }
  for (const key of [...workStopListeners.keys()]) {
    notifyWorkStopListeners(key, false);
  }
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
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const scopeKey = workStopScopeKey(userId, agentId);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [stopState, setStopState] = useState<WorkStopFeedbackState>(
    () => workStopReceipts.get(scopeKey)?.stopState ?? "idle",
  );
  const frozenStopTargetRef = useRef<FrozenStopTargetSnapshot | null>(null);
  const activeScopeKeyRef = useRef(scopeKey);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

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
    activeScopeKeyRef.current = scopeKey;
    setStopDialogOpen(false);
    frozenStopTargetRef.current = null;
    const existing = workStopReceipts.get(scopeKey);
    if (existing && isTerminalStopState(existing.stopState)) {
      existing.observedTerminal = true;
    }
    setStopState(existing?.stopState ?? "idle");

    const unsubscribe = subscribeWorkStopScope(scopeKey, (settled) => {
      if (activeScopeKeyRef.current !== scopeKey) return;
      const latest = workStopReceipts.get(scopeKey);
      setStopState(latest?.stopState ?? "idle");
      if (settled) {
        onRefreshRef.current();
      }
    });

    return () => {
      unsubscribe();
      const leaving = workStopReceipts.get(scopeKey);
      // Clear already-observed terminal banners on unmount/switch while keeping
      // in-flight ("stopping") and unconfirmed ("pending") receipts for this agent.
      if (leaving && isTerminalStopState(leaving.stopState) && leaving.observedTerminal) {
        const remainingListeners = workStopListeners.get(scopeKey);
        if (!remainingListeners || remainingListeners.size === 0) {
          deleteWorkStopEntry(scopeKey);
        }
      }
    };
  }, [scopeKey]);

  const openStopConfirm = useCallback(() => {
    frozenStopTargetRef.current = {
      agentId,
      operationId: randomUuid(),
      stopTarget,
      sessionId,
      turnId,
    };
    setStopDialogOpen(true);
  }, [agentId, stopTarget, sessionId, turnId]);

  const closeStopConfirm = useCallback(() => {
    setStopDialogOpen(false);
  }, []);

  const dispatchFrozenStopRequest = useCallback(
    async (frozen: FrozenStopTargetSnapshot) => {
      const requestScopeKey = workStopScopeKey(userId, frozen.agentId);
      const authRevision = useAuthStore.getState().revision;
      const reqSeq = ++nextWorkStopSeq;
      const previous = workStopReceipts.get(requestScopeKey);
      if (previous?.clearTimer != null) {
        window.clearTimeout(previous.clearTimer);
      }
      workStopReceipts.set(requestScopeKey, {
        stopState: "stopping",
        pendingStopOp: frozen,
        latestSeq: reqSeq,
        clearTimer: null,
        observedTerminal: false,
      });
      notifyWorkStopListeners(requestScopeKey, false);

      let nextStatus: WorkStopFeedbackState;
      try {
        if (frozen.stopTarget) {
          const res = await workRequest(
            workHttp.stop.request({
              params: { agent_id: frozen.agentId },
              body: { operation_id: frozen.operationId, target: frozen.stopTarget },
            }),
          );
          nextStatus = res.status;
        } else {
          const res = await workRequest(
            workHttp.cancel.request({
              params: { agent_id: frozen.agentId },
              body: {
                operation_id: frozen.operationId,
                ...(frozen.sessionId ? { session_id: frozen.sessionId } : {}),
                ...(frozen.turnId ? { turn_id: frozen.turnId } : {}),
              },
            }),
          );
          nextStatus = res.status === "idle" ? "ended" : res.status;
        }
      } catch (err) {
        if (err instanceof WorkRequestError && (err.status === 403 || err.status === 404)) {
          nextStatus = "forbidden";
        } else if (err instanceof WorkRequestError && err.status === 409) {
          nextStatus = "stale";
        } else {
          nextStatus = "pending";
        }
      }

      const current = workStopReceipts.get(requestScopeKey);
      if (!current || current.latestSeq !== reqSeq) {
        return;
      }
      const authState = useAuthStore.getState();
      if ((authState.user?.id ?? null) !== userId || authState.revision !== authRevision) {
        deleteWorkStopEntry(requestScopeKey);
        return;
      }

      const hasListeners = (workStopListeners.get(requestScopeKey)?.size ?? 0) > 0;
      const terminal = isTerminalStopState(nextStatus);
      workStopReceipts.set(requestScopeKey, {
        stopState: nextStatus,
        pendingStopOp: nextStatus === "pending" ? frozen : null,
        latestSeq: reqSeq,
        clearTimer: terminal ? scheduleTerminalClear(requestScopeKey, reqSeq) : null,
        observedTerminal: terminal && hasListeners,
      });
      notifyWorkStopListeners(requestScopeKey, true);
    },
    [userId],
  );

  const confirmStopFromDialog = useCallback(async () => {
    const frozen = frozenStopTargetRef.current;
    frozenStopTargetRef.current = null;
    setStopDialogOpen(false);
    if (!frozen || frozen.agentId !== agentId) return;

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
      const requestScopeKey = workStopScopeKey(userId, frozen.agentId);
      const reqSeq = ++nextWorkStopSeq;
      const previous = workStopReceipts.get(requestScopeKey);
      if (previous?.clearTimer != null) {
        window.clearTimeout(previous.clearTimer);
      }
      const hasListeners = (workStopListeners.get(requestScopeKey)?.size ?? 0) > 0;
      workStopReceipts.set(requestScopeKey, {
        stopState: "ended",
        pendingStopOp: null,
        latestSeq: reqSeq,
        clearTimer: scheduleTerminalClear(requestScopeKey, reqSeq),
        observedTerminal: hasListeners,
      });
      notifyWorkStopListeners(requestScopeKey, false);
      return;
    }

    await dispatchFrozenStopRequest(frozen);
  }, [agentId, dispatchFrozenStopRequest, isWorking, sessionId, stopTarget, turnId, userId]);

  const checkPendingStopResult = useCallback(async () => {
    const current = workStopReceipts.get(scopeKey);
    const pending = current?.pendingStopOp;
    if (!pending || pending.agentId !== agentId || current?.stopState === "stopping") return;
    await dispatchFrozenStopRequest(pending);
  }, [agentId, dispatchFrozenStopRequest, scopeKey]);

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
  const locale = zh ? "zh" : "en";
  const inRouter = useInRouterContext();
  const presentation = presentPermissionRequest(request, locale);
  const actionTitle = presentation.title;
  const actionSummary = presentation.target ?? presentation.contextReason ?? "";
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

  const isExplicitAllow = presentation.terminalOutcome === "allow_once";
  const isExplicitDeny = presentation.terminalOutcome === "deny";
  const settledStatusLabel = presentation.statusLabel;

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
          <strong className="im-work-perm-tool">{actionTitle}</strong>
        </div>
        {actionSummary && <p className="im-work-perm-detail">{actionSummary}</p>}
        {presentation.decisionReason && (
          <p className="im-work-perm-detail">
            {zh ? `理由：${presentation.decisionReason}` : `Reason: ${presentation.decisionReason}`}
          </p>
        )}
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
