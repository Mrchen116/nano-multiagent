import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliFixturePath, writeCliFixture } from '../../../tests/cli-fixture.js';
import { openCliWorker, type CliWorkerOptions } from '../src/drivers/drivers.js';

describe.skipIf(process.platform === 'win32')('ACP permission-gated prompt queue and rejection retry', () => {
  let cwd: string;
  let worker: Awaited<ReturnType<typeof openCliWorker>> | undefined;
  const onReport = vi.fn<CliWorkerOptions['onReport']>(async () => {});
  const onDetail = vi.fn<CliWorkerOptions['onDetail']>(async () => {});
  const onEnd = vi.fn<CliWorkerOptions['onEnd']>(async () => {});
  const mcp = { command: 'mcp-bridge', args: ['parent-socket'], env: {} };

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'nano-acp-perm-queue-'));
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
      const emit = value => console.log(JSON.stringify(value));
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const m = JSON.parse(line);
        fs.appendFileSync('frames', line + '\\n');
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

  async function readFrames(): Promise<Array<Record<string, any>>> {
    const raw = await readFile(join(cwd, 'frames'), 'utf8').catch(() => '');
    if (!raw.trim()) return [];
    return raw.trim().split('\n').map(line => JSON.parse(line));
  }

  it('queues follow-up prompts non-blockingly while permission approval is pending and flushes in FIFO order after approval', async () => {
    let resolvePermission!: (decision: { allow: boolean; reason: string }) => void;
    let onPermissionImpl!: NonNullable<CliWorkerOptions['onPermission']>;
    const permissionSeen = new Promise<void>(resolve => {
      onPermissionImpl = async () => {
        resolve();
        return new Promise(res => {
          resolvePermission = res;
        });
      };
    });

    const cli = await spawnFakeAgy(
      `
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      const reject = (id, message) => emit({ jsonrpc: '2.0', id, error: { code: -32603, message } });
      const update = upd => emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-perm', update: upd } });
      if (!m.method && m.id === 'perm:1') {
        globalThis.waitingPerm = false;
        return;
      }
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, {
        sessionId: 'agy-perm',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
      });
      if (m.method === 'session/set_mode') answer(m.id, {});
      if (m.method === 'session/prompt') {
        const text = m.params.prompt[0].text;
        if (globalThis.waitingPerm) {
          reject(m.id, "Can't add this prompt to session agy-perm: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again");
          return;
        }
        if (text.includes('first-prompt')) {
          globalThis.p1 = m.id;
          globalThis.waitingPerm = true;
          update({ sessionUpdate: 'tool_call', toolCallId: 'cmd-1', name: 'run_command', title: 'Run cmd', kind: 'execute', rawInput: { CommandLine: 'echo hi' } });
          emit({
            jsonrpc: '2.0',
            id: 'perm:1',
            method: 'session/request_permission',
            params: {
              sessionId: 'agy-perm',
              toolCall: { toolCallId: 'cmd-1', name: 'run_command', title: 'Run cmd', kind: 'execute', rawInput: { CommandLine: 'echo hi' } },
              options: [{ optionId: 'allow-1', kind: 'allow_once' }, { optionId: 'deny-1', kind: 'reject_once' }],
            },
          });
        } else if (text === '[Host fallback notice]') {
          globalThis.seenOrder = [...(globalThis.seenOrder || []), 'fallback'];
          answer(globalThis.p1, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } });
          globalThis.p2 = m.id;
        } else if (text === 'newer user follow-up') {
          globalThis.seenOrder = [...(globalThis.seenOrder || []), 'followup'];
          answer(globalThis.p2, { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 10 } });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'order:' + globalThis.seenOrder.join(',') } });
          answer(m.id, { stopReason: 'end_turn', usage: { inputTokens: 30, outputTokens: 15 } });
        }
      }
      `,
      { onPermission: (action, signal) => onPermissionImpl(action, signal) },
    );

    expect(await cli.send('first-prompt')).toEqual(expect.any(String));
    await permissionSeen;
    expect(await cli.send('[Host fallback notice]')).toBeUndefined();
    expect(await cli.send('newer user follow-up')).toBeUndefined();

    const framesWhilePending = await readFrames();
    expect(framesWhilePending.filter(frame => frame.method === 'session/prompt')).toHaveLength(1);

    resolvePermission({ allow: true, reason: 'approved' });
    await expect.poll(() => onEnd.mock.calls.length).toBe(1);
    expect(onEnd.mock.calls[0]?.[1]).toBe('completed');
    expect(onEnd.mock.calls[0]?.[2]).toBe('order:fallback,followup');

    const wire = await readFrames();
    const permReplyIdx = wire.findIndex(frame => frame.id === 'perm:1' && frame.result);
    const secondPromptIdx = wire.findIndex(frame => frame.method === 'session/prompt' && frame.params.prompt[0].text === '[Host fallback notice]');
    const thirdPromptIdx = wire.findIndex(frame => frame.method === 'session/prompt' && frame.params.prompt[0].text === 'newer user follow-up');
    expect(permReplyIdx).toBeGreaterThan(-1);
    expect(secondPromptIdx).toBeGreaterThan(permReplyIdx);
    expect(thirdPromptIdx).toBeGreaterThan(secondPromptIdx);
  });

  it('delivers queued follow-up prompt after permission denial cancels the running prompt instead of failing the worker', async () => {
    let resolvePermission!: (decision: { allow: boolean; reason: string }) => void;
    let onPermissionImpl!: NonNullable<CliWorkerOptions['onPermission']>;
    const permissionSeen = new Promise<void>(resolve => {
      onPermissionImpl = async () => {
        resolve();
        return new Promise(res => {
          resolvePermission = res;
        });
      };
    });

    const cli = await spawnFakeAgy(
      `
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      const reject = (id, message) => emit({ jsonrpc: '2.0', id, error: { code: -32603, message } });
      const update = upd => emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-deny', update: upd } });
      if (!m.method && m.id === 'perm:deny') {
        globalThis.waitingPerm = false;
        answer(globalThis.p1, { stopReason: 'cancelled' });
        return;
      }
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, {
        sessionId: 'agy-deny',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
      });
      if (m.method === 'session/set_mode') answer(m.id, {});
      if (m.method === 'session/prompt') {
        const text = m.params.prompt[0].text;
        if (globalThis.waitingPerm) {
          reject(m.id, "Can't add this prompt to session agy-deny: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again");
          return;
        }
        if (text.includes('try-risky-cmd')) {
          globalThis.p1 = m.id;
          globalThis.waitingPerm = true;
          emit({
            jsonrpc: '2.0',
            id: 'perm:deny',
            method: 'session/request_permission',
            params: {
              sessionId: 'agy-deny',
              toolCall: { toolCallId: 'cmd-2', name: 'run_command', title: 'Run risky', kind: 'execute', rawInput: { CommandLine: 'rm -rf /tmp/x' } },
              options: [{ optionId: 'allow-1', kind: 'allow_once' }, { optionId: 'deny-1', kind: 'reject_once' }],
            },
          });
        } else if (text === 'switch to safe plan') {
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'switched to safe plan' } });
          answer(m.id, { stopReason: 'end_turn' });
        }
      }
      `,
      { onPermission: (action, signal) => onPermissionImpl(action, signal) },
    );

    await cli.send('try-risky-cmd');
    await permissionSeen;
    expect(await cli.send('switch to safe plan')).toBeUndefined();

    resolvePermission({ allow: false, reason: 'user denied' });
    await expect.poll(() => onEnd.mock.calls.length).toBe(1);
    expect(onEnd.mock.calls[0]?.[1]).toBe('completed');
    expect(onEnd.mock.calls[0]?.[2]).toBe('switched to safe plan');
  });

  it('retries without poisoning the active turn and preserves FIFO order when prompts are transiently rejected back-to-back', async () => {
    const cli = await spawnFakeAgy(`
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      const reject = (id, message) => emit({ jsonrpc: '2.0', id, error: { code: -32603, message } });
      const update = upd => emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-fifo', update: upd } });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, {
        sessionId: 'agy-fifo',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
      });
      if (m.method === 'session/set_mode') answer(m.id, {});
      if (m.method === 'session/prompt') {
        const text = m.params.prompt[0].text;
        if (text.includes('main-fifo')) {
          globalThis.p1 = m.id;
          globalThis.rejected = 0;
          globalThis.order = [];
        } else if (globalThis.rejected < 2) {
          globalThis.rejected++;
          reject(m.id, "Can't add this prompt to session agy-fifo: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again");
        } else {
          globalThis.order.push(text);
          if (globalThis.order.length === 1) {
            answer(globalThis.p1, { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 5 } });
            globalThis.p2 = m.id;
          } else if (globalThis.order.length === 2) {
            answer(globalThis.p2, { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 5 } });
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fifo:' + globalThis.order.join(',') } });
            answer(m.id, { stopReason: 'end_turn', usage: { inputTokens: 25, outputTokens: 10 } });
          }
        }
      }
    `);

    await cli.send('main-fifo');
    await cli.send('second-msg');
    await cli.send('third-msg');
    await expect.poll(() => onEnd.mock.calls.length).toBe(1);
    expect(onEnd.mock.calls[0]?.[1]).toBe('completed');
    expect(onEnd.mock.calls[0]?.[2]).toBe('fifo:second-msg,third-msg');
  });

  it('drops queued follow-up prompts on stop() during pending permission and finishes immediately on stop() during retry backoff', async () => {
    let onPermissionImpl!: NonNullable<CliWorkerOptions['onPermission']>;
    const permissionSeen = new Promise<void>(resolve => {
      onPermissionImpl = async (_action, signal) => {
        resolve();
        return new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        });
      };
    });

    const cli = await spawnFakeAgy(
      `
      const answer = (id, result) => emit({ jsonrpc: '2.0', id, result });
      const reject = (id, message) => emit({ jsonrpc: '2.0', id, error: { code: -32603, message } });
      if (m.method === 'initialize') answer(m.id, { protocolVersion: 1, agentCapabilities: {} });
      if (m.method === 'session/new') answer(m.id, {
        sessionId: 'agy-stop',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] },
      });
      if (m.method === 'session/set_mode') answer(m.id, {});
      if (m.method === 'session/prompt') {
        const text = m.params.prompt[0].text;
        if (text.includes('wait-perm')) {
          globalThis.p1 = m.id;
          emit({
            jsonrpc: '2.0',
            id: 'perm:stop',
            method: 'session/request_permission',
            params: {
              sessionId: 'agy-stop',
              toolCall: { toolCallId: 'cmd-3', name: 'run_command', title: 'Run cmd', kind: 'execute', rawInput: { CommandLine: 'sleep 10' } },
              options: [{ optionId: 'allow-1', kind: 'allow_once' }, { optionId: 'deny-1', kind: 'reject_once' }],
            },
          });
        } else if (text.includes('retrying-prompt')) {
          reject(m.id, "Can't add this prompt to session agy-stop: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again");
        }
      }
      if (m.method === 'session/cancel' && globalThis.p1) {
        answer(globalThis.p1, { stopReason: 'cancelled' });
        globalThis.p1 = undefined;
      }
      `,
      { onPermission: (action, signal) => onPermissionImpl(action, signal) },
    );

    await cli.send('wait-perm');
    await permissionSeen;
    await cli.send('must-not-be-sent-after-stop');
    await cli.stop();
    expect(onEnd.mock.calls[0]?.[1]).toBe('interrupted');
    const wire = await readFrames();
    expect(wire.some(frame => frame.method === 'session/prompt' && frame.params.prompt[0].text === 'must-not-be-sent-after-stop')).toBe(false);

    await cli.send('retrying-prompt');
    await new Promise(resolve => setTimeout(resolve, 60));
    const startedAt = Date.now();
    await cli.stop();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(onEnd.mock.calls[1]?.[1]).toBe('interrupted');
  });
});
