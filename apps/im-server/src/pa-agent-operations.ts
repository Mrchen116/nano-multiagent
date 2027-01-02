import { lifecycle } from './agent-lifecycle.js';
import { activeTaskCount } from './task-graphs.js';
import { previewAgentDeletion, submitAgentDeletion } from './agent-deletion.js';
import { catalogReads, hydrateOnlineNodeWorkerRuntimes } from './catalog-reads.js';
import { readAgentProfile } from './configuration-records.js';
import { all, fail, type Row } from './context.js';
import { profileResponse } from './control.js';
import { canAccessSpace, isPersonalAgent, type User } from './identity.js';
import { requirePaTool, type OperationPlan } from './pa-operations.js';
import type { PersonalAgents } from './personal-agent.js';
import { managementNeedsApproval, parsePartialAgentChanges, PersonalAgentManagement, reconnectAttempt } from './personal-agent-management.js';

export const agentOperationGuide: Record<string, string> = {
  'agent.update': 'Change collaboration, runtime_mode (permission mode), or sensitive capabilities. Use agent_id, expected_profile_version and changes from agent_management. Owner approval required for permission mode changes or expansion.',
  'agent.update_role': 'Rewrite or clear duties with agent_id, expected_role_version and content. Clearing or irreversible replacement needs approval.',
  'agent.restore_role': 'Restore previous duties with agent_id and expected_role_version of the rewrite. Earlier effects are unchanged.',
  'agent.reconnect': 'Retry after uncertain verification only with agent_id and a new explicit owner message. Owner approval required.',
  'agent.delete': 'Permanently delete another owned Agent. Pass agent_id. Keep workspace by default. Set delete_workspace=true only if explicitly requested for a dedicated folder.',
  'pa.profile': 'Read your own profile and duties without arguments.',
  'pa.update': 'Use expected_profile_version and changes (display_name, description, heartbeat, main_runtime, default_model, model_fallbacks, reasoning_effort). Never grant yourself permissions.',
  'pa.update_role': 'Update your own duties with expected_role_version and content.',
  'pa.restore_role': 'Restore your previous duties with expected_role_version of the rewrite.',
};

/** Read the active PA profile without granting write access through agent_management. */
export async function queryPaProfile(pa: PersonalAgents, b: Row): Promise<Row> {
  const profile = readAgentProfile(pa.db, b.agent_id, b.owner_id);
  if (!profile) fail(404, 'agent_not_found');
  const mainRuntime = (profile.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
  if (profile.node_id) await hydrateOnlineNodeWorkerRuntimes(pa.ctx, [profile.node_id]);
  const conn = profile.node_id ? pa.ctx.gateway.nodes.get(profile.node_id) : undefined;
  const catalogItem = conn && profile.node_id
    ? catalogReads(pa.ctx).peekWorkerRuntimes(profile.node_id, conn)?.find(item => item.runtime === mainRuntime)
    : undefined;
  const current = profileResponse(profile, false, catalogItem);
  const manager = new PersonalAgentManagement(pa, () => fail(403, 'read_only'));
  const role = await manager.executeRoleRpc(profile).catch(() => ({ status: 'unavailable' }));
  return { agent_id: current.agent_id, display_name: current.display_name, description: current.description,
    profile_version: current.profile_version, main_runtime: current.main_runtime, runtime_mode: current.runtime_mode,
    runtime_mode_inherited: current.runtime_mode == null, effective_runtime_mode: current.effective_runtime_mode,
    effective_runtime_mode_label: current.effective_runtime_mode_label, effective_runtime_mode_risk: current.effective_runtime_mode_risk,
    default_model: current.default_model,
    reasoning_effort: current.reasoning_effort, model_fallbacks: current.model_fallbacks, heartbeat_json: current.heartbeat_json, role };
}

/** Freeze the scope at proposal and recheck it before dispatch to the normal management queue. */
export async function planAgentOperation(
  pa: PersonalAgents, b: Row, owner: User, operation: string, args: Row, source: string, request_id: string,
): Promise<OperationPlan> {
  const self = operation.startsWith('pa.');
  const id = self ? b.agent_id : args.agent_id;
  if (typeof id !== 'string' || !id || !Object.hasOwn(agentOperationGuide, operation)) fail(422, 'invalid_agent_operation');
  if (!self) requirePaTool(pa, b, 'agent_management');
  const profile = readAgentProfile(pa.db, id, b.owner_id);
  if (!profile?.node_id || !canAccessSpace(owner, profile.space_id) || self !== isPersonalAgent(pa.db, id)) fail(403, 'agent_unavailable');
  const target = profile.display_name;
  const snapshot: Row = { id, node: profile.node_id, version: profile.profile_version, lifecycle: lifecycle(pa.db, id).revision };
  const details = [{ label: '助手', value: target + ' (' + id + ')' }];
  const fields = (...keys: string[]) => {
    if (Object.keys(args).some(key => !(key === 'agent_id' && !self) && !keys.includes(key))) fail(422, 'unexpected_agent_field');
  };
  const check = (currentOwner: () => User) => {
    const user = currentOwner();
    if (!self) requirePaTool(pa, b, 'agent_management');
    const latest = readAgentProfile(pa.db, id, b.owner_id);
    if (latest?.profile_version !== snapshot.version || latest?.node_id !== snapshot.node || self !== isPersonalAgent(pa.db, id)) {
      fail(409, 'agent_scope_changed');
    }
    return user;
  };
  const action = operation.split('.')[1];
  if (action === 'delete') {
    fields('delete_workspace');
    if (args.delete_workspace !== undefined && typeof args.delete_workspace !== 'boolean') fail(422, 'invalid_workspace_selection');
    const eligibility = previewAgentDeletion(pa.ctx, owner, id);
    if (!eligibility.eligible) fail(409, eligibility.reason ?? 'agent_deletion_unavailable');
    snapshot.pending_config = !!eligibility.has_pending_config;
    const preview = args.delete_workspace ? await pa.ctx.gateway.request(profile.node_id, 'agent.deletion.preview', { agent_id: id }) : undefined;
    const workspace = preview?.workspace;
    if (args.delete_workspace && !workspace) fail(409, 'no_dedicated_workspace');
    snapshot.workspace = workspace ?? null;
    const work = () => ({
      tasks: activeTaskCount(pa.db, id),
      turns: all(pa.db, `SELECT t.session_id,t.turn_id FROM agent_work_sessions s JOIN agent_work_turns t USING(session_id)
        WHERE s.root_agent_id=? AND json_extract(t.payload,'$.status') IN ('running','waiting_permission','unknown')
        ORDER BY t.session_id,t.turn_id`, id),
    });
    snapshot.active = work();
    details.push({ label: '在途工作', value: `${snapshot.active.tasks} 项进行中或等待中的任务，${snapshot.active.turns.length} 轮执行中或待核实。删除前将停止执行。` },
      { label: '工作目录', value: workspace ? '同时永久删除专属目录 ' + workspace.path : '保留工作目录' });
    return {
      title: '永久删除助手', summary: '删除' + target, details, snapshot, requiresConfirmation: true, confirm_label: '确认永久删除',
      impact: '将停止助手并永久清除其配置、职责、记忆与执行记录，无法撤销。只想暂停时可改为停用。',
      executeAsync: async currentOwner => {
        const { view } = await submitAgentDeletion(pa.ctx, () => {
          const user = check(currentOwner);
          if (JSON.stringify(work()) !== JSON.stringify(snapshot.active)) fail(409, 'agent_work_changed');
          return user;
        }, id, {
          expected_revision: snapshot.lifecycle, expected_profile_version: snapshot.version, request_id,
          ...(workspace ? { workspace_witness: workspace.witness } : {}),
        });
        return { agent_id: id, request_id, status: view.operation?.state === 'deleted' ? 'deleted' : 'pending', state: view.operation?.state };
      },
    };
  }

  let requiresConfirmation = false;
  let title: string, impact: string;
  if (action === 'update') {
    fields('changes', 'expected_profile_version');
    const changes = parsePartialAgentChanges(args.changes);
    if (args.expected_profile_version !== profile.profile_version) fail(409, 'profile_version_conflict');
    if (self && Object.keys(changes).some(key => !['display_name', 'description', 'heartbeat', 'main_runtime', 'default_model', 'model_fallbacks', 'reasoning_effort'].includes(key))) {
      fail(403, 'personal_permission_change_requires_owner');
    }
    requiresConfirmation = managementNeedsApproval(profile, changes) || self && Object.keys(changes).some(key =>
      ['main_runtime', 'default_model', 'model_fallbacks', 'reasoning_effort'].includes(key));
    title = '修改助手设置';
    const hasRuntimeModeChange = Object.hasOwn(changes, 'runtime_mode');
    const sharedAgentWarning = hasRuntimeModeChange && profile.collaboration_scope !== 'owner_only'
      ? ' 注意：该助手当前为共享/团队可见助手，放宽本地工具权限会影响其在共享会话中响应他人消息时的工具审批。'
      : '';
    impact = self && requiresConfirmation ? '更换模型或主引擎可能中断当前服务并开启新上下文。' :
      hasRuntimeModeChange ? `将修改该助手的本地工具权限模式（不影响 PA 入站/出站安全审核与凭据红线）。${sharedAgentWarning}` :
      requiresConfirmation ? '将扩大助手可协作的范围或可使用的敏感能力。' : '保存指定设置。';
    const labels: Record<string, string> = {
      display_name: '显示名', description: '私人简介', collaboration_scope: '协作范围', main_runtime: '主引擎', runtime_mode: '权限模式',
      default_model: '默认模型', model_fallbacks: '备用模型', reasoning_effort: '推理强度', tool_allowlist: '允许使用的工具',
      features: '功能', heartbeat: '心跳', skills: '禁用的技能', execution_mode: '执行架构', worker_policy: '后台引擎策略',
    };
    for (const [name, value] of Object.entries(changes)) {
      const scopeLabel = { owner_only: '仅主人', project: '项目成员', team: '团队公开' };
      const content = name === 'collaboration_scope' && changes.collaboration_scope
        ? scopeLabel[profile.collaboration_scope] + ' → ' + scopeLabel[changes.collaboration_scope]
        : name === 'runtime_mode'
          ? (value === null ? '跟随引擎默认' : String(value))
          : typeof value === 'string' ? value : JSON.stringify(value);
      details.push({ label: labels[name] ?? name, value: content });
    }
  } else if (action === 'update_role' || action === 'restore_role') {
    const restore = action === 'restore_role';
    fields('expected_role_version', ...(restore ? [] : ['content']));
    if (!restore && (typeof args.content !== 'string' || args.content.length > 2000)) fail(422, 'invalid_role_content');
    const role = await new PersonalAgentManagement(pa, () => fail(403, 'read_only'))
      .executeRoleRpc(profile, undefined, { action: 'check' });
    if (role.version !== args.expected_role_version) fail(409, 'role_conflict');
    if (restore && (!role.recoverable || !role.version)) fail(409, 'role_recovery_unavailable');
    snapshot.role = role.version;
    snapshot.recovery = !!role.recoverable;
    requiresConfirmation = !restore && (!args.content.trim() || !!role.content && !args.content.startsWith(role.content)
      && (!role.recoverable || role.content.length > 2000));
    title = restore ? '恢复上一版职责' : '修改助手职责';
    impact = restore ? '仅恢复职责，不撤销过去的操作。' : requiresConfirmation ? '原有职责将被清空或覆盖，无法保证恢复。' : '更新职责，不改变权限。';
    if (!restore) details.push({ label: '新职责', value: args.content.trim() || '清空' });
  } else if (action === 'reconnect') {
    fields();
    snapshot.attempt = reconnectAttempt(pa, b, profile, source);
    title = '未验证重连';
    requiresConfirmation = true;
    impact = '上次验证超时或不受支持。若仍无法验证，将尝试重连，可能无法正常回复。验证失败或忙碌时不执行。';
  } else fail(422, 'invalid_agent_operation');
  return {
    title, summary: title + ' · ' + target, impact, details, snapshot, requiresConfirmation,
    executeAsync: async currentOwner => {
      const manager = new PersonalAgentManagement(pa, () => check(currentOwner), { approved: requiresConfirmation, self: self ? id : undefined, operationId: request_id });
      const result = await manager.handle(b, { ...args, action, target_agent_id: id, source_message_id: source, force_unverified: action === 'reconnect' });
      if (action === 'reconnect' && result.status !== 'reconnected') fail(409, result.code ?? result.status);
      if (action === 'update_role') return { status: result.status, agent_id: id, version: result.version, recoverable: !!result.recoverable,
        impact: result.recoverable ? '已更新职责，可按要求恢复上一版。' : '已更新职责。' };
      return result;
    },
  };
}
