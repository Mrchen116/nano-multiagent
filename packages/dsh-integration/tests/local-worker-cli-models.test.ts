import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerModelOption } from '@nano/product-contracts';
import { openCliWorker } from '../src/local-workers/drivers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('local-worker CLI model passthrough', () => {
  it('passes explicit model to Codex (thread/start), Claude (--model), and Antigravity (session/set_config_option + onModelsObserved)', async () => {
    const dir = await makeTempDir('nano-cli-model-pass-');
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    const mcp = { command: 'mcp-bridge', args: ['parent-socket'], env: {} };

    // 1. Codex stub
    await writeFile(
      join(dir, 'codex'),
      `#!${process.execPath}\n` +
        `const fs = require('node:fs');
        const emit = v => console.log(JSON.stringify(v));
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const m = JSON.parse(line);
          fs.appendFileSync('codex-frames.jsonl', line + '\\n');
          if (m.method === 'initialize') emit({ id: m.id, result: {} });
          if (m.method === 'thread/start') emit({ id: m.id, result: { thread: { id: 'thr-1' } } });
          if (m.method === 'turn/start') {
            emit({ id: m.id, result: { turn: { id: 'turn-1' } } });
            emit({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed' } } });
          }
          if (m.method === 'turn/interrupt') {
            emit({ id: m.id, result: {} });
            emit({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'interrupted' } } });
          }
        });`,
      { mode: 0o755 },
    );
    const codexEnded = vi.fn(async () => {});
    const codexWorker = await openCliWorker({
      runtime: 'codex',
      cwd: dir,
      model: 'o4-mini',
      reasoningEffort: 'xhigh',
      instructions: 'Help',
      mcp,
      onReport: async () => {},
      onDetail: async () => {},
      onEnd: codexEnded,
    });
    await codexWorker.send('hello');
    await expect.poll(() => codexEnded.mock.calls.length).toBe(1);
    await codexWorker.stop();
    const codexFrames = (await readFile(join(dir, 'codex-frames.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(codexFrames.find(f => f.method === 'thread/start')?.params.model).toBe('o4-mini');
    expect(codexFrames.find(f => f.method === 'turn/start')?.params.effort).toBe('xhigh');

    // 2. Claude stub
    await writeFile(
      join(dir, 'claude'),
      `#!${process.execPath}\n` +
        `const fs = require('node:fs');
        const emit = v => console.log(JSON.stringify(v));
        fs.writeFileSync('claude-args.json', JSON.stringify(process.argv.slice(2)));
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const m = JSON.parse(line);
          if (m.type === 'control_request') emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
          if (m.type === 'user') {
            const idx = process.argv.indexOf('--session-id');
            const sid = idx >= 0 ? process.argv[idx + 1] : 's1';
            emit({ type: 'result', subtype: 'success', result: 'done', session_id: sid });
          }
        });`,
      { mode: 0o755 },
    );
    const claudeWorker = await openCliWorker({
      runtime: 'claude',
      cwd: dir,
      model: 'claude-opus-4-6',
      reasoningEffort: 'max',
      instructions: 'Help',
      mcp,
      onReport: async () => {},
      onDetail: async () => {},
      onEnd: async () => {},
    });
    await claudeWorker.send('hello');
    await claudeWorker.stop();
    const claudeArgs = JSON.parse(await readFile(join(dir, 'claude-args.json'), 'utf8')) as string[];
    expect(claudeArgs).toContain('--model');
    expect(claudeArgs[claudeArgs.indexOf('--model') + 1]).toBe('claude-opus-4-6');
    expect(claudeArgs).toContain('--effort');
    expect(claudeArgs[claudeArgs.indexOf('--effort') + 1]).toBe('max');

    // 3. Antigravity stub
    const observedCalls: Array<{ models: WorkerModelOption[]; defaultModel: string | null }> = [];
    await writeFile(
      join(dir, 'agy'),
      `#!${process.execPath}\n` +
        `const fs = require('node:fs');
        const emit = v => console.log(JSON.stringify(v));
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const m = JSON.parse(line);
          fs.appendFileSync('agy-frames.jsonl', line + '\\n');
          if (m.method === 'initialize') emit({ jsonrpc: '2.0', id: m.id, result: {} });
          if (m.method === 'session/new') emit({
            jsonrpc: '2.0',
            id: m.id,
            result: {
              sessionId: 'agy-s1',
              modes: { availableModes: [{ id: 'auto' }] },
              configOptions: [
                {
                  id: 'model',
                  currentValue: 'gemini-3-pro',
                  options: [
                    { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
                    { value: 'gemini-3-flash', name: 'Gemini 3 Flash' },
                  ],
                },
                {
                  id: 'thought_level',
                  category: 'thought_level',
                  currentValue: 'high',
                  options: [{ value: 'low' }, { value: 'high' }, { value: 'xhigh' }],
                },
              ],
            },
          });
          if (m.method === 'session/set_mode') emit({ jsonrpc: '2.0', id: m.id, result: {} });
          if (m.method === 'session/set_config_option') emit({ jsonrpc: '2.0', id: m.id, result: {} });
          if (m.method === 'session/prompt') emit({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        });`,
      { mode: 0o755 },
    );
    const agyWorker = await openCliWorker({
      runtime: 'antigravity',
      cwd: dir,
      model: 'gemini-3-flash',
      // Intentionally matches pre-switch currentValue ('high') to verify thought_level is still sent after switching models.
      reasoningEffort: 'high',
      instructions: 'Help',
      mcp,
      onModelsObserved: (models, defaultModel) => observedCalls.push({ models, defaultModel }),
      onReport: async () => {},
      onDetail: async () => {},
      onEnd: async () => {},
    });
    await agyWorker.send('hello');
    await agyWorker.stop();
    const agyFrames = (await readFile(join(dir, 'agy-frames.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    const setConfigParams = agyFrames.filter(f => f.method === 'session/set_config_option').map(f => f.params);
    expect(setConfigParams).toContainEqual(expect.objectContaining({ configId: 'model', value: 'gemini-3-flash' }));
    expect(setConfigParams).toContainEqual(expect.objectContaining({ configId: 'thought_level', value: 'high' }));
    expect(observedCalls).toEqual([
      {
        defaultModel: 'gemini-3-pro',
        models: [
          { id: 'gemini-3-pro', display_name: 'Gemini 3 Pro', is_default: true, reasoning_efforts: ['low', 'high', 'xhigh'], default_reasoning_effort: 'high' },
          { id: 'gemini-3-flash', display_name: 'Gemini 3 Flash', reasoning_efforts: ['low', 'high', 'xhigh'], default_reasoning_effort: 'high' },
        ],
      },
    ]);
  });
});
