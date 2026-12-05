import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const execFileAsync = promisify(execFile);
const exists = (target: string) => access(target).then(() => true, () => false);

it('isolates two Agents sharing one Git repo into separate Agent Homes with zero repo pollution and root_only builtin skill filtering', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-agent-home-iso-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  try {
    const repo = join(root, 'shared-repo');
    const runtimeHome = join(root, 'runtime-home');
    const homeA = join(root, 'owner', 'agents', 'alpha');
    const homeB = join(root, 'owner', 'agents', 'beta');
    const builtinRoot = join(root, 'owner', 'builtin-skills');
    await mkdir(repo, { recursive: true });
    await mkdir(runtimeHome, { recursive: true });
    await execFileAsync('git', ['init'], { cwd: repo });
    await writeFile(join(repo, 'README.md'), '# Clean Repo\n');
    const excludeBefore = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8');

    await syncBuiltinSkills(builtinRoot);
    await writeFile(
      join(runtimeHome, 'fixture.mjs'),
      `export const name = 'agent-home-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  ctx.on('llm/stream', async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`,
    );
    await prepareProfile(runtimeHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } },
      { insert: [{ id: 'agent-home-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
    ]);

    client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    const canonHomeA = join(await realpath(root), 'owner', 'agents', 'alpha');
    const canonHomeB = join(await realpath(root), 'owner', 'agents', 'beta');
    client.rpc.handle('knowledge.role.workspace', value => ({
      workspace: (value as { agentId: string }).agentId === 'alpha' ? canonHomeA : canonHomeB,
    }));

    const skillRoots = [
      { path: join(repo, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
      { path: join(builtinRoot, 'root'), source: 'builtin' as const, audience: 'root_only' as const },
      { path: join(builtinRoot, 'shared'), source: 'builtin' as const, audience: 'shared' as const },
    ];
    const bindingA = { sessionId: 'session-alpha', agentId: 'alpha', ownerId: 'owner', cwd: repo, revision: '1' };
    const bindingB = { sessionId: 'session-beta', agentId: 'beta', ownerId: 'owner', cwd: repo, revision: '1' };
    await client.rpc.request('initialize', {
      protocol: 1,
      agents: [
        { agentId: 'alpha', agentHome: homeA, workspace: repo, mode: 'global', revision: '1', provider: 'fixture', model: 'test', features: { dreaming: false }, skillRoots, toolAllowlist: ['read', 'skill', 'skill_manage'] },
        { agentId: 'beta', agentHome: homeB, workspace: repo, mode: 'global', revision: '1', provider: 'fixture', model: 'test', features: { dreaming: false }, skillRoots, toolAllowlist: ['read', 'skill', 'skill_manage'] },
      ],
      bindings: [bindingA, bindingB],
    });
    await client.rpc.request('session.ensure', bindingA);
    await client.rpc.request('session.ensure', bindingB);

    // Independent ROLE.md writes for both Agents sharing the exact same workspace
    const roleA = await client.rpc.request('configuration.role', {
      agentId: 'alpha', agentHome: canonHomeA, update: { content: 'Alpha owns frontend.', version: null },
    }) as { content: string };
    const roleB = await client.rpc.request('configuration.role', {
      agentId: 'beta', agentHome: canonHomeB, update: { content: 'Beta owns backend.', version: null },
    }) as { content: string };
    expect(roleA.content).toBe('Alpha owns frontend.');
    expect(roleB.content).toBe('Beta owns backend.');
    expect(await readFile(join(homeA, 'ROLE.md'), 'utf8')).toBe('Alpha owns frontend.');
    expect(await readFile(join(homeB, 'ROLE.md'), 'utf8')).toBe('Beta owns backend.');

    // Root Agent sees both root_only (nano-memory) and shared (cua-driver) builtin skills
    const capsA = await client.rpc.request('session.capabilities', { sessionId: 'session-alpha' }) as { skills: Array<{ name: string }> };
    const skillNamesA = capsA.skills.map(s => s.name);
    expect(skillNamesA).toContain('nano-memory');
    expect(skillNamesA).toContain('cua-driver');

    // Shared Git repo has ZERO .nanoassistant directory and untouched .git/info/exclude
    expect(await exists(join(repo, '.nanoassistant'))).toBe(false);
    expect(await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).toBe(excludeBefore);
    const { stdout: gitStatus } = await execFileAsync('git', ['status', '--porcelain'], { cwd: repo });
    expect(gitStatus.trim()).toBe('?? README.md');
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    await client?.shutdown();
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
