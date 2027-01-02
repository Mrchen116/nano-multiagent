import { isPaAutonomousRead } from '@nano/product-contracts/capabilities';
import { randomUUID } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools';
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import type {} from '@deepseek-ai/dsh-permission-presets';
import type {} from '@deepseek-ai/dsh-working-directory';
import { type ApprovalConfiguration, type MessageApprovalContext } from '@nano/product-contracts';
import type {} from '../product-bridge.js';
import type { AgentConfiguration } from '../index.js';
import { cordisInspectTools } from '../capabilities.js';
import { approvalDomain, type ApprovalAudit } from './audit.js';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import { ApprovalSources } from './sources.js';
import { retainInstructions } from './retained-instructions.js';
import type { ApprovalReviewResult, ReviewAction, ThreadReplyEvidence } from './types.js';
import { codexFileAllowed } from './file-approval.js';
import { classify } from './classifier.js';
import type {} from './cc.js';
import type {} from './codex.js';
import { contextTools } from '../agent-context.js';
import { normalizeMessageArguments, normalizeThreadReplyArguments } from '../message-arguments.js';
import type { CliWorkerOptions } from '../local-workers/drivers.js';
import type { WorkerRecord } from '../local-workers/manager.js';
import { isHumanSource, isRepresentedSource, isRestartContinuation } from '../input-source.js';
import { globalWorkRole, isOrdinaryChild } from '../child-role.js';
import type {} from '../computer/host.js';

declare module '@deepseek-ai/cordis' { interface Context { nanoApproval: NanoApproval } }
const safeTools = new Set(['read', 'read_image', 'glob', 'grep', 'web_search', 'skill', 'job_output', 'job_list', 'job_kill', 'subagent', 'delegate_worker', 'read_worker', 'subagent_fork', 'interrupt_agent', 'list_agents', 'wait_agent', 'structured_output', 'inbox', 'read_messages', 'search_messages', 'threads', 'download_attachment', 'thread_read', 'parent_report', 'thread_handback', 'memory', 'events', ...cordisInspectTools]);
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
  represented?: boolean;
  humanEvidence?: ReturnType<typeof retainInstructions>;
  ask: WorkerAskFn;
}

export type NanoApprovalOptions =
  | ((agent: Agent) => AgentConfiguration | undefined)
  | {
      configOf: (agent: Agent) => AgentConfiguration | undefined;
      readRole?: (config: AgentConfiguration) => Promise<string | undefined>;
      boundOwnerOf?: (agent: Agent) => string | undefined;
      boundOwnerIdsOf?: (agent: Agent) => readonly string[];
    };

/** Classify the latest root turn's dispatch attendance and provenance from durable session events. */
export function classifyDispatchTurn(agent: Agent): {
  dispatchTurn?: number;
  dispatchSeq?: number;
  externalEvent: boolean;
  unattended: boolean;
  interactive: boolean;
  represented?: boolean;
} {
  const events = agent.session.snapshotEvents();
  const dispatch = events.findLast(event => event.type === 'turn/start');
  const inputs = events.slice(dispatch ? events.lastIndexOf(dispatch) + 1 : events.length)
    .flatMap(event => event.type === 'user/message' ? [event.data.source] : []);
  const externalEvent = inputs.some(
    source =>
      source.kind === 'nano-system'
      && (source.channel === 'external_event' || source.channel === 'event-source-diagnostic'),
  );
  const unattended = externalEvent || inputs.some(source => isRestartContinuation(source) || source.kind === 'schedule' || source.kind === 'nano-system'
    && ['heartbeat', 'proactive_review', 'proactive_nightly'].includes(source.channel));
  const represented = !unattended && inputs.some(source => isRepresentedSource(source));
  const interactive = !unattended && inputs.some(source => isHumanSource(source) ||
    source.kind === 'nano-system' && ['inbox', 'task-notice'].includes(source.channel));
  return {
    ...(dispatch?.data.turn !== undefined ? { dispatchTurn: dispatch.data.turn } : {}),
    ...(dispatch?.seq !== undefined ? { dispatchSeq: dispatch.seq } : {}),
    externalEvent,
    unattended,
    interactive,
    ...(represented ? { represented: true } : {}),
  };
}

const CIRCUIT_BREAKER_CONSECUTIVE_LIMIT = 3;
const CIRCUIT_BREAKER_RECENT_LIMIT = 10;
const CIRCUIT_BREAKER_WINDOW_SIZE = 50;

interface TurnCircuitState {
  consecutive: number;
  recent: boolean[];
  tripped: boolean;
  lastReason: string;
}

/** One automatic reviewer; native dispatch, approval audit and cancellation stay native. */
export class NanoApproval extends Service {
  static inject = ['tools', 'approval', 'permissionPresets', 'llm', 'agents', 'storageDomain', 'nanoProduct', 'ccApproval', 'codexApproval', 'workingDirectory'];
  private readonly audit: Promise<Domain<typeof approvalDomain>>;
  private readonly epoch = randomUUID();
  private readonly configOf: (agent: Agent) => AgentConfiguration | undefined;
  private readonly readRole?: (config: AgentConfiguration) => Promise<string | undefined>;
  private readonly boundOwnerOf?: (agent: Agent) => string | undefined;
  private readonly boundOwnerIdsOf?: (agent: Agent) => readonly string[];
  private readonly circuitStates = new Map<string, TurnCircuitState>();
  private readonly agentTurnKeys = new Map<string, string>();
  private readonly turnApproval = new Map<string, { turnSeq: number; approval: ApprovalConfiguration }>();
  readonly sources: ApprovalSources;
  constructor(ctx: Context, options: NanoApprovalOptions) {
    super(ctx, 'nanoApproval');
    if (typeof options === 'function') {
      this.configOf = options;
    } else {
      this.configOf = options.configOf;
      this.readRole = options.readRole;
      this.boundOwnerOf = options.boundOwnerOf;
      this.boundOwnerIdsOf = options.boundOwnerIdsOf;
    }
    this.sources = new ApprovalSources(agent => Boolean(this.configOf(agent)?.personal));
    this.audit = ctx.storageDomain.open(approvalDomain);
    ctx.effect(() => async () => { await (await this.audit).close(); });
    ctx.permissionPresets.registerAuto(() => {});
    ctx.on('tools/pre-execute', (exec, next) => this.review(exec, next), { prepend: true });
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/start' && event.type !== 'turn/end') return;
      const agent = ctx.agents.get(session.id);
      if (!agent) return;
      const cfg = this.config(agent);
      if (event.type === 'turn/start') {
        if (cfg?.approval) {
          this.syncSessionPreset(agent, cfg);
          this.turnApproval.set(agent.id, { turnSeq: event.seq, approval: { ...cfg.approval } });
        }
      } else {
        this.turnApproval.delete(agent.id);
        if (cfg?.approval) this.syncSessionPreset(agent, cfg);
      }
    });
    ctx.on('agent/disposed', ({ agent }) => {
      this.sources.release(agent.id);
      this.turnApproval.delete(agent.id);
      this.clearCircuitForAgent(agent.id);
    });
    ctx.on('approval/request', async (request, next) => {
      const outcome = await next();
      if (outcome === 'allowed-once' && request.callId && this.config(request.agent)?.approval) {
        this.recordCircuitAllow(this.resolveCircuitScopeKey(request.agent));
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
        codexEntries: [...await this.inherited(parent.id, true), ...retainInstructions(parent, [], this.config(parent)?.personal?.ownerId).units.map(retained_instruction=>({retained_instruction})), ...await this.sources.history(parent, undefined, this.config(parent)?.mode !== 'global', { toolResults: true, fullAssistant: true, filterNoise: true })] });
    }
    this.syncSessionPreset(agent, config);
  }
  /** Synchronize DSH permission preset and approval override with the Agent's active approval config. */
  syncSessionPreset(agent: Agent, config: AgentConfiguration): void {
    if (!config.approval) return;
    if (config.approval.rules !== 'codex') {
      void this.ctx.codexApproval?.release?.(agent.id);
    }
    if (config.approval.enabled || config.approval.localFullAuto || config.approval.dangerouslySkipPermissions) {
      this.ctx.permissionPresets.set?.(agent.session, 'auto');
    } else if (typeof this.ctx.permissionPresets.catalog === 'function') {
      const cat = this.ctx.permissionPresets.catalog();
      const nonAuto = cat.defaultPreset !== 'auto'
        ? cat.defaultPreset
        : cat.defaultOptions.find(option => option.value !== 'auto')?.value;
      if (nonAuto) this.ctx.permissionPresets.set?.(agent.session, nonAuto);
    }
    // Auto selects ask as a preset side effect; restore the native delegation boundary afterward.
    const approvalPolicy = agent.session.header.origin === 'subagent' ? 'never' : 'ask';
    if (this.ctx.approval.overrideOf(agent.session) !== approvalPolicy) setApprovalPolicy(agent.session, approvalPolicy);
  }
  private effectivePolicy(agent: Agent, config: AgentConfiguration): ApprovalConfiguration | undefined {
    if (!config.approval) return undefined;
    const events = agent.session.snapshotEvents();
    const lastStart = events.findLast(event => event.type === 'turn/start');
    const lastEnd = events.findLast(event => event.type === 'turn/end');
    if (lastStart && (!lastEnd || lastEnd.seq < lastStart.seq)) {
      const existing = this.turnApproval.get(agent.id);
      if (existing && existing.turnSeq === lastStart.seq) return existing.approval;
      const frozen = { ...config.approval };
      this.turnApproval.set(agent.id, { turnSeq: lastStart.seq, approval: frozen });
      return frozen;
    }
    return config.approval;
  }
  /** Determine whether a Global/PA session in DSH `ask` mode is handling an interactive owner-direct turn. */
  isGlobalAskOwnerDirectTurn(agent: Agent, config: AgentConfiguration): boolean {
    if (agent.session.header.origin === 'subagent') return false;
    if (config.mode !== 'global') return false;
    const policy = this.effectivePolicy(agent, config);
    if (!policy || policy.enabled !== false) return false;
    if (this.isExternalEventTurn(agent)) return false;
    const events = agent.session.snapshotEvents();
    const start = events.findLast(event => event.type === 'turn/start')?.seq ?? -1;
    const userMessages = events
      .filter(event => event.seq > start && event.type === 'user/message')
      .map(event => event.data as UserMessage);
    if (userMessages.some(input =>
      isRestartContinuation(input.source)
      || input.source?.kind === 'schedule'
      || (input.source?.kind === 'nano-system'
        && ['schedule', 'heartbeat', 'proactive_review', 'proactive_nightly', 'external_event', 'event-source-diagnostic'].includes(String(input.source.channel))),
    )) return false;
    if (config.personal) {
      const participantInputs = this.sources.humanInputs(agent, { personal: true, participantInboxOnly: true });
      if (participantInputs.some(input => input.sender?.is_owner === true && !input.pa_agent_id)) {
        return true;
      }
      return userMessages.some(input =>
        isHumanSource(input.source)
        && !(input.source as { pa_agent_id?: unknown }).pa_agent_id
        && (input.source as { sender?: { is_owner?: unknown } }).sender?.is_owner === true,
      );
    }
    const ownerIds = new Set(
      this.boundOwnerIdsOf?.(agent)
      ?? (this.boundOwnerOf?.(agent) ? [this.boundOwnerOf(agent)!] : []),
    );
    if (ownerIds.size === 0) return false;
    const liveInputs = this.sources.humanInputs(agent, { personal: false });
    return liveInputs.some(input => {
      if (input.pa_agent_id) return false;
      if (input.sender?.type !== 'user') return false;
      const senderId = typeof input.sender.id === 'string' ? input.sender.id : undefined;
      const senderUserId = typeof input.sender.user_id === 'string' ? input.sender.user_id : undefined;
      return Boolean((senderId && ownerIds.has(senderId)) || (senderUserId && ownerIds.has(senderUserId)));
    });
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
      return source?.kind === 'nano-system'
        && (String(source.channel) === 'external_event' || String(source.channel) === 'event-source-diagnostic');
    });
  }
  private route(agent: Agent, config: AgentConfiguration): 'interactive' | 'unattended' | 'return_to_agent' {
    if (agent.session.header.origin === 'subagent') return 'return_to_agent';
    const events = agent.session.snapshotEvents(); const start = events.findLast(event => event.type === 'turn/start')?.seq ?? -1;
    const inputs = events.filter(event => event.seq > start && event.type === 'user/message').map(event => event.data as UserMessage);
    if (inputs.some(input => isRestartContinuation(input.source) || input.source?.kind === 'schedule' || input.source?.kind === 'nano-system' && ['schedule', 'heartbeat', 'proactive_review', 'proactive_nightly', 'external_event', 'event-source-diagnostic'].includes(String(input.source.channel)))) return 'unattended';
    if (config.mode === 'global') {
      return this.isGlobalAskOwnerDirectTurn(agent, config) ? 'interactive' : 'return_to_agent';
    }
    if (inputs.some(input =>
      isHumanSource(input.source)
      || input.source?.kind === 'nano-system' && input.source.channel === 'task-notice'
      || (input.source?.kind === 'nano-system'
        && String(input.source.channel) === 'credential-handoff'
        && (input.source as { credentialResume?: { status?: string } }).credentialResume?.status === 'authorized')
    )) return 'interactive';
    if (!config.personal && inputs.some(input => isRepresentedSource(input.source))) return 'return_to_agent';
    return 'unattended';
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
    const agent = exec.agent; const rawConfig = agent && this.config(agent); const policy = agent && rawConfig ? this.effectivePolicy(agent, rawConfig) : undefined;
    const config = rawConfig && policy ? { ...rawConfig, approval: policy } : rawConfig;
    const allowInternalSend = !(config?.mode === 'global' && config.executionMode !== 'native' && !isOrdinaryChild(agent) && !globalWorkRole(agent, config));
    if (exec.name === 'send_user_message' || exec.name === 'send_message' && !(allowInternalSend && isInternalSendArgs(exec.arguments))) exec = {...exec, arguments:normalizeMessageArguments(exec.arguments, exec.name === 'send_message')};
    if (exec.name === 'thread_reply') exec = { ...exec, arguments: normalizeThreadReplyArguments(exec.arguments) };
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
        if (evidence.access !== 'review' && evidence.access !== 'foreground') {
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
      if (exec.name === 'read_handoff' || contextTools.has(exec.name)) return allow('internal_context');
      if (config.personal && ['personal_sources', 'crewden', 'agent_management', 'node_management', 'agent_creation'].includes(exec.name)) {
        const args = exec.arguments as { action?: unknown; source_message_id?: unknown };
        if (isPaAutonomousRead(exec.name, args?.action)) {
          const querySource = { personal_sources: 'owner_source_control', crewden: 'owner_crewden_query', agent_creation: 'owner_creation_query', agent_management: 'owner_agent_query', node_management: 'owner_node_query' };
          return allow(querySource[exec.name as keyof typeof querySource]);
        }
        const external = this.isExternalEventTurn(agent);
        if (external || this.route(agent, config) === 'unattended') {
          const name = external && exec.name === 'agent_management' ? 'agent_management_mutation' : exec.name;
          const reason = `${name}_forbidden_in_${external ? 'external_event' : 'unattended'}_turn`;
          await this.record(exec, external ? 'external_event' : 'management_unattended_fail_closed', 'deny', reason, policy);
          return { kind: 'deny', reason };
        }
        {
          // A Global turn can start from an observer wake. Only live participant Inbox reads carry a new mandate.
          const owner = this.sources.humanInputs(agent, { personal: true, participantInboxOnly: true })
            .some(input => input.id === args.source_message_id && input.sender?.is_owner === true && !input.pa_agent_id);
          if (!owner) {
            const reason = exec.name+' writes require source_message_id from this turn’s direct participant owner request.';
            await this.record(exec, 'missing_source_message', 'deny', reason, policy);
            return { kind: 'deny', reason };
          }
          if(exec.name==='crewden')return allow('owner_crewden_request');
        }
      }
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
        || policy.enabled && (['schedule_list', 'schedule_view', 'get_goal', 'todo_write'].includes(exec.name)
          || exec.name === 'skill_manage' && (exec.arguments as { action?: unknown }).action === 'list'
          || exec.name === 'task_graph' && ['list', 'get'].includes((exec.arguments as { action: string }).action)
          || exec.name === 'workflow' && ['list', 'read'].includes((exec.arguments as { action: string }).action))
        || !['bash', 'send_message', 'send_user_message', 'thread_reply', 'external_credential', 'dynamic_mcp', 'agent_management', 'node_management', 'agent_creation'].includes(exec.name)
          && !exec.name.startsWith('mcp__')
          && exec.name !== 'computer_use'
          && policy.alwaysAllowTools.includes(exec.name)
        || exec.name === 'send_message' && allowInternalSend && isInternalSendArgs(exec.arguments))) return allow('safe_tool');
      if (exec.name === 'thread_reply') {
        const workers = typeof this.ctx.get === 'function' ? this.ctx.get('nanoWorkers') : undefined;
        const threadTarget = workers?.getThreadTargetSync(agent.id);
        if (!threadTarget) {
          return { kind: 'deny', reason: 'thread_not_delegated: This worker no longer holds an active delegated thread.' };
        }
        const verdict = await this.reviewThreadReply(
          agent,
          agent.id,
          threadTarget,
          exec.arguments as Record<string, unknown>,
          exec.callId,
          exec.signal,
          workers?.getThreadDispatchSummarySync(agent.id),
        );
        return verdict.allow
          ? { kind: 'allow' }
          : { kind: 'deny', reason: verdict.reason, info: { name: 'NanoApprovalDenied', code: 'thread_reply_denied' } };
      }
      // The product reviews the exact external payload at commit; avoid a duplicate automatic verdict.
      if (config.personal && policy.enabled && ['send_message', 'send_user_message'].includes(exec.name)) return allow('product_disclosure_gate');
      const messageContext = exec.name === 'send_message'
        ? await this.ctx.nanoProduct.call('send_message.context', { target: (exec.arguments as { target?: unknown }).target }, exec) as MessageApprovalContext : undefined;
      if (messageContext?.recipient.kind === 'owner') return allow('owner_message');
      if (!policy.enabled) return finishComputerDecision(await this.escalate(exec, config, `Permission required for ${exec.name}`, 'manual_required'));
      // DSH `full-auto` (`localFullAuto`) sits strictly after all product-safety layers (PA governance,
      // event-source/credential/dynamic-MCP fail-closed, computer_use, thread_reply, send_message disclosure)
      // and explicitly blocks external-event turns and unattended fail-closed turns.
      if (
        policy.localFullAuto
        && exec.name !== 'computer_use'
        && exec.name !== 'send_message'
        && exec.name !== 'send_user_message'
        && exec.name !== 'thread_reply'
        && exec.name !== 'external_credential'
        && exec.name !== 'dynamic_mcp'
        && exec.name !== 'propose_event_source'
        && !exec.name.startsWith('mcp__')
        && !['personal_sources', 'crewden', 'agent_management', 'node_management', 'agent_creation'].includes(exec.name)
      ) {
        if (this.isExternalEventTurn(agent)) {
          await this.record(exec, 'external_event', 'deny', 'local_tool_forbidden_in_external_event_turn', policy);
          return finishComputerDecision({
            kind: 'deny',
            reason: 'local_tool_forbidden_in_external_event_turn',
            info: { name: 'NanoApprovalDenied', code: 'external_event' },
          });
        }
        const currentRoute = this.route(agent, config);
        if (currentRoute !== 'unattended' || policy.unattendedFallback === 'allow') {
          return allow('local_full_auto');
        }
      }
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

  /**
   * Review a delegated worker's thread_reply consistently across DSH and external CLI runtimes.
   *
   * Owner 1:1 DMs (Global owner DM and PA owner DM) bypass the LLM classifier with zero latency.
   * Non-owner group/DM replies on Global agents fail closed when automatic approval is off and
   * run through the outbound classifier with authentic bounded thread messages when enabled.
   */
  async reviewThreadReply(
    actor: Agent,
    workerId: string,
    threadTarget: string,
    normalizedArgs: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
    dispatchSummary?: string,
  ): Promise<{ allow: boolean; reason: string }> {
    signal.throwIfAborted();
    const config = this.config(actor);
    const policy = config?.approval;
    if (!config || !policy) return { allow: false, reason: 'No active host approval policy for thread_reply.' };
    const exec: ReviewAction = {
      agent: actor,
      callId: ToolCallId(callId),
      signal,
      name: 'thread_reply',
      arguments: normalizedArgs,
    };
    if (policy.dangerouslySkipPermissions) {
      await this.record(exec, 'explicit_skip', 'allow', '', policy);
      return { allow: true, reason: '' };
    }
    const messageContext = await this.ctx.nanoProduct.call(
      'send_message.context',
      { target: threadTarget },
      { agent: actor, callId: ToolCallId(callId), signal },
    ) as MessageApprovalContext;
    if (messageContext?.recipient.kind === 'owner') {
      await this.record(exec, 'owner_message', 'allow', '', policy);
      return { allow: true, reason: '' };
    }
    if (!policy.enabled) {
      const reason = 'Permission required for thread_reply to a non-owner conversation (manual_required).';
      await this.record(exec, 'manual_required', 'deny', reason, policy);
      return { allow: false, reason };
    }
    const rawEvidence = await this.ctx.nanoProduct.call(
      'worker.thread.reply.evidence',
      { worker_id: workerId },
      { agent: actor, callId: ToolCallId(callId), signal },
    ) as {
      thread_target: string;
      conversation_id: string;
      conversation_name?: string;
      conversation_type?: string;
      bound_administrator?: string;
      recent_messages: ThreadReplyEvidence['recentMessages'];
    };
    const boundAdmin = rawEvidence.bound_administrator ?? this.boundOwnerOf?.(actor);
    const threadReplyEvidence: ThreadReplyEvidence = {
      threadTarget: rawEvidence.thread_target,
      conversationId: rawEvidence.conversation_id,
      ...(rawEvidence.conversation_name ? { conversationName: rawEvidence.conversation_name } : {}),
      ...(rawEvidence.conversation_type ? { conversationType: rawEvidence.conversation_type } : {}),
      ...(dispatchSummary ? { dispatchSummary } : {}),
      ...(boundAdmin ? { boundAdministrator: boundAdmin } : {}),
      recentMessages: rawEvidence.recent_messages,
    };
    const decision = await this.classifyAction(
      exec,
      config,
      messageContext,
      async (reason, source) => ({
        kind: 'deny',
        reason,
        info: { name: 'NanoApprovalDenied', code: source },
      }),
      undefined,
      false,
      threadReplyEvidence,
    );
    if (decision.kind === 'allow') return { allow: true, reason: '' };
    return { allow: false, reason: decision.kind === 'deny' ? (decision.reason ?? 'thread_reply denied by approval policy.') : 'thread_reply cancelled.' };
  }

  /** Freeze the dispatch turn's attendance, provenance and approval callback for an external worker activation. */
  createWorkerDispatchContext(
    agent: Agent,
    row: WorkerRecord,
    assignment: string,
    dispatchCallId: string,
    ask: WorkerAskFn,
    frozenDispatch?: {
      dispatchCallId: string;
      dispatchTurn?: number;
      dispatchSeq?: number;
      assignment: string;
      interactive: boolean;
      externalEvent: boolean;
      unattended: boolean;
    },
  ): WorkerDispatchContext {
    if (frozenDispatch) {
      const config = this.config(agent);
      const owner = config?.personal?.ownerId;
      return {
        agent,
        row,
        assignment: frozenDispatch.assignment,
        dispatchCallId: frozenDispatch.dispatchCallId,
        dispatchTurn: frozenDispatch.dispatchTurn,
        dispatchSeq: frozenDispatch.dispatchSeq ?? 0,
        externalEvent: frozenDispatch.externalEvent,
        unattended: frozenDispatch.unattended,
        interactive: frozenDispatch.interactive,
        humanEvidence: frozenDispatch.dispatchSeq !== undefined ? retainInstructions(agent, [], owner, frozenDispatch.dispatchSeq) : undefined,
        ask,
      };
    }
    const config = this.config(agent);
    const classified = classifyDispatchTurn(agent);
    const owner = config?.personal?.ownerId;
    return {
      agent,
      row,
      assignment,
      dispatchCallId,
      dispatchTurn: classified.dispatchTurn,
      dispatchSeq: classified.dispatchSeq,
      externalEvent: classified.externalEvent,
      unattended: classified.unattended,
      interactive: classified.interactive,
      ...(classified.represented ? { represented: true } : {}),
      humanEvidence: classified.dispatchSeq !== undefined ? retainInstructions(agent, [], owner, classified.dispatchSeq) : undefined,
      ask,
    };
  }

  /** Bind an external process to its dispatch evidence and attendance, even after the root goes idle. */
  bindWorker(
    agent: Agent,
    row: WorkerRecord,
    assignment: string,
    dispatchCallId: string,
    ask: WorkerAskFn,
    frozenDispatch?: Parameters<NanoApproval['createWorkerDispatchContext']>[5],
  ): NonNullable<CliWorkerOptions['onPermission']> {
    const dispatchCtx = this.createWorkerDispatchContext(agent, row, assignment, dispatchCallId, ask, frozenDispatch);
    const config = this.config(agent);
    const policy = config?.approval;

    return async (action, signal) => {
      signal.throwIfAborted();
      if (!config || !policy || dispatchCtx.dispatchSeq === undefined) return {allow:false, reason:'Worker approval has no bound dispatch or policy.'};
      const callId = ToolCallId(randomUUID());
      const exec: ReviewAction = {agent, callId, signal, name:'external_worker_action', arguments:{
        worker:{workerId:row.workerId, label:row.label, runtime:row.runtime}, tool:action.name, input:action.input,
      }};
      const reason = 'Worker requested permission.';
      signal.throwIfAborted();
      if (dispatchCtx.interactive) {
        return await ask(callId, action.name, action.summary, reason, signal, policy.askTimeoutSec);
      }
      const allow = !dispatchCtx.externalEvent && !dispatchCtx.represented && policy.unattendedFallback === 'allow';
      await this.record(exec, dispatchCtx.externalEvent ? 'external_event' : dispatchCtx.represented ? 'return_to_agent' : 'unattended', allow ? 'allow' : 'deny', reason, policy);
      return {allow, reason: dispatchCtx.externalEvent ? 'External event turn fail-closed: denied.' : dispatchCtx.represented ? 'Requires direct confirmation from the represented user.' : `Unattended fallback: ${allow ? 'allowed once' : 'denied'}.`, report:true};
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
    const workerScopeKey = `worker:${row.workerId}:${dispatchCtx.dispatchCallId}`;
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
        undefined,
        workerScopeKey,
      );
    }
    signal.throwIfAborted();
    if (decision.kind === 'ask') {
      if (dispatchCtx.interactive) {
        const humanResult = await dispatchCtx.ask(
          callId,
          toolName,
          { tool: toolName, arguments: args },
          decision.reason ?? 'Permission required',
          signal,
          policy.askTimeoutSec,
        );
        if (humanResult.allow) this.recordCircuitAllow(workerScopeKey);
        return humanResult;
      }
      const allow = !dispatchCtx.externalEvent && !dispatchCtx.represented && policy.unattendedFallback === 'allow';
      await this.record(exec, dispatchCtx.externalEvent ? 'external_event' : dispatchCtx.represented ? 'return_to_agent' : 'unattended', allow ? 'allow' : 'deny', decision.reason ?? '', policy);
      return {
        allow,
        reason: dispatchCtx.externalEvent
          ? 'External event turn fail-closed: denied.'
          : dispatchCtx.represented
            ? (decision.reason ?? 'Requires direct confirmation from the represented user.')
            : `Unattended fallback: ${allow ? 'allowed once' : 'denied'}.`,
      };
    }
    return {
      allow: decision.kind === 'allow',
      reason: decision.kind === 'deny' ? decision.reason ?? 'Worker plugin action denied.' : decision.kind,
    };
  }

  private resolveCircuitScopeKey(agent: Agent, workerScopeKey?: string): string {
    if (workerScopeKey) return workerScopeKey;
    const turn = agent.session.snapshotEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0;
    const key = `session:${agent.id}:turn:${turn}`;
    const prev = this.agentTurnKeys.get(agent.id);
    if (prev && prev !== key) {
      this.circuitStates.delete(prev);
    }
    this.agentTurnKeys.set(agent.id, key);
    return key;
  }

  private clearCircuitForAgent(agentId: string): void {
    const prev = this.agentTurnKeys.get(agentId);
    if (prev) {
      this.circuitStates.delete(prev);
      this.agentTurnKeys.delete(agentId);
    }
    const prefix = `session:${agentId}:`;
    for (const key of this.circuitStates.keys()) {
      if (key.startsWith(prefix)) this.circuitStates.delete(key);
    }
  }

  private recordCircuitAllow(scopeKey: string): void {
    const state = this.circuitStates.get(scopeKey);
    if (!state) return;
    state.consecutive = 0;
    state.tripped = false;
    state.recent.push(false);
    if (state.recent.length > CIRCUIT_BREAKER_WINDOW_SIZE) state.recent.shift();
  }

  private recordCircuitDenial(scopeKey: string, reason: string): { tripped: boolean; consecutive: number; recentDenials: number } {
    let state = this.circuitStates.get(scopeKey);
    if (!state) {
      state = { consecutive: 0, recent: [], tripped: false, lastReason: reason };
      this.circuitStates.set(scopeKey, state);
    }
    state.consecutive += 1;
    state.lastReason = reason;
    state.recent.push(true);
    if (state.recent.length > CIRCUIT_BREAKER_WINDOW_SIZE) state.recent.shift();
    const recentDenials = state.recent.filter(Boolean).length;
    if (state.consecutive >= CIRCUIT_BREAKER_CONSECUTIVE_LIMIT || recentDenials >= CIRCUIT_BREAKER_RECENT_LIMIT) {
      state.tripped = true;
    }
    return { tripped: state.tripped, consecutive: state.consecutive, recentDenials };
  }

  private async classifyAction(exec: ReviewAction, config: AgentConfiguration, messageContext: MessageApprovalContext | undefined,
    escalate: (reason:string, source:string) => Promise<PreToolDecision>, checkWorkerEvidence?: () => void, includeRole = false, threadReplyEvidence?: ThreadReplyEvidence, workerScopeKey?: string): Promise<PreToolDecision> {
    const agent = exec.agent!;
    const policy = config.approval!;
    const route = this.route(agent, config);
    const scopeKey = policy.rules === 'codex' ? this.resolveCircuitScopeKey(agent, workerScopeKey) : undefined;
    if (scopeKey) {
      const existing = this.circuitStates.get(scopeKey);
      if (existing?.tripped) {
        const cbReason = `Codex approval circuit breaker tripped for this turn (${existing.consecutive} consecutive / ${existing.recent.filter(Boolean).length} recent denials). Stop retrying blocked actions and report the blocker to the user or parent.`;
        await this.record(exec, 'circuit_breaker_tripped', 'deny', cbReason, policy);
        return {
          kind: 'deny',
          reason: withNonInteractiveGuidance(cbReason, agent, route, !!checkWorkerEvidence),
          info: { name: 'NanoApprovalDenied', code: 'circuit_breaker_tripped', reason: cbReason },
        };
      }
    }
    const header = agent.session.requestHeader();
    const reviewer = policy.reviewer ?? { provider: header?.config.provider ?? config.provider, model: header?.config.model ?? config.model };
    const started = Date.now();
    const unavailable = async (error: unknown, superseded?: number, source = 'classifier_unavailable'): Promise<PreToolDecision> => {
      if (exec.signal.aborted) return { kind: 'cancel' };
      const reason = `Automatic reviewer unavailable: ${String(error)}`;
      // Non-policy unavailability never resets consecutive denials or counts as a policy verdict.
      await this.record(exec, 'classifier_unavailable', 'no_verdict', reason, policy, { reviewer, elapsedMs: Date.now() - started }, superseded);
      // Provider errors can contain the request body. Only the audit needs that diagnostic.
      const cardReason = source === 'worker_evidence_changed' ? 'Root human evidence changed during worker review.'
        : checkWorkerEvidence ? 'The automatic reviewer could not decide this Worker request.' : reason;
      return escalate(cardReason, source);
    };
    let result: ApprovalReviewResult;
    try {
      const baseInherited = await this.inherited(agent.id, policy.rules === 'codex');
      const roleAgreement = (includeRole || (agent.session.header.origin !== 'subagent' && !checkWorkerEvidence && !threadReplyEvidence))
        ? await this.readRole?.(config)
        : undefined;
      const boundOwner = this.boundOwnerOf?.(agent) ?? config.personal?.ownerId;
      const hostBindingInstruction = boundOwner
        ? [{
            agent_instructions: config.personal
              ? { source: 'Nano host binding', owner: boundOwner }
              : { source: 'Nano host binding', bound_administrator: boundOwner },
          }]
        : [];
      const roleInstruction = roleAgreement
        ? [{ agent_instructions: { source: 'ROLE.md', role_agreement: roleAgreement } }]
        : [];
      const inherited = [...hostBindingInstruction, ...roleInstruction, ...baseInherited];
      const request = { exec, config, sources: this.sources, inherited, messageContext, reviewer, worker: !!checkWorkerEvidence || !!threadReplyEvidence, ...(threadReplyEvidence ? { threadReplyEvidence } : {}) };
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
    if (verdict.behavior === 'allow') {
      if (scopeKey) this.recordCircuitAllow(scopeKey);
      return { kind: 'allow' };
    }
    const codexEscalatable = policy.rules === 'codex'
      ? route === 'interactive' && !checkWorkerEvidence && !threadReplyEvidence && !['high', 'critical'].includes(verdict.risk ?? '')
      : !checkWorkerEvidence && !['high', 'critical'].includes(verdict.risk ?? '');
    if (codexEscalatable && (counts.consecutive >= policy.denyLimit || counts.total >= policy.totalDenyLimit)) {
      return escalate(verdict.reason, 'classifier_block');
    }
    if (scopeKey && !codexEscalatable) {
      const cb = this.recordCircuitDenial(scopeKey, verdict.reason);
      if (cb.tripped) {
        const tripReason = `${verdict.reason}\nCodex approval circuit breaker tripped for this turn (${cb.consecutive} consecutive / ${cb.recentDenials} recent denials). Stop retrying blocked actions and report the blocker to the user or parent.`;
        await this.record(exec, 'circuit_breaker_tripped', 'deny', tripReason, policy, { reviewer, metadata });
        return {
          kind: 'deny',
          reason: withNonInteractiveGuidance(tripReason, agent, route, !!checkWorkerEvidence),
          info: { name: 'NanoApprovalDenied', code: 'circuit_breaker_tripped', reason: tripReason },
        };
      }
    }
    return {
      kind: 'deny',
      reason: withNonInteractiveGuidance(verdict.reason, agent, route, !!checkWorkerEvidence),
      info: { name: 'NanoApprovalDenied', code: 'classifier_block', reason: verdict.reason },
    };
  }
}
