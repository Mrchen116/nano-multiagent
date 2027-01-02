import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { submitOwnerText } from './helpers/native-session.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('delivers independent handoff once, recovers a lost acknowledgement and cold-reads own evidence without re-exporting history', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-switch-wire-'));
  const requests: string[] = [], prepare: unknown[] = [], commit: unknown[] = [], calls: unknown[] = [];
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(Buffer.concat(chunks).toString('utf8'));
    const reply = beginAnthropicReply(res, 'wire-fixture');
    if (requests.length === 1) {
      reply.blocks([{type: 'tool_use', id: 'lookup', name: 'read_handoff', input: {ref: 'H7'}}]);
      reply.finish('tool_use', 4);
    } else if (requests.length === 3) {
      reply.blocks([{type: 'tool_use', id: 'command', name: shell, input: {
        description: 'Local exit status fixture', command: 'echo SWITCH_FAILURE; exit 23',
      }}]);
      reply.finish('tool_use', 4);
    } else {
      reply.text('NEW_ANSWER_' + requests.length);
      reply.finish('end_turn', 4);
    }
  });
  let client: RuntimeClient | undefined;
  let logs = '';
  const config = {agentId: 'switch-agent', revision: '1', workspace: home, mode: 'single_thread',
    knowledge: {memoryMode: 'legacy'}, provider: 'wire', model: 'fixture', toolAllowlist: [], approval: {enabled: false}};
  const binding = {sessionId: 'switch-session', agentId: config.agentId, revision: '1', ownerId: 'owner', cwd: home, hasHandoff: true};
  const {sessionId, agentId} = binding;
  const start = async (cold = false) => {
    client = new RuntimeClient({home, cwd: home, env: {NANO_TEST_KEY: 'local-fixture-only'}, onLog: line => {logs += line;}});
    registerNoopTaskHosts(client);
    client.rpc.handle('product.handoff.prepare', async params => {
      prepare.push(params);
      if (prepare.length === 3) {
        await client!.rpc.request('configuration.restrictChat', {agentId, changes: []});
        return {managed: true, content: 'REVOKED_DETAIL', token: 'withdrawn'};
      }
      return {managed: true, content: 'PREVIOUS_CONTEXT', token: 'receipt-7'};
    });
    client.rpc.handle('product.handoff.commit', params => {
      commit.push(params);
      if (commit.length === 1) throw new Error('lost_receipt');
      return {ok: true};
    });
    client.rpc.handle('product.call', params => {
      calls.push(params);
      return {ref: 'H7', text: 'HISTORICAL_DETAIL'};
    });
    await client.rpc.request('initialize', {protocol: 1, agents: cold ? [] : [commit.length ? {...config,
      toolAllowlist: [shell], approval: {dangerouslySkipPermissions: true}} : config], bindings: cold ? [] : [binding]});
    if (!cold) await client.rpc.request('session.ensure', binding);
  };
  const submit = async (id: string) => {
    await submitOwnerText(client!, sessionId, id, '继续 ' + id);
    await expect.poll(async () => (await client!.rpc.request('session.lookup', {sessionId, inputId: id}) as any).terminal,
      {timeout: 10_000}).toBeTruthy();
  };
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as {port: number}).port;
    await prepareProfile(home, [{id: 'llm-pi-ai', config: {providers: {wire: {api: 'anthropic-messages',
      apiKeyEnv: 'NANO_TEST_KEY', baseURL: 'http://127.0.0.1:' + port, models: [{id: 'fixture', contextWindow: 100000}],
      retryPolicy: {mode: 'normal', maxRetries: 0}}}}}]);
    await start();
    await submit('first');
    expect(prepare).toMatchObject([{agentId, sessionId, inputIds: ['first'], windowTokens: 100000}]);
    expect((prepare[0] as any).currentBytes).toBeGreaterThanOrEqual(Buffer.byteLength('继续 first'));
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('PREVIOUS_CONTEXT');
    expect(requests[0]!.indexOf('PREVIOUS_CONTEXT')).toBeLessThan(requests[0]!.indexOf('继续 first'));
    expect(calls).toMatchObject([{method: 'read_handoff', args: {ref: 'H7'}, sessionId, rootSessionId: sessionId, agentId}]);
    expect(requests[1]).toContain('HISTORICAL_DETAIL');
    expect(commit).toEqual([{agentId, sessionId, token: 'receipt-7'}]);
    await client!.shutdown(); client = undefined;
    await start();
    await submit('second');
    expect(requests).toHaveLength(4);
    expect(requests[3]).toContain('SWITCH_FAILURE');
    expect(requests[2]!.match(/PREVIOUS_CONTEXT/g)).toHaveLength(1);
    expect(commit).toEqual([commit[0], commit[0]]);
    await submit('revocation');
    expect(requests).toHaveLength(5);
    expect(requests[4]).toContain('继续 revocation');
    expect(requests[4]).not.toContain('REVOKED_DETAIL');
    expect(commit).toHaveLength(2);
    const {events} = await client!.rpc.request('session.observe', {sessionId}) as any;
    const users = events.filter((e: any) => e.type === 'user/message');
    const previous = users.findIndex((e: any) => e.data.source.channel === 'harness-handoff');
    expect(previous).toBeGreaterThan(users.findIndex((e: any) => e.data.source.kind === 'runtime-context'));
    expect(users[previous].data.source.kind).toBe('nano-system');
    expect(users[previous + 1].data.id).toBe('first');
    expect(JSON.stringify(users[previous + 1])).not.toContain('PREVIOUS_CONTEXT');
    await client!.shutdown(); client = undefined;
    await start(true);
    const read = (id: string, limit: number, beforeSeq?: number) =>
      client!.rpc.request('session.handoff.read', {agentId: id, sessionId, limit, beforeSeq}) as Promise<any>;
    await expect(read('other', 64)).rejects.toThrow(/unavailable/);
    const last = await read(agentId, 2);
    expect(last.events).toHaveLength(2);
    const earlier = await read(agentId, 64, last.beforeSeq);
    expect(earlier.events.at(-1).seq).toBeLessThan(last.events[0].seq);
    expect(JSON.stringify(earlier)).toContain('NEW_ANSWER_4');
    expect(JSON.stringify(earlier)).not.toMatch(/PREVIOUS_CONTEXT|HISTORICAL_DETAIL|H7|NEW_ANSWER_2/);
    expect(earlier.events.find((e: any) => e.type === 'tool/call').data).toEqual({turn: 1, name: 'read_handoff', callId: 'lookup'});
    expect(earlier.events.find((e: any) => e.type === 'tool/result')?.data).toMatchObject({
      handoff_terminal: 'result', exit_code: 23, message: {toolCallId: 'command'},
    });
    expect(requests).toHaveLength(5);
  } catch (error) { throw new Error(String(error) + '\n' + logs, {cause: error}); }
  finally {
    try { await client?.shutdown(); }
    finally { server.close(); await rm(home, {recursive: true, force: true}); }
  }
}, 40_000);
