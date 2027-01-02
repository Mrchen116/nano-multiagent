import { cliFixturePath, writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('assembles consumer-isolated Root/PA, DSH worker, and external CLI worker collaboration prompts with zero computer_request_ref or specialized sandbox patches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-delegation-context-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  try {
    const repo = join(dir, 'repo');
    const globalHome = join(dir, 'owner', 'agents', 'ordinary-global');
    const builtinRoot = join(dir, 'owner', 'builtin-skills');
    const runtimeHome = join(dir, 'runtime');
    const fakeBin = join(dir, 'bin');
    const cliPromptCapture = join(dir, 'claude-instructions.txt');
    await mkdir(repo, { recursive: true });
    await mkdir(runtimeHome, { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    await syncBuiltinSkills(builtinRoot);

    const claudeScript = writeCliFixture(
      join(fakeBin, 'claude'),
      `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const argv = process.argv.slice(2);
const fileIdx = argv.indexOf('--append-system-prompt-file');
const inlineIdx = argv.indexOf('--append-system-prompt');
const promptText = fileIdx >= 0 ? readFileSync(argv[fileIdx + 1], 'utf8') : (inlineIdx >= 0 ? argv[inlineIdx + 1] : '');
writeFileSync(${JSON.stringify(cliPromptCapture)}, promptText);
(async () => {
  for await (const line of createInterface({ input: process.stdin })) {
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'control_request') {
      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
      continue;
    }
    if (msg.type === 'user') {
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-cli-sess', model: 'claude-test' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'cli worker done' }) + '\\n');
      process.exit(0);
    }
  }
})();
`,
    );

    await writeFile(
      join(runtimeHome, 'fixture.mjs'),
      `import { appendFileSync } from 'node:fs';
export const name = 'delegation-context-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  const steps = new Map();
  ctx.on('llm/stream', async function* (o) {
    const n = steps.get(o.sessionId) || 0;
    steps.set(o.sessionId, n + 1);
    const delegateTool = (o.tools || []).find(t => t.name === 'delegate_worker');
    const computerTool = (o.tools || []).find(t => t.name === 'computer_use');
    const systemText = typeof o.system === 'string' && o.system
      ? o.system
      : (o.messages || [])
          .filter(m => m.role === 'system')
          .map(m => typeof m.content === 'string' ? m.content : (m.content || []).map(b => b.text || '').join('\\n'))
          .join('\\n');
    appendFileSync(process.env.DSH_HOME + '/outbound.jsonl', JSON.stringify({
      sessionId: o.sessionId,
      step: n,
      system: systemText,
      delegateProps: Object.keys(delegateTool?.parameters?.properties || {}).sort(),
      computerProps: Object.keys(computerTool?.parameters?.properties || {}).sort(),
    }) + '\\n');
    if (o.sessionId === 'root-global') {
      if (n === 0) {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c-dsh', name: 'delegate_worker', arguments: JSON.stringify({ action: 'start', label: 'DSH task', message: 'Own task end to end', runtime: 'dsh' }) } };
        yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c-cli', name: 'delegate_worker', arguments: JSON.stringify({ action: 'start', label: 'CLI task', message: 'Own CLI task end to end', runtime: 'claude' }) } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'dispatched' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'worker done' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`,
    );

    await prepareProfile(runtimeHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } },
      { insert: [{ id: 'delegation-context-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
    ]);

    vi.stubEnv('PATH', cliFixturePath(fakeBin));
    client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    const skillRoots = [
      { path: join(repo, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
      { path: join(builtinRoot, 'root'), source: 'builtin' as const, audience: 'root_only' as const },
      { path: join(builtinRoot, 'shared'), source: 'builtin' as const, audience: 'shared' as const },
    ];
    const binding = { sessionId: 'root-global', agentId: 'ordinary-global', ownerId: 'owner', cwd: repo, revision: '1' };
    await client.rpc.request('initialize', {
      protocol: 1,
      workerCatalog: [
        { runtime: 'dsh', enabled: true, available: true, resolved_path: null, detail: 'DSH', model_probe_status: 'ready', default_model: 'fixture:test', models: [{ id: 'fixture:test' }], checked_at: null },
        { runtime: 'claude', enabled: true, available: true, resolved_path: claudeScript, detail: 'Fake Claude', model_probe_status: 'ready', default_model: 'claude-test', models: [{ id: 'claude-test' }], checked_at: null },
      ],
      registeredDshModels: [{ provider: 'fixture', model: 'test', name: 'fixture:test' }],
      agents: [{
        agentId: 'ordinary-global',
        agentHome: globalHome,
        workspace: repo,
        mode: 'global',
        workerRuntime: 'dsh',
        workerRuntimes: ['dsh', 'claude'],
        revision: '1',
        provider: 'fixture',
        model: 'test',
        features: { dreaming: false },
        approval: { enabled: true, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: [], denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 60, unattendedFallback: 'deny', allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: dir },
        skillRoots,
        toolAllowlist: ['read', 'skill', 'computer_use'],
      }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await client.rpc.request('session.submit', {
      sessionId: 'root-global',
      inputId: 'owner-1',
      mode: 'followup',
      content: [{ type: 'text', text: 'Please handle this feature end-to-end.' }],
      source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'owner-1', computerOwnerRequest: 'owner-1', directHumanText: 'Please handle this feature end-to-end.' },
    });

    await expect.poll(async () => {
      const raw = await readFile(join(runtimeHome, 'outbound.jsonl'), 'utf8').catch(() => '');
      const rows = raw.trim() ? raw.trim().split('\n').map(l => JSON.parse(l)) : [];
      const hasCli = await readFile(cliPromptCapture, 'utf8').then(() => true, () => false);
      return rows.some(r => r.sessionId !== 'root-global') && hasCli;
    }, { timeout: 20_000 }).toBe(true);

    const rows = (await readFile(join(runtimeHome, 'outbound.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    const rootOut = rows.find(r => r.sessionId === 'root-global' && r.step === 0);
    const dshWorkerOut = rows.find(r => r.sessionId !== 'root-global' && r.step === 0);
    const cliPrompt = await readFile(cliPromptCapture, 'utf8');

    // 1. Ordinary Global root: zero computer_request_ref, full delegation discipline, NO PA-exclusive tool names
    expect(rootOut.delegateProps).not.toContain('computer_request_ref');
    expect(rootOut.system).not.toContain('computer_request_ref');
    expect(rootOut.system).not.toContain('a separately requested deliverable gets its own executor, even on the same topic');
    expect(rootOut.system).toContain('Never split the author and independent reviewer');
    expect(rootOut.system).toContain('never load execution or review workflow Skills in the main session');
    expect(rootOut.system).toContain('user and business level');
    expect(rootOut.system).toContain('When a worker pauses for user clarification, a business decision, or a required user confirmation');
    expect(rootOut.system).toContain('gather those facts and usable materials in the main session first');
    expect(rootOut.system).toContain('public send_message');
    expect(rootOut.system).toContain('task_graph');
    expect(rootOut.system).toContain('schedule_*');
    // Consumer isolation: ordinary Global must NOT mention PA-exclusive tools
    expect(rootOut.system).not.toContain('send_user_message');
    expect(rootOut.system).not.toContain('personal_sources');
    expect(rootOut.system).not.toContain('agent_creation');

    // 2. DSH first-level worker: end-to-end ownership + internal helpers/independent review + user checkpoint safeguard + zero request_ref on computer_use
    expect(rootOut.computerProps).not.toContain('request_ref');
    expect(dshWorkerOut.system).toContain('leave requested files in that workspace');
    expect(dshWorkerOut.system).toContain('only through provided conversation tools');
    expect(dshWorkerOut.system).toContain('You own the complete delegated matter end-to-end');
    expect(dshWorkerOut.system).toContain('independent reviews or parallel checks');
    expect(dshWorkerOut.system).toContain('pause and ask your parent to confirm with the user rather than assuming or skipping ahead');
    expect(dshWorkerOut.computerProps).not.toContain('request_ref');

    // 3. External CLI worker: aligned end-to-end ownership & internal helpers/independent review + user checkpoint safeguard, no specialized sandbox patch
    expect(cliPrompt).toContain('own the complete assigned matter end-to-end');
    expect(cliPrompt).toContain('independent reviews or parallel checks');
    expect(cliPrompt).toContain('to split across another worker');
    expect(cliPrompt).toContain('pause and ask your parent to confirm with the user rather than assuming or skipping ahead');
    expect(cliPrompt).toContain('verification evidence, and any remaining gaps');
    expect(cliPrompt).not.toContain('docs_check');

    // 4. Bundled skills synchronized with zero computer_request_ref remnants
    const ongoingSkill = await readFile(join(builtinRoot, 'root', 'nano-ongoing-work', 'SKILL.md'), 'utf8');
    const computerSkill = await readFile(join(builtinRoot, 'computer', 'nano-computer-use', 'SKILL.md'), 'utf8');
    const docsRef = await readFile(join(builtinRoot, 'root', 'nanoassistant-docs', 'references', 'skills-tools-memory.md'), 'utf8');
    expect(ongoingSkill).not.toMatch(/let the worker post the first reply|worker_id, message|label, message/);
    for (const tool of ['read_handoff', 'external_credential', 'dynamic_mcp', 'mcp__*']) {
      expect(rootOut.system).toContain(tool);
      expect(ongoingSkill).toContain(tool);
      expect(docsRef).toContain(tool);
    }
    expect(ongoingSkill).not.toContain('computer_request_ref');
    expect(ongoingSkill).toContain('never split the author and reviewer');
    expect(computerSkill).not.toContain('computer_request_ref');
    expect(computerSkill).not.toContain('bind the worker to the applicable original request');
    expect(docsRef).not.toContain('按单次委派授权的 `computer_use`');
    expect(docsRef).toContain('自动授权');
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    vi.unstubAllEnvs();
    await client?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

it('includes PA-exclusive tools in nano-global-mode only when personal is true', async () => {
  const { apply } = await import('../src/global-mode.js');
  const capture = (personal: boolean) => {
    const sections = new Map<string, string>();
    const fakeCtx = {
      systemPrompt: { section: ({ name, text }: { name: string; text: string }) => sections.set(name, text) },
      tools: { get: () => undefined, register: () => {} },
    };
    apply(fakeCtx as any, { mode: 'global', personal });
    return sections.get('nano-global-mode') ?? '';
  };
  const ordinary = capture(false);
  const pa = capture(true);
  expect(ordinary).not.toContain('send_user_message');
  expect(ordinary).not.toContain('personal_sources');
  expect(ordinary).not.toContain('agent_creation');
  expect(pa).toContain('send_user_message');
  expect(pa).toContain('personal_sources');
  expect(pa).toContain('agent_creation');
});
