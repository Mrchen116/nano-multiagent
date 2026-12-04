import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('initializes default document memory in the configured owner workspace outside the runtime cwd', async () => {
  // OS temporary roots are writable even outside the runtime workspace; use the checkout to exercise the boundary.
  const root = await mkdtemp(join(process.cwd(), '.test-memory-workspace-'));
  const home = join(root, 'runtime'); const workspace = join(root, 'owner');
  let client: RuntimeClient | undefined;
  try {
    await mkdir(workspace);
    await prepareProfile(home, [{ id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } }]);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [{ agentId: 'a', workspace, revision: '1', provider: 'fixture', model: 'test', features: { dreaming: false, memory_curation: false, skill_creation: false } }], bindings: [] });
    await expect(client.rpc.request('knowledge.sources.pending', { agentId: 'a' })).resolves.toEqual({ pending: true });
    expect(await readFile(join(workspace, '.nanoassistant/memory/MEMORY.md'), 'utf8')).toContain('# Expert memory');
    await expect(readFile(join(home, '.nanoassistant/memory/MEMORY.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await client.shutdown(); client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

it('uses a single-thread message alias only for a human input in this session', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-memory-request-'));
  const original = 'deadbeef000000000000000000000001';
  const visible = 'c0ffee42';
  let client: RuntimeClient | undefined;
  try {
    const fixture = join(home, 'fixture.mjs');
    await writeFile(fixture, `
export const inject = ['llm'];
export function apply(ctx) {
  ctx.on('llm/stream', async function* (request) {
    const refs = ['baddcafe', '${visible}'];
    const ref = request.sessionId === 'root' && refs.find(id => !request.messages.some(m => m.toolCallId === id));
    if (ref) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ref, name: 'memory_maintenance', arguments: JSON.stringify({ action: 'run', request_ref: ref }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  });
}`);
    await prepareProfile(home, [{ insert: [{ id: 'short-request', name: fixture }] }]);
    client = new RuntimeClient({ home, cwd: home });
    registerNoopTaskHosts(client);
    client.rpc.handle('product.call', params => {
      const call = params as { method: string; args: { ref: string } };
      expect(call).toMatchObject({ method: 'memory.resolve_request', agentId: 'expert', sessionId: 'root', rootSessionId: 'root' });
      return call.args.ref === visible ? original : 'deadbeef000000000000000000000002';
    });
    const binding = { sessionId: 'root', agentId: 'expert', ownerId: 'owner', cwd: home, revision: '1' };
    await client.rpc.request('initialize', { protocol: 1, agents: [{ agentId: 'expert', workspace: home, mode: 'single_thread', revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', features: { dreaming: false }, toolAllowlist: ['memory_maintenance'], approval: { dangerouslySkipPermissions: true } }], bindings: [binding] });
    await client.rpc.request('session.ensure', binding);
    const inputId = 'expert:' + original;
    await client.rpc.request('session.submit', { sessionId: 'root', inputId, mode: 'followup', content: [{ type: 'text', text: 'IM message ID: ' + visible }], source: { kind: 'human', actorId: 'owner', channel: 'web_relay', messageId: original } });
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId }) as { terminal?: unknown }).terminal, { timeout: 20000 }).toBeTruthy();
    const { events } = await client.rpc.request('session.observe', { sessionId: 'root' }) as { events: any[] };
    const result = (id: string) => events.find(e => e.type === 'tool/result' && e.data.message.toolCallId === id)?.data.message;
    expect(result('baddcafe')).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('applicable human request') }] });
    const admitted = result(visible);
    expect(admitted?.isError).not.toBe(true);
    expect(JSON.parse(admitted.content[0].text)).toHaveProperty('accepted');
  } finally {
    if (client) await client.shutdown();
    await rm(home, { recursive: true, force: true });
  }
}, 30000);
