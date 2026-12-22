import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('exposes unified nano-ecosystem to Global and PA roots, isolates agentHome/skills per agent + worker, hides distiller in Global, and keeps Git workspace clean', async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'nano-feat1020-'));
  const ordinaryRuntimeHome = join(home, 'rt-ordinary');
  const paRuntimeHome = join(home, 'rt-pa');
  const builtinRoot = join(home, 'builtin-skills');
  await syncBuiltinSkills(builtinRoot);
  const sharedToolsRoot = join(home, 'tools');

  const workspaceA = join(home, 'repo-a');
  const workspaceB = join(home, 'repo-b');
  const agentHomeA = join(home, 'agents', 'agent-a');
  const agentHomeB = join(home, 'agents', 'agent-b');
  const agentHomePA = join(home, 'agents', 'agent-pa');
  const agentHomeST = join(home, 'agents', 'agent-st');
  for (const dir of [ordinaryRuntimeHome, paRuntimeHome, workspaceA, workspaceB, agentHomeA, agentHomeB, agentHomePA, agentHomeST]) {
    await mkdir(dir, { recursive: true });
  }
  execFileSync('git', ['init', '-q'], { cwd: workspaceA });

  // Install a private lark-doc skill ONLY into Agent A's agentHome/skills/.
  const agentASkills = join(agentHomeA, 'skills');
  await mkdir(join(agentASkills, 'lark-doc'), { recursive: true });
  await writeFile(
    join(agentASkills, 'lark-doc', 'SKILL.md'),
    '---\nname: lark-doc\ndescription: Agent A private Feishu docs skill.\n---\n# lark-doc\n',
  );

  const requests: { session: string; body: any }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const session = String(req.headers['x-agent-session-id'] ?? '');
    requests.push({ session, body });

    // On Agent A root turn 1, dispatch a DSH worker so we capture the worker's real wire context too.
    const countForSession = requests.filter(r => r.session === session).length;
    const reply = beginAnthropicReply(res, `r-${requests.length}`, { inputTokens: 80 });
    if (session === 'sess-a' && countForSession === 1) {
      reply.blocks([
        {
          type: 'tool_use',
          id: 'dispatch-1',
          name: 'delegate_worker',
          input: { action: 'start', label: 'Check private skill', message: 'Report your available skills and finish.' },
        },
      ]);
      reply.finish('tool_use', 8);
    } else {
      reply.text('ok');
      reply.finish('end_turn', 4);
    }
  });

  let ordinaryClient: RuntimeClient | undefined;
  let paClient: RuntimeClient | undefined;
  let logs = '';
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const providerProfile = [
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            wire: {
              api: 'anthropic-messages',
              apiKeyEnv: 'NANO_TEST_KEY',
              baseURL: `http://127.0.0.1:${port}`,
              retryPolicy: { mode: 'normal', maxRetries: 0 },
              models: [{ id: 'fixture', contextWindow: 200000 }],
            },
          },
        },
      },
    ];
    await prepareProfile(ordinaryRuntimeHome, providerProfile);
    await prepareProfile(paRuntimeHome, providerProfile);

    ordinaryClient = new RuntimeClient({ home: ordinaryRuntimeHome, cwd: workspaceA, env: { NANO_TEST_KEY: 'fixture' }, onLog: t => { logs += t; } });
    paClient = new RuntimeClient({ home: paRuntimeHome, cwd: workspaceB, env: { NANO_TEST_KEY: 'fixture' }, onLog: t => { logs += t; } });
    registerNoopTaskHosts(ordinaryClient);
    registerNoopTaskHosts(paClient);

    const builtinGlobalRoots = (personal: boolean) => [
      { path: join(builtinRoot, 'root'), source: 'builtin' as const, audience: 'root_only' as const },
      { path: join(builtinRoot, 'shared'), source: 'builtin' as const, audience: 'shared' as const },
      { path: join(builtinRoot, 'computer'), source: 'builtin' as const, audience: 'computer_use' as const },
      ...(personal ? [{ path: join(builtinRoot, 'personal'), source: 'builtin' as const, audience: 'root_only' as const }] : []),
    ];

    const ordinaryAgents = [
      {
        agentId: 'agent-a',
        agentHome: agentHomeA,
        sharedToolsRoot,
        displayName: 'Global A',
        revision: '1',
        workspace: workspaceA,
        mode: 'global' as const,
        executionMode: 'super' as const,
        workerRuntime: 'dsh' as const,
        workerRuntimes: ['dsh' as const],
        provider: 'wire',
        model: 'fixture',
        features: { dreaming: false, task_graph: false, intelligent_ui: true },
        skillSelection: { mode: 'explicit_denylist' as const, names: [] },
        skillRoots: [
          { path: join(workspaceA, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
          { path: agentASkills, source: 'agent' as const, audience: 'shared' as const },
          ...builtinGlobalRoots(false),
        ],
        approval: { dangerouslySkipPermissions: true },
      },
      {
        agentId: 'agent-b',
        agentHome: agentHomeB,
        sharedToolsRoot,
        displayName: 'Global B',
        revision: '1',
        workspace: workspaceB,
        mode: 'global' as const,
        executionMode: 'super' as const,
        workerRuntime: 'dsh' as const,
        workerRuntimes: ['dsh' as const],
        provider: 'wire',
        model: 'fixture',
        features: { dreaming: false, task_graph: false, intelligent_ui: true },
        skillSelection: { mode: 'explicit_denylist' as const, names: [] },
        skillRoots: [
          { path: join(workspaceB, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
          { path: join(agentHomeB, 'skills'), source: 'agent' as const, audience: 'shared' as const },
          ...builtinGlobalRoots(false),
        ],
        approval: { dangerouslySkipPermissions: true },
      },
      {
        agentId: 'agent-st',
        agentHome: agentHomeST,
        sharedToolsRoot,
        displayName: 'Legacy ST',
        revision: '1',
        workspace: workspaceB,
        mode: 'single_thread' as const,
        provider: 'wire',
        model: 'fixture',
        features: { dreaming: false, task_graph: false, intelligent_ui: true },
        skillSelection: { mode: 'explicit_denylist' as const, names: [] },
        skillRoots: [
          { path: join(workspaceB, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
          { path: join(agentHomeST, 'skills'), source: 'agent' as const, audience: 'shared' as const },
          ...builtinGlobalRoots(false),
          { path: join(builtinRoot, 'single-thread'), source: 'builtin' as const, audience: 'shared' as const },
        ],
        approval: { dangerouslySkipPermissions: true },
      },
    ];

    const paAgent = {
      agentId: 'agent-pa',
      agentHome: agentHomePA,
      sharedToolsRoot,
      displayName: 'PA',
      revision: '1',
      workspace: workspaceB,
      mode: 'global' as const,
      executionMode: 'super' as const,
      workerRuntime: 'dsh' as const,
      workerRuntimes: ['dsh' as const],
      personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm', epoch: 1 },
      provider: 'wire',
      model: 'fixture',
      features: { dreaming: false, task_graph: false, intelligent_ui: true },
      // Legacy denylist name `nano-pa-ecosystem` must suppress `nano-ecosystem`.
      skillSelection: { mode: 'explicit_denylist' as const, names: ['nano-pa-ecosystem'] },
      skillRoots: [
        { path: join(workspaceB, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
        { path: join(agentHomePA, 'skills'), source: 'agent' as const, audience: 'shared' as const },
        ...builtinGlobalRoots(true),
      ],
      approval: { dangerouslySkipPermissions: true },
    };

    await ordinaryClient.rpc.request('initialize', { protocol: 1, agents: ordinaryAgents, bindings: [] });
    await paClient.rpc.request('initialize', { protocol: 1, agents: [paAgent], bindings: [] });

    const ensureAndSubmit = async (client: RuntimeClient, sessionId: string, agentId: string, cwd: string, inputId: string) => {
      await client.rpc.request('session.ensure', { sessionId, agentId, ownerId: 'owner', revision: '1', cwd });
      await client.rpc.request('session.submit', {
        sessionId,
        inputId,
        mode: 'followup',
        content: [{ type: 'text', text: 'hello' }],
        source: { kind: 'human', actorId: 'owner', channel: 'im', messageId: inputId },
      });
      await expect.poll(
        async () => (await client.rpc.request('session.lookup', { sessionId, inputId }) as any).terminal,
        { timeout: 15000 },
      ).toBeTruthy();
    };

    await ensureAndSubmit(ordinaryClient, 'sess-a', 'agent-a', workspaceA, 'in-a');
    await ensureAndSubmit(ordinaryClient, 'sess-b', 'agent-b', workspaceB, 'in-b');
    await ensureAndSubmit(ordinaryClient, 'sess-st', 'agent-st', workspaceB, 'in-st');
    await ensureAndSubmit(paClient, 'sess-pa', 'agent-pa', workspaceB, 'in-pa');

    // Wait for Agent A's dispatched DSH worker to issue at least one model request.
    await expect.poll(
      () => requests.some(r => !['sess-a', 'sess-b', 'sess-pa', 'sess-st'].includes(r.session)),
      { timeout: 15000 },
    ).toBe(true);

    const textOf = (sessionId: string) => JSON.stringify(requests.find(r => r.session === sessionId)!.body.messages);
    const reqA = textOf('sess-a');
    const reqB = textOf('sess-b');
    const reqPA = textOf('sess-pa');
    const reqST = textOf('sess-st');
    const workerReq = JSON.stringify(requests.find(r => !['sess-a', 'sess-b', 'sess-pa', 'sess-st'].includes(r.session))!.body.messages);

    // Agent A (Global root): sees nano-ecosystem (untruncated, all 7 ecosystems + exclusions), private lark-doc, and static nano-agent-paths; hides PA-only & distiller.
    expect(reqA).toContain('`nano-ecosystem`');
    expect(reqA).toContain('Feishu/Lark');
    expect(reqA).toContain('Douyin/抖音 CLI');
    expect(reqA).toContain('Didi/滴滴');
    expect(reqA).toContain('Meituan Errands/美团跑腿');
    expect(reqA).toContain('offer to search options');
    expect(reqA).toContain('Skip for daily chat');
    expect(reqA).toContain('`lark-doc`');
    expect(reqA).toContain(JSON.stringify(`Agent private skills directory: ${agentASkills}`).slice(1, -1));
    expect(reqA).toContain(JSON.stringify(`Shared ecosystem tools directory: ${sharedToolsRoot}`).slice(1, -1));
    expect(reqA).not.toContain('`nano-agent-creation`');
    expect(reqA).not.toContain('`conversation-skill-distiller`');
    expect(reqA).not.toContain('`lark-calendar`');

    // Agent A's DSH Worker: inherits Agent A's private lark-doc, hides nano-ecosystem and nano-agent-paths and distiller.
    expect(workerReq).toContain('`lark-doc`');
    expect(workerReq).not.toContain('`nano-ecosystem`');
    expect(workerReq).not.toContain('Agent private skills directory:');
    expect(workerReq).not.toContain('`conversation-skill-distiller`');

    // Agent B (other Global root on same node): sees nano-ecosystem, zero pollution from Agent A's lark-doc.
    expect(reqB).toContain('`nano-ecosystem`');
    expect(reqB).not.toContain('`lark-doc`');
    expect(reqB).not.toContain('`nano-agent-creation`');
    expect(reqB).not.toContain('`conversation-skill-distiller`');

    // PA root with legacy `nano-pa-ecosystem` in denylist: sees PA-only nano-agent-creation, suppresses nano-ecosystem & distiller.
    expect(reqPA).toContain('`nano-agent-creation`');
    expect(reqPA).not.toContain('`nano-ecosystem`');
    expect(reqPA).not.toContain('`conversation-skill-distiller`');

    // Legacy single_thread: retains conversation-skill-distiller, hides nano-ecosystem.
    expect(reqST).toContain('`conversation-skill-distiller`');
    expect(reqST).not.toContain('`nano-ecosystem`');

    // Agent A's Git workspace remains completely clean.
    const gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: workspaceA, encoding: 'utf8' });
    expect(gitStatus.trim()).toBe('');

    await ordinaryClient.shutdown();
    ordinaryClient = undefined;
    await paClient.shutdown();
    paClient = undefined;
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    for (const c of [ordinaryClient, paClient]) {
      if (c) {
        c.process.kill('SIGKILL');
        await c.exited;
      }
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 45000);
