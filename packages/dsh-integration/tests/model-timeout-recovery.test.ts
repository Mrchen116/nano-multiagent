import { submitOwnerText } from './helpers/native-session.js';
import { createServer } from 'node:http';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('terminates a post-tool turn with a real error when connection recovery exhausts its retry cap', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-conn-cap-'));
  let client: RuntimeClient | undefined;
  let stepRequests = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!raw.includes('tool_result')) {
      const reply = beginAnthropicReply(res, 'step-1');
      reply.blocks([{
        type: 'tool_use',
        id: 'call-1',
        name: 'bash',
        input: { description: 'run quick command', command: 'echo ok' },
      }]);
      reply.finish('tool_use', 5);
      return;
    }
    stepRequests++;
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'upstream_connection_error', message: 'ConnectError: upstream permanently unreachable' } }));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await prepareProfile(home, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          fixture: {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}/v1`,
            apiKeyEnv: 'NANO_TEST_KEY',
            models: [{ id: 'primary', contextWindow: 100000 }, { id: 'backup', contextWindow: 100000 }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
      },
    }]);
    client = new RuntimeClient({
      home,
      cwd: home,
      env: {
        NANO_TEST_KEY: 'fixture',
        NANO_MODEL_CONNECTION_INITIAL_DELAY_MS: '50',
        NANO_MODEL_CONNECTION_MAX_DELAY_MS: '100',
        NANO_MODEL_CONNECTION_MAX_RETRIES: '2',
        NANO_MODEL_CONNECTION_MAX_DURATION_MS: '5000',
      },
    });
    registerNoopTaskHosts(client);
    client.rpc.handle('model.check', () => ({ published: false }));
    const binding = { sessionId: 'root', agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
    await client.rpc.request('initialize', {
      protocol: 1,
      agents: [{
        agentId: 'a',
        revision: '1',
        mode: 'global',
        workspace: home,
        provider: 'fixture',
        model: 'primary',
        modelFallbacks: [{ provider: 'fixture', model: 'backup' }],
        toolAllowlist: ['bash'],
        features: { dreaming: false },
        approval: { dangerouslySkipPermissions: true },
      }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await submitOwnerText(client, 'root', 'post-tool-fail', 'Run bash then finish.');
    await expect.poll(
      async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'post-tool-fail' }) as any).terminal,
      { timeout: 10000 },
    ).toMatchObject({ kind: 'error' });
    const observed = await client.rpc.request('session.observe', { sessionId: 'root' }) as {
      status: string;
      events: { type: string; data: any }[];
    };
    expect(observed.status).toBe('idle');
    const retries = observed.events.filter(event => event.type === 'llm/retry');
    expect(retries).toHaveLength(2);
    expect(stepRequests).toBe(3);
    await client.shutdown();
    client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 20000);

it('terminates a turn when model.check hangs or exhausts its fallback schedule retry budget', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-check-timeout-'));
  let client: RuntimeClient | undefined;
  let checks = 0;
  const server = createServer(async (req, _res) => {
    for await (const _ of req) {}
    // Hold the stream open so the local stream idle watchdog fires.
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await prepareProfile(home, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          fixture: {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}/v1`,
            apiKeyEnv: 'NANO_TEST_KEY',
            streamIdleTimeoutMs: 250,
            models: [{ id: 'primary', contextWindow: 100000 }, { id: 'backup', contextWindow: 100000 }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
      },
    }]);
    client = new RuntimeClient({
      home,
      cwd: home,
      env: {
        NANO_TEST_KEY: 'fixture',
        NANO_MODEL_CONNECTION_INITIAL_DELAY_MS: '40',
        NANO_MODEL_CONNECTION_MAX_RETRIES: '1',
        NANO_MODEL_CHECK_TIMEOUT_MS: '150',
        NANO_MODEL_CHECK_RETRY_DELAY_MS: '40',
        NANO_MODEL_CHECK_MAX_RETRIES: '2',
        NANO_MODEL_CHECK_MAX_DURATION_MS: '2000',
      },
    });
    registerNoopTaskHosts(client);
    // Simulate a permanently hanging model.check RPC after the initial precheck succeeds.
    client.rpc.handle('model.check', async () => {
      checks++;
      if (checks === 1) return { published: false };
      await new Promise(() => {});
      return { published: false };
    });
    const binding = { sessionId: 'root', agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
    await client.rpc.request('initialize', {
      protocol: 1,
      agents: [{
        agentId: 'a',
        revision: '1',
        mode: 'global',
        workspace: home,
        provider: 'fixture',
        model: 'primary',
        modelFallbacks: [{ provider: 'fixture', model: 'backup' }],
        toolAllowlist: [],
        features: { dreaming: false },
        approval: { dangerouslySkipPermissions: true },
      }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await submitOwnerText(client, 'root', 'stuck-check', 'Try primary then fallback.');
    await expect.poll(
      async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'stuck-check' }) as any).terminal,
      { timeout: 10000 },
    ).toMatchObject({ kind: 'error', error: { code: 'PERSISTENCE' } });
    const observed = await client.rpc.request('session.observe', { sessionId: 'root' }) as {
      status: string;
      modelRuns: { state: string; terminal?: { kind: string; error?: { code: string } } }[];
    };
    expect(observed.status).toBe('idle');
    expect(observed.modelRuns).toHaveLength(1);
    expect(observed.modelRuns[0]).toMatchObject({ state: 'completed', terminal: { kind: 'error', error: { code: 'PERSISTENCE' } } });
    expect(checks).toBe(3);
    await client.shutdown();
    client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 20000);
