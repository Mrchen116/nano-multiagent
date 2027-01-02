import {verifyDesktopResult} from './desktop-operation.js';
import { SecretRequests, rejectSecretEcho } from './node-secrets.js';
import { normalizeCustomAcpWorkerProbe, normalizeCustomAcpWorkerUpsert } from '@nano/product-contracts';
import {
  isCurrentSkillUsage,
  nodeCommands,
  type NodeHandlers,
  type NodeParams,
  type NodeReply,
} from '@nano/product-contracts/node-rpc';
import { GmailAuthorization } from './gmail-authorization.js';
import { type AgentSignatures } from './agent-signatures.js';
import { type ThreadTitleHandler } from './thread-titles.js';
import { dispatchNodeCommand } from './node-rpc.js';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { type RuntimePartitions } from './runtime-partitions.js';
import { type NodeConfiguration } from './configuration.js';
import { browserPairingFile } from './lifecycle.js';
import { BrowserPairingRequestError, handleNodeBrowserRequest } from './browser-pairing.js';
import { type RuntimeVerification } from './runtime-verification.js';
import { type ModelSetup } from './model-setup.js';
import { type WebRelayConnection, type WeChatLoginCoordinator, type ChannelKey } from '@nano/channels';
import {
  type ScheduleDeletions,
  type InboxStore,
  type ManagedEventSources,
  type ConfigurationOperations,
  type Heartbeat,
  type ConversationHistory,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
} from '@nano/personal-assistant';
import { ensureDesktopDriverRunning, isSupportedDesktopPlatform } from '@nano/cli-runtime';
import { isAbsoluteWorkspacePath, workspacePathPlatformForRuntime, type AgentConfiguration } from '@nano/product-contracts';
import { handleNodeAgentRoleRequest } from './agent-role.js';
import { type WorkerCatalog } from './worker-catalog-service.js';

interface CommandServices {
  configPath: string;
  configuration: NodeConfiguration;
  agents: AgentConfiguration[];
  runtime: RuntimePartitions;
  relay: WebRelayConnection;
  signatures: AgentSignatures;
  threadTitles: ThreadTitleHandler;
  verification: RuntimeVerification;
  operations: ConfigurationOperations;
  workers: WorkerCatalog;
  recoverAssistant(
    input: NodeParams<'agent.runtime.restart'> | NodeParams<'agent.runtime.reconnect'>,
    deadlineAt?: number,
  ): Promise<NodeReply<'agent.runtime.restart'>>;
  heartbeat: Heartbeat;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  scheduleDeletions: ScheduleDeletions;
  modelSetup: ModelSetup;
  wechatLogin: WeChatLoginCoordinator;
  history: ConversationHistory;
  inbox: InboxStore;
  managedEventSources: ManagedEventSources;
  channelKey: ChannelKey;
  reportError(error: unknown): void;
}

/** Bind the complete command table to the same services used by the foreground Node. */
export function createNodeCommands(services: CommandServices) {
  const {
    configPath,
    configuration,
    agents,
    runtime,
    relay,
    signatures,
    threadTitles,
    verification,
    operations,
    workers,
    recoverAssistant,
    heartbeat,
    paRuntime,
    scheduleDeletions,
    modelSetup,
    wechatLogin,
    history,
    inbox,
    managedEventSources,
    channelKey,
    reportError,
  } = services;
  const { tasks, proactive: proactiveCoordinator } = paRuntime;
  const {
    capabilityRequests,
    publishCatalogChange,
    refreshWorkerCatalogAndBroadcast,
    applyNodeRuntimeSettings,
    probeNodeAcpWorker,
    applyNodeAcpWorkerUpsert,
    applyNodeAcpWorkerDelete,
  } = workers;
  const config = configuration.value;
  const gmail = new GmailAuthorization(channelKey, grant =>
    grant.owner_id === config.node.user_id && grant.node_id === config.node.node_id
    && relay.ready && relay.registration?.node_epoch === grant.node_epoch
    && Date.parse(grant.expires_at) > Date.now() - relay.clockSkewMs
    && agents.some(agent => agent.agentId === grant.agent_id && agent.mode === 'global'));
  function handleConfiguration(kind: 'create' | 'apply', input: NodeParams<'agent.create'>) {
    return operations.handle(kind, input).catch((error) => {
      reportError(error);
      return operations.status(input.operation_id);
    });
  }
  function workspaceAgent(input: NodeParams<'node.cron.jobs.request'>) {
    const agent = agents.find(
      (agent) => agent.agentId === input.agent_id || (!input.agent_id && agent.workspace === input.workspace_root),
    );
    if (!agent) throw new Error('Request has no Agent on this node');
    return agent;
  }
  function scheduleJobs(agentId: string) {
    return runtime.product.request('schedule.command', { agentId, action: 'jobs' });
  }
  const secrets = new SecretRequests(channelKey,relay,config.node);
  const upgrade = {error_code:'credential_upgrade_required',message:'Update your client to submit credentials.'};
  const handlers: NodeHandlers = {
    'node.secret.challenge': () => secrets.issue(),
    'node.setup.sealed': request => secrets.run('model',request,async values => {
      const {input,submission} = request;
      if (input.operation_id && input.operation_id!==submission.operation_id) throw new Error('Operation changed');
      const login = input.action==='login' || input.action==='status';
      if (login ? !values.reply_key : !values.api_key?.trim()) throw new Error('Missing credential');
      const candidate=nodeCommands['node.setup.request'].input.parse({...input,...(!login && {api_key:values.api_key})});
      const result = await modelSetup.handle(candidate,login);
      if (!result.protected_login || !result.operation || !login) return result;
      const {id,state} = result.operation;
      const fields = Object.fromEntries(Object.entries(result.operation).filter(
        ([k,v])=>['code','url','message'].includes(k) && typeof v==='string',
      )) as Record<string,string>;
      return {...result,operation:{id,state},reply_envelope:channelKey.sealSecret('model-reply',fields,
        {operation_id:submission.operation_id,node_id:config.node.node_id,id},values.reply_key)};
    }),
    'node.browser.sealed': request => secrets.run('browser',request,async values => {
      if (!values.token) throw new Error('Missing credential');
      try {
        return await handleNodeBrowserRequest(browserPairingFile(configPath,config.node),{...request.input,token:values.token});
      } catch (err) {
        if (err instanceof BrowserPairingRequestError) return {error:{code:err.code,message:err.message}};
        throw err;
      }
    }),
    'node.acp_workers.probe.sealed': request => secrets.run('acp-probe',request,async values=>{
      const input = normalizeCustomAcpWorkerProbe({...request.input,env_updates:JSON.parse(values.env_updates)});
      const probe = await probeNodeAcpWorker(input);
      return {probe:rejectSecretEcho(probe,input.env_updates?.map(item=>item.value) ?? [])};
    }),
    'node.acp_workers.upsert.sealed': request => secrets.run('acp-upsert',request,async values=>{
      const {runtime_id,...publicInput} = request.input;
      const {input} = normalizeCustomAcpWorkerUpsert(runtime_id,{...publicInput,env_updates:JSON.parse(values.env_updates)});
      try {
        const result = await applyNodeAcpWorkerUpsert(runtime_id,input);
        return rejectSecretEcho(result,input.env_updates?.map(item=>item.value) ?? []);
      } catch (error) {
        const code=error && typeof error==='object' && 'error_code' in error ? error.error_code : undefined;
        if (typeof code==='string' && ['invalid_acp_worker','invalid_worker_runtimes','acp_worker_probe_failed'].includes(code)) {
          return rejectSecretEcho({error_code:code,message:error instanceof Error ? error.message : 'Unable to save worker'},input.env_updates?.map(item=>item.value) ?? []);
        }
        throw error;
      }
    }),
    'node.runtime.verify': (input) => verification.handle(input),
    'agent.runtime.restart': (input, context) => recoverAssistant(input, context.deadlineAt),
    'agent.runtime.reconnect': (input, context) => recoverAssistant(input, context.deadlineAt),
    'agent.create': (input) => handleConfiguration('create', input),
    'agent.config.apply': (input) => handleConfiguration('apply', input),
    'agent.config.operation.status': (input) => operations.status(input.operation_id),
    'agent.config.get': (input) => ({ agent_id: input.agent_id, agent: configuration.current(input.agent_id) ?? null }),
    'agent.capabilities.resolve': (input, context, reply) => capabilityRequests.catalog(input, context, reply),
    'node.capabilities.resolve': (input, context, reply) => capabilityRequests.catalog(input, context, reply),
    'node.models.catalog': async () => {
      try {
        return await capabilityRequests.modelCatalog();
      } catch (error) {
        reportError(error);
        return {
          error_code: 'model_catalog_unavailable',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    'node.workers.refresh': async () => {
      try {
        return { worker_runtimes: await refreshWorkerCatalogAndBroadcast() };
      } catch (error) {
        return { error_code: 'worker_refresh_failed', message: error instanceof Error ? error.message : String(error) };
      }
    },
    'node.runtime_settings.update': async (input) => {
      try {
        return await applyNodeRuntimeSettings(input);
      } catch (error) {
        const errorCode =
          error &&
          typeof error === 'object' &&
          'error_code' in error &&
          typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'runtime_settings_update_failed';
        return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
      }
    },
    'node.acp_workers.probe': async (input) => {
      if (channelKey.secretPolicy==='sealed-only' && input.env_updates?.some(item=>item.value!==null)) return upgrade;
      try {
        const probe = await probeNodeAcpWorker({
          runtime_id: input.runtime_id,
          command: input.command,
          args: input.args,
          mode: input.mode,
          env_updates: input.env_updates,
        });
        return { probe };
      } catch (error) {
        const errorCode =
          error &&
          typeof error === 'object' &&
          'error_code' in error &&
          typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'acp_worker_probe_failed';
        return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
      }
    },
    'node.acp_workers.upsert': async (input) => {
      if (channelKey.secretPolicy==='sealed-only' && input.env_updates?.some(item=>item.value!==null)) return upgrade;
      try {
        return await applyNodeAcpWorkerUpsert(input.runtime_id, {
          display_name: input.display_name,
          command: input.command,
          args: input.args,
          mode: input.mode,
          env_updates: input.env_updates,
          enable: input.enable,
          skip_probe: input.skip_probe,
          draft_probe_outcome: input.draft_probe_outcome,
          draft_probe_detail: input.draft_probe_detail,
        });
      } catch (error) {
        const errorCode =
          error &&
          typeof error === 'object' &&
          'error_code' in error &&
          typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'acp_worker_upsert_failed';
        return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
      }
    },
    'node.acp_workers.delete': async (input) => {
      try {
        return await applyNodeAcpWorkerDelete(input.runtime_id);
      } catch (error) {
        const errorCode =
          error &&
          typeof error === 'object' &&
          'error_code' in error &&
          typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'acp_worker_delete_failed';
        return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
      }
    },
    'agent.prompt.preview.request': (input, context, reply) => capabilityRequests.preview(input, context, reply),
    'node.prompt.preview.request': (input, context, reply) => capabilityRequests.preview(input, context, reply),
    'node.approval.resolve': (input) => {
      const workspaceRoot = input.workspace_root.trim();
      if (!isAbsoluteWorkspacePath(workspaceRoot, workspacePathPlatformForRuntime(process.platform))) {
        return {
          error_code: 'workspace_path_invalid',
          message: `Workspace path must be an absolute path on this node: ${input.workspace_root}`,
        };
      }
      return {
        inherited_approval_rules: configuration.inheritedApproval(resolve(workspaceRoot)).rules,
      };
    },
    'node.plugins.request': async (input) => {
      try {
        if (!config.agents.some((agent) => agent.agent_id === input.agent_id))
          throw new Error('Plugin request has no Agent on this node');
        const plugins = (await runtime.request('plugins.manage', {
          agentId: input.agent_id,
          action: input.action,
          target: 'target' in input ? input.target : undefined,
          enabled: 'enabled' in input ? input.enabled : undefined,
        })) as NonNullable<NodeReply<'node.plugins.request'>['plugins']>;
        if (input.action !== 'list_bundles' && !plugins.pending) publishCatalogChange({ agentId: input.agent_id });
        return { plugins };
      } catch (error) {
        return { error: String(error) };
      }
    },
    'node.skills.usage.request': async (input) => {
      const usage = await runtime.request('knowledge.usage', { agentId: input.agent_id });
      if (!isCurrentSkillUsage(usage)) throw new Error('Invalid skill usage result');
      return { usage: { agent_id: input.agent_id, node_id: config.node.node_id, ...usage } };
    },
    'agent.capability-usage.request': async (input) => {
      try {
        const usage = (await runtime.request('configuration.usage', { agentId: input.agent_id })) as NonNullable<
          NodeReply<'agent.capability-usage.request'>['usage']
        >;
        if (heartbeat.busyFor(input.agent_id)) usage.busy.push({ kind: 'feature', name: 'heartbeat' });
        if (proactiveCoordinator.busyFor(input.agent_id))
          usage.busy.push({ kind: 'feature', name: 'proactive_planning' });
        return { agent_id: input.agent_id, usage };
      } catch {
        return {
          agent_id: input.agent_id,
          error: { code: 'capability_usage_unavailable', message: 'Unable to confirm capability usage' },
        };
      }
    },
    'node.heartbeat.md.request': async (input) => {
      const targetAgent = workspaceAgent(input);
      const agentHome = targetAgent.agentHome ?? configuration.agentHome(targetAgent.agentId);
      const content = await readFile(join(agentHome, 'HEARTBEAT.md'), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      return { content };
    },
    'node.agent.signature.request': (input) => signatures.generate(input),
    'node.thread.title.request': (input) => threadTitles.generate(input),
    'node.agent.role.request': (input) =>
      handleNodeAgentRoleRequest(input, (agentId) => configuration.roleHome(agentId)),
    'node.cron.jobs.request': async (input) => ({ jobs: await scheduleJobs(workspaceAgent(input).agentId) }),
    'node.cron.delete.request': async (input) => {
      const { agentId } = workspaceAgent(input);
      const job = (await scheduleJobs(agentId)).find((job) => job.id === input.job_id);
      const result =
        job &&
        (await scheduleDeletions.delete({
          agentId,
          scheduleId: job.id,
          operationId: input.operation_id,
          actor: { kind: 'user', id: input.actor_user_id },
        }));
      if (job && result?.deleted === true) paRuntime.managedSchedules.handleHumanScheduleDeleted(agentId, job.id);
      return { deleted: result?.deleted === true };
    },
    'node.setup.request': (input) =>
      channelKey.secretPolicy==='sealed-only' && (input.api_key || input.action==='login') ? upgrade : modelSetup.handle(input).catch(() => ({ error_code: 'setup_invalid', message: 'Model setup is unavailable' })),
    'node.browser.request': async (input) => {
      if (channelKey.secretPolicy==='sealed-only' && input.action==='pair') return upgrade;
      try {
        return await handleNodeBrowserRequest(browserPairingFile(configPath, config.node), input);
      } catch (err) {
        if (err instanceof BrowserPairingRequestError) return { error: { code: err.code, message: err.message } };
        return { error_code: 'browser_unavailable', message: 'Browser pairing is unavailable' };
      }
    },
    'node.desktop.verify': async input => ({
      verified:input.owner_id===config.node.user_id && input.node_epoch===relay.registration?.node_epoch &&
        await verifyDesktopResult(input,config.llm.providers.map(p=>p.name)),
    }),
    'node.desktop_control.ensure': async (input) => {
      const platform =
        process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
          ? process.platform
          : 'other';
      if (!isSupportedDesktopPlatform(platform)) {
        return {
          desktop_permissions: { platform, available: false, state: 'unsupported' as const },
          recovered: false,
        };
      }
      try {
        const result = await ensureDesktopDriverRunning(AbortSignal.timeout(12_000), {
          repair: input.repair ?? true,
          timeoutMs: 4_000,
        });
        return { desktop_permissions: result.status, recovered: result.recovered };
      } catch (error) {
        return {
          desktop_permissions: {
            platform,
            available: false,
            state: 'start_failed' as const,
            app_name: 'Cua Driver',
            message: error instanceof Error ? error.message : String(error),
          },
          recovered: false,
        };
      }
    },
    'node.wechat.setup.sealed.request': async (input) => {
      if (!channelKey.secretPolicy || input.owner_id !== config.node.user_id || input.node_id !== config.node.node_id ||
          !agents.some(agent => agent.agentId === input.agent_id)) return {state:'failed',error_code:'wechat_setup_invalid'};
      return wechatLogin.handleSealed(input,channelKey).catch(() => ({state:'failed' as const,error_code:'wechat_setup_failed'}));
    },
    'node.wechat.setup.request': async (input) => {
      if (channelKey.secretPolicy === 'sealed-only') return {state:'failed',error_code:'credential_upgrade_required'};
      if (!agents.some((agent) => agent.agentId === input.agent_id)) {
        return {
          state: 'failed' as const,
          error_code: 'agent_not_found',
          message: 'Agent does not exist on this node',
        };
      }
      return wechatLogin.handle(input).catch(() => ({
        state: 'failed' as const,
        error_code: 'wechat_setup_failed',
        message: 'WeChat QR setup failed',
      }));
    },
    'node.distill.prompt.request': (input) =>
      history.distill(input).catch((error) => ({ error_code: 'runtime_unavailable', message: String(error) })),
    'session.fork.request': (input) => history.fork(input),
    'agent.work.stop': (input) => tasks.stopWork(input).catch(() => ({ status: 'pending' as const })),
    'agent.work.interrupt_turn': (input) => tasks.interruptTurn(input).catch(() => ({status:'pending' as const})),
    'agent.work.cancel': (input) => tasks.cancelActiveWork(input).catch(() => ({ status: 'pending' as const })),
    'node.work.query': async (input) => {
      if (input.owner_id !== config.node.user_id) return { ok: false as const, error: 'unauthorized' as const };
      try {
        return inbox.workStore.query(input);
      } catch {
        return { ok: false as const, error: 'unavailable' as const };
      }
    },
    'agent.work.permission': () => ({ ok: false, error: 'request_ended' }),
    'agent.deletion.preview': async (input) => {
      const workspace = await configuration.deletionWorkspace(
        input.agent_id,
        operations.pending().map((row) => row.candidate),
      );
      return workspace ? { workspace } : {};
    },
    'task.execution.state': async (input) => {
      const result = await runtime
        .request('task.execution.state', { agentId: input.agent_id })
        .catch(() => ({ state: 'unknown' }));
      return nodeCommands['task.execution.state'].result.parse(result);
    },
    'task.wait.validate': (input) => paRuntime.validateTaskWait(input).catch((error) => ({ error: String(error) })),
    'node.event_source.gmail.begin': input => gmail.begin(input),
    'node.event_source.gmail.finish': input => gmail.finish(input),
    'node.event_source.reseal': input => managedEventSources.reseal(input),
    'node.event_source.retry': (input) => managedEventSources.retry(input.agent_id, input.source_id),
    'node.credential.handoff': async (input) => {
      if (!runtime.availableFor(input.agent_id)) {
        return {
          status: 'unknown' as const,
          error_code: 'runtime_unavailable',
          message: 'Target agent runtime is not ready on this node.',
        };
      }
      if (input.action === 'status') {
        return (await runtime.request('credential.handoff.status', {
          agentId: input.agent_id,
          consumer_id: input.consumer_id,
          credential_slot: input.credential_slot,
          submit_attempt_id: input.submit_attempt_id,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
        })) as import('@nano/product-contracts/node-rpc').NodeReply<'node.credential.handoff'>;
      }
      if (input.action === 'clear') {
        return (await runtime.request('credential.handoff.clear', {
          agentId: input.agent_id,
          consumer_id: input.consumer_id,
          credential_slot: input.credential_slot,
          clear_seq: input.clear_seq,
          cleared_through_card_seq: input.cleared_through_card_seq,
        })) as import('@nano/product-contracts/node-rpc').NodeReply<'node.credential.handoff'>;
      }
      let values: Record<string, string>;
      try {
        values = channelKey.openCredentialHandoff(
          input.envelope,
          {
            owner_id: input.owner_id,
            node_id: input.node_id,
            agent_id: input.agent_id,
            consumer_id: input.consumer_id,
            credential_slot: input.credential_slot,
            request_id: input.request_id,
          },
          input.credential_key_id,
        );
      } catch (error) {
        const code =
          (error as { code?: string })?.code === 'credential_key_rotated'
            ? 'credential_key_rotated'
            : 'credential_envelope_invalid';
        return {
          status: 'failed' as const,
          error_code: code,
          message:
            code === 'credential_key_rotated'
              ? 'Node credential key rotated; please refresh and re-submit.'
              : 'Unable to decrypt credential envelope on this node.',
        };
      }
      return (await runtime.request('credential.handoff.submit_and_verify', {
        agentId: input.agent_id,
        consumer_id: input.consumer_id,
        credential_slot: input.credential_slot,
        request_id: input.request_id,
        submit_attempt_id: input.submit_attempt_id,
        card_seq: input.card_seq,
        attempt_seq: input.attempt_seq,
        delivery_mode: input.delivery_mode,
        target_display: input.target_display,
        target_binding: input.target_binding,
        ...(input.mount_spec ? { mount_spec: input.mount_spec } : {}),
        fields: input.fields,
        values,
      })) as import('@nano/product-contracts/node-rpc').NodeReply<'node.credential.handoff'>;
    },
  };
  function dispatch(command: keyof NodeHandlers, payload: Record<string, unknown>): Promise<void> {
    return dispatchNodeCommand(
      command,
      payload,
      handlers,
      config.node.node_id,
      (type, result) => relay.request(type, result),
      {
        clockSkewMs: relay.clockSkewMs,
        onDiagnostic: (event) => {
          process.stderr.write(`${JSON.stringify(event)}\n`);
        },
      },
    );
  }

  return dispatch;
}
