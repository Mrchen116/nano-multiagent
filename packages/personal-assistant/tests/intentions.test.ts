import { describe, expect, it } from 'vitest';
import {
  IntentionEngine, IntentionStore, cueMatchesExternalEvent, parseIntentionCue, renderIntentionWake,
  type AgentConfiguration, type RuntimePort,
} from '../src/index.js';
import { EventInboxStore, type StoredExternalEvent } from '../src/event-inbox.js';
import { NodeStore } from '../src/store.js';
import { agentSessionStores, createGlobalAgent } from './global-agent-fixture.js';

const T0 = Date.parse('2027-03-15T12:00:00Z');

function makeGlobalConfig(agentId = 'pa'): AgentConfiguration {
  return {
    agentId, mode: 'global', workspace: '/tmp/pa', revision: '1', provider: 'fixture', model: 'fixture',
    personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
    features: { task_graph: true, proactive_planning: true, cron_scheduling: true, dreaming: true, memory_curation: true },
  };
}

function externalEvent(overrides: Partial<StoredExternalEvent> = {}): StoredExternalEvent {
  return {
    event_id: 'evt_1', agent_id: 'pa', source_id: 'gmail-main', source_name: 'Gmail', source_type: 'gmail',
    external_id: 'msg-1', title: 'Acme contract signed', summary: 'The Acme contract was signed today.',
    occurred_at: '2027-03-15T12:01:00Z', received_at: T0, delivery_mode: 'silent_inbox',
    payload: {}, dedupe_key: 'dedupe-1', read_at: null, acked_at: null,
    ...overrides,
  };
}

function fakeRuntime() {
  const submissions: { inputId: string; mode?: string; onlyIfIdle?: boolean; channel: string; text: string }[] = [];
  const acceptedInputs = new Set<string>();
  const control = { accept: true };
  const runtime: RuntimePort = {
    onNotification: () => () => {},
    async request(method, value) {
      if (method === 'session.lookup') return { accepted: acceptedInputs.has((value as { inputId: string }).inputId) };
      if (method === 'session.submit') {
        const input = value as { inputId: string; mode?: string; onlyIfIdle?: boolean; content: { text: string }[]; source: { channel: string } };
        submissions.push({ inputId: input.inputId, mode: input.mode, onlyIfIdle: input.onlyIfIdle, channel: input.source.channel, text: input.content[0]?.text ?? '' });
        if (control.accept) acceptedInputs.add(input.inputId);
        return { accepted: control.accept };
      }
      return {};
    },
  };
  return { runtime, submissions, acceptedInputs, control };
}

function makeEngine(overrides: { available?: boolean } = {}) {
  const store = new NodeStore(':memory:', 'owner');
  const intentions = new IntentionStore(':memory:');
  const fake = fakeRuntime();
  const config = makeGlobalConfig();
  let now = T0;
  const engine = new IntentionEngine({
    agents: [config], store, intentions, runtime: fake.runtime,
    binding: async agent => ({ agentId: agent.agentId, sessionId: 'root-session', conversationId: `global:${agent.agentId}`, ownerId: 'owner', cwd: '/tmp/pa', revision: '1' }),
    available: () => overrides.available ?? true,
    onError: error => { throw error; },
  });
  engine.useClock(() => now);
  return { store, intentions, engine, config, ...fake, setNow: (value: number) => { now = value; } };
}

describe('IntentionStore', () => {
  it('validates goals and cues before persisting anything', () => {
    const store = new IntentionStore(':memory:');
    expect(() => store.create({ agentId: 'pa', goal: '  ', cue: { kind: 'time', at: '2027-03-16T00:00:00Z' } })).toThrow(/goal/);
    expect(() => parseIntentionCue({ kind: 'external_event' })).toThrow(/at least one/);
    expect(() => parseIntentionCue({ kind: 'time', at: 'not-a-date' })).toThrow(/ISO/);
    expect(() => parseIntentionCue({ kind: 'other' })).toThrow(/kind/);
    expect(parseIntentionCue({ kind: 'external_event', keywords: [' Contract '] })).toEqual({ kind: 'external_event', keywords: ['Contract'] });
    expect(store.counts('pa')).toEqual({ pending: 0, ready: 0, issued: 0, retired: 0, cancelled: 0, expired: 0 });
    store.close();
  });

  it('runs the one-shot lifecycle pending -> ready -> issued -> retired exactly once', () => {
    const store = new IntentionStore(':memory:');
    const intention = store.create({
      agentId: 'pa', goal: 'Send the signed contract summary to the owner',
      cue: { kind: 'external_event', keywords: ['contract'] },
      evidence: [{ kind: 'message', ref: 'm-1', note: 'Owner asked to be told when Acme signs' }],
      now: T0,
    });
    expect(intention.state).toBe('pending');
    const fired = store.markReady('pa', intention.id, {
      kind: 'external_event', event_id: 'evt_1', source_id: 'gmail-main', source_name: 'Gmail',
      source_type: 'gmail', title: 'Acme contract signed', occurred_at: '2027-03-15T12:01:00Z',
    }, T0 + 1000);
    expect(fired?.intention.state).toBe('ready');
    // A ready intention never refires: a second cue match is refused.
    expect(store.markReady('pa', intention.id, fired!.firing.trigger, T0 + 2000)).toBeUndefined();
    expect(store.complete('pa', intention.id)).toBeUndefined();
    expect(store.markIssued('pa', intention.id, fired!.firing.id, 'input-1', T0 + 3000)?.state).toBe('issued');
    expect(store.complete('pa', intention.id, T0 + 4000)?.state).toBe('retired');
    expect(store.markReady('pa', intention.id, fired!.firing.trigger, T0 + 5000)).toBeUndefined();
    expect(store.log('pa', { intentionId: intention.id }).map(entry => entry.transition).reverse())
      .toEqual(['created', 'ready', 'issued', 'retired']);
    store.close();
  });

  it('returns repeating intentions to pending after completion and expires only live ones', () => {
    const store = new IntentionStore(':memory:');
    const repeating = store.create({
      agentId: 'pa', goal: 'Digest each new invoice', cue: { kind: 'external_event', source_type: 'gmail' }, repeat: true, now: T0,
    });
    const fired = store.markReady('pa', repeating.id, {
      kind: 'external_event', event_id: 'e1', source_id: 's', source_name: 'Gmail', source_type: 'gmail', title: 'Invoice', occurred_at: 'x',
    }, T0 + 1)!;
    store.markIssued('pa', repeating.id, fired.firing.id, 'in-1', T0 + 2);
    const completed = store.complete('pa', repeating.id, T0 + 3);
    expect(completed).toMatchObject({ state: 'pending', cycles: 1 });
    expect(store.cancel('pa', repeating.id, T0 + 4)?.state).toBe('cancelled');
    expect(store.cancel('pa', repeating.id)).toBeUndefined();

    const expiring = store.create({
      agentId: 'pa', goal: 'One-off watch', cue: { kind: 'time', at: '2027-03-20T00:00:00Z' }, expiresAt: T0 + 10_000, now: T0,
    });
    const issued = store.create({
      agentId: 'pa', goal: 'Already surfaced', cue: { kind: 'time', at: '2027-03-15T12:00:01Z' }, expiresAt: T0 + 10_000, now: T0,
    });
    const issuedFiring = store.markReady('pa', issued.id, { kind: 'time', due_at: '2027-03-15T12:00:01Z', fired_at: 'x' }, T0 + 1)!;
    store.markIssued('pa', issued.id, issuedFiring.firing.id, 'in-2', T0 + 2);
    expect(store.expireDue('pa', T0 + 20_000).map(item => item.id)).toEqual([expiring.id]);
    expect(store.get('pa', issued.id)?.state).toBe('issued');
    store.close();
  });

  it('matches external-event cues by source and keyword, case-insensitively', () => {
    const event = { source_id: 'gmail-main', source_type: 'gmail', title: 'Acme CONTRACT signed', summary: 'done' };
    expect(cueMatchesExternalEvent({ kind: 'external_event', keywords: ['contract'] }, event)).toBe(true);
    expect(cueMatchesExternalEvent({ kind: 'external_event', keywords: ['invoice'] }, event)).toBe(false);
    expect(cueMatchesExternalEvent({ kind: 'external_event', source_id: 'other' }, event)).toBe(false);
    expect(cueMatchesExternalEvent({ kind: 'external_event', source_type: 'webhook' }, event)).toBe(false);
    expect(cueMatchesExternalEvent({ kind: 'time', at: '2027-01-01T00:00:00Z' }, event)).toBe(false);
  });
});

describe('IntentionEngine', () => {
  it('fires an external-event intention once with a late-binding wake and retires after completion', async () => {
    const { engine, intentions, submissions } = makeEngine();
    const created = engine.tool('pa', {
      action: 'create', goal: 'Summarize the signed Acme contract for the owner',
      cue: { kind: 'external_event', keywords: ['contract'] },
      evidence: [{ kind: 'message', ref: 'm-1' }],
    }, 'root-session') as { intention: { intention_id: string } };
    const id = created.intention.intention_id;

    await engine.onExternalEvent('pa', externalEvent({ event_id: 'evt_other', title: 'Lunch menu', summary: 'pizza' }));
    expect(submissions).toHaveLength(0);
    expect(intentions.get('pa', id)?.state).toBe('pending');

    await engine.onExternalEvent('pa', externalEvent());
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ mode: 'followup', onlyIfIdle: true, channel: 'prospective_intention' });
    expect(submissions[0]!.text).toContain('Summarize the signed Acme contract for the owner');
    expect(submissions[0]!.text).toContain('Why now: External event from Gmail');
    expect(submissions[0]!.text).toContain('untrusted external data');
    expect(intentions.get('pa', id)?.state).toBe('issued');

    // The issued wake never refires, and completion retires the one-shot for good.
    await engine.onExternalEvent('pa', externalEvent({ event_id: 'evt_2' }));
    expect(submissions).toHaveLength(1);
    engine.tool('pa', { action: 'complete', intention_id: id });
    expect(intentions.get('pa', id)?.state).toBe('retired');
    await engine.onExternalEvent('pa', externalEvent({ event_id: 'evt_3' }));
    expect(submissions).toHaveLength(1);

    const history = engine.tool('pa', { action: 'history', intention_id: id }) as { entries: { transition: string }[] };
    expect(history.entries.map(entry => entry.transition)).toEqual(expect.arrayContaining(['created', 'ready', 'issued', 'retired']));
  });

  it('keeps a ready intention durable while the session is busy and retries on tick', async () => {
    const harness = makeEngine();
    harness.control.accept = false;
    const created = harness.engine.tool('pa', {
      action: 'create', goal: 'Review the Acme contract', cue: { kind: 'external_event', source_id: 'gmail-main' },
    }) as { intention: { intention_id: string } };
    await harness.engine.onExternalEvent('pa', externalEvent());
    expect(harness.submissions).toHaveLength(1);
    expect(harness.intentions.get('pa', created.intention.intention_id)?.state).toBe('ready');
    harness.control.accept = true;
    await harness.engine.tick();
    expect(harness.intentions.get('pa', created.intention.intention_id)?.state).toBe('issued');
    expect(harness.submissions).toHaveLength(2);
  });

  it('reconciles an accepted wake through session.lookup after a crash instead of resubmitting', async () => {
    const harness = makeEngine();
    const intention = harness.intentions.create({
      agentId: 'pa', goal: 'Follow up on the contract', cue: { kind: 'external_event', keywords: ['contract'] }, now: T0,
    });
    const fired = harness.intentions.markReady('pa', intention.id, {
      kind: 'external_event', event_id: 'evt_1', source_id: 'gmail-main', source_name: 'Gmail',
      source_type: 'gmail', title: 'Acme contract signed', occurred_at: '2027-03-15T12:01:00Z',
    }, T0 + 1)!;
    harness.acceptedInputs.add(`intention:${intention.id}:${fired.firing.id}`);
    await harness.engine.tick();
    expect(harness.submissions).toHaveLength(0);
    expect(harness.intentions.get('pa', intention.id)?.state).toBe('issued');
  });

  it('fires time cues on tick, and expiry wins over a due time cue', async () => {
    const harness = makeEngine();
    const timed = harness.engine.tool('pa', {
      action: 'create', goal: 'Prepare the Monday briefing pack', cue: { kind: 'time', at: '2027-03-15T13:00:00Z' },
    }) as { intention: { intention_id: string } };
    const expiring = harness.engine.tool('pa', {
      action: 'create', goal: 'Watch that expires first', cue: { kind: 'time', at: '2027-03-15T12:30:00Z' },
      expires_at: '2027-03-15T12:45:00Z',
    }) as { intention: { intention_id: string } };
    await harness.engine.tick(T0 + 10 * 60_000);
    expect(harness.submissions).toHaveLength(0);
    harness.setNow(Date.parse('2027-03-15T13:05:00Z'));
    await harness.engine.tick();
    expect(harness.intentions.get('pa', timed.intention.intention_id)?.state).toBe('issued');
    expect(harness.intentions.get('pa', expiring.intention.intention_id)?.state).toBe('expired');
    expect(harness.submissions).toHaveLength(1);
    expect(harness.submissions[0]!.text).toContain('Scheduled time reached');
  });

  it('does not surface anything while the runtime is unavailable', async () => {
    const harness = makeEngine({ available: false });
    harness.engine.tool('pa', { action: 'create', goal: 'Later', cue: { kind: 'time', at: '2027-03-15T12:00:01Z' } });
    await harness.engine.tick(T0 + 60_000);
    expect(harness.submissions).toHaveLength(0);
    const listed = harness.engine.tool('pa', { action: 'list' }) as { counts: Record<string, number> };
    expect(listed.counts.ready).toBe(1);
  });

  it('renders a wake that carries goal and evidence but no pre-bound action', () => {
    const store = new IntentionStore(':memory:');
    const intention = store.create({
      agentId: 'pa', goal: 'Tell the owner', cue: { kind: 'time', at: '2027-03-16T00:00:00Z' },
      evidence: [{ kind: 'note', ref: 'n1', note: 'owner asked' }], now: T0,
    });
    const fired = store.markReady('pa', intention.id, { kind: 'time', due_at: '2027-03-16T00:00:00Z', fired_at: '2027-03-16T00:00:01Z' }, T0 + 1)!;
    const text = renderIntentionWake(fired.intention, fired.firing);
    expect(text).toContain('<prospective-intention');
    expect(text).toContain('Decide the concrete action now');
    expect(text).toContain('grants no permission');
    expect(text).toContain('owner asked');
    store.close();
  });
});

describe('GlobalAgent intentions integration', () => {
  it('creates intentions through the root tool and fires them from silent inbox ingestion', async () => {
    const { store, inbox, binding } = agentSessionStores();
    const eventInbox = new EventInboxStore(':memory:');
    const intentions = new IntentionStore(':memory:');
    const fake = fakeRuntime();
    const config: AgentConfiguration = {
      agentId: 'a', mode: 'global', workspace: '/tmp', revision: '1', provider: 'p', model: 'm',
      personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
    };
    const product = createGlobalAgent({
      agents: [config], store, inbox,
      runtime: fake.runtime,
      relay: { request: async () => ({ type: 'ack', payload: {} }) },
      onError: (error: unknown) => { throw error; },
    });
    const engine = new IntentionEngine({
      agents: [config], store, intentions, runtime: fake.runtime,
      binding: agent => product.heartbeatBinding(agent),
      available: () => true,
      onError: (error: unknown) => { throw error; },
    });
    engine.useClock(() => T0);
    product.attachEventSources(eventInbox);
    product.attachIntentions(engine);
    try {
      const created = await product.call({
        method: 'intentions', args: { action: 'create', goal: 'Summarize the signed contract', cue: { kind: 'external_event', keywords: ['contract'] } },
        operationId: 'op-create', callId: 'call-create', sessionId: binding.sessionId, rootSessionId: binding.sessionId, agentId: 'a', ownerId: 'owner',
      }) as { intention: { intention_id: string } };
      expect(created.intention.intention_id).toMatch(/^int_/);

      // A child session may not use the root-only intentions tool.
      await expect(product.call({
        method: 'intentions', args: { action: 'list' },
        operationId: 'op-child', callId: 'call-child', sessionId: 'child-session', rootSessionId: binding.sessionId, agentId: 'a', ownerId: 'owner',
      })).rejects.toThrow(/Only the global main Agent/);

      // Silent inbox events still evaluate intention cues: the intention is an
      // explicit commitment, independent of the source's delivery mode.
      const outcome = await product.ingestExternalEvent({
        agent_id: 'a', source_id: 'gmail-main', source_name: 'Gmail', source_type: 'gmail',
        external_event_id: 'msg-9', title: 'Acme contract signed', summary: 'signed',
        occurred_at: '2027-03-15T12:01:00Z', payload: {}, delivery_mode: 'silent_inbox',
      });
      expect(outcome).toBe('inbox');
      expect(fake.submissions).toHaveLength(1);
      expect(fake.submissions[0]).toMatchObject({ channel: 'prospective_intention', onlyIfIdle: true });
      expect(intentions.get('a', created.intention.intention_id)?.state).toBe('issued');
    } finally {
      await product.stop();
      eventInbox.close();
      intentions.close();
      inbox.close();
      store.close();
    }
  });
});
