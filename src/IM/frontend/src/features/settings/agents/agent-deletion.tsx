import { randomUuid } from "../../../random-uuid";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import { subscribeUserStream } from "../../../realtime/user-stream";
import { isBlockingAgentDeletionOperation } from "@nano/product-contracts/agent-deletion";
import { settingsHttp, type AgentDeletionRequest as DeleteRequest, type AgentDeletionView as DeletionView } from '@nano/product-contracts/im-settings-http';
import { sendImJson } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";

export function useAgentDeletion(agentId: string, enabled: boolean, followOperation = false) {
  const self = useAuthStore(s => s.user?.id);
  const client = useQueryClient();
  const queryKey = ["agent-deletion", self, agentId];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => sendImJson(settingsHttp.deletion.request({params:{agent_id:agentId}}),signal,"Agent deletion"),
    // The deletion receipt can outlive the profile and lifecycle resources.
    enabled: query => !!agentId && (enabled || followOperation && !!query.state.data?.operation),
    refetchInterval: query => {
      const state = query.state.data?.operation?.state;
      if (state === "deleted") return false;
      if (state === "stopping" || state === "waiting_node" || state === "deleting") return 1000;
      return 3000;
    },
    retry: false,
  });
  useEffect(() => {
    if (!agentId || (!enabled && !followOperation)) return;
    return subscribeUserStream({
      onEvent: event => {
        if (event.eventType === "agent.lifecycle.changed" && event.payload.agent_id === agentId) {
          void client.invalidateQueries({ queryKey: ["agent-deletion", self, agentId] });
        } else if (event.eventType === "contacts.changed") {
          void client.invalidateQueries({ queryKey: ["agent-deletion", self, agentId] });
        }
      },
      onRecovery: async () => {
        await client.invalidateQueries({ queryKey: ["agent-deletion", self, agentId] });
      },
    });
  }, [agentId, enabled, followOperation, self, client]);
  const mutation = useMutation({
    mutationFn: async (request: DeleteRequest | { operation_id: string }) => sendImJson("operation_id" in request
      ? settingsHttp.retryDeletion.request({params:{agent_id:agentId},body:request})
      : settingsHttp.deleteAgent.request({params:{agent_id:agentId},body:request}), undefined, "Agent deletion"),
    onSuccess: async result => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
    },
    onError: () => { void client.invalidateQueries({ queryKey }); },
  });
  const dismissMutation = useMutation({
    mutationFn: async () => sendImJson(settingsHttp.dismissDeletion.request({ params: { agent_id: agentId } }), undefined, "Dismiss deletion"),
    onSuccess: async result => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
    },
    onError: () => { void client.invalidateQueries({ queryKey }); },
  });
  return { query, mutation, dismissMutation };
}

export type AgentDeletionHandle = ReturnType<typeof useAgentDeletion>;

/** Return a plain-language reason when permanent deletion cannot be submitted right now. */
export function deletionUnavailableReason(
  view: DeletionView | undefined,
  online: boolean,
  zh: boolean,
  readError = false,
): string | null {
  if (isBlockingAgentDeletionOperation(view?.operation)) return null;
  if (!online || view?.reason === "node_offline") {
    return zh ? "电脑离线，重新上线后可删除。" : "Computer is offline. Deletion is available when it reconnects.";
  }
  if (view?.reason === "node_upgrade_required") {
    return zh ? "更新电脑端后可删除。" : "Update the computer to enable deletion.";
  }
  if (view?.reason === "stop_not_confirmed") {
    return zh ? "确认停止后可删除。" : "Deletion is available once stop is confirmed.";
  }
  if (view?.reason === "agent_configuration_pending_unsafe") {
    return zh
      ? "当前有尚未确认的创建或配置变更，暂不能确认安全删除范围。助手与文件均未被删除，请稍后刷新状态重试。"
      : "An unconfirmed creation or configuration change prevents verifying a safe deletion scope. Neither the assistant nor its files were deleted.";
  }
  if (view && !view.eligible) {
    return zh ? "当前无法删除此助手。" : "This assistant cannot be deleted right now.";
  }
  if (readError) {
    return zh ? "暂时无法获取删除状态，请稍后重试。" : "Could not check deletion status. Try again shortly.";
  }
  return null;
}

function formatDeletionFailureDetail(
  rawDetail: string | undefined,
  isPrePurgeFailure: boolean,
  failureStage: string | undefined,
  zh: boolean,
): { summary?: string; diagnostic?: string } {
  const trimmed = (rawDetail ?? "").trim();
  const l = (zhText: string, enText: string) => zh ? zhText : enText;
  if (!trimmed) {
    return isPrePurgeFailure
      ? {}
      : {
          summary: l(
            "部分本地数据已清理，无法恢复。请关闭可能占用文件的程序后，点击「重试完成清理」彻底移除。",
            "Part of the local data was already cleared and cannot be restored. Close any app using those files, then click Retry cleanup to finish removing it.",
          ),
        };
  }
  const looksTechnical = /(?:EPERM|EBUSY|ENOENT|EACCES|Error:|Historical|Pre-delete|workspace|session|conflict|timeout|failed|not permitted|not confirmed|not be confirmed|did not finish|deletion cleanup)/i.test(trimmed)
    && !/[\u4e00-\u9fff]/.test(trimmed);
  if (!zh || !looksTechnical) {
    return { summary: trimmed };
  }
  if (/EPERM|EBUSY|EACCES|not permitted|busy|locked/i.test(trimmed)) {
    return {
      summary: isPrePurgeFailure
        ? "电脑上的相关文件正被其他程序占用，请关闭后再试。"
        : "部分本地数据已清理，无法恢复。电脑上的相关文件正被其他程序占用，请关闭后点击「重试完成清理」彻底移除。",
      diagnostic: trimmed,
    };
  }
  if (isPrePurgeFailure && (failureStage === "stop" || /stop/i.test(trimmed))) {
    return {
      summary: "助手未能及时停止，已取消本次删除，可稍后重试。",
      diagnostic: trimmed,
    };
  }
  if (isPrePurgeFailure) {
    return {
      summary: "电脑上该助手的数据目录与记录不一致或正在变动，为防误删其他文件已取消本次删除，原有文件不受影响。",
      diagnostic: trimmed,
    };
  }
  return {
    summary: "部分本地数据已清理，无法恢复。请关闭可能占用文件的程序后，点击「重试完成清理」彻底移除。",
    diagnostic: trimmed,
  };
}

export function AgentDeletionStatus({ deletion, online }: { deletion: AgentDeletionHandle; online: boolean }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const l = (zhText: string, enText: string) => zh ? zhText : enText;
  const [diagOpen, setDiagOpen] = useState(false);
  const view = deletion.query.data;
  const operation = view?.operation;
  const mutation = deletion.mutation;
  if (!view || !operation) return null;

  const isFailed = operation.state === "failed";
  const isWaiting = operation.state === "waiting_node";
  const isPrePurgeFailure = isFailed && (
    operation.purged === false
    || (operation.purged === undefined && (operation.failure_stage === "stop" || operation.failure_stage === "plan"))
  );
  const title = operation.state === "stopping"
    ? l("正在停止运行中的任务…", "Stopping running tasks…")
    : isWaiting
      ? l("等待电脑恢复在线以继续删除", "Waiting for the computer to reconnect")
      : isFailed
        ? (isPrePurgeFailure
          ? l("未能删除助手，当前仍可正常使用", "Could not delete assistant; it remains usable")
          : l("删除未完成，助手已无法使用", "Deletion incomplete; assistant is unavailable"))
        : operation.state === "deleted"
          ? l("已删除", "Deleted")
          : l("正在永久删除…", "Deleting permanently…");

  const formattedFailure = isFailed
    ? formatDeletionFailureDetail(operation.error_detail, isPrePurgeFailure, operation.failure_stage, zh)
    : undefined;
  const detail = isFailed
    ? formattedFailure?.summary
    : (operation.error_detail
      || (operation.state === "stopping"
        ? l("确认停止后将自动进入永久清理，无需再次操作。", "Permanent cleanup starts automatically once stopped.")
        : operation.state === "deleting"
          ? l("正在清理本地执行数据，同电脑上其他助手不受影响。", "Cleaning up local execution data. Other assistants on this computer are unaffected.")
          : undefined));

  return (
    <div
      data-testid="agent-deletion-status"
      tabIndex={-1}
      className={`im-agent-deletion-banner ${isFailed ? "is-failed" : isWaiting ? "is-waiting" : ""}`.trim()}
      role="status"
      aria-live="polite"
    >
      <div className="im-agent-deletion-banner-copy">
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
        {formattedFailure?.diagnostic && (
          <div className="mt-1 text-xs" data-testid="agent-deletion-diagnostic">
            <button
              type="button"
              className="cursor-pointer text-slate-500 underline"
              aria-expanded={diagOpen}
              onClick={() => setDiagOpen(open => !open)}
            >
              {l("查看技术详情", "Technical details")}
            </button>
            {diagOpen && (
              <pre className="mt-1 whitespace-pre-wrap rounded bg-slate-100 p-2 font-mono text-[11px] text-slate-700">
                {formattedFailure.diagnostic}
              </pre>
            )}
          </div>
        )}
        {mutation.isError && <span role="alert">{mutation.error.message}</span>}
      </div>
      {isFailed && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="im-settings-action"
            disabled={!online || mutation.isPending || deletion.dismissMutation?.isPending}
            onClick={() => mutation.mutate({ operation_id: operation.operation_id })}
          >
            {isPrePurgeFailure
              ? l("重试删除", "Retry deletion")
              : l("重试完成清理", "Retry cleanup")}
          </button>
          {isPrePurgeFailure && deletion.dismissMutation && (
            <button
              type="button"
              className="im-settings-action is-muted"
              disabled={mutation.isPending || deletion.dismissMutation.isPending}
              onClick={() => deletion.dismissMutation.mutate()}
            >
              {l("关闭提示", "Dismiss")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shared confirmation dialog triggered from either the header manage menu or the bottom settings card. */
export function AgentDeletionDialog({
  open,
  onOpenChange,
  deletion,
  name,
  online,
  personal = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deletion: AgentDeletionHandle;
  name: string;
  online: boolean;
  personal?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const l = (zhText: string, enText: string) => zh ? zhText : enText;
  const isMobile = useIsMobile();
  const [confirmation, setConfirmation] = useState<DeletionView | null>(null);
  const [deleteWorkspace, setDeleteWorkspace] = useState(false);
  const [requestId, setRequestId] = useState("");
  const cancelButton = useRef<HTMLButtonElement>(null);
  const syncingInitial = useRef(false);
  const view = deletion.query.data;
  const mutation = deletion.mutation;

  useEffect(() => {
    if (open) {
      mutation.reset();
      setDeleteWorkspace(false);
      setRequestId(randomUuid());
      syncingInitial.current = true;
      setConfirmation(view && !isBlockingAgentDeletionOperation(view.operation) && view.eligible ? view : null);
      void deletion.query.refetch().finally(() => {
        syncingInitial.current = false;
      });
    } else {
      syncingInitial.current = false;
      setConfirmation(null);
    }
    // Only initialize and trigger open-time refresh when dialog transitions open/closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    // If lifecycle just changed before the dialog opened, absorb the initial fresh refetch into the snapshot.
    if (open && syncingInitial.current && view && !isBlockingAgentDeletionOperation(view.operation) && view.eligible && !deleteWorkspace && !mutation.isPending) {
      setConfirmation(view);
    }
  }, [open, view, deleteWorkspace, mutation.isPending]);

  const activeScope = confirmation ?? (open && view?.eligible ? view : null);
  const requiresStop = Boolean(activeScope?.requires_stop);
  const title = requiresStop
    ? l(`停止并永久删除「${name}」？`, `Stop and permanently delete ${name}?`)
    : l(`永久删除「${name}」？`, `Permanently delete ${name}?`);
  const scopeCurrent = !!activeScope && !!view && view.eligible && view.revision === activeScope.revision
    && view.profile_version === activeScope.profile_version
    && (!deleteWorkspace || view.workspace?.witness === activeScope.workspace?.witness);
  const canConfirm = scopeCurrent && online && !deletion.query.isError && !mutation.isPending;

  const submit = () => {
    if (!activeScope || !canConfirm) return;
    mutation.mutate({
      request_id: requestId,
      expected_revision: activeScope.revision,
      expected_profile_version: activeScope.profile_version,
      ...(deleteWorkspace && activeScope.workspace ? { workspace_witness: activeScope.workspace.witness } : {}),
    }, { onSuccess: () => onOpenChange(false) });
  };

  return (
    <Dialog.Root
      open={open && Boolean(activeScope)}
      onOpenChange={(next) => {
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={isMobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"}>
          <Dialog.Content
            className="chat-modal im-agent-delete-dialog"
            onOpenAutoFocus={event => { event.preventDefault(); cancelButton.current?.focus(); }}
            onEscapeKeyDown={event => { if (mutation.isPending) event.preventDefault(); }}
            onPointerDownOutside={event => { if (mutation.isPending) event.preventDefault(); }}
          >
            {isMobile && <div className="chat-modal-sheet-handle" aria-hidden="true"><div className="chat-modal-sheet-handle-bar" /></div>}
            <header className="chat-modal-header"><Dialog.Title>{title}</Dialog.Title></header>
            <div className="chat-modal-body">
              {requiresStop && (
                <div className="im-agent-delete-callout">
                  {l(
                    "该助手当前正在运行。确认后系统将先自动停止运行中的任务，再执行永久删除，无需先手动停用。",
                    "This assistant is currently running. Confirming will automatically stop running tasks first and then permanently delete it.",
                  )}
                </div>
              )}
              {activeScope?.has_pending_config && (
                <div className="im-agent-delete-callout" data-testid="agent-delete-pending-config-note">
                  {l(
                    "确认删除后，将一并取消或清理尚未确认的设置更改，无需先修好配置。",
                    "Confirming will also cancel or clear unconfirmed configuration changes without requiring repairs first.",
                  )}
                </div>
              )}
              <Dialog.Description asChild>
                <div className="im-agent-delete-description">
                  <p>
                    {l("将永久删除「", "This permanently deletes ")}
                    <strong>{name}</strong>
                    {l(
                      "」的执行会话、记忆、轨迹、定时任务、外部通道与托管事件源。此操作无法撤销。",
                      ", including its execution sessions, memory, traces, schedules, channels, and event sources. This cannot be undone.",
                    )}
                  </p>
                  <p>
                    {personal
                      ? l(
                          "原有个人助手私聊与附件会取消置顶并保留为普通只读历史；删除完成后，你可以随时重新创建新的个人助手。",
                          "The existing personal assistant chat and attachments will be unpinned and kept as read-only history. You can create a new personal assistant anytime afterward.",
                        )
                      : l(
                          "历史聊天、附件、发送者身份与共享任务会按原权限保留，同电脑上其他助手不受影响。",
                          "Chat history, attachments, sender identity, and shared tasks are kept read-only. Other assistants on this computer are unaffected.",
                        )}
                  </p>
                </div>
              </Dialog.Description>
              {activeScope?.workspace && (
                <label className="im-agent-delete-workspace">
                  <input
                    type="checkbox"
                    checked={deleteWorkspace}
                    disabled={mutation.isPending}
                    onChange={e => setDeleteWorkspace(e.target.checked)}
                    aria-label={l("同时删除专用工作区", "Also delete the dedicated workspace")}
                  />
                  <span>
                    <strong>{l("同时删除专用工作区", "Also delete the dedicated workspace")}</strong>
                    {deleteWorkspace
                      ? <code>{activeScope.workspace.path}</code>
                      : <small>{l("默认保留工作区文件", "Workspace files are kept by default")}</small>}
                  </span>
                </label>
              )}
              {activeScope && !activeScope.workspace && (
                <p>{l("无法确认此工作区由该助手独占，文件会保留。", "We couldn't verify that this workspace is exclusive to this assistant. Its files will be kept.")}</p>
              )}
              {activeScope && !scopeCurrent && (
                <p role="alert">{l("删除范围已变化，请关闭后重新确认。", "The deletion scope changed. Close and review it again.")}</p>
              )}
              {!online && <p role="status">{l("等待电脑重新在线。", "Waiting for the computer to come online.")}</p>}
              {mutation.isError && <p role="alert">{mutation.error.message}</p>}
            </div>
            <footer className="chat-modal-footer">
              <Dialog.Close asChild>
                <button ref={cancelButton} type="button" className="chat-modal-btn-ghost" disabled={mutation.isPending}>
                  {l("取消", "Cancel")}
                </button>
              </Dialog.Close>
              <button type="button" className="chat-modal-btn-primary" disabled={!canConfirm} onClick={submit}>
                {mutation.isPending
                  ? l("提交中…", "Submitting…")
                  : requiresStop
                    ? l("确认停止并永久删除", "Confirm stop and permanent deletion")
                    : l("确认永久删除", "Confirm permanent deletion")}
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Visible bottom settings card replacing the former hidden icon-only trash trigger. */
export function AgentDeletionCard({
  deletion,
  online,
  personal = false,
  onOpenDelete,
}: {
  deletion: AgentDeletionHandle;
  online: boolean;
  personal?: boolean;
  onOpenDelete: () => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const l = (zhText: string, enText: string) => zh ? zhText : enText;
  const view = deletion.query.data;
  const operation = view?.operation;
  const blocking = isBlockingAgentDeletionOperation(operation);
  const prePurgeFailed = Boolean(operation && !blocking && operation.state === "failed");
  const reason = deletionUnavailableReason(view, online, zh, deletion.query.isError);
  const disabled = blocking || (!prePurgeFailed && !view?.eligible) || !online || deletion.query.isError || (prePurgeFailed && deletion.mutation.isPending);
  const handleAction = () => {
    if (prePurgeFailed && operation) {
      deletion.mutation.mutate({ operation_id: operation.operation_id });
      return;
    }
    onOpenDelete();
  };

  if (blocking) return null;

  return (
    <section className="im-agent-card im-agent-delete-card" tabIndex={-1} data-group="delete">
      <div className="im-agent-delete-card-copy">
        <h3 className="im-agent-card-title">{l("删除助手", "Delete assistant")}</h3>
        <p>
          {personal
            ? l(
                "永久清理该个人助手的执行数据与记忆，原私聊取消置顶并保留为只读历史；删除后可随时新建个人助手。",
                "Permanently clears this assistant's execution data and memory. Its chat is unpinned and kept read-only, and you can create a new personal assistant anytime.",
              )
            : l(
                "永久清理该助手的执行会话、记忆与本地数据，聊天记录保留为只读。",
                "Permanently clears this assistant's execution sessions, memory, and local data. Chat history is kept read-only.",
              )
              + (view?.requires_stop
                ? l("仍在运行时将先自动停止。", " If still running, it will be stopped automatically first.")
                : "")}
        </p>
        {!prePurgeFailed && reason && <span className="im-agent-delete-card-reason" role="status">{reason}</span>}
      </div>
      <button
        type="button"
        className="im-agent-delete-card-btn"
        disabled={disabled}
        onClick={handleAction}
      >
        {prePurgeFailed ? l("重试删除", "Retry deletion") : l("删除助手", "Delete assistant")}
      </button>
    </section>
  );
}

/** Standalone trigger + confirmation dialog kept for direct component usage and tests. */
export function AgentDeletionControls({
  deletion,
  name,
  online,
  personal = false,
  active = true,
}: {
  deletion: AgentDeletionHandle;
  name: string;
  online: boolean;
  personal?: boolean;
  active?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [open, setOpen] = useState(false);
  const view = deletion.query.data;
  if (!active || !view || view.operation) return null;
  const disabled = !view.eligible || !online || deletion.query.isError;
  const label = zh ? "删除助手" : "Delete assistant";
  return (
    <>
      <button
        type="button"
        className="im-agent-delete-card-btn"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <AgentDeletionDialog
        open={open}
        onOpenChange={setOpen}
        deletion={deletion}
        name={name}
        online={online}
        personal={personal}
      />
    </>
  );
}
