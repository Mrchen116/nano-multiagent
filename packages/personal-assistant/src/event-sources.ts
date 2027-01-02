import { eventSecretAad, eventSourceConsumer, gmailConfigSchema, localPluginConfigSchema } from '@nano/product-contracts/event-sources';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ChannelKey, type ProtocolFrame } from '@nano/channels';
import type {
  EventRecentReportFrame,
  EventSourceManifest,
  EventSourceReconcileResultFrame,
  EventSourceRuntimeState,
  EventSourceServiceCardUpsertFrame,
  EventSourceType,
  ManagedEventSourceItem,
} from '@nano/product-contracts';
import type { EventInboxStore } from './event-inbox.js';
import { EventSourceIncidentStore } from './event-source-incidents.js';
import {
  buildEventSourceDiagnosticView,
  buildEventSourceStatusFrame,
  coalesceEventSourceStatusPayload,
  type EmittedSourceEvent,
  type EventIngestOutcome,
  type EventSourceCallbacks,
  type EventSourceDiagnosticView,
  type EventSourceFailureDiagnostic,
  type EventSourceRuntime,
  type EventSourceStatusUpdate,
} from './event-source-types.js';

export type {
  EmittedSourceEvent,
  EventIngestOutcome,
  EventSourceCallbacks,
  EventSourceDiagnosticView,
  EventSourceFailureDiagnostic,
  EventSourceRuntime,
  EventSourceStatusUpdate,
};

interface Options {
  nodeId: string;
  ownerId: string;
  key: Pick<ChannelKey, 'registration' | 'openEventSource' | 'openSecret' | 'sealSecret'>;
  hasAgent(agentId: string): boolean;
  isAgentEnabled(agentId: string): boolean;
  relay: { readonly ready: boolean; request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> };
  eventInbox?: EventInboxStore;
  clockNow?(): number;
  isOnline?(): boolean;
  onlineFailureThresholdMs?: number;
  sleepResumeGraceMs?: number;
  llmUnavailableFallbackMs?: number;
  create(
    source: ManagedEventSourceItem,
    secret: Record<string, string>,
    callbacks: EventSourceCallbacks,
  ): EventSourceRuntime | null;
  onEvent(source: ManagedEventSourceItem, event: EmittedSourceEvent): Promise<EventIngestOutcome>;
  onPollBatchImmediateWake?(agentId: string): Promise<void> | void;
  onSourceFailure?(diagnostic: EventSourceFailureDiagnostic): Promise<void> | void;
  purgeSource?(info: { sourceId: string; agentId: string; sourceType: EventSourceType }): Promise<void> | void;
  onError(error: unknown): void;
}

interface ActiveInstance {
  source: ManagedEventSourceItem;
  runtime: EventSourceRuntime;
  incarnation: string;
  sequence: number;
  state: EventSourceRuntimeState;
  errorCode: string | null;
  errorMessage: string | null;
  lastActivityAt: string | null;
}

/** Manages encrypted multi-instance external event sources with offline autonomy and incident-bounded status outbox. */
export class ManagedEventSources {
  private readonly db: DatabaseSync;
  private readonly incidents: EventSourceIncidentStore;
  private readonly instances = new Map<string, ActiveInstance>();
  private readonly lastStatus = new Map<string, {
    state: EventSourceRuntimeState;
    errorCode: string | null;
    errorMessage: string | null;
    lastActivityAt: string | null;
  }>();
  private chain: Promise<unknown> = Promise.resolve();
  private flushing?: Promise<void>;
  private inFlightOutboxSeq?: number;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private revoked = false;
  private clockNowFn: () => number;

  constructor(path: string, private readonly options: Options) {
    this.clockNowFn = options.clockNow ?? (() => Date.now());
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS alert_state(
        source_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        last_alert_key TEXT,
        pending_json TEXT,
        updated_at TEXT NOT NULL
      );
    `);
    this.incidents = new EventSourceIncidentStore(this.db, {
      onlineFailureThresholdMs: options.onlineFailureThresholdMs,
      sleepResumeGraceMs: options.sleepResumeGraceMs,
      llmUnavailableFallbackMs: options.llmUnavailableFallbackMs,
      nowMs: this.clockNowFn(),
    });
  }

  /** Switch logical clock (used by evaluation harnesses and deterministic tests). */
  useClock(now: () => number): void {
    this.clockNowFn = now;
  }

  /** Explicitly open a 60s sleep-resume grace window on power wake or test injection. */
  noteHostWake(): void {
    this.incidents.armSleepGrace(this.clockNowFn());
  }

  private nowMs(): number {
    return this.clockNowFn();
  }

  private isOnline(): boolean {
    if (this.options.isOnline) return this.options.isOnline();
    return this.options.relay.ready;
  }

  private get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM state WHERE key=?').get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : undefined;
  }

  private put(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO state VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  }

  private enqueue(type: string, payload: Record<string, unknown>): void {
    if (this.closed || this.revoked) return;
    let nextPayload = payload;
    if (type === 'event_source.status' && typeof payload.source_id === 'string') {
      const existing = (this.inFlightOutboxSeq === undefined
        ? this.db.prepare("SELECT seq, payload FROM outbox WHERE type='event_source.status' AND json_extract(payload,'$.source_id')=? ORDER BY seq ASC")
          .all(payload.source_id)
        : this.db.prepare("SELECT seq, payload FROM outbox WHERE type='event_source.status' AND json_extract(payload,'$.source_id')=? AND seq!=? ORDER BY seq ASC")
          .all(payload.source_id, this.inFlightOutboxSeq)) as { seq: number; payload: string }[];
      if (existing.length > 0) {
        nextPayload = coalesceEventSourceStatusPayload(payload, existing);
        const del = this.db.prepare('DELETE FROM outbox WHERE seq=?');
        for (const row of existing) del.run(row.seq);
      }
    }
    this.db.prepare('INSERT INTO outbox(type, payload) VALUES(?,?)').run(type, JSON.stringify(nextPayload));
  }

  private enqueueServiceCard(card: EventSourceServiceCardUpsertFrame): void {
    this.enqueue('event_source.service_card.upsert', card as unknown as Record<string, unknown>);
    void this.flush();
  }

  private generation(item: ManagedEventSourceItem): string {
    return `${item.source_type}:${item.source_revision}:${item.secret_revision}:${item.enabled ? 1 : 0}:${JSON.stringify(item.config)}`;
  }

  private openSecret(cached: EventSourceManifest, item: ManagedEventSourceItem): Record<string, string> {
    if (!item.secret_envelope) return {};
    const binding = {
      owner_id: cached.owner_id,
      node_id: cached.node_id,
      agent_id: item.agent_id,
      source_id: item.source_id,
      source_type: item.source_type,
      secret_revision: item.secret_revision,
    };
    const keyId = this.options.key.registration.credential_key_id;
    if (item.secret_key_id && keyId !== item.secret_key_id) throw new Error('Event source key changed');
    if (item.secret_envelope.version === 1) return this.options.key.openEventSource(item.secret_envelope, binding);
    if (!item.secret_key_id) throw new Error('Missing event source key');
    const secret = this.options.key.openSecret('event-source', item.secret_envelope,
      eventSecretAad(binding, keyId, item.config, item.oauth_client_id));
    if (!Object.keys(secret).length || Object.entries(secret).some(([k, v]) => !k.trim() || k.length > 128 || v.length > 8192)
      || (item.source_type === 'gmail' && (!secret.refresh_token || secret.client_id !== item.oauth_client_id))) {
      throw new Error('Invalid event source secret');
    }
    return secret;
  }

  /** Rebind only an installed listener after the owner confirmed its new command. */
  reseal(input: NodeParams<'node.event_source.reseal'>): NodeReply<'node.event_source.reseal'> {
    if (this.closed || this.revoked || !this.options.hasAgent(input.agent_id)) return {};
    const cached = this.get<EventSourceManifest>('manifest');
    const item = cached?.sources.find(s => s.source_id === input.source_id && s.agent_id === input.agent_id);
    if (!cached || !item?.secret_envelope || item.source_type !== 'local_plugin'
      || item.source_revision !== input.source_revision || item.secret_revision !== input.secret_revision
      || input.key_id !== this.options.key.registration.credential_key_id) return {};
    const secret = this.openSecret(cached, item);
    const aad = eventSecretAad({
      owner_id: cached.owner_id, node_id: cached.node_id, agent_id: item.agent_id,
      source_id: item.source_id, source_type: item.source_type, secret_revision: item.secret_revision + 1,
    }, input.key_id, input.config);
    return { envelope: this.options.key.sealSecret('event-source', secret, aad) };
  }

  /** Start from locally cached encrypted manifest before relay connects for offline autonomy. */
  async start(): Promise<void> {
    const cached = this.get<EventSourceManifest>('manifest');
    if (cached && (cached.owner_id !== this.options.ownerId || cached.node_id !== this.options.nodeId)) {
      // Personal authorizations and buffered reports cannot follow a transferred machine.
      this.db.exec('DELETE FROM state; DELETE FROM outbox; DELETE FROM alert_state;');
    } else if (cached && !this.revoked) {
      await this.serialize(() => this.applyManifest(cached, false));
    }
    if (!this.timer && !this.closed) {
      this.timer = setInterval(() => {
        this.incidents.noteWakeTick(this.nowMs());
        void this.flush();
      }, 1000);
      this.timer.unref?.();
    }
  }

  /** Reconcile an authoritative desired-state manifest pushed by IM server. */
  reconcile(manifest: EventSourceManifest): Promise<void> {
    return this.serialize(() => this.applyManifest(manifest, true));
  }

  /** Stop active runtimes for a disabled Agent and reset incremental cursors so re-enable skips disabled-period backlog. */
  pauseAgent(agentId: string): Promise<void> {
    return this.serialize(async () => {
      this.db.prepare('DELETE FROM alert_state WHERE agent_id=?').run(agentId);
      const cached = this.get<EventSourceManifest>('manifest');
      for (const [sourceId, instance] of [...this.instances.entries()]) {
        if (instance.source.agent_id !== agentId) continue;
        await this.drop(sourceId);
        try {
          await instance.runtime.resetCursor?.();
        } catch (error) {
          this.options.onError(error);
        }
        this.options.eventInbox?.resetPollCursors(agentId, sourceId);
        this.recordStatus(instance.source, randomUUID(), 1, {
          state: 'disabled',
          code: null,
          message: null,
          lastActivityAt: instance.lastActivityAt,
        });
      }
      for (const item of cached?.sources ?? []) {
        if (item.agent_id !== agentId) continue;
        this.options.eventInbox?.resetPollCursors(agentId, item.source_id);
      }
    });
  }

  /** Pause all active runtimes during self-update without resetting incremental cursors. */
  pauseAll(): Promise<void> {
    return this.serialize(async () => {
      for (const sourceId of [...this.instances.keys()]) {
        await this.drop(sourceId);
      }
    });
  }

  /** Resume all enabled runtimes after an aborted self-update. */
  resumeAll(): Promise<void> {
    return this.serialize(async () => {
      if (this.closed || this.revoked) return;
      const cached = this.get<EventSourceManifest>('manifest');
      if (!cached) return;
      for (const item of cached.sources) {
        if (!item.enabled || this.instances.has(item.source_id)) continue;
        if (!this.options.hasAgent(item.agent_id) || !this.options.isAgentEnabled(item.agent_id)) continue;
        await this.startItem(cached, item);
      }
    });
  }

  /** Resume enabled runtimes for a re-enabled Agent from its cached desired manifest. */
  resumeAgent(agentId: string): Promise<void> {
    return this.serialize(async () => {
      if (this.closed || this.revoked) return;
      const cached = this.get<EventSourceManifest>('manifest');
      if (!cached) return;
      for (const item of cached.sources) {
        if (item.agent_id !== agentId || !item.enabled) continue;
        if (!this.options.hasAgent(agentId) || !this.options.isAgentEnabled(agentId)) continue;
        if (this.instances.has(item.source_id)) continue;
        await this.startItem(cached, item);
      }
      void this.flush();
    });
  }

  /** Trigger a single manual probe without clearing the active incident dedupe budget. */
  retry(agentId: string, sourceId: string): Promise<{ ok: boolean; error?: string }> {
    return this.serialize(async () => {
      const cached = this.get<EventSourceManifest>('manifest');
      const item = cached?.sources.find(s => s.agent_id === agentId && s.source_id === sourceId);
      if (!cached || !item) return { ok: false, error: 'event_source_not_found' };
      if (!item.enabled || !this.options.isAgentEnabled(agentId)) return { ok: false, error: 'event_source_disabled' };
      const active = this.instances.get(sourceId);
      if (active?.runtime.retry) {
        await active.runtime.retry();
        void this.flush();
        return { ok: true };
      }
      await this.drop(sourceId);
      await this.startItem(cached, item);
      void this.flush();
      return { ok: true };
    });
  }

  /** Clear all per-source state and outbox entries for a deleted Agent. */
  private async purgeSourceItem(agentId: string, sourceId: string, sourceType: EventSourceType): Promise<void> {
    await this.drop(sourceId);
    await this.options.purgeSource?.({ sourceId, agentId, sourceType });
    this.lastStatus.delete(sourceId);
    this.db.prepare("DELETE FROM outbox WHERE json_extract(payload,'$.source_id')=?").run(sourceId);
  }

  /** Permanently remove all cached/running event sources owned by a deleted Agent. */
  purgeAgent(agentId: string): Promise<void> {
    return this.serialize(async () => {
      this.db.prepare('DELETE FROM alert_state WHERE agent_id=?').run(agentId);
      this.incidents.deleteAgent(agentId);
      const cached = this.get<EventSourceManifest>('manifest');
      const purgedIds = new Set<string>();
      for (const [sourceId, instance] of [...this.instances.entries()]) {
        if (instance.source.agent_id !== agentId) continue;
        await this.purgeSourceItem(agentId, sourceId, instance.source.source_type);
        purgedIds.add(sourceId);
      }
      if (cached) {
        for (const item of cached.sources) {
          if (item.agent_id !== agentId || purgedIds.has(item.source_id)) continue;
          await this.purgeSourceItem(agentId, item.source_id, item.source_type);
          purgedIds.add(item.source_id);
        }
        this.put('manifest', { ...cached, sources: cached.sources.filter(item => item.agent_id !== agentId) });
      }
    });
  }

  /** Return read-only, secret-free diagnostic status for an Agent's events(action="sources", source_id?) tool. */
  listAgentSources(agentId: string, sourceId?: string): EventSourceDiagnosticView[] {
    const cached = this.get<EventSourceManifest>('manifest');
    const items = (cached?.sources ?? []).filter(
      item => item.agent_id === agentId && (!sourceId || item.source_id === sourceId),
    );
    return items.map(item => buildEventSourceDiagnosticView(
      item,
      !item.enabled || !this.options.isAgentEnabled(agentId),
      this.instances.get(item.source_id),
      this.lastStatus.get(item.source_id),
      this.incidents.getRow(item.source_id),
    ));
  }

  /** List durable pending confirmed-fault diagnostics waiting for an Agent's single-slot idle wake. */
  pendingFailureAlerts(agentId: string): EventSourceFailureDiagnostic[] {
    if (this.closed || this.revoked) return [];
    return this.incidents.pendingDiagnostics(agentId);
  }

  /** Map currently active confirmed fault source_ids to their host-trusted incident_id. */
  activeFaultMap(agentId: string): Record<string, string> {
    if (this.closed || this.revoked) return {};
    return this.incidents.activeFaultMap(agentId);
  }

  /** Check whether a source still holds the given confirmed fault incident_id. */
  isActiveFaultIncident(agentId: string, sourceId: string, incidentId: string): boolean {
    if (this.closed || this.revoked) return false;
    return this.incidents.isActiveFault(agentId, sourceId, incidentId);
  }

  /** Acknowledge durably admitted failure diagnostics without clearing incident deduplication state. */
  ackFailureAlerts(agentId: string, sourceIdsOrAlertIds: readonly string[]): void {
    if (this.closed || this.revoked || !sourceIdsOrAlertIds.length) return;
    const pending = this.incidents.pendingDiagnostics(agentId);
    const matchedSourceIds = new Set<string>();
    const inputSet = new Set(sourceIdsOrAlertIds);
    for (const item of pending) {
      if (inputSet.has(item.source_id) || inputSet.has(item.alert_id)) {
        matchedSourceIds.add(item.source_id);
      }
    }
    if (matchedSourceIds.size === 0) {
      for (const id of sourceIdsOrAlertIds) matchedSourceIds.add(id);
    }
    this.incidents.ackNotified(agentId, [...matchedSourceIds], this.nowMs());
  }

  /** Record LLM unavailability during pending fault dispatch and enqueue muted fallback cards after grace. */
  recordLlmUnavailable(agentId: string): void {
    if (this.closed || this.revoked) return;
    const cached = this.get<EventSourceManifest>('manifest');
    const byId = new Map((cached?.sources ?? []).map(s => [s.source_id, s]));
    const cards = this.incidents.recordLlmUnavailable(agentId, byId, this.nowMs());
    for (const card of cards) this.enqueueServiceCard(card);
  }

  /** Clear LLM-unavailable timer once runtime can admit idle wakes again. */
  clearLlmUnavailable(agentId: string): void {
    if (this.closed || this.revoked) return;
    this.incidents.clearLlmUnavailable(agentId, this.nowMs());
  }

  /** Record a failed/timed-out unique diagnostic turn and emit muted fallback service cards immediately. */
  recordDiagnosticTurnFailed(agentId: string, sourceIds: readonly string[]): void {
    if (this.closed || this.revoked || !sourceIds.length) return;
    const cached = this.get<EventSourceManifest>('manifest');
    const byId = new Map((cached?.sources ?? []).map(s => [s.source_id, s]));
    const cards = this.incidents.recordDiagnosticTurnFailed(agentId, sourceIds, byId, this.nowMs());
    for (const card of cards) this.enqueueServiceCard(card);
  }

  /** Lookup a cached desired event source item by source_id (used on incoming webhook delivery). */
  sourceById(sourceId: string): ManagedEventSourceItem | undefined {
    const cached = this.get<EventSourceManifest>('manifest');
    return cached?.sources.find(item => item.source_id === sourceId);
  }

  /** Return all active managed artifact digests currently referenced by cached sources (for orphan GC). */
  activeArtifactDigests(agentId: string): ReadonlySet<string> {
    const cached = this.get<EventSourceManifest>('manifest');
    const digests = new Set<string>();
    for (const item of cached?.sources ?? []) {
      if (item.agent_id !== agentId || item.source_type !== 'local_plugin') continue;
      const digest = item.config?.artifact_digest;
      if (typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest)) digests.add(digest);
    }
    return digests;
  }

  /** Enqueue a sanitized recent-event report back to IM for UI display. */
  reportRecent(frame: EventRecentReportFrame): void {
    if (this.closed || this.revoked) return;
    this.enqueue('event.recent_report', frame as unknown as Record<string, unknown>);
    void this.flush();
  }

  /** Revoke all local event sources when node authority is revoked. */
  revoke(): Promise<void> {
    this.revoked = true;
    return this.serialize(async () => {
      for (const sourceId of [...this.instances.keys()]) {
        await this.drop(sourceId);
      }
      this.db.prepare('DELETE FROM state').run();
      this.db.prepare('DELETE FROM outbox').run();
      this.db.prepare('DELETE FROM alert_state').run();
      this.incidents.clearAll();
      this.lastStatus.clear();
    });
  }

  /** Stop all supervised runtimes cleanly on Node shutdown or update prepare. */
  async stop(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.serialize(async () => {
      for (const sourceId of [...this.instances.keys()]) {
        await this.drop(sourceId);
      }
    });
    this.db.close();
  }

  /** Flush durable status/reconcile/service-card/recent-event outbox frames when relay is ready. */
  async flush(): Promise<void> {
    if (this.closed || this.revoked || !this.options.relay.ready) return;
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      while (!this.closed && !this.revoked && this.options.relay.ready) {
        const row = this.db.prepare('SELECT seq, type, payload FROM outbox ORDER BY seq ASC LIMIT 1').get() as
          | { seq: number; type: string; payload: string }
          | undefined;
        if (!row) break;
        this.inFlightOutboxSeq = row.seq;
        try {
          await this.options.relay.request(row.type, {
            node_id: this.options.nodeId,
            ...(JSON.parse(row.payload) as Record<string, unknown>),
          });
          this.db.prepare('DELETE FROM outbox WHERE seq=?').run(row.seq);
        } catch (error) {
          this.options.onError(error);
          break;
        } finally {
          this.inFlightOutboxSeq = undefined;
        }
      }
    })().finally(() => { this.flushing = undefined; });
    return this.flushing;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(work);
    this.chain = next;
    return next;
  }

  private async drop(sourceId: string): Promise<void> {
    const active = this.instances.get(sourceId);
    if (!active) return;
    this.instances.delete(sourceId);
    try {
      await active.runtime.stop();
    } catch (error) {
      this.options.onError(error);
    }
  }

  private async applyManifest(manifest: EventSourceManifest, sendReceipt: boolean): Promise<void> {
    if (this.closed || this.revoked) return;
    if (manifest.node_id !== this.options.nodeId || manifest.owner_id !== this.options.ownerId) {
      throw new Error('event source manifest identity mismatch');
    }
    const previous = this.get<EventSourceManifest>('manifest');
    if (previous && manifest.manifest_revision < previous.manifest_revision) return;
    const prevById = new Map((previous?.sources ?? []).map(s => [s.source_id, s]));

    const secrets = new Map<string, Record<string, string>>();
    const itemErrors = new Map<string, { code: string; message: string }>();
    for (const item of manifest.sources) {
      try {
        if (item.node_id !== manifest.node_id) throw new Error('Wrong event node');
        if (item.source_type === 'local_plugin') localPluginConfigSchema.parse(item.config);
        if (item.source_type === 'gmail') gmailConfigSchema.parse(item.config);
        secrets.set(item.source_id, this.openSecret(manifest, item));
      } catch {
        itemErrors.set(item.source_id, {
          code: 'secret_decrypt_failed',
          message: '事件源配置或密钥校验失败，请重新保存或授权。',
        });
      }
    }

    const receiptItems: EventSourceReconcileResultFrame['items'] = [];
    const receiptRemovals: EventSourceReconcileResultFrame['removals'] = [];
    const desiredIds = new Set(manifest.sources.map(item => item.source_id));

    for (const removal of manifest.removals) {
      try {
        await this.drop(removal.source_id);
        this.lastStatus.delete(removal.source_id);
        this.db.prepare('DELETE FROM alert_state WHERE source_id=?').run(removal.source_id);
        this.incidents.deleteSource(removal.source_id);
        if (removal.agent_id && removal.source_type) {
          await this.options.purgeSource?.({ sourceId: removal.source_id, agentId: removal.agent_id, sourceType: removal.source_type });
        }
        receiptRemovals.push({ source_id: removal.source_id, removal_token: removal.removal_token, status: 'applied' });
      } catch (error) {
        receiptRemovals.push({ source_id: removal.source_id, removal_token: removal.removal_token, status: 'failed', error_code: 'removal_failed', error_message: error instanceof Error ? error.message : String(error) });
      }
    }

    for (const sourceId of [...this.instances.keys()]) {
      if (!desiredIds.has(sourceId)) {
        await this.drop(sourceId);
        this.lastStatus.delete(sourceId);
        this.db.prepare('DELETE FROM alert_state WHERE source_id=?').run(sourceId);
        this.incidents.deleteSource(sourceId);
      }
    }

    // A bad replacement must not evict a still-authorized, complete offline entry.
    const installed: ManagedEventSourceItem[] = [];
    for (const item of manifest.sources) {
      const prevItem = prevById.get(item.source_id);
      if (prevItem && (prevItem.source_revision !== item.source_revision || prevItem.secret_revision !== item.secret_revision)) {
        this.incidents.onRevisionUpdated(item.source_id, item.source_revision, this.nowMs());
      }

      const secretError = itemErrors.get(item.source_id);
      if (secretError) {
        const prior = previous?.sources.find(old => old.source_id === item.source_id);
        const consumer = (s: ManagedEventSourceItem) => JSON.stringify(eventSourceConsumer(s.source_type, s.config, s.oauth_client_id));
        if (prior?.enabled && item.enabled && item.node_id === manifest.node_id && item.agent_id === prior.agent_id
          && prior.secret_key_id === item.secret_key_id
          && this.options.hasAgent(item.agent_id) && item.source_type === prior.source_type && item.source_type !== 'webhook'
          && item.secret_envelope && (item.source_type !== 'local_plugin' || localPluginConfigSchema.safeParse(item.config).success)
          && consumer(item) === consumer(prior)) {
          installed.push(prior);
        } else await this.drop(item.source_id);
        this.recordStatus(item, randomUUID(), 1, {
          state: 'error',
          code: secretError.code,
          message: secretError.message,
          deterministic: true,
        });
        receiptItems.push({
          source_id: item.source_id,
          source_revision: item.source_revision,
          status: 'failed',
          error_code: secretError.code,
          error_message: secretError.message,
        });
        continue;
      }

      installed.push(item);
      const active = this.instances.get(item.source_id);
      const runnable = item.enabled && this.options.hasAgent(item.agent_id) && this.options.isAgentEnabled(item.agent_id);
      if (!runnable) {
        await this.drop(item.source_id);
        this.recordStatus(item, randomUUID(), 1, { state: 'disabled', code: null, message: null });
        receiptItems.push({ source_id: item.source_id, source_revision: item.source_revision, status: 'applied' });
        continue;
      }

      if (active && this.generation(active.source) === this.generation(item)) {
        receiptItems.push({ source_id: item.source_id, source_revision: item.source_revision, status: 'applied' });
        continue;
      }

      await this.drop(item.source_id);
      try {
        await this.startItem(manifest, item, secrets.get(item.source_id) ?? {});
        receiptItems.push({ source_id: item.source_id, source_revision: item.source_revision, status: 'applied' });
      } catch (error) {
        const message = item.secret_envelope ? '事件源启动失败，请检查节点配置。'
          : error instanceof Error ? error.message : String(error);
        this.recordStatus(item, randomUUID(), 1, { state: 'error', code: 'start_failed', message, deterministic: true });
        receiptItems.push({
          source_id: item.source_id,
          source_revision: item.source_revision,
          status: 'failed',
          error_code: 'start_failed',
          error_message: message,
        });
      }
    }

    this.put('manifest', { ...manifest, sources: installed });
    if (sendReceipt) {
      const receipt: EventSourceReconcileResultFrame = {
        request_id: manifest.request_id,
        manifest_revision: manifest.manifest_revision,
        applied_manifest_revision: manifest.manifest_revision,
        items: receiptItems,
        removals: receiptRemovals,
      };
      this.enqueue('event_source.reconcile.result', receipt as unknown as Record<string, unknown>);
      void this.flush();
    }
  }

  private async startItem(
    manifest: EventSourceManifest,
    item: ManagedEventSourceItem,
    decrypted?: Record<string, string>,
    configOverride?: Record<string, unknown>,
  ): Promise<void> {
    const effectiveItem = configOverride ? { ...item, config: configOverride } : item;
    const secret = decrypted ?? this.openSecret(manifest, item);
    const incarnation = randomUUID();

    if (effectiveItem.source_type === 'webhook') {
      this.recordStatus(effectiveItem, incarnation, 1, { state: 'running', checkSucceeded: true, code: null, message: null });
      return;
    }

    let sequence = 0;
    const tokens = Object.values(secret).filter(Boolean).flatMap(v => [v, encodeURIComponent(v)]);
    const redact = (value: string) => tokens.reduce((text, token) =>
      text === token || token.length >= 4 ? text.replaceAll(token, '[redacted]') : text, value);
    const callbacks: EventSourceCallbacks = {
      status: report => {
        report = {
          ...report,
          code: report.code && redact(report.code),
          message: report.message && redact(report.message),
          accountEmail: report.accountEmail && redact(report.accountEmail),
          lastActivityAt: report.lastActivityAt && redact(report.lastActivityAt),
        };
        const active = this.instances.get(effectiveItem.source_id);
        if (!active || active.incarnation !== incarnation) return;
        active.sequence += 1;
        active.state = report.state;
        active.errorCode = report.code ?? null;
        active.errorMessage = report.message ?? null;
        if (report.lastActivityAt !== undefined) active.lastActivityAt = report.lastActivityAt;
        this.recordStatus(effectiveItem, incarnation, active.sequence, report, manifest, secret);
      },
      emit: async event => {
        const active = this.instances.get(effectiveItem.source_id);
        if (!active || active.incarnation !== incarnation) return 'dropped_disabled';
        active.lastActivityAt = new Date(this.nowMs()).toISOString();
        // Plugin output is untrusted. Strip credential echoes before the inbox or recent-event report.
        if (tokens.length && effectiveItem.source_type === 'local_plugin') {
          event = JSON.parse(JSON.stringify(event, (key, value) => {
            if (key && redact(key) !== key) return undefined;
            return typeof value === 'string' ? redact(value) : value;
          }));
        }
        const outcome = await this.options.onEvent(effectiveItem, event);
        this.reportRecent({
          source_id: effectiveItem.source_id,
          agent_id: effectiveItem.agent_id,
          external_event_id: event.external_event_id,
          delivery_mode: event.delivery,
          title: event.title,
          summary: event.summary,
          outcome,
          occurred_at: event.occurred_at ?? active.lastActivityAt,
        });
        return outcome;
      },
      ...(this.options.eventInbox
        ? {
            getPollCursor: (scopeGeneration = 1) =>
              this.options.eventInbox!.getPollCursor(effectiveItem.agent_id, effectiveItem.source_id, scopeGeneration),
            commitPollBatch: async batch => {
              const active = this.instances.get(effectiveItem.source_id);
              if (!active || active.incarnation !== incarnation) {
                throw new Error('stale_poll_incarnation');
              }
              if (!this.options.isAgentEnabled(effectiveItem.agent_id)) {
                throw new Error('agent_disabled');
              }
              const result = this.options.eventInbox!.commitPollBatch({
                ...batch,
                agent_id: effectiveItem.agent_id,
                source_id: effectiveItem.source_id,
                source_name: effectiveItem.display_name,
                source_type: effectiveItem.source_type,
                now_ms: batch.now_ms ?? this.nowMs(),
              });
              const nowIso = new Date(this.nowMs()).toISOString();
              if (result.outcomes.length > 0) active.lastActivityAt = nowIso;
              const outcomes: EventIngestOutcome[] = [];
              for (const entry of result.outcomes) {
                const outcome: EventIngestOutcome = entry.deduped
                  ? 'deduped'
                  : entry.event.delivery_mode === 'immediate_wake'
                    ? 'woken'
                    : 'inbox';
                outcomes.push(outcome);
                this.reportRecent({
                  source_id: effectiveItem.source_id,
                  agent_id: effectiveItem.agent_id,
                  external_event_id: entry.event.external_event_id,
                  delivery_mode: entry.event.delivery_mode,
                  title: entry.event.title,
                  summary: entry.event.summary,
                  outcome,
                  occurred_at: entry.event.occurred_at,
                });
              }
              if (result.hasImmediateWake && this.options.onPollBatchImmediateWake) {
                await this.options.onPollBatchImmediateWake(effectiveItem.agent_id);
              }
              return { result, outcomes };
            },
          }
        : {}),
    };

    const runtime = this.options.create(effectiveItem, secret, callbacks);
    if (!runtime) {
      this.recordStatus(effectiveItem, incarnation, ++sequence, { state: 'running', checkSucceeded: true, code: null, message: null });
      return;
    }

    const active: ActiveInstance = {
      source: effectiveItem,
      runtime,
      incarnation,
      sequence: ++sequence,
      state: 'starting',
      errorCode: null,
      errorMessage: null,
      lastActivityAt: null,
    };
    this.instances.set(effectiveItem.source_id, active);
    this.recordStatus(effectiveItem, incarnation, active.sequence, { state: 'starting', code: null, message: null });
    try {
      await runtime.start();
    } catch (error) {
      if (this.instances.get(effectiveItem.source_id)?.incarnation === incarnation) {
        this.instances.delete(effectiveItem.source_id);
      }
      try {
        await runtime.stop();
      } catch {
        /* ignore cleanup errors after failed start */
      }
      throw error;
    }
  }

  private recordStatus(
    item: ManagedEventSourceItem,
    incarnation: string,
    sequence: number,
    report: EventSourceStatusUpdate,
    manifest?: EventSourceManifest,
    secret?: Record<string, string>,
  ): void {
    const agentRunnable = item.enabled && this.options.hasAgent(item.agent_id) && this.options.isAgentEnabled(item.agent_id);
    const transition = this.incidents.transition(item, report, {
      nowMs: this.nowMs(),
      isOnline: this.isOnline(),
      agentRunnable,
    });

    this.lastStatus.set(item.source_id, {
      state: transition.runtimeState,
      errorCode: transition.errorCode,
      errorMessage: transition.errorMessage,
      lastActivityAt: report.lastActivityAt ?? transition.lastSuccessAt ?? this.lastStatus.get(item.source_id)?.lastActivityAt ?? null,
    });

    const frame = buildEventSourceStatusFrame(item, incarnation, sequence, report, transition);
    this.enqueue('event_source.status', frame as unknown as Record<string, unknown>);
    if (transition.recoveryServiceCard) this.enqueueServiceCard(transition.recoveryServiceCard);
    void this.flush();

    if (transition.shouldTryRollback && transition.rollbackConfig && manifest) {
      const rollbackCfg = transition.rollbackConfig;
      void this.serialize(async () => {
        if (this.instances.get(item.source_id)?.incarnation !== incarnation) return;
        await this.drop(item.source_id);
        await this.startItem(manifest, item, secret, rollbackCfg);
      }).catch(error => this.options.onError(error));
      return;
    }

    if (transition.shouldCircuitBreak) {
      const active = this.instances.get(item.source_id);
      if (active?.incarnation === incarnation && active.runtime.pauseCircuit) {
        void Promise.resolve(active.runtime.pauseCircuit()).catch(error => this.options.onError(error));
      }
    }

    if (transition.newConfirmedFailure && this.options.onSourceFailure) {
      void Promise.resolve(this.options.onSourceFailure(transition.newConfirmedFailure)).catch(error => this.options.onError(error));
    }
  }
}
