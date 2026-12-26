import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import type { ProtocolFrame } from '@nano/channels';
import type { NodeStore } from './store.js';
import type { InboxStore } from './inbox.js';
import { projectWorkEvent, workCheckpoint, workSuffix } from './work-projection.js';

interface Options {
  partitionKey?: string;
  nodeId: string; agents: AgentConfiguration[]; runtime: RuntimePort; store: NodeStore; inbox: InboxStore;
  relay: { request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> };
  im(path: string, options?: RequestInit): Promise<unknown>;
  onError(error: unknown): void;
  onWork?(): void;
}

/** Reconciles committed knowledge facts after foreground execution has already ended. */
export class KnowledgeUpdates {
  private running?: Promise<void>;
  private again = false;
  private stopped = false;
  private readonly unsubscribe: () => void;
  constructor(private readonly options: Options) {
    this.unsubscribe = options.runtime.onNotification((method, value) => {
      if (method === 'knowledge.changed' || method === 'session.event' && value.event.type === 'turn/end') void this.recover().catch(options.onError);
    });
  }
  /** Local knowledge notices must settle before the Node stops. */
  get busy(): boolean { return !!this.running || this.again; }
  recover(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.again = true;
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.again) { this.again = false; await this.reconcile(); }
    })().finally(() => { this.running = undefined; });
    return this.running;
  }
  private async reconcile() {
    const runtime = this.options.runtime.capture?.() ?? this.options.runtime;
    const { facts, reviews } = await runtime.request('knowledge.facts', {});
    const before = this.options.inbox.journalSeq;
    for (const review of reviews) {
      if (!review.childSessionId) continue;
      const binding = this.options.store.bindingForSession(review.rootSessionId);
      const agent = this.options.agents.find(agent => agent.agentId === review.agentId && agent.mode === 'global');
      if (binding?.agentId !== review.agentId || !agent) continue;
      const startEventId = `dreaming:${review.id}:start`;
      // Skip historical already-ended Dreaming runs whose turn was previously recorded and pruned,
      // so upgrade detail backfill cannot revive them as incomplete `status='unknown'` rows.
      if (
        review.kind === 'dreaming'
        && review.endedAt
        && this.options.inbox.hasWorkEvent(startEventId)
        && !this.options.inbox.workStore.hasTurn(review.childSessionId, review.id)
      ) {
        continue;
      }
      // Work authorization needs only the trusted identity link. Session bodies
      // stay demand-loaded and the model's subagent catalog stays untouched.
      const stageTitle = review.kind === 'dreaming' ? review.title : undefined;
      // Refresh old session titles through a new link without rewriting the journal.
      const stage = review.kind === 'dreaming' ? review.stage : undefined;
      const linkId = `knowledge-run:${review.id}${stage ? ':maintenance-v1' : stageTitle ? ':stage-title' : ''}`;
      this.options.inbox.append({ event_id: linkId, type: 'session_linked', root_agent_id: review.agentId,
        session_id: review.rootSessionId, observed_at: new Date(review.at).toISOString(), payload: {
          parent_session_id: review.rootSessionId, child_session_id: review.childSessionId,
          ...(stage ? {maintenance_kind:'dreaming', maintenance_stage:stage, runtime:this.options.inbox.workStore.mainRuntime(review.agentId, review.rootSessionId)} : {}),
          title: stageTitle ?? (review.kind === 'dreaming' ? 'Dreaming · 自动整理记忆' : review.kind === 'combined' ? '记忆与技能复盘' : review.kind === 'memory' ? '记忆整理' : '技能复盘'),
        } });
      if (review.kind === 'dreaming') {
        const identity = { root_agent_id: review.agentId, session_id: review.childSessionId, turn_id: review.id };
        this.options.inbox.append({ ...identity, event_id: startEventId, type: 'turn_started',
          observed_at: new Date(review.at).toISOString(), payload: { origin: 'dreaming', started_at: new Date(review.at).toISOString() } });
        let childSynced = false;
        try {
          childSynced = await this.projectDreamingEvents(runtime, { ...review, childSessionId: review.childSessionId }, identity);
        } catch (error) {
          childSynced = false;
          this.options.onError(error);
        }
        if (childSynced && review.endedAt && review.summary) {
          const observed_at = new Date(review.endedAt).toISOString();
          this.options.inbox.append({ ...identity, event_id: `dreaming:${review.id}:${review.endedAt}:receipt`, type: 'message', observed_at,
            payload: { message_id: `dreaming:${review.id}:receipt`, role: 'assistant', text: review.summary, source_kind: 'host_receipt' } });
          const metrics = review.workMetrics;
          this.options.inbox.append({ ...identity, event_id: `dreaming:${review.id}:${review.endedAt}:end${metrics ? ':metrics-v1' : ''}`, type: 'turn_end', observed_at,
            payload: { status: review.status, completed: review.status === 'completed', finished_at: observed_at, ...metrics } });
        }
      }
    }
    if (this.options.inbox.journalSeq > before) this.options.onWork?.();
    const groups = new Map<string, typeof facts>();
    for (const fact of facts) {
      const binding = this.options.store.bindingForSession(fact.rootSessionId);
      if (!binding || binding.agentId !== fact.agentId || !this.options.agents.some(agent => agent.agentId === fact.agentId) || !this.options.store.lifecycle.allowed(fact.agentId)) continue;
      if (fact.reviewId && reviews.find(review => review.id === fact.reviewId)?.status === 'running') continue;
      const key = fact.reviewId ?? fact.id; const group = groups.get(key) ?? []; group.push(fact); groups.set(key, group);
    }
    for (const [id, group] of groups) {
      try {
        const first = group[0]!;
        await this.options.store.lifecycle.run(first.agentId, undefined, async () => {
        const deliveryId = this.options.partitionKey ? `${this.options.partitionKey}:${id}` : id;
        if (first.reviewId) {
          const agent = this.options.agents.find(agent => agent.agentId === first.agentId); if (!agent) return;
          const targets = agent.personal ? [agent.personal.conversationId] : agent.mode === 'global' ? this.options.inbox.reviewTargets(first.rootSessionId, first.turn)
            : [this.options.store.inputForTurn(first.rootSessionId, first.turn)?.input.conversation_id ?? this.options.store.bindingForSession(first.rootSessionId)?.conversationId].filter((value): value is string => !!value);
          const updated = ['skills', 'memory'].filter(kind => group.some(fact => fact.kind === kind));
          if (agent.mode === 'global') this.options.inbox.append({ event_id: `knowledge:${deliveryId}`, type: 'self_evolution_review', root_agent_id: first.agentId,
            session_id: first.rootSessionId, turn_id: String(first.turn), payload: { review_id: id, updated_targets: updated }, observed_at: new Date().toISOString() });
          for (const target of targets) {
            this.options.store.lifecycle.assert(first.agentId);
            const result = await this.options.relay.request('node.system_message', { node_id: this.options.nodeId, conversation_id: target, idempotency_key: `knowledge:${deliveryId}:${target}`,
              text: `· background self-evolution review: ${updated.join(' + ')} updated`,
              system_notice: { kind: 'self_evolution_review', source_agent_id: first.agentId, updated_targets: updated } });
            if (typeof result.payload.message_id !== 'string' || !result.payload.message_id) throw new Error('Knowledge notice has no delivery receipt');
          }
        }
        this.options.store.lifecycle.assert(first.agentId);
        for (const fact of group) await runtime.request('knowledge.acknowledge', { id: fact.id });
        });
      } catch (error) { this.options.onError(error); }
    }
  }
  private async projectDreamingEvents(
    runtime: RuntimePort,
    review: { id: string; agentId: string; rootSessionId: string; childSessionId: string; endedAt?: number },
    identity: { root_agent_id: string; session_id: string; turn_id: string },
  ): Promise<boolean> {
    let prior = this.options.inbox.workCut(review.childSessionId);
    let more = false;
    const emittedFailures = new Set<string>();
    do {
      const afterSeq = prior ? prior.throughSeq : -1;
      const page = await runtime.request('session.work.child', {
        sessionId: review.rootSessionId,
        childId: review.childSessionId,
        afterSeq,
        replayFrom: prior?.replayFrom,
        modelVersion: prior?.modelVersion,
      });
      if (!page.durable) return false;
      more = page.more;
      if (more && page.throughSeq <= afterSeq) return false;
      const raw = [...this.options.inbox.workOpenEvents(review.childSessionId), ...page.events];
      const events = workSuffix(raw, prior);
      const endedTurns = new Set<number>();
      const facts: Parameters<InboxStore['append']>[0][] = [];
      for (const event of events) {
        if (event.seq <= afterSeq) continue;
        if (event.type === 'turn/end' && typeof event.data.turn === 'number') endedTurns.add(event.data.turn);
        const projected = projectWorkEvent(review.childSessionId, event, events, true);
        if (!projected) continue;
        // KnowledgeUpdates owns the Dreaming turn envelope (origin='dreaming', metrics, host receipt).
        if (projected.type === 'turn_started' || projected.type === 'turn_end' || projected.type === 'model_selected') continue;
        const { turn: _turn, ...fact } = projected;
        facts.push({
          ...identity,
          ...fact,
          event_id: `dreaming:${review.id}:runtime:${event.seq}`,
          observed_at: new Date(event.time).toISOString(),
        });
      }
      for (const run of page.modelRuns) {
        for (const attempt of run.attempts) {
          if (!attempt.error) continue;
          // Emit once the attempt's turn ends on this page (or on the final page) so multi-turn
          // pagination cannot lose an earlier turn's failure omitted from later pages' modelRuns.
          if (more && !endedTurns.has(attempt.turn)) continue;
          const failureEventId = `dreaming:${review.id}:model-failure:${run.id}:${attempt.turn}`;
          if (emittedFailures.has(failureEventId)) continue;
          emittedFailures.add(failureEventId);
          facts.push({
            ...identity,
            event_id: failureEventId,
            type: 'message',
            observed_at: new Date(review.endedAt ?? Date.now()).toISOString(),
            payload: {
              message_id: failureEventId,
              role: 'system',
              text: `${attempt.route.model} 暂时无法完成：${attempt.error.message}`,
              native_turn: attempt.turn,
            },
          });
        }
      }
      prior = {
        ...workCheckpoint(review.rootSessionId, page.throughSeq, events, page.modelVersion),
        localReplay: true,
        launchHistoryChecked: true,
      };
      this.options.inbox.commitWork(review.childSessionId, prior, facts, page.events);
    } while (more);
    return true;
  }
  async stop() { this.stopped = true; this.unsubscribe(); await this.running; }
}
