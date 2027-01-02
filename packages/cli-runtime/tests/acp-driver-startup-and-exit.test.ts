import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliFixturePath, writeCliFixture } from '../../../tests/cli-fixture.js';
import { openCliWorker, type CliWorkerOptions } from '../src/drivers/drivers.js';
import { CliAckTimeoutError } from '../src/drivers/cli-process.js';
import {
  ACP_DREAMING_SESSION_NEW_MAX_RETRIES,
  ACP_DREAMING_SESSION_NEW_TIMEOUT_MS,
  ACP_SESSION_NEW_TIMEOUT_MAX_RETRIES,
  ACP_SESSION_NEW_TIMEOUT_MS,
} from '../src/drivers/acp-driver-helpers.js';

describe.skipIf(process.platform === 'win32')('Antigravity ACP startup retry and premature exit-0 diagnostics', () => {
  let cwd: string;
  let worker: Awaited<ReturnType<typeof openCliWorker>> | undefined;
  const onReport = vi.fn<CliWorkerOptions['onReport']>(async () => {});
  const onDetail = vi.fn<CliWorkerOptions['onDetail']>(async () => {});
  const onEnd = vi.fn<CliWorkerOptions['onEnd']>(async () => {});
  const mcp = { command: 'mcp-bridge', args: ['parent-socket'], env: {} };

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'nano-acp-startup-'));
    vi.stubEnv('PATH', cliFixturePath(cwd));
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await worker?.close().catch(() => {});
    worker = undefined;
    vi.unstubAllEnvs();
    await rm(cwd, { recursive: true, force: true });
  });

  async function spawnFakeAgy(body: string, overrides: Partial<CliWorkerOptions> = {}) {
    const script =
      `#!${process.execPath}\n` +
      `
      const fs = require('node:fs');
      const path = require('node:path');
      const emit = value => console.log(JSON.stringify(value));
      const attemptsFile = path.join(process.cwd(), 'attempts');
      const attempt = fs.existsSync(attemptsFile) ? Number(fs.readFileSync(attemptsFile, 'utf8')) + 1 : 1;
      fs.writeFileSync(attemptsFile, String(attempt));
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const m = JSON.parse(line);
        fs.appendFileSync('frames', JSON.stringify({ attempt, frame: m }) + '\\n');
        ${body}
      });`;
    writeCliFixture(join(cwd, 'agy'), script);
    worker = await openCliWorker({
      runtime: 'antigravity',
      cwd,
      instructions: 'Help the parent',
      mcp,
      onReport,
      onDetail,
      onEnd,
      ...overrides,
    });
    return worker;
  }

  async function readFrames(): Promise<Array<{ attempt: number; frame: Record<string, any> }>> {
    const raw = await readFile(join(cwd, 'frames'), 'utf8').catch(() => '');
    if (!raw.trim()) return [];
    return raw.trim().split('\n').map(line => JSON.parse(line));
  }

  it.each([
    ['chosen', 'chosen', 0],
    ['other', 'chosen', 1],
  ] as const)('respects ACP currentModelId %s for requested model %s', async (current, model, changes) => {
    await spawnFakeAgy(`
      const result = m.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
        : m.method === 'session/new' ? {
          sessionId: 's', modes: { availableModes: [{ id: 'auto' }] },
          models: { currentModelId: '${current}' },
        } : {};
      emit({ jsonrpc: '2.0', id: m.id, result });
    `, { model });
    const requests = (await readFrames()).filter(x => x.frame.method === 'session/set_config_option');
    expect(requests).toHaveLength(changes);
    if (changes) expect(requests[0]?.frame.params).toEqual({ sessionId: 's', configId: 'model', value: model });
  });

  it('retries Antigravity startup with a fresh subprocess when degraded session/new omits auto mode', async () => {
    const cli = await spawnFakeAgy(`
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') {
        if (attempt === 1) {
          answer(m.id, { sessionId: 'degraded-s1', modes: { availableModes: [] } });
        } else {
          answer(m.id, {
            sessionId: 'healthy-s2',
            modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
          });
        }
      }
      if (m.method === 'session/set_mode') answer(m.id, {});
    `);

    expect(cli.sessionId).toBe('healthy-s2');
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(2);
    const wire = await readFrames();
    expect(wire.some(entry => entry.attempt === 2 && entry.frame.method === 'session/set_mode' && entry.frame.params.modeId === 'auto')).toBe(true);
  });

  it('retries degraded session/resume, reports available modes after exhausting retries, and does not retry auth errors', async () => {
    const resumed = await spawnFakeAgy(
      `
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
      if (m.method === 'session/resume') {
        answer(m.id, attempt === 1
          ? { modes: {} }
          : { modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] } });
      }
      if (m.method === 'session/set_mode') answer(m.id, {});
      `,
      { sessionId: 'existing-s1' },
    );
    expect(resumed.sessionId).toBe('existing-s1');
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(2);
    await resumed.close();
    worker = undefined;

    await rm(join(cwd, 'attempts'), { force: true });
    await expect(
      spawnFakeAgy(`
        const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
        if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
        if (m.method === 'session/new') answer(m.id, { sessionId: 'empty-modes', modes: { availableModes: [] } });
      `),
    ).rejects.toThrow(/auto.*3 attempts.*available modes: none/i);
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(3);

    await rm(join(cwd, 'attempts'), { force: true });
    await expect(
      spawnFakeAgy(`
        if (m.method === 'initialize') console.log('Open the following link to authenticate: https://example.com');
      `),
    ).rejects.toThrow(/not signed in/i);
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(1);
  });

  it('aborts Antigravity degraded startup backoff immediately when caller signal aborts', async () => {
    const controller = new AbortController();
    const startPromise = spawnFakeAgy(
      `
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, { sessionId: 'degraded-abort', modes: { availableModes: [] } });
      `,
      { signal: controller.signal },
    );
    await expect
      .poll(async () => (await readFrames()).some(entry => entry.attempt === 1 && entry.frame.method === 'session/new'), { timeout: 5_000 })
      .toBe(true);
    await new Promise(resolve => setTimeout(resolve, 40));
    controller.abort(new Error('caller cancelled startup'));
    await expect(startPromise).rejects.toThrow(/caller cancelled startup|aborted/i);
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(1);
  });

  it('keeps mid-turn exit code 0 as failed with a clear diagnostic explaining premature process exit', async () => {
    const cli = await spawnFakeAgy(`
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      const update = upd => emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-exit0', update: upd } });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, {
        sessionId: 'agy-exit0',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
      });
      if (m.method === 'session/set_mode') answer(m.id, {});
      if (m.method === 'session/prompt') {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial draft' } });
        setTimeout(() => process.exit(0), 20);
      }
    `);

    await cli.send('run-then-exit0');
    await expect.poll(() => onEnd.mock.calls.length).toBe(1);
    expect(onEnd.mock.calls[0]?.[1]).toBe('failed');
    expect(onEnd.mock.calls[0]?.[2]).toMatch(/exited \(0\).*before completing the active turn/i);
  });

  it('adds premature exit-0 diagnostic even when stderr emitted shutdown logs', async () => {
    const cli = await spawnFakeAgy(`
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, {
        sessionId: 'agy-exit0-stderr',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
      });
      if (m.method === 'session/set_mode') answer(m.id, {});
      if (m.method === 'session/prompt') {
        process.stderr.write('Received signal terminated, shutting down\\n');
        setTimeout(() => process.exit(0), 20);
      }
    `);

    await cli.send('run-then-stderr-exit0');
    await expect.poll(() => onEnd.mock.calls.length).toBe(1);
    expect(onEnd.mock.calls[0]?.[1]).toBe('failed');
    expect(onEnd.mock.calls[0]?.[2]).toMatch(/exited \(0\): Received signal terminated.*before completing the active turn/i);
  });

  it('keeps interactive session/new fail-fast (60s, 0 retries) and allows Dreaming-scoped 90s + 1 retry via CliAckTimeoutError', async () => {
    expect(ACP_SESSION_NEW_TIMEOUT_MS).toBe(60_000);
    expect(ACP_SESSION_NEW_TIMEOUT_MAX_RETRIES).toBe(0);
    expect(ACP_DREAMING_SESSION_NEW_TIMEOUT_MS).toBe(90_000);
    expect(ACP_DREAMING_SESSION_NEW_MAX_RETRIES).toBe(1);

    // Interactive default does not retry on session/new timeout and throws typed CliAckTimeoutError.
    let interactiveErr: unknown;
    try {
      await spawnFakeAgy(
        `
        if (m.method === 'initialize') emit({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        `,
        { sessionNewTimeoutMs: 80 },
      );
    } catch (error) {
      interactiveErr = error;
    }
    expect(interactiveErr).toBeInstanceOf(CliAckTimeoutError);
    expect((interactiveErr as Error).message).toBe('Timed out waiting for Antigravity session/new');
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(1);

    // Explicit retry opt-in (used by background Dreaming) cleanly restarts once even when redact rewrites the message.
    await rm(join(cwd, 'attempts'), { force: true });
    await rm(join(cwd, 'frames'), { force: true });
    const cli = await spawnFakeAgy(
      `
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') {
        if (attempt === 1) {
          // Intentionally stall session/new past the short test timeout on attempt 1.
          return;
        }
        answer(m.id, {
          sessionId: 'recovered-after-timeout',
          modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
        });
      }
      if (m.method === 'session/set_mode') answer(m.id, {});
      `,
      {
        sessionNewTimeoutMs: 120,
        sessionNewMaxRetries: 1,
        redact: text => text.replaceAll('Antigravity', '[REDACTED]'),
      },
    );

    expect(cli.sessionId).toBe('recovered-after-timeout');
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(2);
    await cli.close();
    worker = undefined;

    // Exhausting the 1 allowed retry surfaces the original CliAckTimeoutError.
    await rm(join(cwd, 'attempts'), { force: true });
    await rm(join(cwd, 'frames'), { force: true });
    let exhaustedErr: unknown;
    try {
      await spawnFakeAgy(
        `
        if (m.method === 'initialize') emit({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        `,
        { sessionNewTimeoutMs: 80, sessionNewMaxRetries: 1 },
      );
    } catch (error) {
      exhaustedErr = error;
    }
    expect(exhaustedErr).toBeInstanceOf(CliAckTimeoutError);
    expect((exhaustedErr as Error).message).toBe('Timed out waiting for Antigravity session/new');
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(2);

    // Caller abort during session/new does not trigger a retry even when sessionNewMaxRetries=1.
    await rm(join(cwd, 'attempts'), { force: true });
    await rm(join(cwd, 'frames'), { force: true });
    const controller = new AbortController();
    const abortedStart = spawnFakeAgy(
      `
      if (m.method === 'initialize') emit({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      `,
      { sessionNewTimeoutMs: 5_000, sessionNewMaxRetries: 1, signal: controller.signal },
    );
    await expect
      .poll(async () => (await readFrames()).some(entry => entry.frame.method === 'session/new'), { timeout: 5_000 })
      .toBe(true);
    controller.abort(new Error('caller cancelled session/new'));
    await expect(abortedStart).rejects.toThrow(/aborted|cancelled/i);
    expect(Number(await readFile(join(cwd, 'attempts'), 'utf8'))).toBe(1);
  });
});
