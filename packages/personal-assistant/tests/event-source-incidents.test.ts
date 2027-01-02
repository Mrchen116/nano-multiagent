import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChannelKey } from '@nano/channels';
import { eventSecretAad } from '@nano/product-contracts/event-sources';
import type { EventSourceManifest, ManagedEventSourceItem } from '@nano/product-contracts';
import {
  EventInboxStore,
  ManagedEventSources,
  type EventSourceCallbacks,
  type EventSourceFailureDiagnostic,
} from '../src/index.js';

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

function makeSource(overrides: Partial<ManagedEventSourceItem> = {}): ManagedEventSourceItem {
  return {
    source_id: 'es-1',
    node_id: 'node-1',
    agent_id: 'agent-1',
    source_type: 'local_plugin',
    display_name: 'GitHub Watcher',
    enabled: true,
    source_revision: 1,
    secret_revision: 0,
    config: { runtime: 'node', entry_filename: 'poll.mjs', artifact_ref: 'stage:stg_1', artifact_digest: 'a'.repeat(64), poll_interval_seconds: 60 },
    secret_envelope: null,
    ...overrides,
  };
}

function makeManifest(sources: ManagedEventSourceItem[], rev = 1): EventSourceManifest {
  return {
    request_id: `req-${rev}`,
    node_id: 'node-1',
    owner_id: 'owner-1',
    manifest_revision: rev,
    sources,
    removals: [],
  };
}

describe('EventSourceIncidentStore & ManagedEventSources storm protection', () => {
  it('shields 90m offline outage with 44 alternating transient error codes with 0 fault wakes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-es-inc-'));
    cleanupDirs.push(dir);
    let nowMs = Date.parse('2026-12-29T10:00:00Z');
    let online = true;
    const failures: EventSourceFailureDiagnostic[] = [];
    const frames: { type: string; payload: Record<string, unknown> }[] = [];
    let cb!: EventSourceCallbacks;

    const managed = new ManagedEventSources(join(dir, 'es.sqlite'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      key: await ChannelKey.load(join(dir, 'key.pem')),
      hasAgent: () => true,
      isAgentEnabled: () => true,
      clockNow: () => nowMs,
      isOnline: () => online,
      relay: {
        get ready() { return online; },
        request: async (type, payload) => {
          frames.push({ type, payload });
          return { type: `${type}.ok`, payload: {} };
        },
      },
      create: (_s, _sec, callbacks) => {
        cb = callbacks;
        return { start: async () => { callbacks.status({ state: 'running', checkSucceeded: true }); }, stop: async () => {} };
      },
      onEvent: async () => 'inbox',
      onSourceFailure: d => { failures.push(d); },
      onError: () => {},
    });

    try {
      await managed.reconcile(makeManifest([makeSource()]));
      expect(failures).toHaveLength(0);

      // Go offline for 90 minutes and alternate 44 transient errors.
      online = false;
      const codes = ['ETIMEDOUT', 'ECONNRESET', 'HTTP_503', 'HTTP_429'];
      for (let i = 0; i < 44; i++) {
        nowMs += 2 * 60_000;
        cb.status({
          state: 'error',
          code: codes[i % codes.length],
          message: `transient network blip #${i}`,
          transient: true,
          nextProbeAt: new Date(nowMs + 60_000).toISOString(),
        });
      }
      expect(failures).toHaveLength(0);
      expect(managed.pendingFailureAlerts('agent-1')).toHaveLength(0);
      const view = managed.listAgentSources('agent-1')[0]!;
      expect(view.health_phase).toBe('reconnecting');

      // Come back online + sleep wake grace (60s): still 0 wakes on immediate post-wake error.
      online = true;
      managed.noteHostWake();
      nowMs += 30_000;
      cb.status({ state: 'error', code: 'EAI_AGAIN', message: 'dns warming up', transient: true });
      expect(failures).toHaveLength(0);

      // Two consecutive real successes restore healthy (1 heartbeat does NOT restore).
      nowMs += 60_000;
      cb.status({ state: 'running', checkSucceeded: false });
      expect(managed.listAgentSources('agent-1')[0]!.health_phase).toBe('reconnecting');
      cb.status({ state: 'running', checkSucceeded: true, coveredThrough: new Date(nowMs).toISOString() });
      cb.status({ state: 'running', checkSucceeded: true, coveredThrough: new Date(nowMs + 60_000).toISOString() });
      expect(managed.listAgentSources('agent-1')[0]!.health_phase).toBe('healthy');
      expect(failures).toHaveLength(0);
    } finally {
      await managed.stop();
    }
  });

  it('triggers 1x rollback on broken revision, circuit-breaks, emits max 1 wake/incident, and emits muted fallback + recovery card', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-es-rb-'));
    cleanupDirs.push(dir);
    let nowMs = Date.parse('2026-12-29T10:00:00Z');
    const failures: EventSourceFailureDiagnostic[] = [];
    const serviceCards: Record<string, unknown>[] = [];
    const startedConfigs: Record<string, unknown>[] = [];
    let pausedCount = 0;
    let cb!: EventSourceCallbacks;

    const managed = new ManagedEventSources(join(dir, 'es.sqlite'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      key: await ChannelKey.load(join(dir, 'key.pem')),
      hasAgent: () => true,
      isAgentEnabled: () => true,
      clockNow: () => nowMs,
      isOnline: () => true,
      relay: {
        ready: true,
        request: async (type, payload) => {
          if (type === 'event_source.service_card.upsert') serviceCards.push(payload);
          return { type: `${type}.ok`, payload: {} };
        },
      },
      create: (source, _sec, callbacks) => {
        cb = callbacks;
        startedConfigs.push(source.config);
        return {
          start: async () => {},
          stop: async () => {},
          pauseCircuit: () => { pausedCount += 1; },
        };
      },
      onEvent: async () => 'inbox',
      onSourceFailure: d => { failures.push(d); },
      onError: () => {},
    });

    try {
      // Rev 1 succeeds twice -> recorded as last approved good version.
      await managed.reconcile(makeManifest([makeSource({ source_revision: 1, config: { command: 'node', args: ['v1.mjs'], summary_note: 'v1' } })], 1));
      cb.status({ state: 'running', checkSucceeded: true });
      nowMs += 60_000;
      cb.status({ state: 'running', checkSucceeded: true });

      // Rev 2 fails deterministically -> host tries 1x auto-rollback to v1.
      await managed.reconcile(makeManifest([makeSource({ source_revision: 2, config: { command: 'node', args: ['v2-bad.mjs'], summary_note: 'v2-bad' } })], 2));
      nowMs += 60_000;
      cb.status({ state: 'error', code: 'syntax_error', message: 'SyntaxError in v2', deterministic: true });
      await new Promise(r => setTimeout(r, 25));
      expect(startedConfigs.map(c => c.summary_note)).toEqual(['v1', 'v2-bad', 'v1']);
      expect(failures).toHaveLength(0);

      // If rollback also crashes -> circuit-breaks and emits EXACTLY 1 failure wake for the incident.
      nowMs += 60_000;
      cb.status({ state: 'error', code: 'upstream_schema_drift', message: 'cannot parse', deterministic: true });
      cb.status({ state: 'error', code: 'upstream_schema_drift', message: 'still broken', deterministic: true });
      expect(pausedCount).toBeGreaterThanOrEqual(1);
      expect(failures).toHaveLength(1);
      const incId = failures[0]!.incident_id;
      expect(incId).toBeTruthy();

      // LLM unavailable > 5m -> emits 1 muted fallback service card (deduped).
      managed.recordLlmUnavailable('agent-1');
      nowMs += 6 * 60_000;
      managed.recordLlmUnavailable('agent-1');
      await managed.flush();
      expect(serviceCards).toHaveLength(1);
      expect(['llm_unavailable', 'script_crashed']).toContain(serviceCards[0]!.reason_code);
      expect(serviceCards[0]!.incident_id).toBe(incId);

      // Recovery revokes pending wake and updates service card in place with reason_code='recovered'.
      nowMs += 60_000;
      cb.status({ state: 'running', checkSucceeded: true });
      nowMs += 60_000;
      cb.status({ state: 'running', checkSucceeded: true });
      await managed.flush();
      expect(managed.pendingFailureAlerts('agent-1')).toHaveLength(0);
      expect(serviceCards).toHaveLength(2);
      expect(serviceCards[1]!.reason_code).toBe('recovered');
      expect(serviceCards[1]!.incident_id).toBe(incId);
    } finally {
      await managed.stop();
    }
  });

  it('commits poll batch + cursor atomically in single DB and enforces fair per-source / per-agent wake quotas', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-es-inbox-'));
    cleanupDirs.push(dir);
    const inbox = new EventInboxStore(join(dir, 'inbox.sqlite'));
    const nowMs = Date.parse('2026-12-29T10:00:00Z');

    const committed = inbox.commitPollBatch({
      agent_id: 'a1',
      source_id: 's1',
      source_name: 'S1',
      source_type: 'local_plugin',
      scope_generation: 1,
      cursor: 'cursor-10',
      coverage_complete: true,
      now_ms: nowMs,
      events: [
        { external_event_id: 'e1', delivery_mode: 'immediate_wake', title: 'T1', summary: 'S1' },
        { external_event_id: 'e2', delivery_mode: 'immediate_wake', title: 'T2', summary: 'S2' },
      ],
    });
    expect(committed.outcomes).toHaveLength(2);
    expect(committed.hasImmediateWake).toBe(true);
    expect(inbox.getPollCursor('a1', 's1', 1)?.cursor).toBe('cursor-10');
    // Scope generation bump isolates cursor cleanly.
    expect(inbox.getPollCursor('a1', 's1', 2)).toBeUndefined();

    // Seed noisy source s2 across 4 wakes -> max 3 wakes / 5m per source, 4th deferred until window elapses.
    for (let i = 0; i < 4; i++) {
      inbox.ingest({
        agent_id: 'a1',
        source_id: 's2',
        source_name: 'S2',
        source_type: 'webhook',
        external_event_id: `noisy-${i}`,
        delivery_mode: 'immediate_wake',
        title: `Noisy ${i}`,
        summary: 'burst',
      });
      const b = inbox.selectFairWakeBatch('a1', { nowMs: nowMs + i * 1_000, maxPerSource: 3 });
      if (i < 3) {
        expect(b.events.some(e => e.source_id === 's2')).toBe(true);
        inbox.recordWakeDispatched(
          'a1',
          b.selectedSourceIds,
          b.maxSeq,
          nowMs + i * 1_000,
          b.events.map(e => e.event_id),
        );
      } else {
        expect(b.events.filter(e => e.source_id === 's2')).toHaveLength(0);
        expect(b.deferredByQuota).toBe(true);
      }
    }
    // Sibling source s3 arrives with a higher seq while s2's 4th event is still deferred:
    // dispatching s3 must NOT advance a global watermark that permanently drops s2's lower-seq event!
    inbox.ingest({
      agent_id: 'a1',
      source_id: 's3',
      source_name: 'S3',
      source_type: 'webhook',
      external_event_id: 'sibling-higher-seq',
      delivery_mode: 'immediate_wake',
      title: 'Sibling',
      summary: 'higher seq',
    });
    const bSibling = inbox.selectFairWakeBatch('a1', { nowMs: nowMs + 4_000, maxPerSource: 3 });
    expect(bSibling.events.map(e => e.source_id)).toEqual(['s3']);
    inbox.recordWakeDispatched('a1', bSibling.selectedSourceIds, bSibling.maxSeq, nowMs + 4_000, bSibling.events.map(e => e.event_id));

    const batchAfter5m = inbox.selectFairWakeBatch('a1', { nowMs: nowMs + 6 * 60_000, maxPerSource: 3 });
    expect(batchAfter5m.events.some(e => e.source_id === 's2' && e.external_event_id === 'noisy-3')).toBe(true);

    // 25-item overlapping pagination dedupe + scope_generation isolation (M1-R6)
    const page1 = Array.from({ length: 15 }, (_, idx) => ({
      external_event_id: `pg-${idx + 1}`,
      delivery_mode: 'silent_inbox' as const,
      title: `Item ${idx + 1}`,
    }));
    const page2Overlap = Array.from({ length: 15 }, (_, idx) => ({
      external_event_id: `pg-${idx + 11}`,
      delivery_mode: 'silent_inbox' as const,
      title: `Item ${idx + 11}`,
    }));
    inbox.commitPollBatch({
      agent_id: 'a1', source_id: 's-page', source_name: 'Paged', source_type: 'local_plugin',
      scope_generation: 1, cursor: 'c1', coverage_complete: false, covered_through: new Date(nowMs).toISOString(), events: page1,
    });
    const r2 = inbox.commitPollBatch({
      agent_id: 'a1', source_id: 's-page', source_name: 'Paged', source_type: 'local_plugin',
      scope_generation: 1, cursor: 'c2', coverage_complete: true, covered_through: new Date(nowMs + 1000).toISOString(), events: page2Overlap,
    });
    expect(r2.outcomes.filter(o => o.deduped)).toHaveLength(5);
    expect(r2.outcomes.filter(o => !o.deduped)).toHaveLength(10);
    const p1 = inbox.list('a1', { source_id: 's-page', status: 'all', limit: 20 });
    const p2 = inbox.list('a1', { source_id: 's-page', status: 'all', limit: 20, cursor: p1.next_cursor ?? undefined });
    expect(p1.events.length + p2.events.length).toBe(25);

    inbox.close();
  });

  it('binds managed-artifact digest into sealed-v2 reseal and redacts secrets in commitPollBatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-es-seal-'));
    cleanupDirs.push(dir);
    const key = await ChannelKey.load(join(dir, 'key.pem'));
    const inbox = new EventInboxStore(join(dir, 'inbox.sqlite'));
    const cfgV1 = { runtime: 'node' as const, entry_filename: 'poll.mjs', artifact_ref: 'stage:v1', artifact_digest: 'a'.repeat(64), poll_interval_seconds: 60 };
    const cfgV2 = { runtime: 'node' as const, entry_filename: 'poll.mjs', artifact_ref: 'stage:v2', artifact_digest: 'b'.repeat(64), poll_interval_seconds: 60 };
    const aadV1 = eventSecretAad(
      { owner_id: 'owner-1', node_id: 'node-1', agent_id: 'agent-1', source_id: 'es-1', source_type: 'local_plugin', secret_revision: 1 },
      key.registration.credential_key_id,
      cfgV1,
    );
    const envV1 = key.sealSecret('event-source', { API_TOKEN: 'tok_super_secret/42' }, aadV1);
    let cb!: EventSourceCallbacks;
    let openedSecret: Record<string, string> = {};
    const managed = new ManagedEventSources(join(dir, 'es.sqlite'), {
      nodeId: 'node-1', ownerId: 'owner-1', key, eventInbox: inbox,
      hasAgent: () => true, isAgentEnabled: () => true,
      relay: { ready: true, request: async type => ({ type: `${type}.ok`, payload: {} }) },
      create: (_s, sec, callbacks) => { openedSecret = sec; cb = callbacks; return { start: async () => {}, stop: async () => {} }; },
      onEvent: async () => 'inbox', onError: () => {},
    });
    try {
      await managed.reconcile(makeManifest([makeSource({ source_revision: 1, secret_revision: 1, secret_key_id: key.registration.credential_key_id, config: cfgV1, secret_envelope: envV1 })], 1));
      expect(openedSecret).toEqual({ API_TOKEN: 'tok_super_secret/42' });

      // Redacts raw & URL-encoded secrets inside commitPollBatch before persisting to inbox.
      await cb.commitPollBatch!({
        scope_generation: 1, cursor: 'c1', coverage_complete: true,
        events: [{ external_event_id: 'e-sec', delivery_mode: 'silent_inbox', title: 'Leak tok_super_secret/42', summary: encodeURIComponent('tok_super_secret/42') }],
      });
      const stored = inbox.list('agent-1', { source_id: 'es-1', status: 'all', limit: 10 }).events[0]!;
      expect(stored.title).toBe('Leak [redacted]');
      expect(stored.summary).toBe('[redacted]');

      // Swapping artifact_digest with old sealed-v2 envelope fails decryption until resealed for cfgV2.
      const resealed = managed.reseal({ agent_id: 'agent-1', source_id: 'es-1', key_id: key.registration.credential_key_id, source_revision: 1, secret_revision: 1, config: cfgV2 });
      expect(resealed.envelope).toBeDefined();
      await managed.reconcile(makeManifest([makeSource({ source_revision: 2, secret_revision: 2, secret_key_id: key.registration.credential_key_id, config: cfgV2, secret_envelope: resealed.envelope! })], 2));
      expect(openedSecret).toEqual({ API_TOKEN: 'tok_super_secret/42' });
      // Tampered digest with v2 envelope must fail decrypt.
      openedSecret = {};
      await managed.reconcile(makeManifest([makeSource({ source_revision: 3, secret_revision: 2, secret_key_id: key.registration.credential_key_id, config: { ...cfgV2, artifact_digest: 'c'.repeat(64) }, secret_envelope: resealed.envelope! })], 3));
      expect(openedSecret).toEqual({});
    } finally {
      await managed.stop();
      inbox.close();
    }
  });
});
