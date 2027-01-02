import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChannelKey } from '@nano/channels';
import type { EventSourceManifest } from '@nano/product-contracts';
import { heartbeatTasks } from '../src/heartbeat-policy.js';
import { ManagedEventSources } from '../src/event-sources.js';
import { EventInboxStore } from '../src/event-inbox.js';
import { Heartbeat } from '../src/heartbeat.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Unit 5: HEARTBEAT CRLF/BOM parsing, EventSource start-failure rollback, and SQLite busy_timeout', () => {
  it('parses UTF-8 BOM + CRLF HEARTBEAT.md tasks blocks and cron/at headers accurately', () => {
    const yamlContent = [
      '\uFEFFtasks:',
      '  - name: morning',
      '    interval: 30m',
      '    prompt: Check inbox',
      '  - name: evening',
      '    interval: 2h',
      '    prompt: Summarize day',
      '',
    ].join('\r\n');
    const tasks = heartbeatTasks(yamlContent, {});
    expect(tasks).toEqual([
      { name: 'morning', interval: 1_800_000, prompt: 'Check inbox' },
      { name: 'evening', interval: 7_200_000, prompt: 'Summarize day' },
    ]);

    const cronContent = '\uFEFF# Daily check\r\ncron: 0 9 * * *\r\nReview pull requests\r\n';
    expect(heartbeatTasks(cronContent, {})).toEqual([
      { name: 'default', prompt: 'Review pull requests', at: undefined, cron: '0 9 * * *' },
    ]);
  });

  it('removes ghost instance on startItem failure so subsequent same-revision reconcile retries instead of falsely reporting applied', async () => {
    const dir = await makeTempDir('nano-es-retry-');
    const key = await ChannelKey.load(join(dir, 'key.pem'));
    const receipts: Array<Record<string, unknown>> = [];
    const relay = {
      ready: true,
      async request(type: string, payload: Record<string, unknown>) {
        if (type === 'event_source.reconcile.result') receipts.push(payload);
        return { type: `${type}.result`, payload: { ok: true } };
      },
    };

    let startAttempts = 0;
    let stopCalls = 0;
    const manager = new ManagedEventSources(join(dir, 'es.sqlite3'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      key,
      relay,
      hasAgent: () => true,
      isAgentEnabled: () => true,
      onError: () => {},
      onEvent: async () => 'inbox',
      create: (_source, _secret, callbacks) => ({
        async start() {
          startAttempts += 1;
          if (startAttempts === 1) {
            throw new Error('transient plugin startup error');
          }
          callbacks.status({ state: 'running', lastActivityAt: '2026-12-27T00:00:00Z' });
        },
        async stop() {
          stopCalls += 1;
        },
      }),
    });

    try {
      await manager.start();
      const envelope = key.sealEventSource(
        { TOKEN: 'abc' },
        {
          owner_id: 'owner-1',
          node_id: 'node-1',
          agent_id: 'pa',
          source_id: 'es-flaky-1',
          source_type: 'local_plugin',
          secret_revision: 1,
        },
      );
      const manifest1: EventSourceManifest = {
        request_id: 'req-1',
        node_id: 'node-1',
        owner_id: 'owner-1',
        manifest_revision: 1,
        sources: [
          {
            source_id: 'es-flaky-1',
            node_id: 'node-1',
            agent_id: 'pa',
            source_type: 'local_plugin',
            display_name: 'Flaky Plugin',
            enabled: true,
            source_revision: 1,
            secret_revision: 1,
            config: { command: 'node', args: ['plugin.js'] },
            secret_envelope: envelope,
            secret_key_id: key.registration.credential_key_id,
          },
        ],
        removals: [],
      };

      // First reconcile fails start(); ghost instance must be evicted and stopped.
      await manager.reconcile(manifest1);
      await manager.flush();
      expect(startAttempts).toBe(1);
      expect(stopCalls).toBe(1);
      const firstItems = receipts[0]?.items as Array<{ source_id: string; status: string }>;
      expect(firstItems?.[0]?.status).toBe('failed');

      // Second reconcile with SAME source_revision must retry start() and succeed!
      await manager.reconcile({ ...manifest1, request_id: 'req-2', manifest_revision: 2 });
      await manager.flush();
      expect(startAttempts).toBe(2);
      const secondItems = receipts[1]?.items as Array<{ source_id: string; status: string }>;
      expect(secondItems?.[0]?.status).toBe('applied');
    } finally {
      await manager.stop();
    }
  });

  it('configures PRAGMA busy_timeout=5000 on PA SQLite stores', async () => {
    const dir = await makeTempDir('nano-pa-busy-');
    const eventInbox = new EventInboxStore(join(dir, 'event-inbox.sqlite3'));
    const heartbeat = new Heartbeat(join(dir, 'heartbeat.sqlite3'), {
      agents: [],
      runtime: {} as never,
      settings: () => ({}),
      binding: async () => ({}) as never,
      available: () => false,
      onError: () => {},
    });
    try {
      const timeout1 = (eventInbox as unknown as { db: { prepare: (sql: string) => { get: () => { timeout?: number } } } }).db
        .prepare('PRAGMA busy_timeout')
        .get();
      const timeout2 = (heartbeat as unknown as { db: { prepare: (sql: string) => { get: () => { timeout?: number } } } }).db
        .prepare('PRAGMA busy_timeout')
        .get();
      expect(timeout1.timeout).toBe(5000);
      expect(timeout2.timeout).toBe(5000);
    } finally {
      eventInbox.close();
      await heartbeat.stop();
    }
  });
});
