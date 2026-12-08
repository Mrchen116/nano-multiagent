import { randomUUID } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools';
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import type {} from '@deepseek-ai/dsh-permission-presets';
import type {} from '@deepseek-ai/dsh-working-directory';
import type { ApprovalConfiguration, MessageApprovalContext } from '@nano/product-contracts';
import type {} from '../product-bridge.js';
import type { AgentConfiguration } from '../index.js';
import { cordisInspectTools } from '../capabilities.js';
import { approvalDomain, type ApprovalAudit } from './audit.js';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import { ApprovalSources } from './sources.js';
import { retainInstructions } from './retained-instructions.js';
import type { ApprovalReviewResult, ReviewAction } from './types.js';
import { codexFileAllowed } from './file-approval.js';
import { classify } from './classifier.js';
import type {} from './cc.js';
import type {} from './codex.js';
import { contextTools } from '../agent-context.js';
import { normalizeMessageArguments } from '../message-arguments.js';
import type { CliWorkerOptions } from '../local-workers/drivers.js';
import type { WorkerRecord } from '../local-workers/manager.js';
import { isHumanSource } from '../input-source.js';
import { globalWorkRole, isOrdinaryChild } from '../child-role.js';
import type {} from '../computer/host.js';

declare module '@deepseek-ai/cordis' { interface Context { nanoApproval: NanoApproval } }
const safeTools = new Set(['read', 'read_image', 'glob', 'grep', 'web_search', 'skill', 'job_output', 'job_list', 'job_kill', 'subagent', 'delegate_worker', 'read_worker', 'subagent_fork', 'interrupt_agent', 'list_agents', 'wait_agent', 'structured_output', 'inbox', 'read_messages', 'search_messages', 'threads', 'download_attachment', 'memory', 'events', ...cordisInspectTools]);
const isInternalSendArgs = (value: unknown): boolean =>
  typeof (value as { agent?: unknown })?.agent === 'string'
  || typeof (value as { agent_id?: unknown })?.agent_id === 'string';

const privateScreenshotApproval = 'Local attachment delivery needs approval with private evidence. Nothing was uploaded. Ask the owner to send the attachment directly or use an authorized approval mode.';

function withNonInteractiveGuidance(
  reason: string,
  agent: Agent,
  route: 'interactive' | 'unattended' | 'return_to_agent',
  worker = false,
): string {
  if (worker || route === 'interactive' || agent.session.header.origin === 'subagent') return reason;
  return `${reason}\nNote: This action was blocked before execution and no live approval prompt was sent in this turn. Proceed only in a way without external outbound side effects; if you contact the owner, state your recommendation or ask for confirmation directly without claiming a send attempt failed or that the tool itself is locked.`;
}

export type WorkerAskFn = (
  callId: string,
  tool: string,
  summary: Record<string, unknown>,
  reason: string,
  signal: AbortSignal,
  timeout: number,
) => Promise<{ allow: boolean; reason: string }>;

export interface WorkerDispatchContext {
  agent: Agent;
  row: WorkerRecord;
  assignment: string;
  dispatchCallId: string;
  dispatchTurn?: number;
  dispatchSeq?: number;
  externalEvent: boolean;
  unattended: boolean;
  interactive: boolean;
  humanEvidence?: ReturnType<typeof retainInstructions>;
  ask: WorkerAskFn;
}

export type NanoApprovalOptions =
  | ((agent: Agent) => AgentConfiguration | undefined)
  | {
      configOf: (agent: Agent) => AgentConfiguration | undefined;
      readRole?: (config: AgentConfiguration) => Promise<string | undefined>;
    };

/** One automatic reviewer; native dispatch, approval audit and cancellation stay native. */
export class NanoApproval extends Service {
  static inject = ['tools', 'approval', 'permissionPresets', 'llm', 'agents', 'storageDomain', 'nanoProduct', 'ccApproval', 'codexApproval', 'workingDirectory'];
  private readonly audit: Promise<Domain<typeof approvalDomain>>;
  private readonly epoch = randomUUID();
  private readonly configOf: (agent: Agent) => AgentConfiguration | undefined;
  private readonly readRole?: (config: AgentConfiguration) => Promise<string | undefined>;
  readonly sources = new ApprovalSources();
  constructor(ctx: Context, options: NanoApprovalOptions) {
    super(ctx, 'nanoApproval');
    if (typeof options === 'function') {
      this.configOf = options;
    } else {
      this.configOf = options.configOf;
      this.readRole = options.readRole;
    }
    this.audit = ctx.storageDomain.open(approvalDomain);
    ctx.effect(() => async () => { await (await this.audit).close(); });
    ctx.permissionPresets.registerAuto(() => {});
    ctx.on('tools/pre-execute', (exec, next) => this.review(exec, next), { prepend: true });
    ctx.on('agent/disposed', ({ agent }) => { this.sources.release(agent.id); });
    ctx.on('approval/request', async (request, next) => {
      const outcome = await next();
      if (outcome === 'allowed-once' && request.callId && this.config(request.agent)?.approval) {
        await (await this.audit).table('sessions').update(request.agent.id, entries => [...entries, {
          time: Date.now(), callId: request.callId!, tool: request.toolName, source: 'human', decision: 'allow', reason: '', consecutive: 0,
          total: entries.at(-1)?.total ?? 0,
        }]);
      }
      return outcome;
    }, { prepend: true });
  }
  async entries(sessionId: string) { return (await this.audit).table('sessions').get(sessionId) ?? []; }
  async attach(agent: Agent, config: AgentConfiguration) {
    if (config.approval?.rules !== 'codex') await this.ctx.codexApproval.release(agent.id);
    if (!config.approval) return;
    const table = (await this.audit).table('sessions');
    if (!table.get(agent.id)) await table.put(agent.id, []);
    const delegated = (await this.audit).table('delegated');
    const parentId = agent.session.header.parentSession;
    const parent = parentId && this.ctx.agents.get(parentId);
    if (agent.session.header.origin === 'subagent' && !agent.session.header.isSeeded && !delegated.get(agent.id) && parent) {
      await delegated.put(agent.id, { epoch: this.epoch, entries: [...await this.inherited(parent.id), ...await this.sources.history(parent, undefined, this.config(parent)?.mode !== 'global')],
        codexEntries: [...await this.inherited(parent.id, true), ...retainInstructions(parent, [], this.config(parent)?.personal?.ownerId).units.map(retained_instruction=>({retained_instruction})), ...await this.sources.history(parent, undefined, this.config(parent)?.mode !== 'global', { toolResults: true, fullAssistant: true })] });
    }
    if (config.approval.enabled || config.approval.dangerouslySkipPermissions) this.ctx.permissionPresets.set(agent.session, 'auto');
    // Auto selects ask as a preset side effect; restore the native delegation boundary afterward.
    const approvalPolicy = agent.session.header.origin === 'subagent' ? 'never' : 'ask';
    if (this.ctx.approval.overrideOf(agent.session) !== approvalPolicy) setApprovalPolicy(agent.session, approvalPolicy);
  }
  private config(agent: Agent) { return this.configOf(agent); }
  private async inherited(sessionId: string, codex = false): Promise<unknown[]> {
    const saved = (await this.audit).table('delegated').get(sessionId);
    if (!saved) return [];
    return this.sources.restoreEntries(codex ? saved.codexEntries ?? saved.entries : saved.entries, saved.epoch !== this.epoch);
  }

  private isExternalEventTurn(agent: Agent): boolean {
    const events = agent.session.snapshotEvents();
    const start = events.findLast(event => event.type === 'turn/start')?.seq ?? -1;
    return events.some(event => {
      if (event.seq <= start || event.type !== 'user/message') return false;
      const source = (event.data as UserMessage).source;
      return source?.kind === 'nano-system' && String(source.channel) === 'external_event';
    });
  }
  private isCredentialResumeTurn(agent: Agent): boolean {
    const events = agent.session.snapshotEvents();
    const start = events.findLast(event => event.type === 'turn/start')?.seq ?? -1;
    return events.some(event => {
      if (event.seq <= start || event.type !== 'user/message') return false;
      const source = (event.data as UserMessage).source as {
        kind?: string;
        channel?: string;
        credentialResume?: { status?: string };
      } | undefined;
      return (
        source?.kind === 'nano-system'
        && source.channel === 'credential-handoff'
        && source.credentialResume?.status === 'authorized'
      );
    });
  }
  private route(agent: Agent, config: AgentConfiguration): 'interactive' | 'unattended' | 'return_to_agent' {
    if (agent.session.header.origin === 'subagent') return 'return_to_agent';
    const events = agent.session.snapshotEvents(); const start = events.findLast(event => event.type === 'turn/start')?.seq ?? -1;
    const inputs = events.filter(event => event.seq > start && event.type === 'user/message').map(event => event.data as UserMessage);
    if (inputs.some(input => input.source?.kind === 'schedule' || input.source?.kind === 'nano-system' && ['heartbeat', 'proactive_review', 'proactive_nightly', 'external_event'].includes(String(input.source.channel)))) return 'unattended';
    if (config.mode === 'global') return 'return_to_agent';
    return inputs.some(input =>
      isHumanSource(input.source)
      || input.source?.kind === 'nano-system' && ['task-execution', 'task-change'].includes(String(input.source.channel))
      || (input.source?.kind === 'nano-system'
        && String(input.source.channel) === 'credential-handoff'
        && (input.source as { credentialResume?: { status?: string } }).credentialResume?.status === 'authorized')
    ) ? 'interactive' : 'unattended';
  }
  private async record(exec: ReviewAction, source: string, decision: string, reason: string, config: ApprovalConfiguration, details: Partial<Pick<ApprovalAudit, 'reviewer' | 'elapsedMs' | 'usage' | 'metadata'>> = {}, superseded?: number) {
    let reached = { consecutive: 0, total: 0 };
    let index = 0;
    await (await this.audit).table('sessions').update(exec.agent!.id, entries => {
      index = superseded ?? entries.length;
      const rows = entries.slice(0, index);
      const previous = entries[index];
      const current = { ...previous, time: previous?.time ?? Date.now(), callId: exec.callId, tool: exec.name, source, decision, reason, rules: config.rules, ...details };
      // A stale candidate contributes no decision. Recount any later concurrent writes from the previous valid totals.
      for (const entry of [current, ...entries.slice(index + 1)]) {
        let consecutive = rows.at(-1)?.consecutive ?? 0;
        let total = rows.at(-1)?.total ?? 0;
        if (entry.decision === 'allow') consecutive = 0;
        else if (entry.source === 'classifier_block') { consecutive++; total++; }
        if (entry === current) reached = { consecutive, total };
        if (entry.source === 'classifier_block' && total >= config.totalDenyLimit) { consecutive = 0; total = 0; }
        rows.push({ ...entry, consecutive, total });
      }
      return rows;
    });
    return { ...reached, index };
  }
  private async escalate(exec: ToolExecution, config: AgentConfiguration, reason: string, source: string): Promise<PreToolDecision> {
    const route = this.route(exec.agent!, config);
    if (route === 'interactive') {
      const msgArgs = exec.arguments as {local_images?:unknown; local_files?:unknown};
      if (exec.name === 'send_message' && (Array.isArray(msgArgs.local_images) || Array.isArray(msgArgs.local_files)))
        return {kind:'deny', reason:privateScreenshotApproval};
      return { kind: 'ask', reason };
    }
    const isExternalEvent = this.isExternalEventTurn(exec.agent!);
    const isProtectedCredentialTool =
      exec.name === 'external_credential'
      || exec.name === 'dynamic_mcp'
      || exec.name.startsWith('mcp__');
    const allowed = !isExternalEvent
      && exec.name !== 'computer_use'
      && !isProtectedCredentialTool
      && route === 'unattended'
      && config.approval!.unattendedFallback === 'allow';
    await this.record(
      exec,
      isExternalEvent ? 'external_event' : isProtectedCredentialTool && route === 'unattended' ? 'credential_unattended_fail_closed' : route,
      allowed ? 'allow' : 'deny',
      reason,
      config.approval!,
    );
    return allowed
      ? { kind: 'allow' }
      : {
          kind: 'deny',
          reason: withNonInteractiveGuidance(
            `${reason} (${source}; ${isExternalEvent ? 'external_event_fail_closed' : isProtectedCredentialTool && route === 'unattended' ? 'credential_unattended_fail_closed' : route})`,
            exec.agent!,
            route,
          ),
          info: { name: 'NanoApprovalDenied', code: source },
        };
  }
  private async review(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
    const agent = exec.agent; const config = agent && this.config(agent); const policy = config?.approval;
    const allowInternalSend = !(config?.mode === 'global' && !isOrdinaryChild(agent) && !globalWorkRole(agent, config));
    if (exec.name === 'send_user_message' || exec.name === 'send_message' && !(allowInternalSend && isInternalSendArgs(exec.arguments))) exec = {...exec, arguments:normalizeMessageArguments(exec.arguments, exec.name === 'send_message')};
    const downstream = await next();
    const message = exec.name === 'send_message' ? exec.arguments as {local_images?: unknown; local_files?: unknown; receipt_of?:unknown} : undefined;
    if (downstream.kind === 'ask' && (Array.isArray(message?.local_images) || Array.isArray(message?.local_files)))
      return {kind:'deny', reason:privateScreenshotApproval};
    let preparedComputer = false;
    if (exec.name === 'computer_use') {
      if (downstream.kind === 'deny' || downstream.kind === 'cancel') return downstream;
      if (!agent || !config || !policy) return {kind:'deny',reason:'Computer access requires a configured host approval policy'};
      try {
        const evidence = await this.ctx.nanoComputer.prepare(exec);
        preparedComputer = true;
        if (evidence.access !== 'review') {
          if (downstream.kind !== 'allow') return downstream;
          await this.record(exec,'computer_local','allow','',policy);
          return {kind:'allow'};
        }
        exec = {...exec, arguments:{...exec.arguments as Record<string,unknown>, host_observation:evidence}};
      } catch (error) {
        if (preparedComputer) this.ctx.nanoComputer.release(exec);
        return {kind:'deny',reason:error instanceof Error ? error.message : 'Computer target unavailable'};
      }
    }
    const finishComputerDecision = (decision: PreToolDecision): PreToolDecision => {
      // Release immediately on terminal deny/cancel only; preserve prepared state & surface lock during interactive `ask`.
      if (preparedComputer && (decision.kind === 'deny' || decision.kind === 'cancel')) {
        this.ctx.nanoComputer.release(exec);
      }
      return decision;
    };
    try {
      if (downstream.kind !== 'allow' || !agent || !config || !policy || exec.name === 'run_code' && !exec.parent) return finishComputerDecision(downstream);
      if (typeof message?.receipt_of === 'string') return finishComputerDecision(downstream);
      const allow = async (source: string) => { await this.record(exec, source, 'allow', '', policy); return { kind: 'allow' } as const; };
      // Session-local continuation must work with Auto off; downstream denials still win.
      if (contextTools.has(exec.name)) return allow('internal_context');
      if (policy.dangerouslySkipPermissions && exec.name !== 'computer_use') return allow('explicit_skip');
      // Source preferences use the original owner message and revision checked by the product host.
      if (config.personal && exec.name === 'personal_sources') return allow('owner_source_control');
      if (config.mode === 'global' && exec.name === 'propose_event_source') {
        if (this.isExternalEventTurn(agent)) {
          await this.record(exec, 'external_event', 'deny', 'event_source_mutation_forbidden_in_external_event_turn', policy);
          return { kind: 'deny', reason: 'event_source_mutation_forbidden_in_external_event_turn' };
        }
        return allow('owner_event_source_proposal');
      }
      if (config.personal && exec.name === 'agent_creation' && ['options','status'].includes(String((exec.arguments as {action?:unknown}).action))) return allow('owner_creation_query');
      if (exec.name === 'external_credential') {
        const action = String((exec.arguments as { action?: unknown })?.action ?? '');
        if (action === 'status') return allow('safe_tool');
        const currentRoute = this.route(agent, config);
        const isExt = this.isExternalEventTurn(agent);
        if (isExt || currentRoute === 'unattended') {
          await this.record(exec, isExt ? 'external_event' : 'credential_unattended_fail_closed', 'deny', 'credential_action_forbidden_in_unattended_turn', policy);
          return { kind: 'deny', reason: 'credential_action_forbidden_in_unattended_turn' };
        }
        if (action === 'request') {
          return allow('owner_credential_request');
        }
      }
      if (exec.name === 'dynamic_mcp') {
        const action = String((exec.arguments as { action?: unknown })?.action ?? '');
        if (action === 'list') return allow('safe_tool');
        const currentRoute = this.route(agent, config);
        const isExt = this.isExternalEventTurn(agent);
        if (isExt || currentRoute === 'unattended') {
          await this.record(exec, isExt ? 'external_event' : 'credential_unattended_fail_closed', 'deny', 'dynamic_mcp_mutation_forbidden_in_unattended_turn', policy);
          return { kind: 'deny', reason: 'dynamic_mcp_mutation_forbidden_in_unattended_turn' };
        }
      }
      if (exec.name.startsWith('mcp__')) {
        const currentRoute = this.route(agent, config);
        const isExt = this.isExternalEventTurn(agent);
        if (isExt || currentRoute === 'unattended') {
          await this.record(exec, isExt ? 'external_event' : 'credential_unattended_fail_closed', 'deny', 'dynamic_mcp_call_forbidden_in_unattended_turn', policy);
          return { kind: 'deny', reason: 'dynamic_mcp_call_forbidden_in_unattended_turn' };
        }
      }
      if (policy.rules !== 'dsh' && (safeTools.has(exec.name)
        || exec.name === 'conversations' && ['list', 'info', 'read', 'search'].includes(String((exec.arguments as { action?: unknown }).action))
        || policy.enabled && (['schedule_list', 'schedule_history', 'get_goal', 'todo_write'].includes(exec.name)
          || exec.name === 'skill_manage' && (exec.arguments as { action?: unknown }).action === 'list'
          || exec.name === 'task_graph' && ['list', 'get'].includes((exec.arguments as { action: string }).action)
          || exec.name === 'workflow' && ['list', 'read'].includes((exec.arguments as { action: string }).action))
        || !['bash', 'send_message', 'send_user_message', 'external_credential', 'dynamic_mcp'].includes(exec.name)
          && !exec.name.startsWith('mcp__')
          && exec.name !== 'computer_use'
          && policy.alwaysAllowTools.includes(exec.name)
        || exec.name === 'send_message' && allowInternalSend && isInternalSendArgs(exec.arguments))) return allow('safe_tool');
      // The product reviews the exact external payload at commit; avoid a duplicate automatic verdict.
      if (config.personal && policy.enabled && ['send_message', 'send_user_message'].includes(exec.name)) return allow('product_disclosure_gate');
      const messageContext = exec.name === 'send_message'
        ? await this.ctx.nanoProduct.call('send_message.context', { target: (exec.arguments as { target?: unknown }).target }, exec) as MessageApprovalContext : undefined;
      if (messageContext?.recipient.kind === 'owner') return allow('owner_message');
      if (!policy.enabled) return finishComputerDecision(await this.escalate(exec, config, `Permission required for ${exec.name}`, 'manual_required'));
      const cwd = agent.session.header.cwd;
      const effectiveCwd = cwd ? (this.ctx.get('workingDirectory')?.get(agent.session) || cwd) : undefined;
      if (cwd && await codexFileAllowed({ workspaceRoot: cwd, effectiveCwd }, exec.name, exec.arguments, policy)) {
        const nativeTool = this.ctx.tools.get(exec.name);
        if (nativeTool && this.ctx.tools.get(exec.name, agent) === nativeTool) return allow('workspace_file');
      }
      return finishComputerDecision(await this.classifyAction(exec, config, messageContext, (reason, source) => this.escalate(exec, config, reason, source)));
    } catch (error) {
      if (preparedComputer) this.ctx.nanoComputer.release(exec);
      throw error;
    }
  }

  /** Freeze the dispatch turn's attendance, provenance and approval callback for an external worker activation. */
  createWorkerDispatchContext(
    agent: Agent,
    row: WorkerRecord,
    assignment: string,
    dispatchCallId: string,
    ask: WorkerAskFn,
  ): WorkerDispatchContext {
    const config = this.config(agent);
    const events = agent.session.snapshotEvents();
    const dispatch = events.findLast(event => event.type === 'turn/start');
    const inputs = events.slice(dispatch ? events.lastIndexOf(dispatch) + 1 : events.length)
      .flatMap(event => event.type === 'user/message' ? [event.data.source] : []);
    const externalEvent = inputs.some(source => source.kind === 'nano-system' && source.channel === 'external_event');
    const unattended = externalEvent || inputs.some(source => source.kind === 'schedule' || source.kind === 'nano-system'
      && ['heartbeat', 'proactive_review', 'proactive_nightly'].includes(source.channel));
    const interactive = !unattended && inputs.some(source => isHumanSource(source) ||
      source.kind === 'nano-system' && ['inbox', 'task-execution', 'task-change'].includes(source.channel));
    const owner = config?.personal?.ownerId;
    return {
      agent,
      row,
      assignment,
      dispatchCallId,
      dispatchTurn: dispatch?.data.turn,
      dispatchSeq: dispatch?.seq,
      externalEvent,
      unattended,
      interactive,
      humanEvidence: dispatch ? retainInstructions(agent, [], owner, dispatch.seq) : undefined,
      ask,
    };
  }

  /** Bind an external process to its dispatch evidence and attendance, even after the root goes idle. */
  bindWorker(agent: Agent, row: WorkerRecord, assignment: string, dispatchCallId: string, ask: WorkerAskFn): NonNullable<CliWorkerOptions['onPermission']> {
    const dispatchCtx = this.createWorkerDispatchContext(agent, row, assignment, dispatchCallId, ask);
    const config = this.config(agent);
    const policy = config?.approval;
    const owner = config?.personal?.ownerId;
    const delegation = row.runtime === 'antigravity' && dispatchCtx.dispatchSeq !== undefined ? {
      root: agent.id, turn: dispatchCtx.dispatchTurn, dispatchCallId, assignment,
      humanEvidence: dispatchCtx.humanEvidence,
    } : undefined;

    return async (action, signal) => {
      signal.throwIfAborted();
      if (!config || !policy || dispatchCtx.dispatchSeq === undefined) return {allow:false, reason:'Worker approval has no bound dispatch or policy.'};
      const callId = ToolCallId(randomUUID());
      const exec: ReviewAction = {agent, callId, signal, name:'external_worker_action', arguments:{
        worker:{workerId:row.workerId, label:row.label, runtime:row.runtime}, delegation, tool:action.name, input:action.input,
      }};
      let decision: PreToolDecision = {kind:'ask', reason:'Worker requested permission.'};
      if (row.runtime === 'antigravity') {
        if (policy.dangerouslySkipPermissions) decision = {kind:'allow'};
        else if (policy.enabled) {
          const before = JSON.stringify(retainInstructions(agent, [], owner));
          decision = await this.classifyAction(exec, config, undefined, async (reason, source) =>
            source === 'worker_evidence_changed' && !dispatchCtx.interactive ? {kind:'deny', reason} : {kind:'ask', reason}, () => {
            if (JSON.stringify(retainInstructions(agent, [], owner)) !== before)
              throw new Error('Root human evidence changed during worker review');
          });
        }
      }
      signal.throwIfAborted();
      if (decision.kind === 'ask') {
        if (dispatchCtx.interactive) return ask(callId, action.name, action.summary, decision.reason ?? 'Permission required', signal, policy.askTimeoutSec);
        const allow = !dispatchCtx.externalEvent && policy.unattendedFallback === 'allow';
        await this.record(exec, dispatchCtx.externalEvent ? 'external_event' : 'unattended', allow ? 'allow' : 'deny', decision.reason ?? '', policy);
        return {allow, reason: dispatchCtx.externalEvent ? 'External event turn fail-closed: denied.' : `Unattended fallback: ${allow ? 'allowed once' : 'denied'}.`, report:true};
      }
      return {allow:decision.kind === 'allow', reason:decision.kind === 'deny' ? decision.reason ?? 'Worker action denied.' : decision.kind,
        report:!dispatchCtx.interactive};
    };
  }

  /** Review one nano-tools plugin call from an external CLI worker against the frozen dispatch context. */
  async reviewWorkerPluginCall(
    dispatchCtx: WorkerDispatchContext,
    toolName: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<{ allow: boolean; reason: string }> {
    signal.throwIfAborted();
    const { agent, row } = dispatchCtx;
    const config = this.config(agent);
    const policy = config?.approval;
    if (!config || !policy || dispatchCtx.dispatchSeq === undefined) {
      return { allow: false, reason: 'Worker plugin approval has no bound dispatch or policy.' };
    }
    const callId = ToolCallId(randomUUID());
    const exec: ReviewAction = {
      agent,
      callId,
      signal,
      name: 'external_worker_action',
      arguments: {
        worker: { workerId: row.workerId, label: row.label, runtime: row.runtime },
        delegation: {
          root: agent.id,
          turn: dispatchCtx.dispatchTurn,
          dispatchCallId: dispatchCtx.dispatchCallId,
          assignment: dispatchCtx.assignment,
          humanEvidence: dispatchCtx.humanEvidence,
        },
        tool: toolName,
        input: args,
      },
    };
    if (policy.dangerouslySkipPermissions) {
      await this.record(exec, 'explicit_skip', 'allow', '', policy);
      return { allow: true, reason: 'explicit_skip' };
    }
    if (policy.alwaysAllowTools.includes(toolName)) {
      await this.record(exec, 'safe_tool', 'allow', '', policy);
      return { allow: true, reason: 'safe_tool' };
    }
    let decision: PreToolDecision = { kind: 'ask', reason: `Permission required for plugin tool ${toolName}.` };
    if (policy.enabled) {
      const owner = config.personal?.ownerId;
      const before = JSON.stringify(retainInstructions(agent, [], owner));
      decision = await this.classifyAction(
        exec,
        config,
        undefined,
        async (reason, source) =>
          source === 'worker_evidence_changed' && !dispatchCtx.interactive ? { kind: 'deny', reason } : { kind: 'ask', reason },
        () => {
          if (JSON.stringify(retainInstructions(agent, [], owner)) !== before) {
            throw new Error('Root human evidence changed during worker review');
          }
        },
        true,
      );
    }
    signal.throwIfAborted();
    if (decision.kind === 'ask') {
      if (dispatchCtx.interactive) {
        return dispatchCtx.ask(
          callId,
          toolName,
          { tool: toolName, arguments: args },
          decision.reason ?? 'Permission required',
          signal,
          policy.askTimeoutSec,
        );
      }
      const allow = !dispatchCtx.externalEvent && policy.unattendedFallback === 'allow';
      await this.record(exec, dispatchCtx.externalEvent ? 'external_event' : 'unattended', allow ? 'allow' : 'deny', decision.reason ?? '', policy);
      return {
        allow,
        reason: dispatchCtx.externalEvent
          ? 'External event turn fail-closed: denied.'
          : `Unattended fallback: ${allow ? 'allowed once' : 'denied'}.`,
      };
    }
    return {
      allow: decision.kind === 'allow',
      reason: decision.kind === 'deny' ? decision.reason ?? 'Worker plugin action denied.' : decision.kind,
    };
  }

  private async classifyAction(exec: ReviewAction, config: AgentConfiguration, messageContext: MessageApprovalContext | undefined,
    escalate: (reason:string, source:string) => Promise<PreToolDecision>, checkWorkerEvidence?: () => void, includeRole = false): Promise<PreToolDecision> {
    const agent = exec.agent!;
    const policy = config.approval!;
    const header = agent.session.requestHeader();
    const reviewer = policy.reviewer ?? { provider: header?.config.provider ?? config.provider, model: header?.config.model ?? config.model };
    const started = Date.now();
    const unavailable = async (error: unknown, superseded?: number, source = 'classifier_unavailable'): Promise<PreToolDecision> => {
      if (exec.signal.aborted) return { kind: 'cancel' };
      const reason = `Automatic reviewer unavailable: ${String(error)}`;
      await this.record(exec, 'classifier_unavailable', 'no_verdict', reason, policy, { reviewer, elapsedMs: Date.now() - started }, superseded);
      // Provider errors can contain the request body. Only the audit needs that diagnostic.
      const cardReason = source === 'worker_evidence_changed' ? 'Root human evidence changed during worker review.'
        : checkWorkerEvidence ? 'The automatic reviewer could not decide this Worker request.' : reason;
      return escalate(cardReason, source);
    };
    let result: ApprovalReviewResult;
    try {
      const baseInherited = await this.inherited(agent.id, policy.rules === 'codex');
      const roleAgreement = (includeRole || (agent.session.header.origin !== 'subagent' && !checkWorkerEvidence))
        ? await this.readRole?.(config)
        : undefined;
      const inherited = roleAgreement
        ? [{ agent_instructions: { source: 'ROLE.md', role_agreement: roleAgreement } }, ...baseInherited]
        : baseInherited;
      const request = { exec, config, sources: this.sources, inherited, messageContext, reviewer, worker: !!checkWorkerEvidence };
      result = policy.rules === 'codex' ? await this.ctx.codexApproval.review(request)
        : policy.rules === 'cc' ? await this.ctx.ccApproval.review(request) : await classify(this.ctx, request);
    } catch (error) { return unavailable(error); }
    if (exec.signal.aborted) return { kind: 'cancel' };
    const { decision: verdict, usage, source, metadata } = result;
    const counts = await this.record(exec, source ?? (verdict.behavior === 'deny' ? 'classifier_block' : 'classifier_allow'), verdict.behavior, verdict.reason, policy,
      { reviewer, metadata, elapsedMs: Date.now() - started, ...(usage ? { usage } : {}) });
    if (exec.signal.aborted) return { kind: 'cancel' };
    // The audit write yields. Revalidate before publishing the gate result to native dispatch.
    try { checkWorkerEvidence?.(); } catch (error) { return unavailable(error, counts.index, 'worker_evidence_changed'); }
    try { result.assertCurrent?.(); } catch (error) { return unavailable(error, counts.index); }
    if (verdict.behavior === 'allow') return { kind: 'allow' };
    if (!checkWorkerEvidence && !['high', 'critical'].includes(verdict.risk ?? '') && (counts.consecutive >= policy.denyLimit || counts.total >= policy.totalDenyLimit)) return escalate(verdict.reason, 'classifier_block');
    const route = this.route(agent, config);
    return {
      kind: 'deny',
      reason: withNonInteractiveGuidance(verdict.reason, agent, route, !!checkWorkerEvidence),
      info: { name: 'NanoApprovalDenied', code: 'classifier_block', reason: verdict.reason },
    };
  }
}
