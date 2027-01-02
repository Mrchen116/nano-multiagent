import {ModelSetupError} from './model-types.js';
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
  /** Stop the current child process cleanly while keeping the partition restartable when woken later. */
  suspend?(): Promise<void>;
  shutdown(): Promise<void>;
}
export type PartitionLifecycleState = 'dormant' | 'starting' | 'available' | 'degraded';
export interface RuntimePartition {
  key: string;
  agents: AgentConfiguration[];
  runtime: PartitionRuntime;
  generation: number;
  state: PartitionLifecycleState;
  startupDependency?: Promise<void>;
}
interface Options {
  agents: AgentConfiguration[];
  bindings(): SessionBinding[];
  create(partition: RuntimePartition): PartitionRuntime;
  onError(error: unknown): void;
  allowed?(agentId: string): boolean;
  retired?(agentId: string): boolean;
  recovering?(agentId:string):boolean;
  execution?<T>(agentId: string, action: () => T, revision?: number): T;
  configurationBusy?(): boolean;
  /** When true, keep the DSH `ordinary` partition dormant at startup if no DSH agents or pending recovery need it. */
  lazyOrdinaryDsh?: () => boolean;
  /** Optional transform applied to `session.submit` payloads targeting a DSH partition (e.g. one-time CLI->DSH handoff injection). */
  hasHandoff?: (sessionId:string)=>boolean;
  beforeDshSubmit?: (sessionId: string, params: Record<string, unknown>) => Record<string, unknown>;
  /** Optional node-level guardrail interceptor for `pa.review` targeting an agent in the `cli-main` partition. */
  onCliMainPaReview?: (params: Record<string, unknown>) => Promise<unknown>;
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
  private readonly returning = new Map<string, {partition: RuntimePartition; subscriptions: Array<() => void>}>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly awaitingModelSnapshot = new Set<RuntimePartition>();
  private started = false;
  constructor(private readonly options: Options) {
    this.create('ordinary');
    for (const config of options.agents) this.assign(config);
    for (const binding of options.bindings()) {
      if (!binding.conversationId?.startsWith('history:')) this.sessions.set(binding.sessionId, this.forAgent(binding.agentId));
      this.sessionAgents.set(binding.sessionId, binding.agentId);
    }
  }
  static key(config: AgentConfiguration): string {
    if (config.mainRuntime && config.mainRuntime !== 'dsh') return 'cli-main';
    return config.personal ? `personal:${config.personal.bindingId}:${config.personal.epoch}` : 'ordinary';
  }
  /** True when every active (non-dormant) partition is available. */
  get available() {
    const active = [...this.partitions.values()].filter(partition => partition.state !== 'dormant');
    if (active.length === 0) return this.started;
    return active.every(partition => partition.runtime.available);
  }
  /** Return whether the ordinary DSH partition is currently dormant (not launched). */
  isDormant(key: string): boolean {
    return this.partitions.get(key)?.state === 'dormant';
  }
  /** Wait for an already in-flight partition launch without initiating a new launch. */
  async waitForPartitionStart(key: string): Promise<void> {
    const pending = this.starting.get(key);
    if (pending) await pending;
  }
  /** Shut down the ordinary DSH partition and return it to `dormant` when zero DSH agents remain. */
  async reclaimDormantOrdinaryIfEmpty(): Promise<boolean> {
    const ordinary = this.partitions.get('ordinary');
    if (!ordinary || ordinary.state === 'dormant') return false;
    while (this.starting.has('ordinary')) {
      await this.starting.get('ordinary')?.catch(() => {});
    }
    const current = this.partitions.get('ordinary');
    const hasDshAgents = () => [...this.partitions.values()].some(
      p => p.key !== 'cli-main' && p.agents.length > 0,
    );
    if (!current || current.state === 'dormant' || this.starting.has('ordinary') || hasDshAgents()) return false;
    const stopDormant = current.runtime.suspend
      ? () => current.runtime.suspend!()
      : () => current.runtime.shutdown();
    let stopped = true;
    await stopDormant().catch(err => {
      stopped = false;
      this.options.onError(err);
    });
    if (!stopped || hasDshAgents() || this.starting.has('ordinary') || current.runtime.available) return false;
    current.state = 'dormant';
    current.generation++;
    return true;
  }
  isRetired(agentId: string) { return this.options.retired?.(agentId) === true; }
  availableFor(agentId: string) { return this.options.allowed?.(agentId) !== false && !this.isRetired(agentId) && this.agents.get(agentId)?.runtime.available === true; }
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
  /** Unregister a dedicated partition once its runtime has been shut down during deletion. */
  removePartition(partitionKey: string): void {
    const partition = this.partitions.get(partitionKey);
    if (!partition) return;
    this.awaitingModelSnapshot.delete(partition);
    this.starting.delete(partitionKey);
    this.partitions.delete(partitionKey);
    for (const [id, current] of this.agents) {
      if (current === partition) this.agents.delete(id);
    }
    for (const [id, current] of this.sessions) {
      if (current === partition) this.sessions.delete(id);
    }
    for (const [id, observer] of this.observers) {
      if (observer.partition === partition) this.observers.delete(id);
    }
    for (const [id, owner] of this.approvals) {
      if (owner.partition === partition) this.approvals.delete(id);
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
      onNotification: listener => this.listen(partition, (...notice) => {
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

  /** Hold lifecycle publication and initialization until the cold launch prerequisites finish. */
  async waitForStartup(partition: RuntimePartition): Promise<void> {
    if (!partition.startupDependency) return;
    await partition.startupDependency;
    delete partition.startupDependency;
  }

  /** Read the shared model setup for a starting personal runtime.
   *
   * Args:
   *   partition: The personal binding whose initialization needs the snapshot.
   * Returns:
   *   The ordinary runtime's snapshot for the existing model.setup.sync RPC.
   */
  async personalModelSnapshot(partition: RuntimePartition): Promise<ControlResult<'model.setup.snapshot'>> {
    const ordinary = this.partitions.get('ordinary')!;
    if (ordinary.state === 'dormant') {
      await this.startPartition(ordinary);
    }
    this.awaitingModelSnapshot.add(partition);
    const snapshot = await ordinary.runtime.request('model.setup.snapshot', {});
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

  /** Whether startup and recovery can proceed without any ordinary execution host. */
  ordinaryOptional(): boolean {
    return this.options.lazyOrdinaryDsh?.() === true &&
      ![...this.partitions.values()].some(p => p.key !== 'cli-main' && p.agents.length > 0);
  }
  async start(): Promise<void> {
    this.started = true;
    const ordinary = this.partitions.get('ordinary')!;
    // Reconnect must neither wake an unused host nor hide an active model test or worker.
    const keepOrdinaryDormant = this.ordinaryOptional() && ordinary.state === 'dormant';
    const main = keepOrdinaryDormant ? Promise.resolve() : this.starting.get('ordinary') ?? this.startPartition(ordinary);
    const cliMain = this.partitions.get('cli-main');
    if (cliMain) {
      // Never attach Relay's CLI dependency to a concurrent targeted PA launch.
      await main;
      await this.startPartition(cliMain);
    }
    const personal = [...this.partitions.values()].filter(
      p => p.key.startsWith('personal:') && p.agents.length && !p.agents.every(a => this.options.retired?.(a.agentId)),
    );
    await this.startPersonal(main, personal);
  }
  /** Wake the ordinary host for scoped maintenance even when the current Agent runs on CLI. */
  async startOrdinary(): Promise<PartitionRuntime> {
    const ordinary = this.partitions.get('ordinary')!;
    await this.startPartition(ordinary);
    return ordinary.runtime;
  }
  async startAgent(agentId: string) {
    this.started = true;
    const target = this.forAgent(agentId);
    if (!target.key.startsWith('personal:')) return this.startPartition(target);
    const ordinary = this.partitions.get('ordinary')!;
    await this.startPersonal(this.starting.get('ordinary') ?? this.startPartition(ordinary), [target], true);
  }

  private async startPersonal(main: Promise<void>, targets: RuntimePartition[], targeted = false) {
    // Ordinary onReady may itself need a PA to replay pending configuration.
    const overlap = targets.length && this.partitions.get('ordinary')!.state === 'starting' && !this.options.configurationBusy?.();
    const starts = targets.map(async partition => {
      if (overlap && partition.state === 'dormant') partition.startupDependency = main;
      else if (!partition.startupDependency) await main;
      await this.startPartition(partition);
    });
    // Drain preloaded children on dependency failure. Relay isolates individual PA errors.
    const [primary, ...personal] = await Promise.allSettled([main, ...starts]);
    if (primary.status === 'rejected') {
      for (const result of personal) {
        if (result.status === 'rejected' && result.reason !== primary.reason) this.options.onError(result.reason);
      }
      throw primary.reason;
    }
    for (const result of personal) {
      if (result.status === 'fulfilled') continue;
      if (targeted) throw result.reason;
      this.options.onError(result.reason);
    }
  }
  async shutdown() {
    this.awaitingModelSnapshot.clear();
    const results = await Promise.allSettled(
      [...this.partitions.values()]
        .filter(p => p.state !== 'dormant' || p.runtime.available)
        .map(p => p.runtime.shutdown()),
    );
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  private async startPartition(partition: RuntimePartition): Promise<void> {
    if (partition.runtime.available) {
      partition.state = 'available';
      return;
    }
    const prior = this.starting.get(partition.key); if (prior) return prior;
    partition.state = 'starting';
    const task = partition.runtime.start()
      .then(() => { partition.state = partition.runtime.available ? 'available' : 'degraded'; })
      .catch(error => {
        partition.state = partition.key === 'ordinary' && !partition.runtime.available && this.ordinaryOptional()
          ? 'dormant' : 'degraded';
        throw error;
      })
      .finally(() => {
        delete partition.startupDependency;
        this.starting.delete(partition.key);
      });
    this.starting.set(partition.key, task); return task;
  }
  private create(key: string): RuntimePartition {
    const partition = { key, agents: [], generation: 0, state: 'dormant' as PartitionLifecycleState } as unknown as RuntimePartition;
    partition.runtime = this.options.create(partition);
    if (partition.runtime.available) partition.state = 'available';
    this.partitions.set(key, partition);
    for (const [method, handler] of this.handlers) this.attachHandler(partition, method, handler);
    this.listen(partition, (...notice) => {
      const [method, value] = notice;
      // Only the active ordinary runtime owns the node's authenticated service catalog.
      if (method === 'model.setup.catalogChanged' && (partition.key !== 'ordinary' || partition.state === 'dormant')) return;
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
  private routeConfiguration(config: AgentConfiguration, commit = false): RuntimePartition {
    const key = RuntimePartitions.key(config);
    const prior = this.agents.get(config.agentId);
    if (prior && prior.key !== key) {
      // Allow main_runtime transitions between DSH and CLI partitions while keeping personal binding immutable.
      const priorConfig = prior.agents.find(a => a.agentId === config.agentId);
      const personalChanged =
        Boolean(priorConfig?.personal) !== Boolean(config.personal) ||
        (Boolean(priorConfig?.personal) &&
          Boolean(config.personal) &&
          (priorConfig!.personal!.bindingId !== config.personal!.bindingId ||
            priorConfig!.personal!.epoch !== config.personal!.epoch));
      const isRuntimeSwitch = (prior.key === 'cli-main') !== (key === 'cli-main');
      if (personalChanged || !isRuntimeSwitch) {
        throw new Error('Personal binding and runtime epoch are immutable; retire the binding before replacement');
      }
      if (commit) {
        const idx = prior.agents.findIndex(a => a.agentId === config.agentId);
        if (idx !== -1) prior.agents.splice(idx, 1);
      }
    }
    const partition = (prior?.key === key ? prior : undefined) ?? this.partitions.get(key) ?? this.create(key);
    if (config.personal && key !== 'cli-main' && partition.agents.some(agent => agent.agentId !== config.agentId)) {
      throw new Error('Personal runtime may contain only its bound Agent');
    }
    if (!prior || commit) {
      this.agents.set(config.agentId, partition);
    }
    return partition;
  }
  private assign(config: AgentConfiguration): RuntimePartition {
    const partition = this.routeConfiguration(config, true);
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
  private listen(partition: RuntimePartition, listener: NotificationListener) {
    return partition.runtime.onNotification((...notice) => {
      // DSH emits its subscription inside configuration.apply, before the
      // new route owns this agent. Replay through normal origin checks on commit.
      if (notice[0] === 'heartbeat.subscription') {
        const pending = this.returning.get(notice[1].agentId);
        if (pending?.partition === partition) {
          pending.subscriptions.push(() => listener(...notice));
          return;
        }
      }
      listener(...notice);
    });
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
  /** Reserve idle DSH hosts before replacing their shared provider and credential snapshot. */
  async holdModelRoutes(id:string) {
    const operationId = 'models:' + id;
    const hosts = [...this.partitions.values()].filter(p=>p.key !== 'cli-main' && p.state !== 'dormant');
    const release = async () => {
      await Promise.all(hosts.filter(host=>host.runtime.available).map(host=>
        host.runtime.request('update.release',{operationId}).catch(this.options.onError)));
    };
    try {
      for (const host of hosts) {
        if (this.options.configurationBusy?.() || !object(await host.runtime.request('update.prepare',{operationId})).ready)
          throw new ModelSetupError('busy','An assistant is working or being updated. Try again when it is idle.');
      }
      return release;
    } catch (error) {
      await release();
      throw error;
    }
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
    if (owner && method === 'session.submit' && this.options.recovering?.(owner)) {
      // The continuation must enter the held root before any new inbox wake.
      const source = object(value.source);
      if (source.kind !== 'system' || source.channel !== 'runtime-recovery' || source.actorId !== owner ||
          !this.options.bindings().some(b => b.agentId === owner && b.conversationId === `global:${owner}` && b.sessionId === value.sessionId))
        throw new Error('Agent is reconnecting');
    }
    if (owner && this.options.retired?.(owner)) throw new Error('agent_deletion_requested');
    if (['knowledge.facts', 'knowledge.acknowledge', 'workflow.pending', 'workflow.acknowledge'].includes(method)) throw new Error('Collection operations require a scoped runtime port');
    if (method === 'update.prepare') {
      const allowUnavailable = value.allowUnavailablePartitions === true;
      const forwardParams = { operationId: value.operationId };
      const prepared: RuntimePartition[] = [];
      try {
        for (const partition of this.partitions.values()) {
          if (allowUnavailable) {
            if (!partition.runtime.available) continue;
          } else if (partition.state === 'dormant' && !partition.runtime.available) {
            continue;
          }
          prepared.push(partition);
          const result = await partition.runtime.request(method, forwardParams) as {ready: boolean};
          if (!result.ready) throw new Error('A runtime is busy');
        }
        return {ready: true};
      } catch { await Promise.allSettled(prepared.map(p => p.runtime.request('update.release', forwardParams))); return {ready: false}; }
    }
    if (method === 'update.release') { await Promise.all([...this.partitions.values()].filter(p => p.state !== 'dormant' && p.runtime.available).map(p => p.runtime.request(method, params))); return {released: true}; }
    if (method.startsWith('model.setup.')) {
      const ordinary = this.partitions.get('ordinary')!;
      // A queued catalog notification can outlive its ordinary partition.
      if (method === 'model.setup.catalog' && value.provider === 'deepseek-official' && ordinary.state === 'dormant') return [];
      // Cancelling when ordinary is dormant or unavailable is a no-op; never wake a dormant DSH just to cancel.
      if ((method === 'model.setup.cancel' || method === 'model.setup.cancelVerify') && (ordinary.state === 'dormant' || !ordinary.runtime.available)) {
        return {};
      }
      if (ordinary.state === 'dormant') {
        await this.startPartition(ordinary);
      }
      const dshPartitions = [...this.partitions.values()].filter(
        p => p.key !== 'cli-main' && p.state !== 'dormant',
      );
      if (method === 'model.setup.routes') {
        // The restore flag belongs to this coordinator only. Offline children will
        // initialize from the restored Agent configs, and cannot acknowledge an RPC.
        const {restoring, ...changes} = value;
        const {routes,registeredDshModels} = modelControl['model.setup.routes'].input.parse(changes);
        for (const partition of dshPartitions) {
          if (restoring && !partition.runtime.available) continue;
          const local = routes.filter(route => this.agents.get(route.agentId) === partition);
          await partition.runtime.request(method,{routes:local,registeredDshModels}).catch(error => {
            if (!restoring || partition.runtime.available) throw error;
          });
        }
        for (const {reviewer,...route} of routes) {
          const partition = this.forAgent(route.agentId);
          for (const config of [...this.options.agents,...partition.agents]) {
            if (config.agentId !== route.agentId) continue;
            Object.assign(config,route,{reasoningEffort:route.reasoningEffort});
            if (config.approval) config.approval.reviewer = reviewer;
          }
        }
        return {};
      }
      if (method === 'model.setup.stage' && !dshPartitions.every(p => p.runtime.available)) {
        throw new Error('A runtime is unavailable for model configuration');
      }
      const result = await ordinary.runtime.request(method, params);
      if (['model.setup.stage', 'model.setup.restore'].includes(method)) {
        for (const partition of dshPartitions) {
          if (partition !== ordinary && (method !== 'model.setup.restore' || partition.runtime.available)) {
            await partition.runtime.request(method, params);
          }
        }
      }
      if (method === 'model.setup.finish') {
        const snapshot = await ordinary.runtime.request('model.setup.snapshot', {});
        for (const partition of dshPartitions) {
          if (partition !== ordinary && partition.runtime.available) {
            await partition.runtime.request(method, params);
            await partition.runtime.request('model.setup.sync', snapshot);
          }
        }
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
      if (partition.startupDependency) throw new Error('Runtime recovery pending; personal runtime waiting for ordinary');
      // Ordinary onReady recovers the same configuration queue. Do not start it from a pending ROLE creation in that queue,
      // except when ordinary is intentionally dormant (no crashed child or onReady recovery is pending).
      if (method === 'configuration.prepare' && value.initialRole !== undefined && partition.key === 'ordinary' && partition.state !== 'dormant' && !partition.runtime.available)
        throw new Error('Runtime recovery pending; initial ROLE outcome may be unknown');
      if (this.started && !partition.runtime.available) await this.startPartition(partition);
    } else if (['configuration.preview', 'configuration.catalog'].includes(method) && value.config) {
      const candidate = value.config as AgentConfiguration;
      if (candidate.mainRuntime && candidate.mainRuntime !== 'dsh') {
        partition = this.partitions.get('cli-main') ?? this.create('cli-main');
        if (this.started && !partition.runtime.available) await this.startPartition(partition);
      } else {
        partition = candidate.personal ? this.forAgent(candidate.agentId) : this.partitions.get('ordinary')!;
      }
    } else if (method === 'session.handoff.read') {
      const retired = this.options.bindings().find(b=>b.sessionId===value.sessionId);
      if (!retired || retired.agentId!==owner || retired.conversationId!=='history:'+retired.sessionId)
        throw new Error('Unknown retired root');
      const agent = this.options.agents.find(a=>a.agentId===owner);
      if(!agent)throw new Error('Unknown history owner');
      const key = agent.personal ? `personal:${agent.personal.bindingId}:${agent.personal.epoch}` : 'ordinary';
      partition=this.partitions.get(key)??this.create(key);
      if(this.started&&!partition.runtime.available)await this.startPartition(partition);
      return decode(await partition.runtime.request(method, params));
    } else if (method === 'trajectory.prepare') {
      const rootAgentId = typeof value.rootAgentId === 'string' ? value.rootAgentId : undefined;
      const rootSessionId = typeof value.rootSessionId === 'string' ? value.rootSessionId : undefined;
      const currentPartition = rootAgentId ? this.agents.get(rootAgentId) : undefined;
      const agentConfig = currentPartition?.agents.find(a => a.agentId === rootAgentId);
      const binding = rootSessionId
        ? this.options.bindings().find(b => b.sessionId === rootSessionId)
        : undefined;
      const isHistoricalForCliAgent =
        !!agentConfig
        && !!agentConfig.mainRuntime
        && agentConfig.mainRuntime !== 'dsh'
        && (!binding || binding.conversationId?.startsWith('history:') === true);
      if (isHistoricalForCliAgent) {
        const dshKey = agentConfig.personal
          ? `personal:${agentConfig.personal.bindingId}:${agentConfig.personal.epoch}`
          : 'ordinary';
        partition = this.partitions.get(dshKey) ?? this.create(dshKey);
        if (this.started && (partition.state === 'dormant' || !partition.runtime.available)) {
          await this.startPartition(partition);
        }
      } else {
        partition = this.resolve(value);
      }
    } else partition = this.resolve(value);
    if (method === 'pa.review' && partition.key === 'cli-main' && this.options.onCliMainPaReview) {
      return this.execution(value, async () => decode(await this.options.onCliMainPaReview!(value)));
    }
    if (method === 'session.ensure') {
      const id = String(value.sessionId);
      if (partition.key!=='cli-main' && this.options.hasHandoff?.(id)) params={...value,hasHandoff:true};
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
    const readOnly = method.startsWith('configuration.') || ['runtime.oneshot_text', 'session.export', 'session.work.check', 'session.work.children', 'session.work.child', 'task.execution.state', 'knowledge.usage'].includes(method);
    const effectiveParams =
      method === 'session.submit' && partition.key !== 'cli-main' && this.options.beforeDshSubmit && typeof value.sessionId === 'string'
        ? this.options.beforeDshSubmit(value.sessionId, value)
        : params;
    if (method === 'configuration.apply') {
      const agentId = String(value.agentId);
      const moving = this.agents.get(agentId)?.key === 'cli-main' && partition.key !== 'cli-main';
      const subscriptions: Array<() => void> = [];
      if (moving) this.returning.set(agentId, {partition, subscriptions});
      try {
        const result = await this.invoke(partition, method, effectiveParams, decode, readOnly);
        if (object(result).effective === true) {
          const {operationId: _operationId, fingerprint: _fingerprint, ...applied} = value;
          this.assign(applied as unknown as AgentConfiguration);
          for (const notify of subscriptions) notify();
        }
        return result;
      } finally {
        if (moving) this.returning.delete(agentId);
      }
    }
    const result = await this.invoke(partition, method, effectiveParams, decode, readOnly);
    if (method === 'session.fork') { const id = object(result).sessionId; if (typeof id === 'string') { this.sessions.set(id, partition); const owner = this.agentId(value); if (owner) this.sessionAgents.set(id, owner); } }
    return result;
  }
}
