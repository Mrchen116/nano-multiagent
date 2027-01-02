import { ChevronDown, Play, Power, RotateCw, Trash2 } from 'lucide-react';
import { randomUuid } from "../../../random-uuid";
import type { AgentLifecycleSnapshot } from '@nano/product-contracts/agent-lifecycle';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../../i18n';
import { subscribeUserStream } from '../../../realtime/user-stream';
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { sendImJson } from '../../auth/auth-fetch';
import { useAuthStore } from '../../auth/auth-store';
import { bindAnchoredPopover } from '../../chat/components/bind-anchored-popover';
import { lifecycleFlagsFromSnapshot } from '../../chat/agent-presence';
import { restartRuntime, AgentConfigRequestError } from './im-agent-config-api';
import { runtimeRecoveryReason } from './runtime-verification';
import { AgentRow, type AgentRowProps } from './agent-row';

const read = (id: string, signal?: AbortSignal) => sendImJson(settingsHttp.lifecycle.request({params:{agent_id:id}}),signal,'Agent lifecycle');

function isNewerLifecycleSnapshot(
  current: AgentLifecycleSnapshot | undefined,
  incoming: AgentLifecycleSnapshot,
): boolean {
  if (!current) return false;
  if (current.revision !== incoming.revision) return current.revision > incoming.revision;
  const curApplied = current.applied_revision ?? -1;
  const incApplied = incoming.applied_revision ?? -1;
  if (curApplied !== incApplied) return curApplied > incApplied;
  return Boolean(current.confirmed_at) && !incoming.confirmed_at;
}

/** Keep immediate lifecycle intent separate from editable configuration and device presence. */
export function useAgentLifecycle(agentId: string) {
  const self = useAuthStore(s => s.user?.id);
  const client = useQueryClient();
  const key = ['agent-lifecycle', self, agentId];
  const query = useQuery({
    queryKey: key,
    queryFn: ({signal}) => read(agentId, signal),
    enabled: !!agentId,
    retry: false,
    refetchInterval: query => (query.state.error as {status?: number} | null)?.status === 404 ? false : 3000,
  });
  useEffect(() => subscribeUserStream({
    onEvent: event => {
      if (event.eventType === 'agent.lifecycle.changed' && event.payload.agent_id === agentId) {
        void client.invalidateQueries({queryKey: ['agent-lifecycle', self, agentId]});
        void client.invalidateQueries({queryKey: ['agent-deletion', self, agentId]});
      }
    },
    onRecovery: async () => {
      await Promise.all([
        client.invalidateQueries({queryKey: ['agent-lifecycle', self, agentId]}),
        client.invalidateQueries({queryKey: ['agent-deletion', self, agentId]}),
      ]);
    }
  }), [agentId, self, client]);
  const mutation = useMutation({
    onMutate: () => client.cancelQueries({queryKey: key}),
    mutationFn: async (action: 'disable' | 'enable' | 'retry') => {
      const current = query.data;
      if (!current) throw new Error('Agent state unavailable');
      const request_id = randomUuid();
      const params = {agent_id:agentId};
      if (action === 'retry') return sendImJson(settingsHttp.retryLifecycle.request({params,body:{request_id}}),undefined,'Retry stop');
      const submit = (revision: number) => sendImJson(settingsHttp.changeLifecycle.request({params,body:{enabled:action === 'enable',request_id,expected_revision:revision}}),undefined,'Agent lifecycle');
      try { return await submit(current.revision); }
      catch (error) {
        if ((error as {status?:number}).status !== 409) throw error;
        const latest = await read(agentId);
        client.setQueryData(key, latest);
        // A concurrent enable must never reverse the user's emergency stop intent.
        if (action === 'disable') return latest.desired === 'disabled' ? latest : submit(latest.revision);
        throw error;
      }
    },
    onSuccess: async value => {
      await client.cancelQueries({queryKey: key});
      const state = client.setQueryData<AgentLifecycleSnapshot>(key, current =>
        isNewerLifecycleSnapshot(current, value) ? current! : value
      );
      // Immediately patch all known contact/directory/work caches so lists, headers, and cards extinguish/restore dots without waiting.
      if (state) {
        updateLifecycleCaches(client, self, agentId, lifecycleFlagsFromSnapshot(state));
      }
      void client.invalidateQueries({queryKey: ['agent-deletion', self, agentId]});
    },
    onError: () => { void client.invalidateQueries({queryKey: key}); }
  });
  const restart = useMutation({
    mutationKey: ['agent-restart', self, agentId, query.data?.revision],
    mutationFn: () => restartRuntime(agentId),
    retry: false,
  });
  const l = useLabels();
  const result = restart.data;
  const failure = restart.error;
  const rejected = (code?: string | null) => l('未能重启助手。', 'Could not restart the assistant. ') + runtimeRecoveryReason(code);
  let restartMessage = '';
  if (restart.isPending) restartMessage = l('正在重启助手…', 'Restarting assistant…');
  else if (failure) restartMessage = failure instanceof AgentConfigRequestError && failure.status < 500
    ? rejected(failure.code)
    : l('尚未确认重启结果，请先查看工作记录，避免重复重启。', 'Restart not confirmed. Check work records before trying again.');
  else if (result?.ok) restartMessage = result.resumed
    ? l('助手已重启，已提交继续处理未完成工作的请求。', 'Assistant restarted. Requested continuation of unfinished work.')
    : l('助手已重启，没有需要继续处理的工作。', 'Assistant restarted. No work to resume.');
  else if (result) restartMessage = result.message === 'resume_failed'
    ? l('工作已中断，尚未确认能否继续。请先查看工作记录，避免重复操作。', 'Work interrupted. Continuation not confirmed. Check work records before retrying.')
    : rejected(result.message);
  return {query, mutation, restart, restartMessage};
}
type Lifecycle = ReturnType<typeof useAgentLifecycle>;
/** Explain retained chat messages without offering lifecycle changes in chat. */
export function AgentLifecycleChatNotice({agentId, name, deleted = false}: {agentId:string; name:string; deleted?:boolean}) {
  const lifecycle = useAgentLifecycle(deleted ? "" : agentId);
  const l = useLabels();
  if (deleted) return <div className="chat-observer-notice" role="status"><strong>{name} · {l('Agent 已删除', 'Agent deleted')}</strong><span>{l('历史消息保留为只读，不再处理新消息。', 'History is kept read-only and no new messages are processed.')}</span></div>;
  const state = lifecycle.query.data;
  if (state?.desired !== 'disabled') return null;
  if (confirmedDisabled(state)) {
    return <div className="chat-observer-notice" role="status"><strong>{name} · {l('已停用','Disabled')}</strong><span>{l('新消息会保留，但该 Agent 不会处理。','New messages are kept, but this Agent will not process them.')}</span></div>;
  }
  return <div className="chat-observer-notice" role="status"><strong>{name} · {l('正在停用','Disabling')}</strong><span>{l('新消息会保留，但该 Agent 暂不处理。','New messages are kept, and this Agent is not processing them while stopping.')}</span></div>;
}
function useLabels() {
  const { i18n } = useTranslation();
  return (zh: string, en: string) => i18n.language.startsWith('zh') ? zh : en;
}
export function confirmedDisabled(state: {desired?:unknown; observed?:unknown; revision?:unknown; applied_revision?:unknown} | null | undefined) {
  return lifecycleFlagsFromSnapshot(state).lifecycle_disabled;
}
export interface AgentHeaderDeletionAction {
  canDelete: boolean;
  disabledReason?: string | null;
  deleting?: boolean;
  onDelete: () => void;
}

export function AgentLifecycleAction({
  lifecycle,
  canManage,
  online,
  name,
  supportsRestart = false,
  deletion,
}: {
  lifecycle: Lifecycle;
  canManage: boolean;
  online: boolean;
  name?: string;
  supportsRestart?: boolean;
  deletion?: AgentHeaderDeletionAction;
}) {
  const l = useLabels();
  const [panel, setPanel] = useState<'manage' | 'disable' | 'restart' | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const titleId = useId();
  const descId = useId();
  const state = lifecycle.query.data;
  const action = state?.desired === 'enabled' ? 'disable' : state && confirmedDisabled(state) ? 'enable'
    : online && state?.observed === 'stop_unconfirmed' && state.error_code !== 'node_upgrade_required' ? 'retry' : null;
  const agentKey = state?.agent_id ?? '';
  const hasDelete = Boolean(deletion?.canDelete);
  const deleting = Boolean(deletion?.deleting);
  const manage = (supportsRestart || hasDelete) && action === 'disable' && !lifecycle.mutation.isPending && !deleting;
  const restartAllowed = supportsRestart && manage && online && state?.observed === 'enabled' && !lifecycle.restart.isPending;

  useEffect(() => {
    setPanel(null);
  }, [agentKey, state?.revision]);

  useEffect(() => {
    if (!canManage || action !== 'disable' || lifecycle.mutation.isPending || lifecycle.query.isError ||
        (panel === 'restart' && !restartAllowed) || (panel === 'manage' && !manage)) {
      setPanel(null);
    }
  }, [canManage, action, lifecycle.mutation.isPending, lifecycle.query.isError, panel, manage, restartAllowed]);

  useLayoutEffect(() => {
    if (!panel || !triggerRef.current) return;
    return bindAnchoredPopover(
      panelRef,
      triggerRef.current,
      (event) => {
        setPanel(null);
        if (event.type === 'keydown') triggerRef.current?.focus({ preventScroll: true });
      },
      undefined,
      undefined,
      'below',
    );
  }, [panel]);

  if (!canManage) return null;
  const disabling = l('正在停用…','Disabling…');
  const accessibleBase = manage ? l('管理', 'Manage') : lifecycle.mutation.isPending
    ? lifecycle.mutation.variables === 'enable' ? l('正在启用…','Enabling…') : disabling
    : action === 'disable' ? l('停用 Agent','Disable Agent') : action === 'retry' ? l('重试停用','Retry disabling') : action === 'enable' ? l('启用 Agent','Enable Agent')
      : state ? disabling : l('读取状态…','Loading state…');
  const visibleLabel = manage ? accessibleBase : lifecycle.mutation.isPending
    ? lifecycle.mutation.variables === 'enable' ? l('正在启用…','Enabling…') : disabling
    : action === 'disable' ? l('停用','Disable') : action === 'retry' ? l('重试停用','Retry disabling') : action === 'enable' ? l('启用','Enable')
      : state ? disabling : l('读取中…','Loading…');
  const icon = manage || lifecycle.mutation.isPending ? null
    : action === 'disable' ? <Power size={14} aria-hidden="true" />
      : action === 'enable' ? <Play size={14} aria-hidden="true" />
        : action === 'retry' ? <RotateCw size={13} aria-hidden="true" /> : null;
  const toneClass = manage ? 'is-manage' : lifecycle.mutation.isPending ? 'is-pending'
    : action === 'retry' ? 'danger'
      : action === 'disable' ? 'is-disable'
        : action === 'enable' ? 'is-enable'
          : state ? 'is-pending' : 'is-loading';
  const disabled = deleting || !action || lifecycle.mutation.isPending || lifecycle.query.isError;
  const deleteLabel = l('删除助手', 'Delete assistant');
  const deleteDisabled = deleting || Boolean(deletion?.disabledReason);
  const closeAndReturnFocus = () => {
    setPanel(null);
    triggerRef.current?.focus({ preventScroll: true });
  };

  return <div className="im-agent-header-trailing">
    <button
      ref={triggerRef}
      type="button"
      className={`im-agent-lifecycle-action ${toneClass}`.trim()}
      disabled={disabled}
      aria-label={name ? `${accessibleBase} ${name}` : accessibleBase}
      aria-haspopup={action === 'disable' ? 'dialog' : undefined}
      aria-expanded={action === 'disable' ? !!panel : undefined}
      aria-controls={action === 'disable' && panel ? popoverId : undefined}
      onClick={() => {
        if (!action || disabled) return;
        if (action === 'disable') setPanel(panel ? null : manage ? 'manage' : 'disable');
        else lifecycle.mutation.mutate(action);
      }}
    >
      {icon}
      <span>{visibleLabel}</span>
      {manage && <ChevronDown size={14} aria-hidden="true" />}
    </button>
    {action === 'enable' && hasDelete && (
      <button
        type="button"
        className="im-agent-lifecycle-action is-delete"
        disabled={deleteDisabled}
        title={deletion?.disabledReason || deleteLabel}
        onClick={() => deletion?.onDelete()}
      >
        <Trash2 size={14} aria-hidden="true" />
        <span>{deleteLabel}</span>
      </button>
    )}
    {panel && action === 'disable' && createPortal(
      <div
        ref={panelRef}
        id={popoverId}
        role="dialog"
        aria-modal="false"
        aria-label={panel === 'manage' ? accessibleBase : undefined}
        aria-labelledby={panel !== 'manage' ? titleId : undefined}
        aria-describedby={panel !== 'manage' ? descId : undefined}
        tabIndex={-1}
        className={panel === 'manage' ? 'im-agent-lifecycle-popover is-menu' : 'im-agent-lifecycle-popover'}
      >
        {panel === 'manage' ? <>
          {supportsRestart && (
            <button type="button" disabled={!restartAllowed} onClick={() => setPanel('restart')}>
              <RotateCw size={15} aria-hidden="true" />{l('重启助手', 'Restart assistant')}
            </button>
          )}
          <button type="button" onClick={() => setPanel('disable')}>
            <Power size={15} aria-hidden="true" />{l('停用助手', 'Disable assistant')}
          </button>
          {hasDelete && <>
            <div className="im-agent-lifecycle-menu-divider" role="separator" />
            <button
              type="button"
              className="is-danger"
              disabled={deleteDisabled}
              onClick={() => {
                setPanel(null);
                deletion?.onDelete();
              }}
            >
              <span className="im-agent-lifecycle-menu-row">
                <Trash2 size={15} aria-hidden="true" />{deleteLabel}
              </span>
              {deletion?.disabledReason && <small className="im-agent-lifecycle-menu-reason">{deletion.disabledReason}</small>}
            </button>
          </>}
        </> : <>
          <h3 id={titleId} className="im-agent-lifecycle-popover-title">
            {panel === 'restart' ? l('重启助手？', 'Restart assistant?') : name ? l(`停用 ${name}？`, `Disable ${name}?`) : l('停用该 Agent？', 'Disable this Agent?')}
          </h3>
          <p id={descId} className="im-agent-lifecycle-popover-body">
            {panel === 'restart' ? l(
              '当前处理会中断。助手将重新启动，并尝试继续未完成的工作。聊天记录、记忆和工作文件都会保留。',
              'This will interrupt current work. The assistant will restart and try to resume unfinished work. Chat history, memories and work files will be kept.',
            ) : l(
              '停用后将立即停止处理新消息与任务，不影响未保存草稿，稍后可随时重新启用。',
              'This Agent will immediately stop processing new messages and tasks. Unsaved drafts are kept, and you can re-enable it anytime.',
            )}
          </p>
          <div className="im-agent-lifecycle-popover-actions">
            <button type="button" className="im-agent-lifecycle-popover-cancel" onClick={closeAndReturnFocus}>
              {l('取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="im-agent-lifecycle-popover-confirm"
              disabled={disabled || (panel === 'restart' && !restartAllowed)}
              onClick={() => {
                closeAndReturnFocus();
                if (panel === 'restart') lifecycle.restart.mutate();
                else lifecycle.mutation.mutate('disable');
              }}
            >
              {panel === 'restart' ? l('确认重启', 'Confirm restart') : l('确认停用', 'Confirm disable')}
            </button>
          </div>
        </>}
      </div>,
      document.body,
    )}
  </div>;
}
function ConfirmedDisabledStatus({compact = false}: {compact?: boolean}) {
  const l = useLabels();
  const label = l('已停用','Disabled');
  const detail = l('重新启用后可以接收新工作，旧任务继续暂停。','Re-enabling allows new work. Previous tasks stay paused.');
  return compact ? <span className="im-agent-lifecycle-badge" aria-live="polite" title={detail}>{label}</span>
    : <><strong>{label}</strong><span>{detail}</span></>;
}

export function AgentLifecycleStatus({lifecycle, online, compact = false}: {lifecycle:Lifecycle; online:boolean; compact?:boolean}) {
  const l = useLabels();
  const state = lifecycle.query.data;
  const failed = state?.observed === 'stop_unconfirmed';
  const disabled = state && confirmedDisabled(state);
  const stopping = state?.desired === 'disabled' && !disabled;
  const error = lifecycle.mutation.error ?? lifecycle.query.error;
  if (compact) return disabled && !error ? <ConfirmedDisabledStatus compact /> : null;
  const detail = !stopping ? '' : !online
    ? l('节点离线，联网后会继续停用。','The node is offline. Disabling will continue when it reconnects.')
    : state.error_code === 'node_upgrade_required' ? l('请更新节点上的 Nano 后再停用。','Update Nano on the node to finish disabling.')
      : failed && !lifecycle.mutation.isPending ? l('停用还没完成。','Disabling did not finish.') : '';
  if (!disabled && !detail && !error && !lifecycle.restartMessage) return null;
  return <div className={`im-agent-lifecycle-status ${stopping ? 'im-agent-lifecycle-feedback warning' : ''}`} aria-live="polite">
    {disabled && !error && <ConfirmedDisabledStatus />}
    {detail && <span>{detail}</span>}
    {lifecycle.restartMessage && <span>{lifecycle.restartMessage}</span>}
    {error && <span role="alert">{lifecycle.query.isError
      ? l('无法读取 Agent 状态，请刷新后重试。','Could not read the Agent status. Refresh and try again.')
      : l('操作未完成，请重试。','The action did not finish. Try again.')}</span>}
    {lifecycle.query.isError && <button type="button" className="im-settings-action" onClick={() => void lifecycle.query.refetch()}>{l('刷新状态','Refresh state')}</button>}
  </div>;
}
type LifecycleRow = {agent_id?:string; lifecycle_disabled?:boolean; lifecycle_stopping?:boolean};

function updateLifecycleCaches(
  client: QueryClient,
  self: string | undefined,
  agentId: string,
  flags: { lifecycle_disabled: boolean; lifecycle_stopping: boolean },
) {
  const patchList = (rows?: LifecycleRow[]) =>
    rows?.map(agent => {
      if (agent.agent_id !== agentId) return agent;
      // Never let a slower HTTP "stopping" receipt downgrade an already-confirmed disabled row.
      if (flags.lifecycle_stopping && agent.lifecycle_disabled === true) return agent;
      return { ...agent, ...flags };
    });
  if (self) {
    for (const query of client.getQueryCache().findAll({ queryKey: ['contacts', self] })) {
      void client.cancelQueries({ queryKey: query.queryKey, exact: true });
      client.setQueryData<LifecycleRow[]>(query.queryKey, patchList);
    }
    void client.cancelQueries({ queryKey: ['public-agents', self], exact: true });
    client.setQueryData<LifecycleRow[]>(['public-agents', self], patchList);
  }
  client.setQueryData<LifecycleRow[]>(['settings', 'agents'], patchList);
  client.setQueryData<LifecycleRow[]>(['chat', 'agents'], patchList);
  client.setQueryData<Record<string, unknown>>(['chat-work-activity', agentId], prev => {
    if (!prev) return prev;
    if (flags.lifecycle_stopping && prev.lifecycle_disabled === true) return prev;
    return { ...prev, ...flags };
  });
}

/** Apply live state to known rows; recovery reloads the full authorized directory. */
export function useDirectoryLifecycleRefresh(refetch: () => Promise<unknown>) {
  const client=useQueryClient();
  const self=useAuthStore(s=>s.user?.id);
  useEffect(() => subscribeUserStream({
    onEvent: ({eventType,payload}) => {
      if (eventType==='agent.lifecycle.changed' && typeof payload.agent_id==='string' && typeof payload.revision==='number')
        updateLifecycleCaches(client, self, payload.agent_id, lifecycleFlagsFromSnapshot(payload));
    },
    onRecovery: async () => { await refetch(); }
  }), [client,self,refetch]);
}

function LegacyLifecycleBadge({agentId}: {agentId:string}) {
  const {query} = useAgentLifecycle(agentId);
  return query.data && !query.error && confirmedDisabled(query.data) ? <ConfirmedDisabledStatus compact /> : null;
}

/** Older centers and a bound PA still missing from contacts use their individual status. */
export function AgentLifecycleRow(props: AgentRowProps) {
  const disabled = props.agent.lifecycle_disabled;
  const badge = disabled === undefined ? <LegacyLifecycleBadge agentId={props.agent.agent_id} />
    : disabled && <ConfirmedDisabledStatus compact />;
  return <div className="im-agent-lifecycle-row"><AgentRow {...props} statusBadge={badge} /></div>;
}
