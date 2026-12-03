import {modelControl, type ControlResult, type NotificationListener} from '@nano/product-contracts/runtime-rpc';
import type { AgentConfiguration, RuntimePort, SessionBinding } from '@nano/product-contracts';
import {decodeRuntimeInput, decodeRuntimeResult, isRuntimeMethod, type RuntimeInput, type RuntimeMethod,
  type RuntimeOutput, type RuntimeRequestInput, type ScheduleAction} from '@nano/product-contracts/runtime-rpc';

export interface PartitionRuntime {
  request(method: string, params: unknown): Promise<unknown>;
  onNotification: RuntimePort['onNotification'];
  readonly available: boolean;
  handle(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void;
  start(): Promise<void>;
  resumeAfterDependency(needed: () => boolean): Promise<void>;
  shutdown(): Promise<void>;
}
export interface RuntimePartition {
  key: string;
  agents: AgentConfiguration[];
  runtime: PartitionRuntime;
  generation: number;
}
interface Options {
  agents: AgentConfiguration[];
  bindings(): SessionBinding[];
  create(partition: RuntimePartition): PartitionRuntime;
  onError(error: unknown): void;
  allowed?(agentId: string): boolean;
  retired?(agentId: string): boolean;
  execution?<T>(agentId: string, action: () => T, revision?: number): T;
}
const object = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};

/** Routes trusted product identities to independent official DSH hosts.
 *
 * Collection RPCs deliberately require scoped ports: an ACK never searches hosts.
 */
export class RuntimePartitions {
  readonly product: RuntimePort = {
    request: (method, input) => this.route(method, input, raw => decodeRuntimeResult(method, input, raw)),
    onNotification: listener => this.onNotification(listener),
  };
  readonly partitions = new Map<string, RuntimePartition>();
  private readonly agents = new Map<string, RuntimePartition>();
  private readonly sessions = new Map<string, RuntimePartition>();
  private readonly observers = new Map<string, { partition: RuntimePartition; generation: number }>();
  private readonly sessionAgents = new Map<string, string>();
  private readonly approvals = new Map<string, {partition: RuntimePartition; agentId: string; sessionId: string}>();
  private readonly handlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>();
  private readonly listeners = new Set<NotificationListener>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly awaitingModelSnapshot = new Set<RuntimePartition>();
  private started = false;
  constructor(private readonly options: Options) {
    this.create('ordinary');
    for (const config of options.agents) this.assign(config);
    for (const binding of options.bindings()) { this.sessions.set(binding.sessionId, this.forAgent(binding.agentId)); this.sessionAgents.set(binding.sessionId, binding.agentId); }
  }
  static key(config: AgentConfiguration): string { return config.personal ? `personal:${config.personal.bindingId}:${config.personal.epoch}` : 'ordinary'; }
  get available() { return [...this.partitions.values()].every(partition => partition.runtime.available); }
  availableFor(agentId: string) { return this.options.allowed?.(agentId) !== false && this.agents.get(agentId)?.runtime.available === true; }
  private agentId(value: Record<string, unknown>): string | undefined {
    const ids = [value.agentId, value.rootAgentId].filter((id): id is string => typeof id === 'string');
    for (const id of [value.rootSessionId, value.parentSessionId, value.sessionId]) if (typeof id === 'string') {
      const owner = this.sessionAgents.get(id) ?? this.options.bindings().find(binding => binding.sessionId === id)?.agentId;
      if (owner) ids.push(owner);
    }
    if (ids.some(id => id !== ids[0])) throw new Error('Missing or conflicting runtime identity');
    return ids[0];
  }
  private execution<T>(value: Record<string, unknown>, action: () => T, revision?: number): T {
    const id = this.agentId(value);
    if (!id) return action();
    if (this.options.allowed?.(id) === false) throw new Error('agent_disabled');
    return this.options.execution ? this.options.execution(id, action, revision) : action();
  }
  private async invoke(partition: RuntimePartition, method: string, params: unknown, decode: (raw: unknown) => unknown, readOnly = false): Promise<unknown> {
    const value = object(params), generation = partition.generation;
    const call = async () => {
      const result = await partition.runtime.request(method, params);
      if (generation !== partition.generation) throw new Error('Runtime generation_changed');
      return readOnly ? decode(result) : this.execution(value, () => decode(result));
    };
    return readOnly ? call() : this.execution(value, call, typeof value.lifecycle_revision === 'number' ? value.lifecycle_revision : undefined);
  }
  /** Drop one completed deletion from the shared host's future initialization set. */
  removeAgent(agentId: string): void {
    const partition=this.agents.get(agentId);
    if (partition) {
      const index=partition.agents.findIndex(agent=>agent.agentId===agentId);
      if (index!==-1) partition.agents.splice(index,1);
      if (!partition.agents.length) this.awaitingModelSnapshot.delete(partition);
    }
    this.agents.delete(agentId);
    for (const [id,owner] of this.sessionAgents) if (owner===agentId) {
      this.sessionAgents.delete(id);
      this.sessions.delete(id);
    }
  }
  forAgent(agentId: string): RuntimePartition {
    const partition = this.agents.get(agentId);
    if (!partition) throw new Error(`Unknown runtime Agent: ${agentId}`);
    return partition;
  }
  scoped(partition: RuntimePartition, generation?: number): RuntimePort {
    const current = () => {
      if (generation !== undefined && generation !== partition.generation) throw new Error('Runtime generation_changed');
    };
    return {
      capture: () => this.scoped(partition, generation ?? partition.generation),
      request: (method, input) => this.scopedRequest(partition, current, method, input),
      onNotification: listener => partition.runtime.onNotification((...notice) => {
        const [, value] = notice;
        try { if(this.validateOrigin(partition, value, true)) this.execution(object(value), () => listener(...notice)); } catch (error) { this.options.onError(error); }
      }),
    };
  }
  private scopedRequest<K extends RuntimeMethod, A extends ScheduleAction>(partition: RuntimePartition, current: () => void,
    method: K, input: RuntimeRequestInput<NoInfer<K>, A>): Promise<RuntimeOutput<K, A>>;
  private async scopedRequest(partition: RuntimePartition, current: () => void, method: RuntimeMethod, input: RuntimeInput<RuntimeMethod>) {
    current();
    const visible = (record: unknown) => {
      this.validateOrigin(partition, record);
      const id = this.agentId(object(record));
      return !id || this.options.allowed?.(id) !== false;
    };
    if (method === 'knowledge.facts' || method === 'workflow.pending') {
      const raw = await partition.runtime.request(method, input);
      current();
      if (method === 'knowledge.facts') {
        const result = decodeRuntimeResult(method, input, raw);
        return {...result, facts: result.facts.filter(visible)};
      }
      return decodeRuntimeResult(method, input, raw).filter(visible);
    }
    if (method === 'knowledge.acknowledge' || method === 'workflow.acknowledge') {
      const raw = await partition.runtime.request(method, input);
      current();
      return decodeRuntimeResult<RuntimeMethod>(method, input, raw);
    }
    if (this.resolve(object(input)) !== partition) throw new Error('Cross-partition scoped request');
    const result = await this.product.request<RuntimeMethod>(method, input);
    current();
    return result;
  }
  /** Invalidate ephemeral observers on a crash; durable bindings retain their host. */
  unavailable(partition: RuntimePartition): string[] {
    partition.generation++;
    const closed: string[] = [];
    for (const [id, observer] of this.observers) if (observer.partition === partition) { this.observers.delete(id); closed.push(id); }
    for (const [id, owner] of this.approvals) if (owner.partition === partition) this.approvals.delete(id);
    return closed;
  }
  onNotification(listener: NotificationListener) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  handle(method: string, handler: (params: unknown) => unknown | Promise<unknown>) {
    this.handlers.set(method, handler);
    for (const partition of this.partitions.values()) this.attachHandler(partition, method, handler);
  }
  /** Clear the previous attempt's snapshot dependency before any new launch can fail.
   *
   * Args:
   *   partition: The runtime starting a fresh process.
   */
  beginLaunchAttempt(partition: RuntimePartition): void {
    this.awaitingModelSnapshot.delete(partition);
  }

  /** Read the shared model setup for a starting personal runtime.
   *
   * Args:
   *   partition: The personal binding whose initialization needs the snapshot.
   * Returns:
   *   The ordinary runtime's snapshot for the existing model.setup.sync RPC.
   */
  async personalModelSnapshot(partition: RuntimePartition): Promise<ControlResult<'model.setup.snapshot'>> {
    this.awaitingModelSnapshot.add(partition);
    const snapshot = await this.partitions.get('ordinary')!.runtime.request('model.setup.snapshot', {});
    // Failures after this point belong to the personal runtime's own crash budget.
    this.awaitingModelSnapshot.delete(partition);
    return modelControl['model.setup.snapshot'].result.parse(snapshot);
  }

  /** Resume live personal bindings waiting on the recovered ordinary runtime.
   *
   * Args:
   *   current: Whether the ordinary instance that signalled readiness still owns that generation.
   */
  async resumeModelDependents(current: () => boolean): Promise<void> {
    await Promise.all(Array.from(this.awaitingModelSnapshot, async partition => {
      const needed = () => current() && this.awaitingModelSnapshot.has(partition)
        && partition.agents.some(({agentId}) => this.options.allowed?.(agentId) !== false && !this.options.retired?.(agentId));
      if (needed()) await partition.runtime.resumeAfterDependency(needed).catch(this.options.onError);
    }));
  }

  async start(): Promise<void> {
    this.started = true;
    await this.startPartition(this.partitions.get('ordinary')!);
    // One unavailable PA must not prevent unrelated Agents from starting.
    await Promise.all([...this.partitions.values()].filter(p => p.key !== 'ordinary').map(p => this.startPartition(p).catch(this.options.onError)));
  }
  async startAgent(agentId: string) { this.started = true; await this.startPartition(this.partitions.get('ordinary')!); await this.startPartition(this.forAgent(agentId)); }
  async shutdown() {
    this.awaitingModelSnapshot.clear();
    const results=await Promise.allSettled([...this.partitions.values()].map(p => p.runtime.shutdown()));
    const failure=results.find(result=>result.status==='rejected');
    if(failure) throw failure.reason;
  }
  private async startPartition(partition: RuntimePartition): Promise<void> {
    if (partition.runtime.available) return;
    const prior = this.starting.get(partition.key); if (prior) return prior;
    const task = partition.runtime.start().finally(() => this.starting.delete(partition.key));
    this.starting.set(partition.key, task); return task;
  }
  private create(key: string): RuntimePartition {
    const partition = { key, agents: [], generation: 0 } as unknown as RuntimePartition;
    partition.runtime = this.options.create(partition);
    this.partitions.set(key, partition);
    for (const [method, handler] of this.handlers) this.attachHandler(partition, method, handler);
    partition.runtime.onNotification((...notice) => {
      const [method, value] = notice;
      try {
        if(!this.validateOrigin(partition, value, true)) return;
        const data = object(value);
        if ((method === 'approval.request' || method === 'approval.resolved') && typeof data.requestId === 'string') {
          const agentId = this.agentId(data);
          const prior = this.approvals.get(data.requestId);
          if (!agentId || typeof data.sessionId !== 'string' || prior &&
              (prior.partition !== partition || prior.sessionId !== data.sessionId)) throw new Error('Conflicting approval origin');
          if (method === 'approval.request') this.approvals.set(data.requestId, {partition, agentId, sessionId: data.sessionId});
          else this.approvals.delete(data.requestId);
        }
        this.execution(data, () => { for (const listener of this.listeners) listener(...notice); });
      } catch (error) { this.options.onError(error); }
    });
    return partition;
  }
  private routeConfiguration(config: AgentConfiguration): RuntimePartition {
    const key = RuntimePartitions.key(config);
    const prior = this.agents.get(config.agentId);
    if (prior && prior.key !== key) throw new Error('Personal binding and runtime epoch are immutable; retire the binding before replacement');
    const partition = prior ?? this.partitions.get(key) ?? this.create(key);
    if (config.personal && partition.agents.some(agent => agent.agentId !== config.agentId)) throw new Error('Personal runtime may contain only its bound Agent');
    this.agents.set(config.agentId, partition); return partition;
  }
  private assign(config: AgentConfiguration): RuntimePartition {
    const partition = this.routeConfiguration(config);
    const index = partition.agents.findIndex(agent => agent.agentId === config.agentId);
    if (index === -1) partition.agents.push(config); else partition.agents[index] = config;
    return partition;
  }
  private resolve(value: Record<string, unknown>): RuntimePartition {
    this.agentId(value);
    const agentIds = [value.agentId, value.rootAgentId].filter((id): id is string => typeof id === 'string');
    const sessionIds = [value.rootSessionId, value.sessionId].filter((id): id is string => typeof id === 'string');
    const targets = agentIds.map(id => this.forAgent(id));
    for (const id of sessionIds) {
      let target = this.sessions.get(id);
      if (!target) { const binding = this.options.bindings().find(binding => binding.sessionId === id); if (binding) { target = this.forAgent(binding.agentId); this.sessions.set(id, target); this.sessionAgents.set(id, binding.agentId); } }
      if (target) targets.push(target);
      else if (!targets.length) throw new Error('Session has no trusted runtime binding');
    }
    if (!targets.length || targets.some(target => target !== targets[0])) throw new Error('Missing or conflicting runtime identity');
    return targets[0]!;
  }
  private validateOrigin(partition: RuntimePartition, params: unknown, notification = false): boolean {
    const data = object(params);
    if (typeof data.agentId === 'string' && this.forAgent(data.agentId) !== partition) throw new Error('Runtime forged another Agent identity');
    const rootId = data.rootSessionId ?? data.parentSessionId;
    if (typeof rootId === 'string') {
      const root = this.resolve({ sessionId: rootId });
      if (root !== partition) throw new Error('Runtime forged another root identity');
      if (typeof data.sessionId === 'string') {
        const existing = this.sessions.get(data.sessionId);
        if (existing && existing !== partition) throw new Error('Child Session identity collision');
        this.sessions.set(data.sessionId, partition);
        const owner = this.sessionAgents.get(rootId) ?? this.options.bindings().find(binding => binding.sessionId === rootId)?.agentId;
        if (owner) this.sessionAgents.set(data.sessionId, owner);
      }
    }
    if (typeof data.ownerId === 'string' && partition.agents.some(agent => agent.personal && agent.personal.ownerId !== data.ownerId)) throw new Error('Runtime forged personal owner identity');
    if (typeof data.sessionId === 'string') {
      const target = this.sessions.get(data.sessionId);
      if (target && target !== partition) throw new Error('Runtime forged another Session identity');
      // Child creation emits status before its first root-linked event. Do not
      // forward unbound child notifications until lineage has been established.
      if (!target) { if(notification) return false; throw new Error('Runtime notification has no trusted Session lineage'); }
    }
    this.agentId(data);
    return true;
  }
  private attachHandler(partition: RuntimePartition, method: string, handler: (params: unknown) => unknown | Promise<unknown>) {
    partition.runtime.handle(method, async params => { this.validateOrigin(partition, params); return this.execution(object(params), () => handler(params)); });
  }
  /** Node maintenance also uses host-private methods through this internal entry. */
  async request(method: string, params: unknown): Promise<unknown> {
    if (isRuntimeMethod(method)) return this.product.request(method, decodeRuntimeInput(method, params));
    return this.route(method, params, raw => raw);
  }
  private route<K extends RuntimeMethod, A extends ScheduleAction>(method: K, params: RuntimeRequestInput<K, A>,
    decode: (raw: unknown) => RuntimeOutput<K, A>): Promise<RuntimeOutput<K, A>>;
  private route(method: string, params: unknown, decode: (raw: unknown) => unknown): Promise<unknown>;
  private async route(method: string, params: unknown, decode: (raw: unknown) => unknown): Promise<unknown> {
    const value = object(params);
    const owner=this.agentId(value);
    if (owner && this.options.retired?.(owner)) throw new Error('agent_deletion_requested');
    if (['knowledge.facts', 'knowledge.acknowledge', 'workflow.pending', 'workflow.acknowledge'].includes(method)) throw new Error('Collection operations require a scoped runtime port');
    if (method === 'update.prepare') {
      const prepared: RuntimePartition[] = [];
      try {
        for (const partition of this.partitions.values()) {
          prepared.push(partition);
          const result = await partition.runtime.request(method, params) as {ready: boolean};
          if (!result.ready) throw new Error('A runtime is busy');
        }
        return {ready: true};
      } catch { await Promise.allSettled(prepared.map(p => p.runtime.request('update.release', params))); return {ready: false}; }
    }
    if (method === 'update.release') { await Promise.all([...this.partitions.values()].filter(p => p.runtime.available).map(p => p.runtime.request(method, params))); return {released: true}; }
    if (method.startsWith('model.setup.')) {
      const ordinary = this.partitions.get('ordinary')!;
      if (method === 'model.setup.stage' && !this.available) throw new Error('A runtime is unavailable for model configuration');
      const result = await ordinary.runtime.request(method, params);
      if (['model.setup.stage', 'model.setup.restore'].includes(method)) {
        for (const partition of this.partitions.values()) if (partition !== ordinary && (method !== 'model.setup.restore' || partition.runtime.available)) await partition.runtime.request(method, params);
      }
      if (method === 'model.setup.finish') {
        const snapshot = await ordinary.runtime.request('model.setup.snapshot', {});
        for (const partition of this.partitions.values()) if (partition !== ordinary && partition.runtime.available) { await partition.runtime.request(method, params); await partition.runtime.request('model.setup.sync', snapshot); }
      }
      return result;
    }
    if (method === 'approval.answer') {
      const approval = this.approvals.get(String(value.requestId));
      if (!approval) throw new Error('Unknown approval request');
      return this.execution({agentId: approval.agentId}, () => this.invoke(approval.partition, method, params, decode));
    }
    if (method.startsWith('trajectory.') && method !== 'trajectory.prepare') {
      const observer = this.observers.get(String(value.observerId));
      if (!observer || observer.generation !== observer.partition.generation) throw new Error('trajectory generation_changed');
      if (method === 'trajectory.close') this.observers.delete(String(value.observerId));
      return observer.partition.runtime.request(method, params);
    }
    let partition: RuntimePartition;
    if (method === 'configuration.apply' || method === 'configuration.prepare') {
      const candidate = (method === 'configuration.prepare' ? value.config : params) as AgentConfiguration;
      // Preparing a candidate must not change what a crashed child initializes from.
      partition = this.routeConfiguration(candidate);
      // Ordinary onReady recovers the same configuration queue. Do not start it from a pending ROLE creation in that queue.
      if (method === 'configuration.prepare' && value.initialRole !== undefined && partition.key === 'ordinary' && !partition.runtime.available)
        throw new Error('Runtime recovery pending; initial ROLE outcome may be unknown');
      if (this.started && !partition.runtime.available) await this.startPartition(partition);
    } else if (['configuration.preview', 'configuration.catalog'].includes(method) && value.config) {
      const candidate = value.config as AgentConfiguration;
      partition = candidate.personal ? this.forAgent(candidate.agentId) : this.partitions.get('ordinary')!;
    } else partition = this.resolve(value);
    if (method === 'session.ensure') {
      const id = String(value.sessionId);
      const existing = this.sessions.get(id);
      if (existing && existing !== partition) throw new Error('Session runtime binding conflict');
      this.sessions.set(id, partition);
      this.sessionAgents.set(id, String(value.agentId));
    }
    if (method === 'trajectory.prepare') {
      const id = String(value.observerId);
      if (this.observers.has(id)) throw new Error('Observer identity already in use');
      const generation = partition.generation;
      const result = await partition.runtime.request(method, params);
      if (generation !== partition.generation) throw new Error('trajectory generation_changed');
      this.observers.set(id, {partition, generation}); return result;
    }
    const readOnly = method.startsWith('configuration.') || ['session.export', 'session.work.check', 'session.work.children', 'session.work.child', 'task.execution.state', 'knowledge.usage'].includes(method);
    const result = await this.invoke(partition, method, params, decode, readOnly);
    if (method === 'configuration.apply' && object(result).effective === true) {
      const {operationId: _operationId, fingerprint: _fingerprint, ...applied} = value;
      this.assign(applied as unknown as AgentConfiguration);
    }
    if (method === 'session.fork') { const id = object(result).sessionId; if (typeof id === 'string') { this.sessions.set(id, partition); const owner = this.agentId(value); if (owner) this.sessionAgents.set(id, owner); } }
    return result;
  }
}
