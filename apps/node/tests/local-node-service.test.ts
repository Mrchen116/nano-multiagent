import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { createLocalNodeService } from '../src/local-node-service.js';

it('rechecks live retirement and workspace ownership on the same local Work connection', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-work-retirement-'));
  const ownerId = 'alice';
  const retired = new Set<string>();
  const deleted = new Set<string>();
  const agents = [
    { agentId: 'a', mode: 'global' },
    { agentId: 'b', mode: 'global' },
    { agentId: 'local', mode: 'single_thread' },
  ];
  const bridge = createLocalNodeService({
    home,
    configPath: join(home, 'config.yaml'),
    agents,
    configuration: { value: { node: { node_id: 'node', user_id: ownerId } } },
    connection: { relay: { ready: false } },
    workers: {},
    hosts: { runtime: {} },
    store: {
      bindings: () =>
        agents.map(({ agentId }) => ({
          agentId,
          conversationId: 'global:' + agentId,
          sessionId: 'session-' + agentId,
        })),
    },
    inbox: { isDeletedAgent: (id: string) => deleted.has(id) },
    deletionLedger: { read: (id: string) => retired.has(id) },
    stopping: () => false,
  } as unknown as Parameters<typeof createLocalNodeService>[0]);
  try {
    await bridge.start();
    const socket = connect(bridge.address);
    try {
      await once(socket, 'connect');
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      let index = 0;
      async function check(agentId: string, owner = ownerId) {
        const id = String(++index);
        socket.write(JSON.stringify({ id, method: 'local.work.check', ownerId: owner, agentId }) + '\n');
        const response = JSON.parse((await lines.next()).value);
        expect(response.id).toBe(id);
        return response;
      }
      expect(await check('a', 'bob')).toMatchObject({ ok: false, code: 'foreign_owner' });
      expect(await check('local')).toMatchObject({ result: { available: false, main_session_id: null } });
      expect(await check('a')).toMatchObject({ result: { available: true, main_session_id: 'session-a' } });
      // Ledger precedes the Inbox purge. Both states must independently hide the previous binding.
      retired.add('a');
      expect(await check('a')).toMatchObject({ result: { available: false, main_session_id: null } });
      retired.clear();
      deleted.add('a');
      expect(await check('a')).toMatchObject({ result: { available: false, main_session_id: null } });
      expect(await check('b')).toMatchObject({ result: { available: true, main_session_id: 'session-b' } });
    } finally {
      socket.destroy();
    }
  } finally {
    await bridge.close();
    await rm(home, { recursive: true, force: true });
  }
});
