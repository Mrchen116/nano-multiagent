import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { RuntimeClient, prepareProfile } from '../src/client.js';
import type { SessionDeletionPlan } from '../src/agent-deletion.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('releases document-memory, skill, and workspace plugin handles so Agent Home and workspace rename cleanly while host stays live', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-delete-handles-'));
  const dshHome = join(root, 'dsh');
  const targetHome = join(root, 'agents', 'delete-target');
  const targetWorkspace = join(root, 'workspaces', 'delete-target');
  const keeperHome = join(root, 'agents', 'keeper');
  const keeperWorkspace = join(root, 'workspaces', 'keeper');
  await Promise.all([
    mkdir(dshHome, { recursive: true }),
    mkdir(join(targetHome, 'skills'), { recursive: true }),
    mkdir(targetWorkspace, { recursive: true }),
    mkdir(join(keeperHome, 'skills'), { recursive: true }),
    mkdir(keeperWorkspace, { recursive: true }),
  ]);

  const agents = [
    {
      agentId: 'delete-target',
      agentHome: targetHome,
      workspace: targetWorkspace,
      revision: '1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      knowledge: { memoryMode: 'document' as const },
      skillRoots: [{ path: join(targetHome, 'skills'), source: 'agent' as const }],
      features: { task_graph: false, memory_curation: true, skill_creation: false },
    },
    {
      agentId: 'keeper',
      agentHome: keeperHome,
      workspace: keeperWorkspace,
      revision: '1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      knowledge: { memoryMode: 'document' as const },
      skillRoots: [{ path: join(keeperHome, 'skills'), source: 'agent' as const }],
      features: { task_graph: false, memory_curation: true, skill_creation: false },
    },
  ];
  const bindings = [
    { sessionId: 'root-delete-target', agentId: 'delete-target', revision: '1', ownerId: 'owner', cwd: targetWorkspace },
    { sessionId: 'root-keeper', agentId: 'keeper', revision: '1', ownerId: 'owner', cwd: keeperWorkspace },
  ];
  const submit = (sessionId: string, inputId: string) => ({
    sessionId,
    inputId,
    mode: 'followup' as const,
    content: [{ type: 'text' as const, text: inputId }],
    source: { kind: 'human' as const, actorId: 'owner', channel: 'test', messageId: inputId },
  });

  let runtime: RuntimeClient | undefined;
  let logs = '';
  try {
    await writeFile(
      join(dshHome, 'stub-llm.mjs'),
      `export const inject = ['llm'];
       export function apply(ctx) {
         ctx.on('llm/stream', async function*() {
           yield { type: 'text', text: 'ok' };
           yield { type: 'finish', reason: { kind: 'stop' } };
         });
       }`,
    );
    await prepareProfile(
      dshHome,
      [{ insert: [{ id: 'stub-llm', name: join(dshHome, 'stub-llm.mjs') }] }],
      { agentDeletion: true },
    );
    runtime = new RuntimeClient({ home: dshHome, cwd: dshHome, onLog: text => { logs += text; } });
    registerNoopTaskHosts(runtime);
    runtime.rpc.handle('knowledge.role.workspace', async (value) => {
      const { agentId } = value as { agentId: string };
      return { workspace: agentId === 'delete-target' ? targetHome : keeperHome };
    });

    await runtime.rpc.request('initialize', { protocol: 1, agents, bindings });
    // Warm up both agents so MemoryDocuments (memory watcher), FileSystemSkillProvider (skills watcher),
    // and WorkspaceOwner (plugins HMR config watchers) are all open inside the live DSH child.
    for (const binding of bindings) {
      await runtime.rpc.request('session.ensure', binding);
    }
    await runtime.rpc.request('session.submit', submit('root-delete-target', 'warm-target'));
    await runtime.rpc.request('session.submit', submit('root-keeper', 'warm-keeper'));
    await expect.poll(async () => {
      const observed = await runtime!.rpc.request('session.observe', { sessionId: 'root-delete-target' }) as { events: { type: string }[] };
      return observed.events.some(event => event.type === 'turn/end');
    }, { timeout: 15_000 }).toBe(true);
    await expect.poll(async () => {
      const observed = await runtime!.rpc.request('session.observe', { sessionId: 'root-keeper' }) as { events: { type: string }[] };
      return observed.events.some(event => event.type === 'turn/end');
    }, { timeout: 15_000 }).toBe(true);

    const pidBefore = runtime.process.pid;
    const operation = { agentId: 'delete-target', revision: 2, operationId: 'op-win-delete' };
    await expect(runtime.rpc.request('agent.disable', operation)).resolves.toMatchObject({ confirmed: true });
    const plan = await runtime.rpc.request('agent.deletion.plan', operation) as SessionDeletionPlan;
    await expect(
      runtime.rpc.request('agent.deletion.purge', { ...operation, plan, agentHome: targetHome }),
    ).resolves.toMatchObject({ purged: true });

    // Critical Windows NTFS invariant: rename both Agent Home and dedicated workspace on the first try
    // while the shared ordinary DSH runtime process is still alive and serving `keeper`.
    const homeStash = join(root, 'agents', '.nano-delete-home-op-win-delete');
    const wsStash = join(root, 'workspaces', '.nano-delete-op-win-delete');
    await rename(targetHome, homeStash);
    await rename(targetWorkspace, wsStash);
    await rm(homeStash, { recursive: true, force: true });
    await rm(wsStash, { recursive: true, force: true });

    // Surviving sibling agent keeps running in the same DSH process without restart.
    expect(runtime.process.pid).toBe(pidBefore);
    await expect(runtime.rpc.request('session.submit', submit('root-keeper', 'after-delete'))).resolves.toMatchObject({ accepted: true });
    await expect.poll(async () => {
      const observed = await runtime!.rpc.request('session.observe', { sessionId: 'root-keeper' }) as { events: { type: string }[] };
      return observed.events.filter(event => event.type === 'turn/end').length;
    }, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    await runtime?.shutdown().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
}, 90_000);
