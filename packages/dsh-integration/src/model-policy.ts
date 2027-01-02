import { restoreModelRoute } from './provider-profiles.js';
import { Service, type Context } from '@deepseek-ai/cordis';
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { CommandId } from '@deepseek-ai/dsh-commands';
import { defineDomain, domainTable, type Domain, type DomainSpec, type DomainTableSpec } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent';
import type { AgentConfiguration } from './index.js';
import { ModelFallback } from './model-fallback.js';
import type { NativeModelSetup } from './model-setup.js';
import type NanoCompaction from './compaction.js';

export interface ModelRoute { provider: string; model: string; reasoningEffort?: string; maxTokens?: number }
function toSelection(route: ModelRoute): ModelSelection {
  return {
    provider: route.provider,
    model: route.model,
    ...(route.reasoningEffort ? { reasoningEffort: ReasoningEffortId(route.reasoningEffort) } : {}),
  };
}
function sameSelection(left: Readonly<ModelSelection> | undefined, right: Readonly<ModelSelection>): boolean {
  return left !== undefined &&
    left.provider === right.provider &&
    left.model === right.model &&
    (left.reasoningEffort ?? undefined) === (right.reasoningEffort ?? undefined);
}
interface Selection { revision: string; chain?: string; selected?: ModelRoute; effort?: string; retiredEffort?: string; ultracode?: boolean; sticky?: ModelRoute }
const commandIdentity = {sessionId: z.string(), action: z.string(), argument: z.string()};
const commandSchema = z.discriminatedUnion('status', [
  z.object({...commandIdentity, status: z.literal('pending')}),
  z.object({...commandIdentity, status: z.literal('completed'), text: z.string(), success: z.boolean().optional()}),
]);
type Command = z.infer<typeof commandSchema>;
type CompletedCommand = Extract<Command, {status: 'completed'}>;
interface ModelDomain extends DomainSpec { tables: { sessions: DomainTableSpec<string, Selection>; commands: DomainTableSpec<string, Command> } }
const routeSchema = z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string().optional(), maxTokens: z.number().optional() });
export const modelDomain: ModelDomain = defineDomain({ name: 'nano_model', version: 1, layout: 'per-record', tables: {
  sessions: domainTable(z.object({ revision: z.string(), chain: z.string().optional(), selected: routeSchema.optional(), effort: z.string().optional(), retiredEffort: z.string().optional(), ultracode: z.boolean().optional(), sticky: routeSchema.optional() })),
  commands: domainTable(commandSchema),
} });
const chain = (config: AgentConfiguration) => JSON.stringify([config.provider, config.model, config.modelFallbacks ?? []]);
const key = (value: string) => Buffer.from(value).toString('base64url');
declare module '@deepseek-ai/cordis' { interface Context { nanoModels: ModelPolicy } }

/** One model authority couples prompt assembly, requests and session commands. */
export class ModelPolicy extends Service {
  static inject = ['llm', 'storageDomain', 'systemPrompt', 'compaction', 'sessions', 'tools'];
  readonly fallback: ModelFallback;
  private readonly state: Promise<Domain<ModelDomain>>;
  private readonly selections = new Map<string, Selection>();
  private readonly commands = new Map<string, { task: Promise<CompletedCommand>; sessionId: string; abort: AbortController }>();
  private readonly configs = new Map<string, AgentConfiguration>();
  private readonly host: Context;
  constructor(ctx: Context, private readonly options: { setup: () => NativeModelSetup; check: (agent: Agent, run: import('./model-fallback.js').ModelRun) => Promise<{ published: boolean }>; notify: (sessionId: string) => void }) {
    super(ctx, 'nanoModels'); this.host = ctx; this.state = ctx.storageDomain.open(modelDomain);
    this.fallback = new ModelFallback(ctx, {
      route: agent => this.route(agent),
      select: (agent, route) => { this.selections.get(agent.id)!.selected = route; this.syncTree(agent.id); },
      sticky: async (agent, route) => {
        const selection = this.selections.get(agent.id)!;
        selection.sticky = route; delete selection.effort; delete selection.selected;
        await (await this.state).table('sessions').put(key(agent.id), selection);
        this.syncTree(agent.id);
      },
      ...options,
    });
    ctx.effect(() => async () => { await this.stop(); await (await this.state).close(); });
  }
  /** Pending between-turn commands and fallback work block a safe update. */
  get busy(): boolean { return this.commands.size > 0 || this.fallback.busy; }
  private mappedEffort(route: ModelRoute): string | undefined {
    if (!route.reasoningEffort) return undefined;
    const map = this.options.setup().effortMap(route.provider, route.model);
    if (!map) return route.reasoningEffort;
    // Preserve an unsupported persisted effort here without throwing or silently substituting
    // so session attach, pending replay, and providersChanged stay isolated; agent/request rejects actual turns.
    return Object.hasOwn(map, route.reasoningEffort) ? map[route.reasoningEffort] : route.reasoningEffort;
  }
  private syncAgentRoute(agent: Agent): void {
    if (!this.configs.has(agent.id)) return;
    const route = this.route(agent);
    const desired = toSelection({...route, reasoningEffort: this.mappedEffort(route)});
    if (sameSelection(agent.model.current(), desired)) return;
    try {
      agent.model.select(desired);
    } catch {
      queueMicrotask(() => {
        if (this.host.agents.get(agent.id) === agent) this.syncAgentRoute(agent);
      });
    }
  }
  private belongsToAncestor(agent: Agent, ancestorId: string): boolean {
    const seen = new Set<string>();
    let current = agent.session.header.origin === 'subagent' ? agent.session.header.parentSession : undefined;
    while (current && !seen.has(current)) {
      if (current === ancestorId) return true;
      seen.add(current);
      const parent = this.host.sessions.get(current);
      current = parent?.header.origin === 'subagent' ? parent.header.parentSession : undefined;
    }
    return false;
  }
  private syncTree(rootOrParentId: string): void {
    const root = this.host.agents.get(rootOrParentId as Agent['id']);
    if (root) this.syncAgentRoute(root);
    for (const candidate of this.host.agents.list()) {
      const childConfig = this.configs.get(candidate.id);
      if (!childConfig || childConfig.modelRouteFrozen || !this.belongsToAncestor(candidate, rootOrParentId)) continue;
      if (candidate.status === 'idle') this.syncAgentRoute(candidate);
      else void candidate.whenIdle().then(() => { if (this.host.agents.get(candidate.id) === candidate) this.syncAgentRoute(candidate); });
    }
  }
  /** A branch captures the session's temporary choice as its own route default. */
  async restoreBranchEffort(config: AgentConfiguration, desired: AgentConfiguration): Promise<string | undefined> {
    if (!config.reasoningEffort || (config.provider === desired.provider && config.model === desired.model &&
        config.reasoningEffort === desired.reasoningEffort)) return;
    const info = await this.host.llm.resolveModelInfo(config.provider, config.model);
    const allowed = this.allowedEfforts(config, info);
    if (allowed.includes(config.reasoningEffort)) return;
    const retired = config.reasoningEffort;
    const preferred = [desired, ...desired.modelFallbacks ?? []].find(route =>
      route.provider === config.provider && route.model === config.model)?.reasoningEffort;
    if (preferred && allowed.includes(preferred)) config.reasoningEffort = preferred;
    else delete config.reasoningEffort;
    return retired;
  }

  async attach(agent: Agent, config: AgentConfiguration, legacyDeepSeek = false, retiredEffort?: string) {
    this.configs.set(agent.id, config);
    const saved = (await this.state).table('sessions').get(key(agent.id));
    let selection = saved ?? { revision: config.revision, chain: chain(config) };
    // The provider rename changes the serialized chain without an Agent edit.
    // Rebase its identity before revalidating the effort on the sticky route.
    if (!selection.chain || (legacyDeepSeek && selection.revision === config.revision)) selection.chain = chain(config);
    if (selection.sticky) selection.sticky = restoreModelRoute(selection.sticky, legacyDeepSeek);
    delete selection.selected;
    // A service edit may narrow the native model's choices without an Agent
    // revision. Recheck a temporary /effort separately from the saved default.
    if (selection.revision !== config.revision || selection.effort || selection.sticky?.reasoningEffort) {
      selection = await this.revised(selection, config);
    }
    if (retiredEffort && !selection.effort) selection.retiredEffort ??= retiredEffort;
    if (selection.retiredEffort) await (await this.state).table('sessions').put(key(agent.id), selection);
    this.selections.set(agent.id, selection);
    await this.fallback.attach(agent, config);
    this.syncAgentRoute(agent);
    agent.ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const route = context.modelSelection ?? toSelection(this.route(agent));
      const assembly = await next();
      return { ...assembly, variables: { ...assembly.variables, provider: route.provider, model: route.model } };
    }, { prepend: true });
    agent.ctx.on('agent/request', async ({signal}, next) => {
      const route = this.route(agent);
      const request = await next();
      let modelInfo: Awaited<ReturnType<Context['llm']['resolveModelInfo']>> | undefined;
      const resolveInfo = async () => (modelInfo ??= await this.host.llm.resolveModelInfo(request.provider, request.model, signal));
      if (route.reasoningEffort && request.provider === route.provider && request.model === route.model) {
        const info = await resolveInfo();
        const allowed = this.allowedEfforts(route, info);
        if (!allowed.includes(route.reasoningEffort)) {
          throw new Error(`Unsupported reasoning effort "${route.reasoningEffort}" for ${route.provider}/${route.model}`);
        }
      }
      // DSH seeds later steps from the previous request header, including our
      // old cap. Only the caller's own budget may constrain a raised limit.
      const callerLimit = request.maxTokens === agent.session.requestHeader()?.config.maxTokens
        ? agent.options.maxTokens : request.maxTokens;
      const limit = this.options.setup().replyLimit(request.provider, request.model);
      if (limit !== undefined) {
        // Bound the actual route, including a sticky fallback or child. The
        // adapter owns the context window and may have lowered its output cap.
        const info = await resolveInfo();
        return {...request, maxTokens: Math.min(limit, info.defaultMaxTokens ?? limit,
          callerLimit ?? limit, route.maxTokens ?? limit)};
      }
      if (agent.session.header.origin === 'subagent' && callerLimit !== undefined) return { ...request, maxTokens: callerLimit };
      if (route.maxTokens === undefined) {
        const { maxTokens: _removed, ...rest } = request;
        return rest;
      }
      return { ...request, maxTokens: route.maxTokens };
    }, { prepend: true });
    // Register withdrawal filtering before installModelSelection so prepend order
    // keeps ModelPolicy inner and rejects withdrawn fallback turns before any switch notice.
    agent.ctx.on('agent/pre-step', async ({turn}, next) => {
      const decision = await next(); if (decision.kind === 'reject') return decision;
      await this.fallback.checkpoint();
      const messages = this.fallback.allowed(agent, decision.messages).filter(message => message.source.kind !== 'model-selection');
      if (decision.messages.length && !messages.length) return { kind: 'reject' };
      const current = this.selections.get(agent.id);
      if (current?.retiredEffort) {
        await this.fallback.recordEffortReset(agent.id, turn, current.retiredEffort, this.route(agent).reasoningEffort);
        delete current.retiredEffort;
        await (await this.state).table('sessions').put(key(agent.id), current);
      }
      return { ...decision, messages };
    }, { prepend: true });
    installModelSelection(agent.ctx);
    agent.ctx.effect(() => () => { this.configs.delete(agent.id); this.selections.delete(agent.id); });
  }
  ultracode(agent: Agent) { return !!this.selections.get(agent.id)?.ultracode && !!this.host.tools.get('workflow',agent); }
  route(agent: Agent): ModelRoute {
    const config = this.configs.get(agent.id)!;
    let selection = this.selections.get(agent.id)!;
    if (selection.revision !== config.revision) { selection = { revision: config.revision, effort: selection.effort }; this.selections.set(agent.id, selection); }
    const parent = agent.session.header.origin === 'subagent' && agent.session.header.parentSession;
    const inherited = !config.modelRouteFrozen && parent && this.host.agents.get(parent);
    const route = selection.selected ?? selection.sticky ?? (inherited && this.configs.has(inherited.id) ? this.route(inherited) : config);
    return { provider: route.provider, model: route.model, reasoningEffort: selection.selected ? route.reasoningEffort : selection.effort ?? route.reasoningEffort, maxTokens: route.maxTokens };
  }
  private allowedEfforts(route: ModelRoute, info: Awaited<ReturnType<Context['llm']['resolveModelInfo']>>) {
    const supported = info.reasoning?.efforts.map(effort => String(effort.id)) ?? [];
    const overrides = this.options.setup().effortMap(route.provider, route.model);
    return overrides ? Object.keys(overrides).filter(level => supported.includes(overrides[level]!)) : supported;
  }
  private async revised(selection: Selection, config: AgentConfiguration): Promise<Selection> {
    let sticky = selection.chain === chain(config) ? selection.sticky : undefined;
    const route = sticky ?? config;
    const info = await this.host.llm.resolveModelInfo(route.provider, route.model);
    const allowed = this.allowedEfforts(route, info);
    const effort = selection.effort && allowed.includes(selection.effort) ? selection.effort : undefined;
    let retiredEffort = selection.retiredEffort;
    if (sticky?.reasoningEffort && !allowed.includes(sticky.reasoningEffort)) {
      if (!effort) retiredEffort = sticky.reasoningEffort;
      sticky = {...sticky, reasoningEffort: undefined};
    }
    if (selection.effort && !effort) retiredEffort = selection.effort;
    return { revision: config.revision, chain: chain(config), ...(sticky && {sticky}), ...(effort && {effort}),
      ...(retiredEffort && {retiredEffort}), ...(selection.ultracode && effort === 'xhigh' && {ultracode:true}) };
  }
  /** Reconcile live sessions after a service commit without opening dormant ones. */
  async providersChanged(provider: string, refreshDefault: (route: ModelRoute) => void,
    repairBranch: (agent: Agent, config: AgentConfiguration) => Promise<string | undefined>) {
    for (const [id, config] of this.configs) {
      const agent = this.host.agents.get(id as Agent['id']);
      const saved = this.selections.get(id);
      if (!agent || !saved) continue;
      if (!agent.session.header.isSeeded && !config.modelRouteFrozen) refreshDefault(config);
      config.modelFallbacks?.forEach(refreshDefault);
      if (saved.selected || (saved.sticky ?? config).provider !== provider) continue;
      const retired = agent.session.header.isSeeded ? await repairBranch(agent, config) : undefined;
      const next = saved.effort || saved.sticky?.reasoningEffort ? await this.revised(saved, config) : saved;
      if (retired && !next.effort) next.retiredEffort ??= retired;
      if (next.retiredEffort) {
        this.selections.set(id, next);
        await (await this.state).table('sessions').put(key(id), next);
      }
      // A still-valid name can map to a different upstream parameter.
      this.syncAgentRoute(agent);
    }
  }
  /** Keep session model choices when only the configuration revision changes.
   *
   * Args:
   *   config: An execution-equivalent configuration verified by ConfigurationScopes.
   */
  async advanceRevision(config: AgentConfiguration) {
    const updates: [string, Selection][] = [];
    for (const [id, previous] of this.configs) if (previous.agentId === config.agentId) {
      const selection = { ...this.selections.get(id)!, revision: config.revision };
      this.selections.set(id, selection); updates.push([id, selection]);
    }
    const state = await this.state;
    await Promise.all(updates.map(([id, selection]) => state.table('sessions').put(key(id), selection)));
  }
  async changed(config: AgentConfiguration) {
    for (const [id, previous] of this.configs) if (previous.agentId === config.agentId) {
      const agent = this.host.agents.get(id as Agent['id']); if (agent) this.fallback.interrupt(agent);
      if (!previous.modelRouteFrozen) {
        previous.revision = config.revision;
        previous.provider = config.provider;
        previous.model = config.model;
        if (config.reasoningEffort === undefined) delete previous.reasoningEffort; else previous.reasoningEffort = config.reasoningEffort;
        if (config.maxTokens === undefined) delete previous.maxTokens; else previous.maxTokens = config.maxTokens;
        if (config.modelFallbacks === undefined) delete previous.modelFallbacks; else previous.modelFallbacks = config.modelFallbacks;
      }
      const selection = await this.revised(this.selections.get(id)!, config);
      this.selections.set(id, selection); await (await this.state).table('sessions').put(key(id), selection);
      if (agent) this.syncTree(agent.id);
    }
  }
  command(agent: Agent, request: { id: string; action: string; argument?: string }): Promise<CompletedCommand> {
    const active = this.commands.get(request.id); if (active) return active.task;
    const abort = new AbortController();
    const task = this.perform(agent, request, abort.signal).finally(() => this.commands.delete(request.id));
    this.commands.set(request.id, { task, sessionId: agent.id, abort }); return task;
  }
  private async perform(agent: Agent, request: { id: string; action: string; argument?: string }, signal: AbortSignal): Promise<CompletedCommand> {
    const commands = (await this.state).table('commands'); const id = key(request.id); const argument = request.argument?.trim() ?? '';
    let record = commands.get(id);
    if (record && (record.sessionId !== agent.id || record.action !== request.action || record.argument !== argument)) throw new Error('Command identity is already bound to different input');
    if (record?.status === 'completed') return record;
    record ??= { sessionId: agent.id, action: request.action, argument, status: 'pending' }; await commands.put(id, record);
    const complete = async (text: string, success: boolean) => { const result: CompletedCommand = { ...record!, status: 'completed', text, success }; await commands.put(id, result); return result; };
    try {
      if (request.action === 'compact') {
        const previous = agent.session.snapshotEvents().findLast(event => event.type === 'compaction/end' && event.data.sourceCommandId === request.id);
        if (previous?.type === 'compaction/end') return complete(previous.data.error ? `压缩失败：${previous.data.error}` : '已压缩较早的会话上下文。', !previous.data.error);
        await agent.whenIdle(); signal.throwIfAborted();
        const result = await (this.host.compaction as NanoCompaction).compactFocused(agent, argument, signal, CommandId(request.id));
        return complete(result ? `已压缩 ${result.shadowedSeqs.length} 项较早上下文。` : '当前没有需要压缩的历史。', true);
      }
      await agent.whenIdle(); signal.throwIfAborted();
      return await agent.runMaintenance(async () => {
        const route = this.route(agent); const selection = this.selections.get(agent.id)!;
        if (request.action === 'effort') {
          const info = await this.host.llm.resolveModelInfo(route.provider, route.model, signal);
          const efforts = this.allowedEfforts(route, info);
          const ultracode = argument === 'ultracode' && efforts.includes('xhigh') && !!this.host.tools.get('workflow',agent);
          const effort = ultracode ? 'xhigh' : argument === 'none' ? 'off' : argument;
          if (!efforts.length) return complete('当前模型未提供可调整的推理强度。', false);
          if (!efforts.includes(effort)) return complete(`可用推理强度：${efforts.join(', ')}；当前为 ${route.reasoningEffort ?? info.reasoning?.defaultEffort ?? '默认'}。`, false);
          selection.effort = effort; selection.ultracode = ultracode;
          delete selection.retiredEffort;
        } else throw new Error('Unknown session command');
        await (await this.state).table('sessions').put(key(agent.id), selection);
        this.syncTree(agent.id);
        return complete(selection.ultracode ? 'Ultracode 已开启。' : `当前会话推理强度已设为 ${selection.effort}。`, true);
      });
    } catch (error) { return complete(signal.aborted ? '本次控制操作未执行：已取消。' : `控制操作失败：${String(error)}`, false); }
  }
  /** Expire old control requests alongside model continuations at a disable boundary. */
  async cancelPersisted(owns: (sessionId: string) => boolean = () => true,
    coldOwns?: (sessionId: string) => Promise<boolean>): Promise<void> {
    const active = [...this.commands.values()].filter(command => owns(command.sessionId));
    for (const command of active) command.abort.abort();
    await Promise.allSettled(active.map(command => command.task));
    await this.fallback.cancelPersisted(owns,coldOwns);
    const commands = (await this.state).table('commands');
    for (const [id, command] of commands.entries()) if (owns(command.sessionId) && command.status === 'pending') {
      await commands.put(id, {...command, status: 'completed', success: false, text: '本次控制操作未执行：Agent 已停用。'});
    }
  }
  cancelCommands(sessionId: string) {
    for (const active of this.commands.values()) if (active.sessionId === sessionId) active.abort.abort();
  }
  async stop() { for (const active of this.commands.values()) active.abort.abort(); await this.fallback.stop(); await Promise.allSettled([...this.commands.values()].map(active => active.task)); }
}
