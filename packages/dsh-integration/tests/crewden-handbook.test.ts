import { createServer } from 'node:http';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { submitOwnerText } from './helpers/native-session.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('delivers Crewden identity, handbook and overview to the PA provider', async () => {
  const home = await mkdtemp(join(tmpdir(), 'crewden-handbook-'));
  const requests: any[] = [];
  const sharedSkillsDir = join(home, 'builtin-skills', 'root');
  await cp(fileURLToPath(new URL('../../personal-assistant/assets/skills/nanoassistant-docs/', import.meta.url)),
    join(sharedSkillsDir, 'nanoassistant-docs'), { recursive: true });
  const server = createServer(async (req, res) => {
    let body = '';
    // A TCP chunk can end inside a multibyte character in a tool description.
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    const attempt = requests.length;
    requests.push(JSON.parse(body));
    const steps = [
      { name: 'skill', input: { name: 'nanoassistant-docs' } },
      { name: 'read', input: { file_path: join(sharedSkillsDir, 'nanoassistant-docs', 'references', 'overview.md') } },
    ];
    const tool = steps[attempt];
    const reply = beginAnthropicReply(res, `step-${attempt}`);
    if (tool) reply.blocks([{ type: 'tool_use', id: `call-${attempt}`, ...tool }]);
    else reply.text('Done');
    reply.finish(tool ? 'tool_use' : 'end_turn', 5, {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let client: RuntimeClient | undefined;

  try {
    const port = (server.address() as { port: number }).port;

    await prepareProfile(home, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          fixture: {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}`,
            apiKeyEnv: 'NANO_TEST_KEY',
            models: [{ id: 'fixture', contextWindow: 100000 }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
      },
    }]);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    registerNoopTaskHosts(client);
    const paConfig = {
      agentId: 'pa',
      revision: '1',
      workspace: home,
      mode: 'global' as const,
      provider: 'fixture',
      model: 'fixture',
      personal: { bindingId: 'binding', ownerId: 'owner', conversationId: 'dm', epoch: 1 },
      toolAllowlist: ['skill', 'read'],
      skillRoots: [
        { path: sharedSkillsDir, source: 'builtin' as const, audience: 'root_only' as const },
      ],
      skillSelection: { mode: 'explicit_denylist' as const, names: [] },
      features: { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      approval: { dangerouslySkipPermissions: true },
    };
    await client.rpc.request('initialize', { protocol: 1, agents: [paConfig], bindings: [] });
    await client.rpc.request('session.ensure', { sessionId: 'root', agentId: 'pa', ownerId: 'owner', revision: '1', cwd: home });
    await submitOwnerText(client, 'root', 'ask', '这个项目叫什么？PA 和项目名有什么关系？');
    await expect.poll(() => requests.length, { timeout: 25_000 }).toBe(3);
    expect(JSON.stringify(requests[0].system)).toContain('Product: Crewden');
    expect(JSON.stringify(requests[0])).toMatch(/nanoassistant-docs.{0,150}Crewden/);
    expect(JSON.stringify(requests[1].messages)).toContain('# Crewden 产品说明书');
    expect(JSON.stringify(requests[2].messages)).toContain('Crewden 是');
  } finally {
    if (client) await client.shutdown().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 60_000);
