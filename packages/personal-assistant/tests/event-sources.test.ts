import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChannelKey } from '@nano/channels';
import type {
  AgentConfiguration,
  EventSourceManifest,
  GmailEventSourceConfig,
  RuntimePort,
} from '@nano/product-contracts';
import {
  EventInboxStore,
  GlobalAgent,
  GmailEventSourceDriver,
  Heartbeat,
  InboxStore,
  ManagedEventSources,
  NodeStore,
  ProactiveCoordinator,
  classifyGmailMessage,
} from '../src/index.js';

describe('EventInboxStore', () => {
  it('ingests idempotently, summarizes unread, tracks nightly cycles, and clears on disable/purge', () => {
    const store = new EventInboxStore(':memory:');
    try {
      const first = store.ingest({
        agent_id: 'pa',
        source_id: 'es-1',
        source_type: 'webhook',
        source_name: '快捷指令',
        external_event_id: 'evt-1',
        delivery_mode: 'silent_inbox',
        title: '电费账单已出',
        summary: '本月电费 128 元',
        payload: { amount: 128 },
        occurred_at: '2026-12-01T10:00:00Z',
      });
      expect(first.deduped).toBe(false);

      const dup = store.ingest({
        agent_id: 'pa',
        source_id: 'es-1',
        source_type: 'webhook',
        source_name: '快捷指令',
        external_event_id: 'evt-1',
        delivery_mode: 'silent_inbox',
        title: 'duplicate',
        summary: '',
        occurred_at: '2026-12-01T10:00:00Z',
      });
      expect(dup.deduped).toBe(true);

      const wake = store.ingest({
        agent_id: 'pa',
        source_id: 'es-2',
        source_type: 'gmail',
        source_name: 'Gmail',
        external_event_id: 'msg-1',
        delivery_mode: 'immediate_wake',
        title: '航班改签通知',
        summary: 'CA1234 改签至 18:30',
        occurred_at: '2026-12-01T10:05:00Z',
      });
      expect(wake.deduped).toBe(false);

      const summary = store.unreadSummary('pa');
      expect(summary.total).toBe(2);
      expect(summary.by_source).toHaveLength(2);

      const listed = store.list('pa', { status: 'unread' });
      expect(listed.events).toHaveLength(2);
      const read = store.read('pa', { event_id: first.event.event_id });
      expect(read.events[0]?.payload).toEqual({ amount: 128 });

      expect(store.pendingWakeEvents('pa')).toHaveLength(1);
      store.advanceWakeWatermark('pa', wake.event.seq);
      expect(store.pendingWakeEvents('pa')).toHaveLength(0);

      const acked = store.ack('pa', [first.event.event_id, wake.event.event_id]);
      expect(acked.acknowledged).toHaveLength(2);
      expect(acked.unread_total).toBe(0);

      store.ingest({
        agent_id: 'pa',
        source_id: 'es-1',
        source_type: 'webhook',
        source_name: '快捷指令',
        external_event_id: 'evt-2',
        delivery_mode: 'immediate_wake',
        title: '待唤醒事件',
        summary: '将在停用时清理',
        occurred_at: '2026-12-01T11:00:00Z',
      });
      store.clearOnDisable('pa');
      expect(store.pendingWakeEvents('pa')).toHaveLength(0);
      expect(store.unreadSummary('pa').total).toBe(0);

      store.ingest({
        agent_id: 'pa',
        source_id: 'es-1',
        source_type: 'webhook',
        source_name: '快捷指令',
        external_event_id: 'evt-3',
        delivery_mode: 'silent_inbox',
        title: '删除源前事件',
        summary: '将被 purgeSource 删除',
        occurred_at: '2026-12-01T11:05:00Z',
      });
      expect(store.unreadSummary('pa').total).toBe(1);
      store.purgeSource('pa', 'es-1');
      expect(store.unreadSummary('pa').total).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe('ManagedEventSources', () => {
  it('reconciles sealed credentials, restarts autonomously offline from cache, and flushes outbox on reconnect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-managed-es-'));
    try {
      const key = await ChannelKey.load(join(dir, 'key.pem'));
      const sent: { type: string; payload: Record<string, unknown> }[] = [];
      let relayReady = true;
      const relay = {
        get ready() { return relayReady; },
        async request(type: string, payload: Record<string, unknown>) {
          sent.push({ type, payload });
          return { type: `${type}.result`, payload: { ok: true } };
        },
      };

      const startedSecrets: Record<string, string>[] = [];
      let stoppedCount = 0;
      const dbPath = join(dir, 'event-sources.sqlite3');

      const manager1 = new ManagedEventSources(dbPath, {
        nodeId: 'node-1',
        ownerId: 'owner-1',
        key,
        relay,
        hasAgent: id => id === 'pa',
        isAgentEnabled: () => true,
        onError: () => {},
        onEvent: async () => 'inbox',
        create: (_source, secret, callbacks) => ({
          async start() {
            startedSecrets.push(secret);
            callbacks.status({ state: 'running', lastActivityAt: '2026-12-01T12:00:00Z' });
          },
          async stop() {
            stoppedCount++;
          },
        }),
      });

      await manager1.start();
      const envelope = key.sealEventSource(
        { API_KEY: 'super-secret-value' },
        {
          owner_id: 'owner-1',
          node_id: 'node-1',
          agent_id: 'pa',
          source_id: 'es-local-1',
          source_type: 'local_plugin',
          secret_revision: 1,
        },
      );
      const manifest: EventSourceManifest = {
        request_id: 'req-1',
        node_id: 'node-1',
        owner_id: 'owner-1',
        manifest_revision: 1,
        sources: [{
          source_id: 'es-local-1',
          node_id: 'node-1',
          agent_id: 'pa',
          source_type: 'local_plugin',
          display_name: '本地监听',
          enabled: true,
          config: { command: 'node', args: ['watch.js'] },
          secret_key_id: key.registration.credential_key_id,
          secret_envelope: envelope,
          secret_revision: 1,
          source_revision: 1,
        }],
        removals: [],
      };

      await manager1.reconcile(manifest);
      expect(startedSecrets).toEqual([{ API_KEY: 'super-secret-value' }]);
      const diagnostics = manager1.listAgentSources('pa');
      expect(diagnostics).toHaveLength(1);
      expect(JSON.stringify(diagnostics)).not.toContain('super-secret-value');
      const broken = structuredClone(manifest);
      broken.manifest_revision++;
      broken.sources[0]!.source_revision++;
      broken.sources[0]!.secret_envelope!.ciphertext = 'invalid';
      await manager1.reconcile(broken);
      expect(stoppedCount).toBe(0);
      expect(manager1.sourceById('es-local-1')?.source_revision).toBe(1);
      await manager1.stop();
      expect(stoppedCount).toBe(1);

      // Restart offline: must boot directly from encrypted cache without IM!
      relayReady = false;
      sent.length = 0;
      const manager2 = new ManagedEventSources(dbPath, {
        nodeId: 'node-1',
        ownerId: 'owner-1',
        key,
        relay,
        hasAgent: id => id === 'pa',
        isAgentEnabled: () => true,
        onError: () => {},
        onEvent: async () => 'inbox',
        create: (_source, secret, callbacks) => ({
          async start() {
            startedSecrets.push(secret);
            callbacks.status({ state: 'running', lastActivityAt: '2026-12-01T12:05:00Z' });
          },
          async stop() { stoppedCount++; },
        }),
      });
      await manager2.start();
      expect(startedSecrets).toHaveLength(2);
      expect(startedSecrets[1]).toEqual({ API_KEY: 'super-secret-value' });
      expect(sent).toHaveLength(0);

      // Reconnect flushes buffered status frame.
      relayReady = true;
      await manager2.flush();
      expect(sent.some(frame => frame.type === 'event_source.status')).toBe(true);
      await manager2.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('purges paused/webhook/disabled cached sources on Agent deletion, stops before resetCursor on pauseAgent, and coalesces offline status outbox', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-es-purge-coalesce-'));
    try {
      const key = await ChannelKey.load(join(dir, 'key.pem'));
      let relayReady = false;
      const sent: { type: string; payload: Record<string, unknown> }[] = [];
      const purged: string[] = [];
      const lifecycleOrder: string[] = [];
      let statusCb: ((report: { state: 'running' | 'error'; code?: string | null; message?: string | null; accountEmail?: string | null; lastActivityAt?: string | null }) => void) | undefined;

      const manager = new ManagedEventSources(join(dir, 'es.sqlite3'), {
        nodeId: 'node-1',
        ownerId: 'owner-1',
        key,
        relay: {
          get ready() { return relayReady; },
          async request(type, payload) {
            sent.push({ type, payload });
            return { type: `${type}.result`, payload: { ok: true } };
          },
        },
        hasAgent: id => id === 'pa',
        isAgentEnabled: () => true,
        onError: () => {},
        onEvent: async () => 'inbox',
        purgeSource: async ({ sourceId, sourceType }) => {
          purged.push(`${sourceType}:${sourceId}`);
        },
        create: (source, _secret, callbacks) => {
          statusCb = callbacks.status;
          return {
            async start() {
              callbacks.status({ state: 'running', accountEmail: 'alice@gmail.com', lastActivityAt: '2026-12-01T10:00:00Z' });
            },
            async stop() {
              await new Promise(r => setTimeout(r, 15));
              lifecycleOrder.push(`stop:${source.source_id}`);
            },
            async resetCursor() {
              lifecycleOrder.push(`resetCursor:${source.source_id}`);
            },
          };
        },
      });

      await manager.reconcile({
        request_id: 'req-p1',
        node_id: 'node-1',
        owner_id: 'owner-1',
        manifest_revision: 1,
        sources: [
          {
            source_id: 'es-gmail-active',
            node_id: 'node-1',
            agent_id: 'pa',
            source_type: 'gmail',
            display_name: 'Gmail',
            enabled: true,
            config: { poll_interval_seconds: 60 },
            secret_revision: 0,
            source_revision: 1,
          },
          {
            source_id: 'es-hook-edge',
            node_id: 'node-1',
            agent_id: 'pa',
            source_type: 'webhook',
            display_name: 'Webhook',
            enabled: true,
            config: {},
            secret_revision: 0,
            source_revision: 1,
          },
          {
            source_id: 'es-local-disabled',
            node_id: 'node-1',
            agent_id: 'pa',
            source_type: 'local_plugin',
            display_name: 'Disabled Local',
            enabled: false,
            config: { command: 'node', args: ['noop.js'] },
            secret_revision: 0,
            source_revision: 1,
          },
        ],
        removals: [],
      });

      // Emit repeated offline status bounces on es-gmail-active; must coalesce into 1 row preserving account_email & last_activity_at!
      for (let i = 0; i < 12; i++) {
        statusCb!({ state: 'error', code: 'sync_error', message: `fail-${i}` });
        statusCb!({ state: 'running' });
      }
      relayReady = true;
      await manager.flush();
      const gmailStatuses = sent.filter(f => f.type === 'event_source.status' && f.payload.source_id === 'es-gmail-active');
      expect(gmailStatuses).toHaveLength(1);
      expect(gmailStatuses[0]!.payload).toMatchObject({
        source_id: 'es-gmail-active',
        runtime_state: 'running',
        account_email: 'alice@gmail.com',
        last_activity_at: '2026-12-01T10:00:00Z',
      });

      // pauseAgent MUST await stop() completely BEFORE calling resetCursor()!
      await manager.pauseAgent('pa');
      expect(lifecycleOrder).toEqual(['stop:es-gmail-active', 'resetCursor:es-gmail-active']);

      // Deleting an already-paused Agent MUST still invoke purgeSource for all cached sources (gmail + webhook + disabled local_plugin)!
      await manager.purgeAgent('pa');
      expect(purged.sort()).toEqual([
        'gmail:es-gmail-active',
        'local_plugin:es-local-disabled',
        'webhook:es-hook-edge',
      ]);
      expect(manager.listAgentSources('pa')).toEqual([]);
      await manager.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('GmailEventSourceDriver', () => {
  it('classifies Gmail messages into ignore, silent_inbox, and immediate_wake', () => {
    const cfg: GmailEventSourceConfig = {
      poll_interval_seconds: 60,
      wake_keywords: ['航班', '异常登录'],
      wake_senders: ['alerts@bank.com'],
      ignore_categories: ['CATEGORY_PROMOTIONS', 'SPAM', 'TRASH'],
    };
    expect(classifyGmailMessage({ id: '1', labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'], payload: { headers: [{ name: 'Subject', value: '航班促销' }] } }, cfg)).toEqual({ action: 'ignore' });
    expect(classifyGmailMessage({ id: '2', labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: '周报汇总' }, { name: 'From', value: 'team@co.com' }] } }, cfg)).toMatchObject({ action: 'emit', delivery: 'silent_inbox' });
    expect(classifyGmailMessage({ id: '3', labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: '您的航班已改签' }, { name: 'From', value: 'air@airline.com' }] } }, cfg)).toMatchObject({ action: 'emit', delivery: 'immediate_wake' });
    expect(classifyGmailMessage({ id: '4', labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: 'Transaction notice' }, { name: 'From', value: 'Bank <alerts@bank.com>' }] } }, cfg)).toMatchObject({ action: 'emit', delivery: 'immediate_wake' });
  });

  it('bootstraps historyId, syncs incremental messages, resets on 404, and stops on invalid_grant', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-gmail-driver-'));
    let mode: 'normal' | '404' | 'invalid_grant' = 'normal';
    let historyCalls = 0;

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/token') {
        if (mode === 'invalid_grant') {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been revoked.' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/profile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ emailAddress: 'alice@gmail.com', historyId: mode === '404' ? '200' : '100' }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/history') {
        historyCalls++;
        if (mode === '404') {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404, message: 'Start historyId too old' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          historyId: '105',
          history: [{ messagesAdded: [{ message: { id: 'm-urgent' } }, { message: { id: 'm-promo' } }] }],
        }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/messages/m-urgent') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'm-urgent',
          labelIds: ['INBOX'],
          snippet: '您的航班 CA1234 延误 2 小时',
          internalDate: String(Date.parse('2026-12-01T12:00:00Z')),
          payload: { headers: [{ name: 'Subject', value: '航班延误提醒' }, { name: 'From', value: 'air@airline.com' }] },
        }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/messages/m-promo') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'm-promo',
          labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'],
          snippet: '双十二大促',
          payload: { headers: [{ name: 'Subject', value: '促销广告' }, { name: 'From', value: 'ads@shop.com' }] },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const statuses: { state: string; code?: string | null; accountEmail?: string | null }[] = [];
    const emitted: { external_event_id: string; delivery: string; title: string }[] = [];

    try {
      const driver = new GmailEventSourceDriver({
        sourceId: 'es-gmail-1',
        stateDir: dir,
        config: { poll_interval_seconds: 3600, wake_keywords: ['航班'] },
        secret: { refresh_token: 'mock-refresh', client_id: 'cid', client_secret: 'csec' },
        oauthTokenUrl: `http://127.0.0.1:${port}/token`,
        gmailApiBaseUrl: `http://127.0.0.1:${port}/gmail/v1`,
        onStatus: report => statuses.push({ state: report.state, code: report.code, accountEmail: report.accountEmail }),
        onEmit: async ev => { emitted.push({ external_event_id: ev.external_event_id, delivery: ev.delivery, title: ev.title }); },
      });

      // First start bootstraps baseline historyId without emitting historical inbox mail.
      await driver.start();
      expect(emitted).toHaveLength(0);
      expect(statuses.some(s => s.state === 'running' && s.accountEmail === 'alice@gmail.com')).toBe(true);

      // Next incremental sync pulls m-urgent (immediate_wake) and ignores m-promo.
      await driver.triggerSyncNow();
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({ external_event_id: 'gmail:m-urgent', delivery: 'immediate_wake', title: '航班延误提醒' });

      // Simulate 404 expired historyId -> baseline resets cleanly without crashing.
      mode = '404';
      await driver.triggerSyncNow();
      expect(historyCalls).toBeGreaterThanOrEqual(2);
      // Verify resetCursor removes persisted baseline so Agent re-enable re-bootstraps instead of replaying disabled-period mail.
      await driver.resetCursor();
      mode = 'normal';
      emitted.length = 0;
      await driver.start();
      expect(emitted).toHaveLength(0);
      driver.stop();

      // Simulate invalid_grant on a fresh driver -> transitions immediately to auth_expired and stops.
      mode = 'invalid_grant';
      statuses.length = 0;
      const driver2 = new GmailEventSourceDriver({
        sourceId: 'es-gmail-2',
        stateDir: join(dir, 'd2'),
        config: { poll_interval_seconds: 3600 },
        secret: { refresh_token: 'revoked-token', client_id: 'cid', client_secret: 'csec' },
        oauthTokenUrl: `http://127.0.0.1:${port}/token`,
        gmailApiBaseUrl: `http://127.0.0.1:${port}/gmail/v1`,
        onStatus: report => statuses.push({ state: report.state, code: report.code }),
        onEmit: async () => {},
      });
      await driver2.start();
      expect(statuses.some(s => s.state === 'auth_expired' && s.code === 'invalid_grant')).toBe(true);
      driver2.stop();
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('paginates multi-page users.history.list via nextPageToken, times out hung requests, and prevents stop/resetCursor write races', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-gmail-page-stop-'));
    const { stat } = await import('node:fs/promises');
    let hangHistory = false;
    let blockInFlightHistory: (() => void) | undefined;
    let notifyHistoryEntered: (() => void) | undefined;

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/token') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'tok-page', expires_in: 3600 }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/profile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ emailAddress: 'bob@gmail.com', historyId: '500' }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/history') {
        if (hangHistory) {
          // Intentionally leave socket open to verify requestTimeoutMs aborts hung TCP!
          return;
        }
        if (notifyHistoryEntered) {
          const notify = notifyHistoryEntered;
          notifyHistoryEntered = undefined;
          notify();
          blockInFlightHistory = () => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ historyId: '999', history: [] }));
          };
          return;
        }
        const pageToken = url.searchParams.get('pageToken');
        res.writeHead(200, { 'content-type': 'application/json' });
        if (!pageToken) {
          res.end(JSON.stringify({
            historyId: '510',
            nextPageToken: 'page-2',
            history: [{ messagesAdded: [{ message: { id: 'm-p1' } }] }],
          }));
        } else if (pageToken === 'page-2') {
          res.end(JSON.stringify({
            historyId: '520',
            nextPageToken: 'page-3',
            history: [{ messagesAdded: [{ message: { id: 'm-p2' } }] }],
          }));
        } else {
          res.end(JSON.stringify({
            historyId: '530',
            history: [{ messagesAdded: [{ message: { id: 'm-p3' } }] }],
          }));
        }
        return;
      }
      if (url.pathname.startsWith('/gmail/v1/users/me/messages/')) {
        const msgId = url.pathname.split('/').pop()!;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: msgId,
          labelIds: ['INBOX'],
          snippet: `Body of ${msgId}`,
          payload: { headers: [{ name: 'Subject', value: `Subject ${msgId}` }, { name: 'From', value: 'sender@example.com' }] },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const emitted: string[] = [];
    const statuses: string[] = [];

    try {
      const driver = new GmailEventSourceDriver({
        sourceId: 'es-gmail-page',
        stateDir: dir,
        config: { poll_interval_seconds: 3600 },
        secret: { refresh_token: 'ref-tok' },
        oauthTokenUrl: `http://127.0.0.1:${port}/token`,
        gmailApiBaseUrl: `http://127.0.0.1:${port}/gmail/v1`,
        requestTimeoutMs: 60,
        transientErrorThreshold: 1,
        onStatus: r => statuses.push(r.state),
        onEmit: async ev => { emitted.push(ev.external_event_id); },
      });

      // 1. Bootstrap cursor at 500, then paginated sync across 3 pages must emit ALL 3 messages!
      await driver.start();
      await driver.triggerSyncNow();
      expect(emitted).toEqual(['gmail:m-p1', 'gmail:m-p2', 'gmail:m-p3']);

      // 2. Hung TCP request aborts via requestTimeoutMs and reports transient error without wedging syncing!
      hangHistory = true;
      await driver.triggerSyncNow();
      expect(statuses.at(-1)).toBe('error');
      hangHistory = false;

      // 3. Stopping while a poll is in flight + resetCursor() MUST NOT write gmail-cursor.json back!
      const entered = new Promise<void>(resolve => { notifyHistoryEntered = resolve; });
      const inFlightSync = driver.triggerSyncNow();
      await entered;
      const stopPromise = driver.stop();
      blockInFlightHistory?.();
      await stopPromise;
      await driver.resetCursor();
      await inFlightSync;
      await expect(stat(join(dir, 'gmail-cursor.json'))).rejects.toThrow();
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('EventInboxStore orthogonality from ProactiveCoordinator and Heartbeat', () => {
  it('keeps silent_inbox strictly orthogonal from proactive planning and heartbeat wakes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-hb-events-'));
    const opsWorkspace = join(dir, 'ops');
    await mkdir(join(opsWorkspace, '.nanoassistant'), { recursive: true });
    await writeFile(join(opsWorkspace, '.nanoassistant', 'HEARTBEAT.md'), '- Check monitoring status every 1m\n');
    const store = new NodeStore(':memory:', 'owner');
    const inbox = new InboxStore(':memory:');
    const eventInbox = new EventInboxStore(':memory:');
    store.setOwnerTimezone('Asia/Shanghai');

    const pa: AgentConfiguration = {
      agentId: 'pa',
      mode: 'global',
      workspace: join(dir, 'pa'),
      revision: '1',
      provider: 'fixture',
      model: 'fixture',
      personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
      features: { task_graph: true, proactive_planning: true, dreaming: false, heartbeat: true },
    };
    const ordinaryGlobal: AgentConfiguration = {
      agentId: 'ops-bot',
      mode: 'global',
      workspace: opsWorkspace,
      revision: '1',
      provider: 'fixture',
      model: 'fixture',
      features: { heartbeat: true },
    };

    eventInbox.ingest({
      agent_id: 'pa',
      source_id: 'es-gmail',
      source_type: 'gmail',
      source_name: '个人 Gmail',
      external_event_id: 'e-1',
      delivery_mode: 'silent_inbox',
      title: '水电账单',
      summary: '本月账单已生成',
      occurred_at: '2027-03-16T01:00:00Z',
    });
    eventInbox.ingest({
      agent_id: 'ops-bot',
      source_id: 'es-hook',
      source_type: 'webhook',
      source_name: '监控告警',
      external_event_id: 'e-2',
      delivery_mode: 'silent_inbox',
      title: '磁盘使用率 78%',
      summary: 'node-a',
      occurred_at: '2027-03-16T01:00:00Z',
    });

    const submitted: { agentId: string; channel: string; text: string }[] = [];
    const runtime: RuntimePort = {
      onNotification: () => () => {},
      async request(method, value) {
        if (method === 'session.lookup') return { accepted: false };
        if (method === 'session.submit') {
          const input = value as { sessionId: string; content: { text: string }[]; source: { channel: string } };
          submitted.push({ agentId: input.sessionId, channel: input.source.channel, text: input.content[0]?.text ?? '' });
          return { accepted: true };
        }
        return {};
      },
    };

    const nightlyMs = Date.parse('2027-03-16T03:30:00+08:00');
    const coordinator = new ProactiveCoordinator({
      ownerId: 'owner',
      agents: [pa],
      store,
      inbox,
      runtime,
      binding: async agent => ({ agentId: agent.agentId, sessionId: `root:${agent.agentId}`, conversationId: `global:${agent.agentId}`, ownerId: 'owner', cwd: agent.workspace, revision: '1' }),
      available: () => true,
      syncObservations: async () => {},
      onError: err => { throw err; },
    });
    coordinator.useClock(() => nightlyMs);
    await coordinator.tick(nightlyMs);
    expect(submitted.filter(item => item.channel === 'proactive_nightly')).toHaveLength(0);

    const hb = new Heartbeat(':memory:', {
      agents: [ordinaryGlobal],
      runtime,
      lifecycle: store.lifecycle,
      settings: () => ({ every: '1m', timezone: 'Asia/Shanghai' }),
      binding: async agent => ({ agentId: agent.agentId, sessionId: `root:${agent.agentId}`, conversationId: `global:${agent.agentId}`, ownerId: 'owner', cwd: agent.workspace, revision: '1' }),
      available: () => true,
      onError: err => { throw err; },
    });
    hb.subscription('ops-bot', true);
    await hb.tick('ops-bot', true, nightlyMs);
    expect(submitted.some(item => item.channel === 'heartbeat')).toBe(true);
    expect(submitted.some(item => item.text.includes('未读外部事件'))).toBe(false);

    // Silent inbox events remain persisted for on-demand retrieval via the events tool.
    expect(eventInbox.list('pa', { status: 'unread' }).events).toHaveLength(1);
    expect(eventInbox.list('ops-bot', { status: 'unread' }).events).toHaveLength(1);

    hb.stop();
    coordinator.stop();
    eventInbox.close();
    inbox.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('submits immediate_wake steer with snapshot and live-system re-verification guidance', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-wake-events-'));
    const store = new NodeStore(':memory:', 'owner');
    const inbox = new InboxStore(':memory:');
    const eventInbox = new EventInboxStore(':memory:');
    const submitted: { channel: string; text: string }[] = [];
    const pa: AgentConfiguration = {
      agentId: 'pa',
      mode: 'global',
      workspace: join(dir, 'pa'),
      revision: '1',
      provider: 'fixture',
      model: 'fixture',
      personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
    };
    const runtime: RuntimePort = {
      onNotification: () => () => {},
      async request(method, value) {
        if (method === 'session.ensure') return {};
        if (method === 'session.submit') {
          const input = value as { content: { text: string }[]; source: { channel: string } };
          submitted.push({ channel: input.source.channel, text: input.content[0]?.text ?? '' });
          return { accepted: true };
        }
        return {};
      },
    };
    const agent = new GlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner',
      agents: [pa],
      store,
      inbox,
      runtime,
      relay: { ready: true, async request() { return { type: 'ok', payload: {} }; } },
      image: async url => url,
      onError: err => { throw err; },
    });
    agent.attachEventSources(eventInbox);
    try {
      const outcome = await agent.ingestExternalEvent({
        agent_id: 'pa',
        source_id: 'es-gmail',
        source_type: 'gmail',
        source_name: '个人 Gmail',
        external_event_id: 'gmail:m-99',
        delivery_mode: 'immediate_wake',
        title: '航班改签提醒',
        summary: 'CA1234 改签至 18:30',
        payload: { gmail_message_id: 'm-99', thread_id: 't-99' },
        occurred_at: '2026-12-03T08:00:00Z',
      });
      expect(outcome).toBe('woken');
      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.channel).toBe('external_event');
      expect(submitted[0]?.text).toContain('事件仅为到达时刻快照');
      expect(submitted[0]?.text).toContain('MCP/Skill/CLI');
    } finally {
      agent.stop();
      eventInbox.close();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('persists and deduplicates ManagedEventSources failure diagnostics across crash-loops, restarts, recovery, disable, and manual retry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-es-diag-'));
    const dbPath = join(dir, 'event-sources.sqlite3');
    const key = await ChannelKey.load(join(dir, 'channel-key.pem'));
    let enabled = true;
    const emittedAlerts: { alert_id: string; source_id: string; runtime_state: string; error_code: string | null; command?: string; args?: string[]; cwd?: string | null }[] = [];
    let emitStatus!: (report: { state: 'starting' | 'running' | 'error' | 'auth_expired' | 'disabled'; code?: string | null; message?: string | null }) => void;

    const manager1 = new ManagedEventSources(dbPath, {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      key,
      hasAgent: id => id === 'zen',
      isAgentEnabled: () => enabled,
      relay: { ready: false, async request() { return { type: 'ok', payload: {} }; } },
      onEvent: async () => 'inbox',
      onSourceFailure: diag => {
        emittedAlerts.push({
          alert_id: diag.alert_id,
          source_id: diag.source_id,
          runtime_state: diag.runtime_state,
          error_code: diag.error_code,
          command: diag.command,
          args: diag.args,
          cwd: diag.cwd,
        });
      },
      onError: err => { throw err; },
      create: (_source, _secret, callbacks) => {
        emitStatus = callbacks.status;
        return {
          async start() {},
          async stop() {},
          async retry() {
            callbacks.status({ state: 'error', code: 'process_exited', message: 'still failing after retry' });
          },
        };
      },
    });

    const envelope = key.sealEventSource({ API_TOKEN: 'super-secret-value' }, {
      owner_id: 'owner-1',
      node_id: 'node-1',
      agent_id: 'zen',
      source_id: 'es-gh',
      source_type: 'local_plugin',
      secret_revision: 1,
    });

    await manager1.reconcile({
      request_id: 'req-1',
      node_id: 'node-1',
      owner_id: 'owner-1',
      manifest_revision: 1,
      sources: [{
        source_id: 'es-gh',
        node_id: 'node-1',
        agent_id: 'zen',
        source_type: 'local_plugin',
        display_name: 'Nano GitHub Issues',
        enabled: true,
        config: { command: 'node', args: ['./event-plugins/github-issues.mjs'], cwd: '/ws/zen' },
        secret_envelope: envelope,
        secret_revision: 1,
        source_revision: 1,
      }],
      removals: [],
    });

    // 1) First crash triggers one diagnostic alert with non-secret launch metadata (never secrets).
    emitStatus({ state: 'error', code: 'process_exited', message: 'Exited with code 1: MODULE_NOT_FOUND' });
    expect(emittedAlerts).toHaveLength(1);
    expect(emittedAlerts[0]).toMatchObject({
      source_id: 'es-gh',
      runtime_state: 'error',
      error_code: 'process_exited',
      command: 'node',
      args: ['./event-plugins/github-issues.mjs'],
      cwd: '/ws/zen',
    });
    expect(JSON.stringify(manager1.listAgentSources('zen'))).not.toContain('super-secret-value');
    expect(manager1.listAgentSources('zen')[0]).toMatchObject({
      source_id: 'es-gh',
      command: 'node',
      args: ['./event-plugins/github-issues.mjs'],
      cwd: '/ws/zen',
    });

    // 2) Crash-loop starting -> error does NOT emit duplicate alerts.
    emitStatus({ state: 'starting', code: null, message: null });
    emitStatus({ state: 'error', code: 'process_exited', message: 'Exited with code 1: MODULE_NOT_FOUND' });
    expect(emittedAlerts).toHaveLength(1);

    // 3) Pending diagnostic survives Node restart until explicitly acknowledged.
    expect(manager1.pendingFailureAlerts('zen')).toHaveLength(1);
    await manager1.stop();

    const manager2 = new ManagedEventSources(dbPath, {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      key,
      hasAgent: id => id === 'zen',
      isAgentEnabled: () => enabled,
      relay: { ready: false, async request() { return { type: 'ok', payload: {} }; } },
      onEvent: async () => 'inbox',
      onSourceFailure: diag => {
        emittedAlerts.push({
          alert_id: diag.alert_id,
          source_id: diag.source_id,
          runtime_state: diag.runtime_state,
          error_code: diag.error_code,
          command: diag.command,
          args: diag.args,
          cwd: diag.cwd,
        });
      },
      onError: err => { throw err; },
      create: (_source, _secret, callbacks) => {
        emitStatus = callbacks.status;
        return {
          async start() {},
          async stop() {},
          async retry() {
            callbacks.status({ state: 'error', code: 'process_exited', message: 'still failing after retry' });
          },
        };
      },
    });
    await manager2.start();
    const persisted = manager2.pendingFailureAlerts('zen');
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.error_message).toContain('MODULE_NOT_FOUND');

    // Acking removes pending without clearing dedupe key.
    manager2.ackFailureAlerts('zen', [persisted[0]!.alert_id]);
    expect(manager2.pendingFailureAlerts('zen')).toHaveLength(0);
    emitStatus({ state: 'error', code: 'process_exited', message: 'still crashing' });
    expect(emittedAlerts).toHaveLength(1);

    // 4) Recovery requires 2 consecutive real successes before re-arming alerts (flapping 1x running does not re-arm).
    emitStatus({ state: 'running', checkSucceeded: true, code: null, message: null });
    emitStatus({ state: 'error', code: 'process_exited', message: 'flapping failure' });
    expect(emittedAlerts).toHaveLength(1);
    emitStatus({ state: 'running', checkSucceeded: true, code: null, message: null });
    emitStatus({ state: 'running', checkSucceeded: true, code: null, message: null });
    emitStatus({ state: 'error', code: 'process_exited', message: 'new failure after real recovery' });
    expect(emittedAlerts).toHaveLength(2);

    // 5) Manual retry probes once without clearing the active incident dedupe budget.
    manager2.ackFailureAlerts('zen', [manager2.pendingFailureAlerts('zen')[0]!.alert_id]);
    await manager2.retry('zen', 'es-gh');
    expect(emittedAlerts).toHaveLength(2);

    // 6) Pausing disabled Agent clears pending alerts and suppresses new alerts while disabled.
    enabled = false;
    await manager2.pauseAgent('zen');
    expect(manager2.pendingFailureAlerts('zen')).toHaveLength(0);
    await manager2.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('GmailEventSourceDriver absorbs transient errors below threshold, alerts on persistent failure and manual retry, and immediately alerts on auth_expired', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-gmail-threshold-'));
    let mode: 'ok' | '503' | '429' | 'invalid_grant' = 'ok';
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/token') {
        if (mode === 'invalid_grant') {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/profile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ emailAddress: 'alice@gmail.com', historyId: '100' }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/history') {
        if (mode === '503') {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'temporary' }));
          return;
        }
        if (mode === '429') {
          res.writeHead(429, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'rate_limited' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ historyId: '101', history: [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const statuses: { state: string; code?: string | null }[] = [];
    const driver = new GmailEventSourceDriver({
      sourceId: 'es-gmail-t',
      stateDir: dir,
      config: { poll_interval_seconds: 3600 },
      secret: { refresh_token: 'rf-1', client_id: 'cid', client_secret: 'csec' },
      oauthTokenUrl: `http://127.0.0.1:${port}/token`,
      gmailApiBaseUrl: `http://127.0.0.1:${port}/gmail/v1`,
      transientErrorThreshold: 3,
      onStatus: report => statuses.push({ state: report.state, code: report.code }),
      onEmit: async () => {},
    });

    try {
      await driver.start();
      expect(statuses.at(-1)?.state).toBe('running');

      // 1st and 2nd transient errors are silently absorbed; recovery resets the streak.
      statuses.length = 0;
      mode = '503';
      await driver.triggerSyncNow();
      await driver.triggerSyncNow();
      expect(statuses.filter(s => s.state === 'error')).toHaveLength(0);

      mode = 'ok';
      await driver.triggerSyncNow();
      expect(statuses.at(-1)?.state).toBe('running');

      // 3 consecutive transient errors cross the threshold and report error.
      statuses.length = 0;
      mode = '429';
      await driver.triggerSyncNow();
      await driver.triggerSyncNow();
      expect(statuses.filter(s => s.state === 'error')).toHaveLength(0);
      await driver.triggerSyncNow();
      expect(statuses.at(-1)).toEqual({ state: 'error', code: 'rate_limited' });

      // Manual retry surfaces an immediate error if upstream is still failing (no silent 2-cycle delay).
      statuses.length = 0;
      await driver.retry();
      expect(statuses.at(-1)).toEqual({ state: 'error', code: 'rate_limited' });

      // Auth expiration immediately stops polling and emits auth_expired regardless of threshold.
      statuses.length = 0;
      mode = 'invalid_grant';
      const driver2 = new GmailEventSourceDriver({
        sourceId: 'es-gmail-auth',
        stateDir: join(dir, 'd2'),
        config: { poll_interval_seconds: 3600 },
        secret: { refresh_token: 'rf-revoked', client_id: 'cid', client_secret: 'csec' },
        oauthTokenUrl: `http://127.0.0.1:${port}/token`,
        gmailApiBaseUrl: `http://127.0.0.1:${port}/gmail/v1`,
        transientErrorThreshold: 3,
        onStatus: report => statuses.push({ state: report.state, code: report.code }),
        onEmit: async () => {},
      });
      await driver2.start();
      expect(statuses).toEqual([{ state: 'auth_expired', code: 'invalid_grant' }]);
      await driver2.stop();
    } finally {
      await driver.stop();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('GlobalAgent wakes on boot-time persisted diagnostics even when restoreRoot has a settled checkpoint, checks durable ACK, and includes settings_url + short owner_target', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-ga-diag-'));
    const longOwnerId = 'owner-very-long-uuid-1234567890';
    const store = new NodeStore(':memory:', longOwnerId);
    const inbox = new InboxStore(':memory:');
    const eventInbox = new EventInboxStore(':memory:');
    const key = await ChannelKey.load(join(dir, 'k.pem'));
    const submitted: { channel: string; mode: string; text: string }[] = [];
    let durableAck = false;

    const zen: AgentConfiguration = {
      agentId: 'daily-zen',
      mode: 'global',
      workspace: join(dir, 'zen'),
      revision: '1',
      provider: 'fixture',
      model: 'fixture',
    };

    const runtime: RuntimePort = {
      onNotification: () => () => {},
      async request(method, value) {
        if (method === 'session.ensure') return {};
        if (method === 'session.work.check') return { rootSettled: true };
        if (method === 'session.work.root') return { durable: true, events: [], throughSeq: 10 };
        if (method === 'session.submit') {
          const input = value as { mode: string; content: { text: string }[]; source: { channel: string } };
          submitted.push({ channel: input.source.channel, mode: input.mode, text: input.content[0]?.text ?? '' });
          return { accepted: true, durable: durableAck };
        }
        return {};
      },
    };

    let emitStatus!: (report: { state: 'starting' | 'running' | 'error' | 'auth_expired' | 'disabled'; code?: string | null; message?: string | null }) => void;
    const managed = new ManagedEventSources(join(dir, 'es.sqlite3'), {
      nodeId: 'node-1',
      ownerId: longOwnerId,
      key,
      hasAgent: id => id === 'daily-zen',
      isAgentEnabled: () => store.lifecycle.allowed('daily-zen'),
      relay: { ready: false, async request() { return { type: 'ok', payload: {} }; } },
      onEvent: async () => 'inbox',
      onError: err => { throw err; },
      create: (_source, _secret, callbacks) => {
        emitStatus = callbacks.status;
        return { async start() {}, async stop() {} };
      },
    });

    await managed.reconcile({
      request_id: 'r1',
      node_id: 'node-1',
      owner_id: longOwnerId,
      manifest_revision: 1,
      sources: [{
        source_id: 'src-gh',
        node_id: 'node-1',
        agent_id: 'daily-zen',
        source_type: 'local_plugin',
        display_name: 'Nano GitHub Issues',
        enabled: true,
        config: { command: 'node', args: ['./event-plugins/gh.mjs'], cwd: join(dir, 'zen') },
        secret_revision: 1,
        source_revision: 1,
      }],
      removals: [],
    });

    // Simulate a boot-time crash before GlobalAgent recovers.
    emitStatus({ state: 'error', code: 'process_exited', message: 'Exited with code 1: MODULE_NOT_FOUND' });

    const errors: unknown[] = [];
    const agent = new GlobalAgent({
      nodeId: 'node-1',
      ownerId: longOwnerId,
      agents: [zen],
      store,
      inbox,
      runtime,
      relay: { ready: true, async request() { return { type: 'ok', payload: {} }; } },
      image: async url => url,
      onError: err => errors.push(err),
    });
    agent.attachEventSources(eventInbox, managed);

    // Seed a settled workCut checkpoint so restoreRoot would early-return if obligations missed pendingFailureAlerts!
    const binding = agent.binding(zen);
    inbox.commitWork(binding.sessionId, { rootSessionId: binding.sessionId, throughSeq: 10, replayFrom: 0, modelVersion: '1' }, []);

    try {
      // Pending fault diagnostic does NOT block safe node updates (GlobalAgent.busy stays false).
      expect(agent.busy).toBe(false);

      // Without durable ACK, pending alert MUST remain unacked and reschedule without throwing.
      durableAck = false;
      await agent.notifyEventSourceFailure('daily-zen');
      expect(managed.pendingFailureAlerts('daily-zen')).toHaveLength(1);

      // With durable ACK, recoverForAgent (restoreRoot) MUST NOT early-return and drains the pending diagnostic!
      submitted.length = 0;
      durableAck = true;
      await agent.recoverForAgent('daily-zen');
      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.channel).toBe('event-source-diagnostic');
      expect(submitted[0]?.mode).toBe('followup');
      const shortOwnerRef = store.toolReferences.userRef('daily-zen', longOwnerId);
      expect(shortOwnerRef).toMatch(/^u_/);
      expect(submitted[0]?.text).toContain(`"owner_target":"user:${shortOwnerRef}"`);
      expect(submitted[0]?.text).toContain('/settings/agents/daily-zen?view=events');
      expect(submitted[0]?.text).toContain('./event-plugins/gh.mjs');
      expect(submitted[0]?.text).toContain('NOT owner authorization');
      expect(managed.pendingFailureAlerts('daily-zen')).toHaveLength(0);
      await expect.poll(() => agent.busy, { timeout: 2000 }).toBe(false);

      // events(action="sources") exposes settings_url and non-secret launch metadata.
      const sourcesRes = await agent.call({
        callId: 'c1',
        sessionId: binding.sessionId,
        rootSessionId: binding.sessionId,
        agentId: 'daily-zen',
        ownerId: longOwnerId,
        method: 'events',
        args: { action: 'sources' },
      }) as { settings_url: string; sources: { source_id: string; command?: string; args?: string[] }[] };
      expect(sourcesRes.settings_url).toBe('/settings/agents/daily-zen?view=events');
      expect(sourcesRes.sources[0]).toMatchObject({
        source_id: 'src-gh',
        command: 'node',
        args: ['./event-plugins/gh.mjs'],
      });
    } finally {
      agent.stop();
      await managed.stop();
      eventInbox.close();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

it('only rewraps the approved installed listener, redacts its echoes, and discards caches on transfer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'event-reseal-'));
  const key = await ChannelKey.load(join(dir, 'test.pem'));
  const db = join(dir, 'events.db');
  const token = 'isolated-listener-secret';
  const envelope = key.sealEventSource({ TOKEN: token }, {
    owner_id: 'owner', node_id: 'node', agent_id: 'pa', source_id: 's1', source_type: 'local_plugin', secret_revision: 1,
  });
  const reports: unknown[] = [];
  const used: string[] = [];
  const create = (ownerId: string) => new ManagedEventSources(db, {
    ownerId, nodeId: 'node', key, hasAgent: () => true, isAgentEnabled: () => true,
    relay: { ready: true, async request(type, payload) { reports.push(payload); return { type, payload: {} }; } },
    onEvent: async (_source, event) => { reports.push(event); return 'inbox'; },
    onError: e => { throw e; },
    create: (item, secret, cb) => ({
      async start() {
        used.push(String(item.config.command));
        expect(secret.TOKEN).toBe(token);
        cb.status({ state: 'error', message: 'invalid ' + token, code: 'failed' });
        await cb.emit({ external_event_id: 'evt', title: 'title ' + token, summary: token, delivery: 'silent_inbox', payload: { key: token } });
      },
      async stop() {},
    }),
  });
  let manager = create('owner');
  try {
    const manifest: EventSourceManifest = {
      request_id: 'a', owner_id: 'owner', node_id: 'node', manifest_revision: 1, removals: [],
      sources: [{
        node_id: 'node', agent_id: 'pa', source_id: 's1', enabled: true, display_name: 'Test', source_type: 'local_plugin',
        source_revision: 1, secret_revision: 1, secret_key_id: key.registration.credential_key_id, secret_envelope: envelope,
        config: { command: 'original', args: [] },
      }],
    };
    await manager.reconcile(manifest);
    const input = {
      source_id: 's1', agent_id: 'pa', key_id: key.registration.credential_key_id, source_revision: 1,
      secret_revision: 1, config: { command: 'new', args: ['one'], cwd: '/test' },
    };
    expect(manager.reseal({ ...input, source_revision: 0 })).toEqual({});
    const { envelope: replacement } = manager.reseal(input);
    expect(replacement?.version).toBe(2);
    manifest.manifest_revision++;
    manifest.sources[0] = { ...manifest.sources[0]!, config: input.config, source_revision: 2, secret_revision: 2, secret_envelope: replacement };
    await manager.reconcile(manifest);
    await manager.flush();
    expect(used).toEqual(['original', 'new']);
    expect(JSON.stringify(reports)).not.toContain(token);
    expect(JSON.stringify(reports)).toContain('[redacted]');
    const invalid = structuredClone(manifest);
    invalid.sources[0]!.config.args = ['different'];
    invalid.manifest_revision++;
    await manager.reconcile(invalid);
    expect(manager.sourceById('s1')).toBeUndefined();
    expect(used).toHaveLength(2);
    manifest.manifest_revision++;
    await manager.reconcile(manifest);
    await manager.stop();
    manager = create('different-owner');
    await manager.start();
    expect(manager.sourceById('s1')).toBeUndefined();
    expect(used).toHaveLength(3);
  } finally { await manager.stop(); await rm(dir, { recursive: true, force: true }); }
});
