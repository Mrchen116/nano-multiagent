import type { AgentConfiguration, RuntimePort, SessionBinding } from '@nano/product-contracts';
import type { NodeStore } from './store.js';
import type { StoredExternalEvent } from './event-inbox.js';
import {
  IntentionStore,
  cueMatchesExternalEvent,
  parseIntentionCue,
  parseIntentionEvidence,
  renderIntentionWake,
  type StoredIntention,
} from './intentions.js';

export interface IntentionEngineOptions {
  agents: AgentConfiguration[];
  store: NodeStore;
  intentions: IntentionStore;
  runtime: RuntimePort;
  binding(agent: AgentConfiguration): Promise<SessionBinding>;
  available(agentId: string): boolean;
  onError(error: unknown): void;
  /** Periodic evaluation cadence for time cues, expiry, and ready retries. */
  tickMs?: number;
}

const DEFAULT_TICK_MS = 5000;
const MAX_SURFACE_PER_PASS = 5;

function intentionView(intention: StoredIntention): Record<string, unknown> {
  return {
    intention_id: intention.id,
    goal: intention.goal,
    cue: intention.cue,
    evidence: intention.evidence,
    repeat: intention.repeat,
    state: intention.state,
    created_at: new Date(intention.createdAt).toISOString(),
    ...(intention.expiresAt !== null ? { expires_at: new Date(intention.expiresAt).toISOString() } : {}),
    cycles: intention.cycles,
  };
}

/**
 * Evaluates prospective intention cues against existing event flows and surfaces ready intentions.
 *
 * Cue sources are deliberately reused, never re-polled: external events are
 * evaluated synchronously as they are ingested into the EventInboxStore (the
 * single funnel for Gmail/webhook/local-plugin sources), and time cues plus
 * expiry ride this engine's low-frequency tick. A match only marks the
 * intention ready; surfacing submits a late-binding wake (followup,
 * onlyIfIdle) whose acceptance — checked and reconciled through
 * session.lookup, like Heartbeat — is the sole transition to issued.
 */
export class IntentionEngine {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly inFlight = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private stopping = false;
  private hostClock = false;
  private now: () => number = () => Date.now();
  private readonly tickMs: number;

  constructor(private readonly options: IntentionEngineOptions) {
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS;
  }

  /** Switch to a monotonic logical clock for isolated verification; disables background polling. */
  useClock(now: () => number): void {
    this.now = now;
    this.hostClock = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Start the periodic evaluation tick unless driven by an isolated logical clock. */
  start(): void {
    if (this.timer || this.hostClock || this.stopping) return;
    this.timer = setInterval(() => {
      void this.tick().catch(this.options.onError);
    }, this.tickMs);
    this.timer.unref();
  }

  /** Stop periodic evaluation and wait for in-flight passes to settle. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await Promise.allSettled(this.chains.values());
  }

  /** Whether any wake submission is currently in flight (blocks safe update/restart). */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  /** Evaluate expiry, time cues, and ready surfacing for every Global Agent. */
  async tick(nowMs = this.now()): Promise<void> {
    if (this.stopping) return;
    const globalAgents = this.options.agents.filter(agent => agent.mode === 'global');
    await Promise.all(globalAgents.map(config => this.enqueue(config.agentId, () => this.evaluateAgent(config, nowMs))));
  }

  /**
   * Evaluate one freshly ingested external event against the Agent's pending intentions.
   *
   * Called from the single external-event ingest funnel, so every managed
   * source (Gmail, webhook, local plugin) is covered without a second poller.
   * The event's own delivery mode is irrelevant here: an intention is an
   * explicit earlier commitment, distinct from a source's default delivery.
   */
  async onExternalEvent(agentId: string, event: StoredExternalEvent): Promise<void> {
    const config = this.options.agents.find(agent => agent.agentId === agentId && agent.mode === 'global');
    if (!config || this.stopping) return;
    await this.enqueue(agentId, async () => {
      if (!this.options.store.lifecycle.allowed(agentId)) return;
      const now = this.now();
      this.options.intentions.expireDue(agentId, now);
      for (const intention of this.options.intentions.pending(agentId)) {
        if (!cueMatchesExternalEvent(intention.cue, event)) continue;
        this.options.intentions.markReady(agentId, intention.id, {
          kind: 'external_event',
          event_id: event.event_id,
          source_id: event.source_id,
          source_name: event.source_name,
          source_type: event.source_type,
          title: event.title,
          occurred_at: event.occurred_at,
        }, now);
      }
      await this.surface(config);
    });
  }

  /** Retry surfacing ready intentions, e.g. when the root session becomes idle. */
  async surfaceAgent(config: AgentConfiguration): Promise<void> {
    if (this.stopping) return;
    await this.enqueue(config.agentId, () => this.surface(config));
  }

  /** Execute one intentions tool call for the Global root Agent. */
  tool(agentId: string, args: Record<string, unknown>, sourceSessionId?: string): unknown {
    const action = String(args.action ?? '');
    const intentions = this.options.intentions;
    if (action === 'create') {
      const goal = typeof args.goal === 'string' ? args.goal : '';
      const cue = parseIntentionCue(args.cue);
      const evidence = parseIntentionEvidence(args.evidence);
      let expiresAt: number | null = null;
      if (args.expires_at !== undefined) {
        if (typeof args.expires_at !== 'string' || !Number.isFinite(Date.parse(args.expires_at))) {
          throw new Error('intentions create expires_at must be an ISO timestamp');
        }
        expiresAt = Date.parse(args.expires_at);
      }
      const intention = intentions.create({
        agentId,
        goal,
        cue,
        evidence,
        repeat: args.repeat === true,
        expiresAt,
        sourceSessionId: sourceSessionId ?? null,
        now: this.now(),
      });
      return { intention: intentionView(intention) };
    }
    if (action === 'list') {
      const state = typeof args.status === 'string' ? args.status : undefined;
      const states = ['pending', 'ready', 'issued', 'retired', 'cancelled', 'expired'];
      if (state !== undefined && !states.includes(state)) throw new Error(`intentions list status must be one of ${states.join(', ')}`);
      return {
        counts: intentions.counts(agentId),
        intentions: intentions.list(agentId, {
          state: state as StoredIntention['state'] | undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        }).map(intentionView),
      };
    }
    if (action === 'cancel' || action === 'complete') {
      const id = typeof args.intention_id === 'string' ? args.intention_id.trim() : '';
      if (!id) throw new Error(`intentions ${action} requires intention_id`);
      const updated = action === 'cancel'
        ? intentions.cancel(agentId, id, this.now())
        : intentions.complete(agentId, id, this.now());
      if (!updated) throw new Error(`Intention ${id} was not found or is not in a state that allows ${action}`);
      return { intention: intentionView(updated) };
    }
    if (action === 'history') {
      const intentionId = typeof args.intention_id === 'string' && args.intention_id.trim() ? args.intention_id.trim() : undefined;
      return {
        entries: intentions.log(agentId, {
          intentionId,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        }).map(entry => ({
          intention_id: entry.intentionId,
          at: new Date(entry.at).toISOString(),
          transition: entry.transition,
          detail: entry.detail,
        })),
      };
    }
    throw new Error(`Unsupported intentions action: ${action}`);
  }

  private enqueue(agentId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.chains.get(agentId) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(work).catch(this.options.onError).finally(() => {
      if (this.chains.get(agentId) === task) this.chains.delete(agentId);
    });
    this.chains.set(agentId, task);
    return task;
  }

  private async evaluateAgent(config: AgentConfiguration, nowMs: number): Promise<void> {
    const agentId = config.agentId;
    if (!this.options.store.lifecycle.allowed(agentId)) return;
    this.options.intentions.expireDue(agentId, nowMs);
    for (const intention of this.options.intentions.pending(agentId)) {
      if (intention.cue.kind !== 'time') continue;
      if (Date.parse(intention.cue.at) > nowMs) continue;
      this.options.intentions.markReady(agentId, intention.id, {
        kind: 'time',
        due_at: intention.cue.at,
        fired_at: new Date(nowMs).toISOString(),
      }, nowMs);
    }
    await this.surface(config);
  }

  /**
   * Submit late-binding wakes for ready intentions until the runtime accepts one per firing.
   *
   * A busy session (submit not accepted under onlyIfIdle) leaves the
   * intention ready for the next tick or idle retry — the cue moment is
   * durable, unlike a heartbeat boundary, because the underlying commitment
   * has not been fulfilled yet.
   */
  private async surface(config: AgentConfiguration): Promise<void> {
    const agentId = config.agentId;
    if (!this.options.available(agentId) || !this.options.store.lifecycle.allowed(agentId)) return;
    const ready = this.options.intentions.ready(agentId).slice(0, MAX_SURFACE_PER_PASS);
    for (const intention of ready) {
      const firing = this.options.intentions.openFiring(intention.id);
      if (!firing) continue;
      this.inFlight.add(agentId);
      try {
        await this.options.store.lifecycle.run(agentId, undefined, async () => {
          const binding = await this.options.binding(config);
          const inputId = `intention:${intention.id}:${firing.id}`;
          const prior = await this.options.runtime.request('session.lookup', { sessionId: binding.sessionId, inputId });
          if (!prior.accepted) {
            const submitted = await this.options.runtime.request('session.submit', {
              sessionId: binding.sessionId,
              inputId,
              mode: 'followup',
              onlyIfIdle: true,
              content: [{ type: 'text', text: renderIntentionWake(intention, firing) }],
              source: { kind: 'system', actorId: agentId, channel: 'prospective_intention', messageId: inputId },
            });
            if (!submitted.accepted) return;
          }
          this.options.intentions.markIssued(agentId, intention.id, firing.id, inputId, this.now());
        });
      } finally {
        this.inFlight.delete(agentId);
      }
    }
  }
}
