import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ChannelKey, type ProtocolFrame } from '@nano/channels';
import type {
  EventDeliveryMode,
  EventRecentReportFrame,
  EventSourceManifest,
  EventSourceReconcileResultFrame,
  EventSourceRuntimeState,
  EventSourceStatusFrame,
  EventSourceType,
  ManagedEventSourceItem,
} from '@nano/product-contracts';

export interface EventSourceStatusUpdate {
  state: EventSourceRuntimeState;
  code?: string | null;
  message?: string | null;
  lastActivityAt?: string | null;
  accountEmail?: string | null;
}

export interface EmittedSourceEvent {
  external_event_id: string;
  delivery: EventDeliveryMode;
  title: string;
  summary?: string;
  payload?: unknown;
  occurred_at?: string;
}

export interface EventSourceRuntime {
  start(): Promise<void>;
  stop(): Promise<void> | void;
  retry?(): Promise<void>;
  /** Reset incremental baseline cursor when the owning Agent is disabled (distinct from normal Node restart). */
  resetCursor?(): Promise<void> | void;
}

export interface EventSourceDiagnosticView {
  source_id: string;
  display_name: string;
  source_type: EventSourceType;
  enabled: boolean;
  runtime_state: EventSourceRuntimeState;
  last_activity_at: string | null;
  error_code: string | null;
  error_message: string | null;
  /** Read-only non-secret launch metadata for local_plugin troubleshooting. */
  command?: string;
  args?: string[];
  cwd?: string | null;
  /** Read-only non-secret account email for gmail troubleshooting. */
  account_email?: string | null;
}

export interface EventSourceFailureDiagnostic {
  alert_id: string;
  agent_id: string;
  source_id: string;
  source_type: EventSourceType;
  display_name: string;
  source_revision: number;
  runtime_state: 'error' | 'auth_expired';
  error_code: string | null;
  error_message: string | null;
  last_activity_at: string | null;
  occurred_at: string;
  command?: string;
  args?: string[];
  cwd?: string | null;
  account_email?: string | null;
}

/** Extract strictly non-secret source location metadata for Agent troubleshooting. */
function nonSecretSourceMetadata(
  item: ManagedEventSourceItem,
  accountEmailOverride?: string | null,
): Pick<EventSourceDiagnosticView, 'command' | 'args' | 'cwd' | 'account_email'> {
  const cfg = item.config && typeof item.config === 'object' ? item.config : {};
  if (item.source_type === 'local_plugin') {
    const command = typeof cfg.command === 'string' && cfg.command.trim() ? cfg.command : undefined;
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((entry): entry is string => typeof entry === 'string')
      : undefined;
    const cwd = typeof cfg.cwd === 'string' && cfg.cwd.trim() ? cfg.cwd : null;
    return {
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(cwd !== null ? { cwd } : {}),
    };
  }
  if (item.source_type === 'gmail') {
    const configuredEmail = typeof cfg.account_email === 'string' && cfg.account_email.trim() ? cfg.account_email : null;
    const accountEmail = accountEmailOverride ?? configuredEmail;
    return accountEmail ? { account_email: accountEmail } : {};
  }
  return {};
}

interface Options {
  nodeId: string;
  ownerId: string;
  key: ChannelKey;
  hasAgent(agentId: string): boolean;
  isAgentEnabled(agentId: string): boolean;
  relay: { readonly ready: boolean; request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> };
  create(
    source: ManagedEventSourceItem,
    secret: Record<string, string>,
    callbacks: {
      status(report: EventSourceStatusUpdate): void;
      emit(event: EmittedSourceEvent): Promise<void>;
    },
  ): EventSourceRuntime | null;
  onEvent(source: ManagedEventSourceItem, event: EmittedSourceEvent): Promise<'inbox' | 'woken' | 'deduped' | 'dropped_disabled'>;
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

/** Manages encrypted multi-instance external event sources with offline autonomy and durable status outbox. */
export class ManagedEventSources {
  private readonly db: DatabaseSync;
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

  constructor(path: string, private readonly options: Options) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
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
        let carriedEmail = typeof payload.account_email === 'string' && payload.account_email ? payload.account_email : undefined;
        let carriedActivity = typeof payload.last_activity_at === 'string' && payload.last_activity_at ? payload.last_activity_at : undefined;
        for (const row of existing) {
          try {
            const parsed = JSON.parse(row.payload) as Record<string, unknown>;
            if (parsed.observed_revision !== payload.observed_revision) continue;
            if (!carriedEmail && typeof parsed.account_email === 'string' && parsed.account_email) {
              carriedEmail = parsed.account_email;
            }
            if (!carriedActivity && typeof parsed.last_activity_at === 'string' && parsed.last_activity_at) {
              carriedActivity = parsed.last_activity_at;
            }
          } catch {
            /* ignore malformed legacy payload */
          }
        }
        nextPayload = {
          ...payload,
          ...(carriedActivity ? { last_activity_at: carriedActivity } : {}),
          ...(carriedEmail ? { account_email: carriedEmail } : {}),
        };
        const del = this.db.prepare('DELETE FROM outbox WHERE seq=?');
        for (const row of existing) del.run(row.seq);
      }
    }
    this.db.prepare('INSERT INTO outbox(type, payload) VALUES(?,?)').run(type, JSON.stringify(nextPayload));
  }

  private generation(item: ManagedEventSourceItem): string {
    return `${item.source_type}:${item.source_revision}:${item.secret_revision}:${item.enabled ? 1 : 0}:${JSON.stringify(item.config)}`;
  }

  private openSecret(cached: EventSourceManifest, item: ManagedEventSourceItem): Record<string, string> {
    if (!item.secret_envelope) return {};
    return this.options.key.openEventSource(item.secret_envelope, {
      owner_id: cached.owner_id,
      node_id: cached.node_id,
      agent_id: item.agent_id,
      source_id: item.source_id,
      source_type: item.source_type,
      secret_revision: item.secret_revision,
    });
  }

  /** Start from locally cached encrypted manifest before relay connects for offline autonomy. */
  async start(): Promise<void> {
    const cached = this.get<EventSourceManifest>('manifest');
    if (cached && !this.revoked) {
      await this.serialize(() => this.applyManifest(cached, false));
    }
    if (!this.timer && !this.closed) {
      this.timer = setInterval(() => { void this.flush(); }, 1000);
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
      for (const [sourceId, instance] of [...this.instances.entries()]) {
        if (instance.source.agent_id !== agentId) continue;
        await this.drop(sourceId);
        try {
          await instance.runtime.resetCursor?.();
        } catch (error) {
          this.options.onError(error);
        }
        this.lastStatus.set(sourceId, {
          state: 'disabled',
          errorCode: null,
          errorMessage: null,
          lastActivityAt: instance.lastActivityAt,
        });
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

  /** Trigger manual retry on one active or errored managed event source. */
  retry(agentId: string, sourceId: string): Promise<{ ok: boolean; error?: string }> {
    return this.serialize(async () => {
      const cached = this.get<EventSourceManifest>('manifest');
      const item = cached?.sources.find(s => s.agent_id === agentId && s.source_id === sourceId);
      if (!cached || !item) return { ok: false, error: 'event_source_not_found' };
      if (!item.enabled || !this.options.isAgentEnabled(agentId)) return { ok: false, error: 'event_source_disabled' };
      // Clear dedupe key on explicit retry so a repeated failure still surfaces to the Agent.
      this.db.prepare('DELETE FROM alert_state WHERE source_id=?').run(sourceId);
      const active = this.instances.get(sourceId);
      if (active?.runtime.retry) {
        await active.runtime.retry();
        return { ok: true };
      }
      await this.drop(sourceId);
      await this.startItem(cached, item);
      void this.flush();
      return { ok: true };
    });
  }

  /** Permanently remove all cached/running event sources owned by a deleted Agent. */
  purgeAgent(agentId: string): Promise<void> {
    return this.serialize(async () => {
      this.db.prepare('DELETE FROM alert_state WHERE agent_id=?').run(agentId);
      const cached = this.get<EventSourceManifest>('manifest');
      const purgedIds = new Set<string>();
      for (const [sourceId, instance] of [...this.instances.entries()]) {
        if (instance.source.agent_id !== agentId) continue;
        await this.drop(sourceId);
        await this.options.purgeSource?.({ sourceId, agentId, sourceType: instance.source.source_type });
        this.lastStatus.delete(sourceId);
        this.db.prepare("DELETE FROM outbox WHERE json_extract(payload,'$.source_id')=?").run(sourceId);
        purgedIds.add(sourceId);
      }
      if (cached) {
        for (const item of cached.sources) {
          if (item.agent_id !== agentId || purgedIds.has(item.source_id)) continue;
          await this.drop(item.source_id);
          await this.options.purgeSource?.({ sourceId: item.source_id, agentId, sourceType: item.source_type });
          this.lastStatus.delete(item.source_id);
          this.db.prepare("DELETE FROM outbox WHERE json_extract(payload,'$.source_id')=?").run(item.source_id);
          purgedIds.add(item.source_id);
        }
        const remaining = cached.sources.filter(item => item.agent_id !== agentId);
        this.put('manifest', { ...cached, sources: remaining });
      }
    });
  }

  /** Return read-only, secret-free diagnostic status for an Agent's events(action="sources") tool. */
  listAgentSources(agentId: string): EventSourceDiagnosticView[] {
    const cached = this.get<EventSourceManifest>('manifest');
    const items = (cached?.sources ?? []).filter(item => item.agent_id === agentId);
    return items.map(item => {
      const active = this.instances.get(item.source_id);
      const recorded = this.lastStatus.get(item.source_id);
      const state: EventSourceRuntimeState = active?.state
        ?? recorded?.state
        ?? (!item.enabled || !this.options.isAgentEnabled(agentId) ? 'disabled' : item.source_type === 'webhook' ? 'running' : 'starting');
      return {
        source_id: item.source_id,
        display_name: item.display_name,
        source_type: item.source_type,
        enabled: item.enabled,
        runtime_state: state,
        last_activity_at: active?.lastActivityAt ?? recorded?.lastActivityAt ?? null,
        error_code: active?.errorCode ?? recorded?.errorCode ?? null,
        error_message: active?.errorMessage ?? recorded?.errorMessage ?? null,
        ...nonSecretSourceMetadata(item),
      };
    });
  }

  /** List durable pending event-source failure diagnostics waiting to wake an Agent. */
  pendingFailureAlerts(agentId: string): EventSourceFailureDiagnostic[] {
    if (this.closed || this.revoked) return [];
    const rows = this.db
      .prepare('SELECT pending_json FROM alert_state WHERE agent_id=? AND pending_json IS NOT NULL ORDER BY updated_at ASC')
      .all(agentId) as { pending_json: string }[];
    const diagnostics: EventSourceFailureDiagnostic[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.pending_json) as EventSourceFailureDiagnostic;
        if (parsed && typeof parsed.alert_id === 'string' && parsed.agent_id === agentId) {
          diagnostics.push(parsed);
        }
      } catch {
        /* ignore malformed persisted diagnostic */
      }
    }
    return diagnostics;
  }

  /** Acknowledge durably admitted failure diagnostics without clearing deduplication state. */
  ackFailureAlerts(agentId: string, alertIds: readonly string[]): void {
    if (this.closed || this.revoked || !alertIds.length) return;
    const ids = new Set(alertIds);
    const rows = this.db
      .prepare('SELECT source_id, pending_json FROM alert_state WHERE agent_id=? AND pending_json IS NOT NULL')
      .all(agentId) as { source_id: string; pending_json: string }[];
    const clearPending = this.db.prepare('UPDATE alert_state SET pending_json=NULL, updated_at=? WHERE source_id=?');
    const at = new Date().toISOString();
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.pending_json) as { alert_id?: unknown };
        if (typeof parsed.alert_id === 'string' && ids.has(parsed.alert_id)) {
          clearPending.run(at, row.source_id);
        }
      } catch {
        clearPending.run(at, row.source_id);
      }
    }
  }

  /** Lookup a cached desired event source item by source_id (used on incoming webhook delivery). */
  sourceById(sourceId: string): ManagedEventSourceItem | undefined {
    const cached = this.get<EventSourceManifest>('manifest');
    return cached?.sources.find(item => item.source_id === sourceId);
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

  /** Flush durable status/reconcile/recent-event outbox frames when relay is ready. */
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

    // Validate and decrypt all items before mutating active instances.
    const secrets = new Map<string, Record<string, string>>();
    const itemErrors = new Map<string, { code: string; message: string }>();
    for (const item of manifest.sources) {
      try {
        secrets.set(item.source_id, this.openSecret(manifest, item));
      } catch (error) {
        itemErrors.set(item.source_id, {
          code: 'secret_decrypt_failed',
          message: error instanceof Error ? error.message : 'Failed to decrypt event source secret',
        });
      }
    }

    const receiptItems: EventSourceReconcileResultFrame['items'] = [];
    const receiptRemovals: EventSourceReconcileResultFrame['removals'] = [];

    // Process removals first.
    const desiredIds = new Set(manifest.sources.map(item => item.source_id));
    for (const removal of manifest.removals) {
      try {
        await this.drop(removal.source_id);
        this.lastStatus.delete(removal.source_id);
        this.db.prepare('DELETE FROM alert_state WHERE source_id=?').run(removal.source_id);
        if (removal.agent_id && removal.source_type) {
          await this.options.purgeSource?.({
            sourceId: removal.source_id,
            agentId: removal.agent_id,
            sourceType: removal.source_type,
          });
        }
        receiptRemovals.push({
          source_id: removal.source_id,
          removal_token: removal.removal_token,
          status: 'applied',
        });
      } catch (error) {
        receiptRemovals.push({
          source_id: removal.source_id,
          removal_token: removal.removal_token,
          status: 'failed',
          error_code: 'removal_failed',
          error_message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Drop instances no longer in desired manifest.
    for (const sourceId of [...this.instances.keys()]) {
      if (!desiredIds.has(sourceId)) {
        await this.drop(sourceId);
        this.lastStatus.delete(sourceId);
        this.db.prepare('DELETE FROM alert_state WHERE source_id=?').run(sourceId);
      }
    }

    // Reconcile desired sources.
    for (const item of manifest.sources) {
      const secretError = itemErrors.get(item.source_id);
      if (secretError) {
        await this.drop(item.source_id);
        this.recordStatus(item, randomUUID(), 1, {
          state: 'error',
          code: secretError.code,
          message: secretError.message,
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
        const message = error instanceof Error ? error.message : String(error);
        this.recordStatus(item, randomUUID(), 1, { state: 'error', code: 'start_failed', message });
        receiptItems.push({
          source_id: item.source_id,
          source_revision: item.source_revision,
          status: 'failed',
          error_code: 'start_failed',
          error_message: message,
        });
      }
    }

    this.put('manifest', manifest);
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

  private async startItem(manifest: EventSourceManifest, item: ManagedEventSourceItem, decrypted?: Record<string, string>): Promise<void> {
    const secret = decrypted ?? this.openSecret(manifest, item);
    const incarnation = randomUUID();

    // Webhook sources are edge-terminated at IM server; no node runtime process needed.
    if (item.source_type === 'webhook') {
      this.recordStatus(item, incarnation, 1, { state: 'running', code: null, message: null });
      return;
    }

    let sequence = 0;
    const runtime = this.options.create(item, secret, {
      status: report => {
        const active = this.instances.get(item.source_id);
        if (!active || active.incarnation !== incarnation) return;
        active.sequence += 1;
        active.state = report.state;
        active.errorCode = report.code ?? null;
        active.errorMessage = report.message ?? null;
        if (report.lastActivityAt !== undefined) active.lastActivityAt = report.lastActivityAt;
        this.recordStatus(item, incarnation, active.sequence, report);
      },
      emit: async event => {
        const active = this.instances.get(item.source_id);
        if (!active || active.incarnation !== incarnation) return;
        active.lastActivityAt = new Date().toISOString();
        const outcome = await this.options.onEvent(item, event);
        this.reportRecent({
          source_id: item.source_id,
          agent_id: item.agent_id,
          external_event_id: event.external_event_id,
          delivery_mode: event.delivery,
          title: event.title,
          summary: event.summary,
          outcome,
          occurred_at: event.occurred_at ?? active.lastActivityAt,
        });
      },
    });

    if (!runtime) {
      this.recordStatus(item, incarnation, ++sequence, { state: 'running', code: null, message: null });
      return;
    }

    const active: ActiveInstance = {
      source: item,
      runtime,
      incarnation,
      sequence: ++sequence,
      state: 'starting',
      errorCode: null,
      errorMessage: null,
      lastActivityAt: null,
    };
    this.instances.set(item.source_id, active);
    this.recordStatus(item, incarnation, active.sequence, { state: 'starting', code: null, message: null });
    await runtime.start();
  }

  private recordStatus(item: ManagedEventSourceItem, incarnation: string, sequence: number, report: EventSourceStatusUpdate): void {
    this.lastStatus.set(item.source_id, {
      state: report.state,
      errorCode: report.code ?? null,
      errorMessage: report.message ?? null,
      lastActivityAt: report.lastActivityAt ?? this.lastStatus.get(item.source_id)?.lastActivityAt ?? null,
    });
    const frame: EventSourceStatusFrame = {
      source_id: item.source_id,
      agent_id: item.agent_id,
      observed_revision: item.source_revision,
      runtime_incarnation: incarnation,
      status_sequence: sequence,
      runtime_state: report.state,
      error_code: report.code ?? null,
      error_message: report.message ?? null,
      last_activity_at: report.lastActivityAt ?? null,
      ...(report.accountEmail ? { account_email: report.accountEmail } : {}),
    };
    this.enqueue('event_source.status', frame as unknown as Record<string, unknown>);
    void this.flush();
    this.updateAlertState(item, report);
  }

  private updateAlertState(item: ManagedEventSourceItem, report: EventSourceStatusUpdate): void {
    if (this.closed || this.revoked) return;
    const at = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT last_alert_key, pending_json FROM alert_state WHERE source_id=?')
      .get(item.source_id) as { last_alert_key: string | null; pending_json: string | null } | undefined;
    const prevKey = existing?.last_alert_key ?? null;
    const isFailure = report.state === 'error' || report.state === 'auth_expired';

    if (report.state === 'running' || report.state === 'disabled') {
      this.db
        .prepare(
          `INSERT INTO alert_state(source_id, agent_id, last_alert_key, pending_json, updated_at)
           VALUES(?,?,NULL,NULL,?)
           ON CONFLICT(source_id) DO UPDATE SET
             agent_id=excluded.agent_id,
             last_alert_key=NULL,
             pending_json=NULL,
             updated_at=excluded.updated_at`,
        )
        .run(item.source_id, item.agent_id, at);
      return;
    }

    if (!isFailure) {
      // Preserve last_alert_key and any undelivered pending diagnostic across transient 'starting' retries.
      return;
    }

    const alertKey = `${report.state}:${report.code ?? 'error'}:${item.source_revision}`;
    const shouldNotify =
      alertKey !== prevKey
      && item.enabled
      && this.options.hasAgent(item.agent_id)
      && this.options.isAgentEnabled(item.agent_id);

    if (!shouldNotify) return;

    const diagnostic: EventSourceFailureDiagnostic = {
      alert_id: randomUUID(),
      agent_id: item.agent_id,
      source_id: item.source_id,
      source_type: item.source_type,
      display_name: item.display_name,
      source_revision: item.source_revision,
      runtime_state: report.state as 'error' | 'auth_expired',
      error_code: report.code ?? null,
      error_message: report.message ? report.message.slice(0, 500) : null,
      last_activity_at: report.lastActivityAt ?? this.lastStatus.get(item.source_id)?.lastActivityAt ?? null,
      occurred_at: at,
      ...nonSecretSourceMetadata(item, report.accountEmail),
    };

    this.db
      .prepare(
        `INSERT INTO alert_state(source_id, agent_id, last_alert_key, pending_json, updated_at)
         VALUES(?,?,?,?,?)
         ON CONFLICT(source_id) DO UPDATE SET
           agent_id=excluded.agent_id,
           last_alert_key=excluded.last_alert_key,
           pending_json=excluded.pending_json,
           updated_at=excluded.updated_at`,
      )
      .run(item.source_id, item.agent_id, alertKey, JSON.stringify(diagnostic), at);

    if (this.options.onSourceFailure) {
      void Promise.resolve(this.options.onSourceFailure(diagnostic)).catch(error => this.options.onError(error));
    }
  }
}
