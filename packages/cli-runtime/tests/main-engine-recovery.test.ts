import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, ExternalCliMainRuntime } from '@nano/product-contracts';
import { CliMainRuntime, HostEventLedger, resolveCodexVerificationLaunch, verifyCliReply } from '../src/index.js';

const waitFor = (assertion: () => unknown) => vi.waitFor(assertion, { timeout: 5000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

// On Windows, Node keeps the inherited pipe open even after stdout.end(). The relay
// can close the real writer and stay alive with the peer until the runtime reaps both.
const disconnectRelay = `
import os, subprocess, sys
peer = subprocess.Popen(sys.argv[1:], stdout=subprocess.PIPE)
for line in peer.stdout:
    if line.strip() == b'disconnect':
        os.close(1)
        break
    sys.stdout.buffer.write(line)
sys.exit(peer.wait())
`;

function fixture(runtime: ExternalCliMainRuntime = 'acp:lab', idleTimeoutMs?: number, disconnect = false) {
  const root = mkdtempSync(join(tmpdir(), 'nano-cli-recovery-'));
  const script = join(root, 'cli.mjs');
  const source = readFileSync(new URL('./fixtures/recovery-cli.mjs', import.meta.url), 'utf8');
  const relay = disconnect && process.platform === 'win32';
  const acpLaunch = {
    id: 'acp:lab' as const, display_name: 'Lab', env: {},
    command: relay ? 'python.exe' : process.execPath,
    args: relay ? ['-u', '-c', disconnectRelay, process.execPath, script] : [script],
  };
  const executableOverride = runtime === 'acp:lab' ? acpLaunch.command : writeCliFixture(script, source);
  if (runtime === 'acp:lab') writeFileSync(script, source);
  const cfg: AgentConfiguration = {
    agentId: 'a', revision: 'one', workspace: join(root, 'work'), agentHome: join(root, 'home'),
    mode: 'global', mainRuntime: runtime, model: 'candidate', provider: runtime, workerRuntimes: [runtime],
  };
  let now = 100;
  const rt = new CliMainRuntime({
    idleTimeoutMs, agents: [cfg], acpWorkers: [acpLaunch], executableOverrides: { [runtime]: executableOverride }, now: () => now,
  });
  cleanups.push(async () => {
    await rt.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  const mode = (value: string) => writeFileSync(join(root, 'mode'), value);
  const wire = () => readFileSync(join(root, 'wire'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  const submit = (inputId: string, channel = 'inbox') => rt.request('session.submit', {
    sessionId: 's', inputId, source: { channel }, content: [{ type: 'text', text: inputId }],
  });
  const observe = async () => (await rt.request('session.observe', { sessionId: 's' }) as { events: any[] }).events;
  const start = async () => {
    await rt.start();
    await rt.request('session.ensure', { ...cfg, sessionId: 's', ownerId: 'owner', cwd: cfg.workspace });
  };
  const verify = (signal = AbortSignal.timeout(3000)) => verifyCliReply({
    runtime, acpLaunch, executableOverride, runtimeEnv: { CODEX_HOME: root }, model: cfg.model, reasoningEffort: 'low',
  }, signal);
  return { executableOverride, root, rt, cfg, mode, wire, start, submit, observe, verify, advance: () => { now += 21 * 60_000; } };
}

it.each(['ok', 'restore-resume'])('resumes only the interrupted foreground turn under the restart hold (%s)', async mode => {
  const f = fixture();
  f.mode('restore-silent');
  await f.start();
  await f.submit('token-1');
  await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
  expect(await f.rt.recoverAgent('a', false, false, 's')).toEqual({turn:1,channel:'inbox'});
  expect(await f.submit('blocked')).toMatchObject({accepted:false, busy:true});
  f.mode(mode);
  const resume = {sessionId:'s', inputId:'restart:s:1', mode:'followup',
    source:{kind:'system',channel:'runtime-recovery',actorId:'a',messageId:'restart:s:1'},
    content:[{type:'text',text:'Continue your unfinished task. Look up c1 / m1.'}]};
  expect(await f.rt.request('session.submit',resume)).toMatchObject({accepted:true,durable:true});
  f.rt.releaseRecovery('a');
  await f.rt.drainAgent('a');
  expect(await f.rt.request('session.submit',resume)).toMatchObject({accepted:true,durable:true});
  const prompts=f.wire().filter(m=>m.method==='session/prompt');
  expect(prompts).toHaveLength(2);
  expect(prompts[1].params.prompt[0].text).toContain('Look up c1 / m1');
  expect(prompts[1].params.prompt[0].text).toContain('runtime-recovery');
  expect(prompts[1].params.prompt[0].text.includes('reconstructed')).toBe(mode==='ok');
  expect(await f.rt.recoverAgent('a', false, false, 's')).toBeUndefined();
  f.rt.releaseRecovery('a');
  if (mode==='restore-resume') expect(JSON.stringify(await f.observe())).toContain('previous tokens: token-1');
  expect((await f.observe()).filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind)).toEqual(['cancelled','completed']);
});

it.each(['resume', 'load'])('retains native ACP history across hibernations without a session/%s ID echo', async method => {
  const f = fixture('acp:lab', 40);
  f.mode('restore-' + method);
  await f.start();
  for (const turn of [1, 2, 3]) {
    await f.submit('token-' + turn);
    await f.rt.drainAgent('a');
    expect((await f.observe()).filter(e => e.type === 'turn/end').at(-1)?.data.reason.kind).toBe('completed');
    await waitFor(() => expect(f.rt.getSessionState('s')).toBe('hibernated'));
  }
  const wire = f.wire();
  expect(wire.filter(m => m.method === 'session/new')).toHaveLength(1);
  expect(wire.filter(m => m.method === 'session/' + method).map(m => m.params.sessionId)).toEqual(['session', 'session']);
  expect(wire.filter(m => m.method === 'session/prompt').map(m => m.params.sessionId)).toEqual(['session', 'session', 'session']);
  expect(JSON.stringify(await f.observe())).toContain('previous tokens: token-1 token-2');
});

it.each(['restore-resume-conflict', 'restore-load-conflict', 'restore-resume-malformed', 'new-no-id'])(
  'rejects ACP identity errors without starting another session (%s)', async mode => {
    const f = fixture('acp:lab', 40);
    f.mode(mode);
    await f.start();
    const restoring = mode.startsWith('restore');
    if (restoring) {
      await f.submit('token-1');
      await f.rt.drainAgent('a');
      await waitFor(() => expect(f.rt.getSessionState('s')).toBe('hibernated'));
    }
    await f.submit('token-2');
    await f.rt.drainAgent('a');
    expect((await f.observe()).filter(e => e.type === 'turn/end').at(-1)?.data.reason.kind).toBe('error');
    expect(f.wire().filter(m => m.method === 'session/new')).toHaveLength(1);
    expect(f.wire().filter(m => m.method === 'session/prompt')).toHaveLength(restoring ? 1 : 0);
  },
);

it.each(['ok','restore-resume'])('carries an idle manual restart into the next real prompt without waking the CLI (%s)',async mode=>{
  const f=fixture();
  f.mode('restore-resume');
  await f.start();
  await f.submit('token-1');
  await f.rt.drainAgent('a');
  expect(await f.rt.recoverAgent('a',false,false,'s')).toBeUndefined();
  f.mode(mode);
  const notice='The user manually restarted you while you were idle.';
  const inputId='runtime-recovery:idle:123';
  await expect(f.rt.request('session.submit',{sessionId:'s',inputId,mode:'inject',onlyIfIdle:true,
    source:{kind:'system',channel:'runtime-recovery',actorId:'a',messageId:inputId},
    content:[{type:'text',text:notice}]})).resolves.toMatchObject({accepted:true,durable:true});
  f.rt.releaseRecovery('a');
  await f.rt.drainAgent('a');
  const prompts=()=>f.wire().filter(m=>m.method==='session/prompt').map(m=>m.params.prompt[0].text);
  expect(prompts()).toHaveLength(1);
  await f.submit('new-request');
  await f.rt.drainAgent('a');
  expect(prompts()[1]).toContain('new-request');
  expect(prompts()[1]).toContain('interactive="true"');
  expect(prompts()[1]).toContain(notice);
  expect(prompts()[1].includes('reconstructed')).toBe(mode==='ok');
  await f.submit('next-request');
  await f.rt.drainAgent('a');
  expect(prompts()[2]).not.toContain(notice);
});

it('continues autonomous work without a human message when ACP has lost the session', async () => {
  const f=fixture();
  f.mode('silent');
  await f.start();
  await f.rt.request('session.submit',{sessionId:'s',inputId:'review',mode:'followup',
    source:{kind:'system',channel:'proactive_review',actorId:'a',messageId:'review'},
    content:[{type:'text',text:'Review unfinished task plan ALPHA.'}]});
  await waitFor(() => expect(f.wire().some(m=>m.method==='session/prompt')).toBe(true));
  expect(await f.rt.recoverAgent('a',false,false,'s')).toEqual({turn:1,channel:'proactive_review'});
  f.mode('ok');
  await f.rt.request('session.submit',{sessionId:'s',inputId:'resume',mode:'followup',
    source:{kind:'system',channel:'runtime-recovery',actorId:'a',messageId:'resume'},
    content:[{type:'text',text:'The user manually restarted you. Continue unfinished work from turn 1.'}]});
  f.rt.releaseRecovery('a');
  await f.rt.drainAgent('a');
  const resumed=f.wire().filter(m=>m.method==='session/prompt').at(-1).params.prompt[0].text;
  expect(resumed).toContain('interactive="false"');
  expect(resumed).toContain('The user manually restarted you');
  expect(resumed).toContain('[system:proactive_review] Review unfinished task plan ALPHA.');
  expect(resumed).not.toContain('[user]');
});

it('leaves the root running when recovery would interrupt scheduled work', async () => {
  const f=fixture();
  f.mode('silent');
  await f.start();
  await f.submit('task','schedule');
  await expect(f.rt.request('configuration.usage', { agentId: 'a' })).resolves.toMatchObject({ busy: [] });
  await expect(f.rt.recoverAgent('a',false)).rejects.toMatchObject({code:'agent_busy'});
  expect(f.rt.getSessionState('s')).toBe('running');
  await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
});

it('protects a turn containing both an Inbox wake and a scheduled followup', async () => {
  const f = fixture();
  f.mode('tool');
  await f.start();
  await f.submit('first');
  const prompts = () => f.wire().filter(m => m.method === 'session/prompt');
  await waitFor(() => expect(prompts()).toHaveLength(1));
  await f.submit('next');
  await f.submit('background', 'schedule');
  f.mode('silent');
  await waitFor(() => expect(prompts()).toHaveLength(2));
  expect(JSON.stringify(prompts()[1])).toContain('background');
  await expect(f.rt.recoverAgent('a', false)).rejects.toMatchObject({ code: 'agent_busy' });
  expect(f.rt.getSessionState('s')).toBe('running');
});

const engines = ['codex', 'claude', 'antigravity', 'acp:lab'] as const;
describe.each(engines)('%s main engine', runtime => {
  it('uses the selected collaboration mode on the driver wire', async () => {
    const f = fixture(runtime);
    f.mode('ok');
    await f.start();
    await f.submit('before');
    await f.rt.drainAgent('a');
    await f.rt.recoverAgent('a', true, true);
    const next = { ...f.cfg, revision: 'two', executionMode: 'native' };
    await f.rt.request('configuration.apply', next);
    f.rt.releaseRecovery('a');
    await f.rt.request('session.ensure', { ...next, sessionId: 'new', ownerId: 'owner', cwd: next.workspace });
    await f.rt.request('session.submit', {
      sessionId: 'new', inputId: 'after', source: { channel: 'inbox' }, content: [{ type: 'text', text: 'after' }],
    });
    await f.rt.drainAgent('a');
    const wire = f.wire();
    const launches = wire.filter(m => m.pid);
    expect(launches).toHaveLength(2);
    const native = JSON.stringify(wire.slice(wire.indexOf(launches[1])));
    expect(native).toContain('If you use native subagents');
    expect(native).not.toMatch(/delegate_worker|read_worker|Never use native subagents/);
    if (runtime === 'codex') {
      const starts = wire.filter(m => m.method === 'thread/start');
      expect(starts[0].params.config['features.multi_agent']).toBe(false);
      expect(starts[1].params.config['features.multi_agent']).toBeUndefined();
    }
    if (runtime === 'claude') {
      expect(launches[0].args).toContain('--disallowedTools');
      expect(launches[1].args).not.toContain('--disallowedTools');
    }
  });

  it('does not replay a crashed turn or reuse its process, even on immediate followup', async () => {
    const f = fixture(runtime);
    f.mode('crash');
    await f.start();
    await f.submit('first');
    await f.rt.drainAgent('a');
    f.mode('ok');
    await f.submit('second');
    await f.rt.drainAgent('a');
    const events = await f.observe();
    expect(events.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind)).toEqual(['error', 'completed']);
    expect(f.wire().filter(m => m.type === 'user' || ['turn/start', 'session/prompt'].includes(m.method))).toHaveLength(2);
    const replyTexts = events
      .filter(e => e.type === 'assistant/message')
      .flatMap(e => ((e.data as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? [])
        .filter(c => c.type === 'text')
        .map(c => c.text ?? ''));
    expect(replyTexts.join('\n')).not.toContain('PRIVATE_THOUGHT');
  });

  it('requires real reply text, passing the candidate in a disposable session', async () => {
    const f = fixture(runtime);
    f.mode('empty');
    await expect(f.verify()).rejects.toThrow(/empty/i);
    f.mode('ok');
    await f.verify();
    const wire = f.wire();
    if (runtime === 'codex') {
      expect(wire.find(m => m.method === 'thread/start')?.params).toMatchObject({
        ephemeral: true, sandbox: 'read-only', config: {mcp_servers: {external: {enabled: false}}},
      });
    }
    expect(JSON.stringify(wire)).toContain('candidate');
    expect(JSON.stringify(wire)).toContain('READY');
    expect(JSON.stringify(wire)).not.toMatch(/nano-host|nano-runtime-context|ROLE.md|MEMORY.md/);
    for (const launch of wire.filter(m => m.pid)) expect(existsSync(launch.cwd)).toBe(false);
  });
});

it('isolates global Codex instructions on macOS sandbox-exec and verifies directly on Windows/Linux', async () => {
  const f = fixture('codex');
  const cli = f.executableOverride;
  expect(resolveCodexVerificationLaunch(cli, { CODEX_HOME: f.root }, { platform: 'darwin', sandboxExecutable: cli }))
    .toEqual({ executable: cli, args: ['app-server', '--listen', 'stdio://'] });

  writeFileSync(join(f.root, 'AGENTS.md'), 'PRIVATE');
  const darwinWrapped = resolveCodexVerificationLaunch(cli, { CODEX_HOME: f.root }, { platform: 'darwin', sandboxExecutable: cli });
  expect(darwinWrapped.executable).toBe(cli);
  expect(darwinWrapped.args.slice(0, 5)).toEqual([
    '-D', expect.stringMatching(/MAIN=.*AGENTS\.md$/),
    '-D', expect.stringMatching(/OVERRIDE=.*AGENTS\.override\.md$/),
    '-p',
  ]);
  expect(darwinWrapped.args.slice(-4)).toEqual([cli, 'app-server', '--listen', 'stdio://']);
  for (const platform of ['win32', 'linux'] as const) {
    expect(resolveCodexVerificationLaunch(cli, { CODEX_HOME: f.root }, { platform, sandboxExecutable: cli }))
      .toEqual({ executable: cli, args: ['app-server', '--listen', 'stdio://'] });
  }
  expect(resolveCodexVerificationLaunch(cli, { CODEX_HOME: f.root }, {
    platform: 'darwin', sandboxExecutable: join(f.root, 'missing-sandbox-exec'),
  })).toEqual({ executable: cli, args: ['app-server', '--listen', 'stdio://'] });

  writeFileSync(join(f.root, 'AGENTS.override.md'), 'PRIVATE');
  if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
    f.mode('probe-instructions');
    await f.verify();
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
      expect(readFileSync(join(f.root, name), 'utf8')).toBe('PRIVATE');
    }
    expect(f.wire().filter(m => m.method === 'turn/start')).toHaveLength(1);
    rmSync(join(f.root, 'wire'), { force: true });
  }

  f.mode('ok');
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (process.platform === 'darwin') {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  }
  try {
    await f.verify();
  } finally {
    if (process.platform !== originalPlatform?.value && originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  }
  for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
    expect(readFileSync(join(f.root, name), 'utf8')).toBe('PRIVATE');
  }
  const directWire = f.wire();
  expect(directWire.find(m => m.pid)?.args).toEqual(['app-server', '--listen', 'stdio://']);
  expect(directWire.find(m => m.method === 'thread/start')?.params).toMatchObject({
    ephemeral: true,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    config: {
      mcp_servers: { external: { enabled: false } },
      project_doc_max_bytes: 0,
      'features.shell_tool': false,
    },
  });
  expect(directWire.filter(m => m.method === 'turn/start')).toHaveLength(1);
});

describe('Global ACP recovery', () => {
  it('reaps a probe that times out before initialize without touching the main turn', async () => {
    const f = fixture();
    f.mode('silent');
    await f.start();
    await f.submit('first');
    await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
    f.mode('handshake');
    const ctrl = new AbortController();
    const verification = f.verify(ctrl.signal);
    await waitFor(() => expect(f.wire().filter(m => m.method === 'initialize')).toHaveLength(2));
    ctrl.abort(new DOMException('Timed out', 'TimeoutError'));
    await expect(verification).rejects.toMatchObject({ name: 'TimeoutError' });
    const starts = f.wire().filter(m => m.pid);
    expect(starts).toHaveLength(2);
    expect(existsSync(starts[1].cwd)).toBe(false);
    expect(() => process.kill(starts[1].pid, 0)).toThrow();
    expect(f.rt.getSessionState('s')).toBe('running');
    expect(() => process.kill(starts[0].pid, 0)).not.toThrow();
  });

  it.each(['idle-exit', 'disconnect'])('recovers from %s on the next input', async mode => {
    const f = fixture('acp:lab', undefined, mode === 'disconnect');
    f.mode(mode);
    await f.start();
    await f.submit('first');
    await f.rt.drainAgent('a');
    const pid = f.wire()[0].pid;
    if (mode === 'disconnect') {
      expect(f.wire()).toContainEqual({ disconnected: pid });
      const firstEnd = (await f.observe()).find(e => e.type === 'turn/end');
      expect(firstEnd?.data.reason).toMatchObject({ kind: 'error', message: expect.stringMatching(/disconnected/) });
    }
    if (process.platform === 'win32' && mode === 'idle-exit') {
      // Observe the kernel exit before Node can dispatch the exit notification.
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        try { process.kill(pid, 0); } catch { break; }
      }
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    } else {
      await waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
    }
    f.mode('ok');
    await f.submit('second');
    await f.rt.drainAgent('a');
    expect((await f.observe()).filter(e => e.type === 'turn/end').at(-1)?.data.reason.kind).toBe('completed');
    const wire = f.wire();
    // A peer without session/resume support may need a separate rehydration launch.
    expect(wire.findLast(m => m.pid).pid).not.toBe(pid);
    const prompts = wire.filter(m => m.method === 'session/prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts[1].params.prompt[0].text).toContain('second');
  });

  it('observes activity during a long tool without leaking thoughts or requiring output', async () => {
    const f = fixture();
    f.mode('tool');
    await f.start();
    await f.submit('first');
    await waitFor(async () => expect((await f.observe()).some(e => e.type === 'tool/call')).toBe(true));
    const before = f.rt.getLastActivityAt('s')!;
    f.advance();
    await waitFor(() => expect(f.rt.getLastActivityAt('s')).toBeGreaterThan(before));
    expect(f.rt.getSessionState('s')).toBe('running');
    f.mode('ok');
    await f.rt.drainAgent('a');
    const events = await f.observe();
    expect(events.map(e => e.type)).toContain('tool/result');
    expect(events.at(-1)?.data.reason.kind).toBe('completed');
    const replyTexts = events
      .filter(e => e.type === 'assistant/message')
      .flatMap(e => ((e.data as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? [])
        .filter(c => c.type === 'text')
        .map(c => c.text ?? ''));
    expect(replyTexts.join('\n')).not.toContain('PRIVATE_THOUGHT');
    const reasoningTexts = events
      .filter(e => e.type === 'assistant/message')
      .flatMap(e => ((e.data as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? [])
        .filter(c => c.type === 'reasoning')
        .map(c => c.text ?? ''));
    expect(reasoningTexts.join('\n')).toContain('PRIVATE_THOUGHT');
  });

  it('revokes pending approvals and forcibly reaps a CLI ignoring cancel', async () => {
    const f = fixture();
    f.mode('permission');
    const approvals: string[] = [];
    f.rt.onNotification((method, params) => {
      if (method === 'approval.request') approvals.push((params as { requestId: string }).requestId);
    });
    await f.start();
    await f.submit('first');
    await waitFor(() => expect(approvals).toHaveLength(1));
    f.advance();
    expect(f.rt.getSessionState('s')).toBe('running');
    await expect(f.rt.recoverAgent('a', true, true)).rejects.toMatchObject({ code: 'agent_busy' });
    expect(f.rt.getSessionState('s')).toBe('running');
    await f.rt.recoverAgent('a', false);
    f.rt.releaseRecovery('a');
    expect(() => process.kill(f.wire()[0].pid, 0)).toThrow();
    await expect(f.rt.request('approval.answer', { requestId: approvals[0], decision: 'allowed-once' })).rejects.toThrow(/unknown approval/i);
    expect((await f.observe()).at(-1)?.data.reason.kind).toBe('cancelled');
  });

  it('blocks migration of an active delegated worker and preserves it on reconnect', async () => {
    const f = fixture();
    f.mode('silent');
    await f.start();
    await f.submit('first');
    await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
    const host = f.wire().find(m => m.method === 'session/new').params.mcpServers[0];
    const response = await new Promise<string>((resolve, reject) => {
      const socket = connect(host.args.at(-1));
      socket.on('error', reject);
      socket.once('data', data => resolve(data.toString()));
      socket.write(JSON.stringify({
        key: host.env[0].value, op: 'call_tool', tool: 'delegate_worker', args: { prompt: 'background' },
      }) + '\n');
    });
    expect(response).toContain('worker_id');
    const worker = f.wire().filter(m => m.pid)[1];
    await expect(f.rt.recoverAgent('a', true)).rejects.toMatchObject({ code: 'agent_busy' });
    await f.rt.recoverAgent('a', false);
    f.rt.releaseRecovery('a');
    expect(() => process.kill(worker.pid, 0)).not.toThrow();
    expect(() => process.kill(f.wire()[0].pid, 0)).toThrow();
  });

  it('settles only started turns once on cold ensure and withdraws unstarted Inbox notifications', async () => {
    const f = fixture();
    const ledger = new HostEventLedger(f.cfg.agentHome!);
    try {
      ledger.appendEvent('s', 1, 'turn/start', { turn: 1 });
      ledger.upsertModelRun('s', { turn: 1, sessionId: 's', id: 'turn-1', state: 'running', attempts: [] });
      const queued = ledger.appendEvent('s', 2, 'agent/inbox/spliced', { inserted: [{ source: { channel: 'inbox' } }] });
      ledger.recordInput({ inputId: 'queued', sessionId: 's', turn: 2, seq: queued.seq, content: [] });
      await f.start();
      await f.start();
      expect(ledger.listModelRuns('s')[0]).toMatchObject({ state: 'completed', terminal: { kind: 'interrupted' } });
      expect(ledger.lookupInput('s', 'queued').accepted).toBe(false);
      expect((await f.observe()).filter(e => e.type === 'turn/end').map(e => e.data.turn)).toEqual([1]);
    } finally {
      ledger.close();
    }
  });

  it('loads a resumable ACP session for a new model, then clears sticky overrides on reset to default', async () => {
    const f = fixture();
    f.mode('restore');
    await f.start();
    await f.submit('first');
    await f.rt.drainAgent('a');
    for (const model of ['replacement', '']) {
      await f.rt.recoverAgent('a', false);
      await f.rt.request('configuration.apply', { ...f.cfg, model, revision: model || 'default' });
      f.rt.releaseRecovery('a');
      await f.submit(model || 'default');
      await f.rt.drainAgent('a');
    }
    const wire = f.wire();
    expect(wire.map(m => m.method).filter(m => ['session/new', 'session/resume', 'session/load'].includes(m)))
      .toEqual(['session/new', 'session/resume', 'session/load', 'session/new']);
    expect(wire.filter(m => m.method === 'session/set_config_option').map(m => m.params.value))
      .toEqual(['candidate', 'replacement']);
    expect((await f.observe()).filter(e => e.type === 'turn/end').map(e => e.data.reason.kind))
      .toEqual(['completed', 'completed', 'completed']);
  });

  it('cancels during startup and lets the next turn complete', async () => {
    const f = fixture();
    f.mode('handshake');
    await f.start();
    await f.submit('first');
    await waitFor(() => expect(f.wire().some(m => m.method === 'initialize')).toBe(true));
    await f.rt.recoverAgent('a', false);
    f.rt.releaseRecovery('a');
    f.mode('ok');
    await f.submit('second');
    await f.rt.drainAgent('a');
    expect((await f.observe()).filter(e => e.type === 'turn/end').map(e => e.data.reason.kind)).toEqual(['cancelled', 'completed']);
  });

  it('fences late completion and only delegates queued Inbox wakes back to PA', async () => {
    const f = fixture();
    f.mode('late');
    await f.start();
    await f.submit('first');
    await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
    f.advance();
    await f.submit('next-inbox');
    await f.submit('next-schedule', 'schedule');
    await expect(f.rt.recoverAgent('a', true)).rejects.toMatchObject({ code: 'agent_busy' });
    expect(f.rt.getSessionState('s')).toBe('running');
    await f.rt.recoverAgent('a', false);
    expect(f.wire().some(m => m.method === 'session/cancel')).toBe(true);
    f.mode('ok');
    await f.rt.request('configuration.apply', { ...f.cfg, revision: 'two', model: 'new-model' });
    expect(f.wire().filter(m => m.method === 'session/prompt')).toHaveLength(1);
    f.rt.releaseRecovery('a');
    await f.rt.drainAgent('a');
    const events = await f.observe();
    await expect(f.rt.request('session.lookup', { sessionId: 's', inputId: 'next-inbox' })).resolves.toMatchObject({ accepted: false });
    expect(events.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind)).toEqual(['cancelled', 'completed']);
    expect(events.filter(e => e.type === 'user/message').map(e => e.data.id)).toEqual(['first', 'next-schedule']);
    expect(events.some(e => e.data.kind === 'session_rehydrated')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('STALE');
    expect(f.wire().some(m => m.params?.value === 'new-model')).toBe(true);
  });

  it('distinguishes model rejection, denied tool permissions and user cancellation', async () => {
    const f = fixture();
    f.mode('reject');
    await expect(f.verify()).rejects.toThrow('model unavailable');
    f.mode('permission');
    const ctrl = new AbortController();
    const probe = f.verify(ctrl.signal);
    await waitFor(() => expect(f.wire().some(m => m.result?.outcome?.optionId === 'no')).toBe(true));
    ctrl.abort();
    await expect(probe).rejects.toThrow(/abort/i);
    expect(existsSync(f.wire().findLast(m => m.pid).cwd)).toBe(false);
  });
});

it('returns one handback through the CLI root, re-opens its closed worker session and releases on worker turn crash', async () => {
  const f = fixture();
  const terminations: unknown[] = [];
  f.rt.onNotification((method, params) => {
    if (method === 'worker.thread.terminated') terminations.push(params);
  });
  const target = 'c_short:m_short';
  const canonical = 'conversation-123:message-456';
  const product = vi.fn(({ method, args }) => {
    if (method === 'thread_delegation.bind') return { ok: true, thread_target: target, canonical_thread_target: canonical };
    if (method === 'worker.thread.handback') return { ok: true, released: true, ...args, thread_target: canonical };
    throw new Error(method);
  });
  f.rt.handle('product.call', product);
  const prompts = () => f.wire().filter(m => m.method === 'session/prompt');
  const call = (server: string, tool: string, args: Record<string, unknown>) => {
    const mcp = f.wire().filter(m => m.method === 'session/new')
      .flatMap(m => m.params.mcpServers).find(s => s.name === server);
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const socket = connect(mcp.args.at(-1));
      socket.on('error', reject);
      socket.once('data', data => {
        const result = JSON.parse(data.toString());
        if (result.error || result.isError) return reject(new Error(JSON.stringify(result)));
        resolve(JSON.parse(result.content[0].text));
      });
      socket.write(JSON.stringify({
        key: mcp.env[0].value, op: server === 'nano-host' ? 'call_tool' : 'call_thread_tool', tool, args,
      }) + '\n');
    });
  };

  f.mode('tool');
  await f.start();
  await f.submit('first');
  await waitFor(() => expect(prompts()).toHaveLength(1));
  const { worker_id } = await call('nano-host', 'delegate_worker', { prompt: 'begin', thread_target: target });
  await waitFor(() => expect(prompts()).toHaveLength(2));
  await call('nano-thread', 'thread_handback', { summary: 'delivered already', worth_remembering: 'none' });
  await expect(call('nano-thread', 'thread_reply', { text: 'late' })).rejects.toThrow(/thread_not_delegated/);
  f.mode('ok');
  await f.rt.drainAgent('a');
  await waitFor(() => expect(prompts()).toHaveLength(3));
  const callback = prompts()[2].params.prompt[0].text;
  expect(callback).toContain('delivered already');
  expect(callback).toMatch(/turns[^0-9]*1/);
  expect(callback).toContain('tokens_partial');
  expect(callback).toContain(worker_id);
  expect(callback).not.toContain(canonical);

  f.mode('silent');
  await f.submit('new material');
  await waitFor(() => expect(prompts()).toHaveLength(4));
  await waitFor(async () => expect(await call('nano-host', 'read_worker', { worker_id })).toMatchObject({ state: 'completed' }));
  f.mode('restore-crash');
  const rebound = await call('nano-host', 'delegate_worker', { action: 'send', worker_id, thread_target: target, prompt: 'resume' });
  expect(rebound).toMatchObject({ worker_id, thread_target: target });
  expect(product.mock.calls.at(-1)?.[0]).toMatchObject({ args: { rebind: true, worker_id }, sessionId: 's', agentId: 'a' });
  await waitFor(() => expect(terminations).toEqual([expect.objectContaining({
    agentId: 'a', sessionId: 's', workerId: worker_id, threadTarget: canonical, state: 'failed',
  })]));
  expect(f.wire().filter(m => m.method === 'session/new')).toHaveLength(2);
  expect(prompts()).toHaveLength(5);
  expect(prompts()[4].params.prompt[0].text).toContain('resume');
});

it('delivers ACP history on the wire, attaches an Inbox lookup until the first direct MCP read, and keeps both out of receipts', async () => {
  const f = fixture();
  const prepare = vi.fn((input: any) => input.inboxTarget
    ? { managed: true, content: 'H7: earlier failure' }
    : { managed: true, content: 'switch history', token: 't', fromRuntime: 'codex' });
  const commit = vi.fn(() => ({ ok: true }));
  const page = { target: 'chat:topic', messages: [{ id: 'message', sender: { type: 'user' }, content: [{ type: 'text', text: 'H7?' }] }] };
  const product = vi.fn(({ method }) => method === 'inbox' ? page : { text: 'read via reference' });
  f.rt.handle('product.call', product);
  f.rt.handle('product.handoff.prepare', prepare);
  f.rt.handle('product.handoff.commit', commit);
  f.mode('tool');
  await f.start();
  await f.submit('wake');
  await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
  const prompt = f.wire().find(m => m.method === 'session/prompt').params.prompt[0].text;
  expect(prompt).toMatch(/<handoff_snapshot[^>]+>\nswitch history\n  <\/handoff_snapshot>[\s\S]*wake$/);
  expect(commit).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', agentId: 'a', token: 't' });
  const host = f.wire().find(m => m.method === 'session/new').params.mcpServers.find(s => s.name === 'nano-host');
  const mcp = (op: string, tool?: string, args?: object) => new Promise<any>((resolve, reject) => {
    const socket = connect(host.args.at(-1));
    socket.on('error', reject);
    createInterface({ input: socket }).once('line', line => resolve(JSON.parse(line)));
    socket.write(JSON.stringify({ key: host.env[0].value, op, tool, args }) + '\n');
  });
  const inbox = async () => JSON.parse((await mcp('call_tool', 'inbox', { action: 'read', target: page.target })).content[0].text);
  expect((await mcp('list_tools')).tools.some(t => t.name === 'read_handoff')).toBe(true);
  expect(await inbox()).toEqual({ ...page, historical_context: 'H7: earlier failure' });
  expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({
    inputIds: ['wake'], inboxTarget: page.target, inboxMessageIds: ['message'], currentBytes: Buffer.byteLength(JSON.stringify(page)),
  }));
  expect((await mcp('call_tool', 'read_handoff', { ref: 'H7' })).content[0].text).toContain('read via reference');
  expect(product).toHaveBeenLastCalledWith(expect.objectContaining({
    agentId: 'a', rootSessionId: 's', sessionId: 's', method: 'read_handoff', args: { ref: 'H7' },
  }));
  expect(await inbox()).toEqual(page);
  expect(prepare).toHaveBeenCalledTimes(2);
  f.mode('ok');
  await f.rt.drainAgent('a');
  expect(JSON.stringify(await f.observe())).not.toMatch(/switch history|earlier failure|read via reference/);
});

it('retries only a failed acknowledgement before preparing the next ACP input', async () => {
  const f = fixture();
  const commit = vi.fn().mockRejectedValueOnce(new Error('lost ack')).mockResolvedValue({ ok: true });
  const prepare = vi.fn().mockResolvedValueOnce({ managed: true, content: 'first history', token: 'token' })
    .mockResolvedValue({ managed: true });
  f.rt.handle('product.handoff.prepare', prepare);
  f.rt.handle('product.handoff.commit', commit);
  f.mode('ok');
  await f.start();
  for (const id of ['first', 'second']) {
    await f.submit(id);
    await f.rt.drainAgent('a');
  }
  expect(commit).toHaveBeenCalledTimes(2);
  expect(commit.mock.calls[1]).toEqual(commit.mock.calls[0]);
  expect(commit.mock.invocationCallOrder[1]).toBeLessThan(prepare.mock.invocationCallOrder[1]!);
  const prompts = f.wire().filter(m => m.method === 'session/prompt').map(m => m.params.prompt[0].text);
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain('first history');
  expect(prompts[1]).not.toContain('first history');
});

it('interrupts only the matched main turn and retains an already queued Inbox prompt', async () => {
  const f = fixture();
  f.mode('restore-silent');
  await f.start();
  await f.submit('first');
  await waitFor(() => expect(f.wire().some(m => m.method === 'session/prompt')).toBe(true));
  const target={agentId:'a',sessionId:'s',turnId:'1',ownerId:'owner',nodeEpoch:3,lifecycle_revision:1,operationId:'interrupt'};
  expect(await f.rt.request('session.interruptTurn',{...target,turnId:'2'})).toEqual({status:'stale'});
  expect(f.wire().some(m=>m.method==='session/cancel')).toBe(false);
  await f.submit('next');
  expect(await f.rt.request('session.cancel',{sessionId:'s',expectedTurnId:'99'})).toEqual({stopped:true,wasRunning:false});
  f.mode('ok');
  expect(await f.rt.request('session.interruptTurn',target)).toEqual({status:'interrupted'});
  await f.rt.drainAgent('a');
  expect((await f.observe()).filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind)).toEqual(['cancelled','completed']);
  expect(f.wire().filter(m=>m.method==='session/prompt')).toHaveLength(2);
  expect(await f.rt.request('session.interruptTurn',target)).toEqual({status:'ended'});
});
