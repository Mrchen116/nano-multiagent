import { existsSync } from 'node:fs';
import { cliFixturePath, writeCliFixture } from '../../../tests/cli-fixture.js';
import { expectPrivateWindowsFile } from './helpers/windows-file-acl.js';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

describe('thread-delegated external CLI workers', () => {
  it('wires external Claude CLI nano-thread MCP via 0o600 temp file (no key in argv), keeps thread worker alive across root session.cancel, and enforces non-owner fail-closed approval', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cli-thread-worker-'));
    let client: RuntimeClient | undefined;
    let logs = '';
    try {
      const repo = join(dir, 'repo');
      const runtimeHome = join(dir, 'runtime');
      const fakeBin = join(dir, 'bin');
      await mkdir(repo, { recursive: true });
      await mkdir(runtimeHome, { recursive: true });
      await mkdir(fakeBin, { recursive: true });

      const capturePath = join(dir, 'claude-thread-capture.json');
      const inspected = join(dir, 'mcp-inspected');
      const claudeScript = writeCliFixture(
        join(fakeBin, 'claude'),
        `#!${process.execPath}
const { existsSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const argv = process.argv.slice(2);
const sidIdx = Math.max(argv.indexOf('--session-id'), argv.indexOf('--resume'));
const cliSessionId = sidIdx >= 0 ? argv[sidIdx + 1] : 'fake-claude-thread-sess';
const mcpIdx = argv.indexOf('--mcp-config');
const mcpArg = mcpIdx >= 0 ? argv[mcpIdx + 1] : '';
const isFile = mcpArg.endsWith('.json');
const fileMode = isFile ? (statSync(mcpArg).mode & 0o777) : null;
const mcpConfig = isFile ? JSON.parse(readFileSync(mcpArg, 'utf8')) : JSON.parse(mcpArg);
const threadServer = mcpConfig.mcpServers?.['nano-thread'];

async function runThreadMcp(handback) {
  const child = spawn(threadServer.command, threadServer.args, {
    env: { ...process.env, ...threadServer.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', line => {
    const parsed = JSON.parse(line);
    pending.get(parsed.id)?.(parsed);
    pending.delete(parsed.id);
  });
  const call = (id, method, params = {}) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('mcp timeout: ' + method)), 8000);
    pending.set(id, msg => { clearTimeout(t); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
  });
  try {
    await call(1, 'initialize', { protocolVersion: '2025-03-26' });
    const listRes = await call(2, 'tools/list');
    const replyRes = await call(3, 'tools/call', { name: 'thread_reply', arguments: { text: 'Trying group reply' } });
    const back = handback && await call(4, 'tools/call', {name:'thread_handback',arguments:{status:'done',summary:'Delivered',worth_remembering:'none'}});
    return { back, listed: (listRes.result?.tools ?? []).map(t => t.name).sort(), replyRes: replyRes.result };
  } finally {
    child.kill('SIGTERM');
  }
}

(async () => {
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'control_request') {
      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
      continue;
    }
    if (msg.type === 'user') {
      const mcpResult = await runThreadMcp(JSON.stringify(msg).includes('Follow-up after main'));
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({
        argv, cliSessionId, pid: process.pid,
        isFile,
        fileMode,
        mcpServers: Object.keys(mcpConfig.mcpServers ?? {}),
        mcpResult,
      }));
      // Reporting completion lets the driver delete mcp.json. Keep it live for the ACL check.
      while (!existsSync(${JSON.stringify(inspected)})) await new Promise(resolve => setTimeout(resolve, 10));
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: cliSessionId, model: 'claude-test' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', session_id: cliSessionId, is_error: false, result: 'cli-turn-done' }) + '\\n');
    }
  }
})();
`,
      );

      await writeFile(
        join(runtimeHome, 'fixture.mjs'),
        `export const name = 'cli-thread-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  let dispatched = false, resumed = false;
  ctx.on('llm/stream', async function* (o) {
    const restore = JSON.stringify(o.messages).match(/rebind:(worker-[a-f0-9]+)/);
    if (restore && !resumed) {
      resumed = true;
      yield {type:'block-end', index:0, block:{type:'tool-call',id:'rebind-cli', name:'delegate_worker',
        arguments:JSON.stringify({action:'send', worker_id:restore[1], thread_target:'c_grp:m_root',message:'New decision'})}};
      yield {type:'finish',reason:{kind:'tool-calls'}};
      return;
    }
    if (o.sessionId === 'root-cli-thread' && !dispatched) {
      dispatched = true;
      yield {
        type: 'block-end', index: 0,
        block: {
          type: 'tool-call', id: 'call-cli-thread-1', name: 'delegate_worker',
          arguments: JSON.stringify({
            action: 'start', label: 'Group thread via Claude', message: 'Handle group thread',
            runtime: 'claude', thread_target: 'c_grp:m_root',
          }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`,
      );

      await prepareProfile(runtimeHome, [
        { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } },
        { insert: [{ id: 'cli-thread-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
      ]);

      vi.stubEnv('PATH', cliFixturePath(fakeBin));
      client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
      registerNoopTaskHosts(client);
      let boundWorkerId = '';
      let returned = false;
      let rebound = '';
      client.rpc.handle('product.call', async (req: any) => {
        if (req.method === 'thread_delegation.bind') {
          if (req.args.rebind) rebound = String(req.args.worker_id);
          else boundWorkerId = String(req.args.worker_id);
          return {
            ok: true,
            worker_id: boundWorkerId,
            thread_target: 'c_grp:m_root',
            canonical_thread_target: 'conv-grp:msg-root',
            conversation_id: 'conv-grp',
            conversation_name: 'Eng Group',
            conversation_type: 'group',
          };
        }
        if (req.method === 'worker.thread.handback') {
          returned = true;
          return { ok:true, released:true, short_thread_target:'c_grp:m_root' };
        }
        if (req.method === 'send_message.context') {
          return { target: req.args.target, sender: { type: 'agent', agent_id: 'g-1' }, recipient: { kind: 'group' }, channel: 'web' };
        }
        return {};
      });

      const binding = { agentId: 'g-1', sessionId: 'root-cli-thread', ownerId: 'owner-1', cwd: repo, revision: '1' };
      await client.rpc.request('initialize', {
        protocol: 1,
        workerCatalog: [
          { runtime: 'dsh', enabled: true, available: true, resolved_path: null, detail: 'DSH', model_probe_status: 'ready', default_model: 'fixture:test', models: [{ id: 'fixture:test' }], checked_at: null },
          { runtime: 'claude', enabled: true, available: true, resolved_path: claudeScript, detail: 'Fake Claude', model_probe_status: 'ready', default_model: 'claude-test', models: [{ id: 'claude-test' }], checked_at: null },
        ],
        registeredDshModels: [{ provider: 'fixture', model: 'test', name: 'fixture:test' }],
        agents: [{
          agentId: 'g-1',
          mode: 'global',
          provider: 'fixture',
          model: 'test',
          workspace: repo,
          revision: '1',
          workerRuntime: 'claude',
          workerRuntimes: ['dsh', 'claude'],
          features: { dreaming: false },
          // Auto approval OFF -> non-owner group thread_reply must fail closed with manual_required.
          approval: {
            enabled: false, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: ['delegate_worker'],
            denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 30, unattendedFallback: 'deny',
            allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: dir,
          },
        }],
        bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);
      await client.rpc.request('session.submit', {
        sessionId: 'root-cli-thread',
        inputId: 'in-cli-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Delegate group thread' }],
        source: { kind: 'human', channel: 'web', actorId: 'owner-1', messageId: 'm_root', directHumanText: 'Delegate group thread' },
      });

      await vi.waitFor(async () => {
        const cap = JSON.parse(await readFile(capturePath, 'utf8'));
        expect(cap.mcpServers).toEqual(['nano-thread']);
      }, { timeout: 5_000 });

      const cap = JSON.parse(await readFile(capturePath, 'utf8'));
      expect(cap.isFile).toBe(true);
      if (process.platform === 'win32') expectPrivateWindowsFile(cap.argv[cap.argv.indexOf('--mcp-config') + 1]);
      else expect(cap.fileMode).toBe(0o600);
      await writeFile(inspected, 'ok');
      expect(cap.argv.join(' ')).not.toContain('NANO_WORKER_THREAD_KEY');
      expect(cap.mcpResult.listed).toEqual(['parent_report', 'thread_handback', 'thread_read', 'thread_reply']);
      // Non-owner group reply under !policy.enabled failed closed cleanly without prompting an interactive card.
      expect(cap.mcpResult.replyRes.isError).toBe(true);
      expect(JSON.stringify(cap.mcpResult.replyRes.content)).toContain('manual_required');

      const workerFile = join(runtimeHome, 'storages/nano_local_workers/workers', boundWorkerId + '.json');
      const closedWorker = async (peer: {pid: number; argv: string[]}) => {
        const config = peer.argv[peer.argv.indexOf('--mcp-config') + 1]!;
        await vi.waitFor(() => {
          expect(() => process.kill(peer.pid, 0)).toThrow(/ESRCH/);
          expect(existsSync(config)).toBe(false);
        }, { timeout: 5000 });
        const {record} = JSON.parse(await readFile(workerFile, 'utf8'));
        expect(record.state).toBe('completed');
        return record;
      };
      // Turn 1 completes cleanly without handback: the thread worker stays warm (PID alive) across main session.cancel.
      await vi.waitFor(async () => {
        const { record } = JSON.parse(await readFile(workerFile, 'utf8'));
        expect(record.state).toBe('completed');
      }, { timeout: 5000 });
      expect(() => process.kill(cap.pid, 0)).not.toThrow();
      // Main-timeline session.cancel keeps the warm delegated thread worker intact so turn 2 reuses the same process!
      await client.rpc.request('session.cancel', { sessionId: 'root-cli-thread', stoppedAt: new Date().toISOString() });
      const turn2 = await client.rpc.request('worker.thread.deliver', {
        agentId: 'g-1',
        sessionId: 'root-cli-thread',
        workerId: boundWorkerId,
        threadTarget: 'conv-grp:msg-root',
        messageId: 'm_u2',
        mode: 'user_message',
        text: '[Thread message] Follow-up after main /stop',
      });
      expect(turn2.delivered).toBe(true);
      await vi.waitFor(async () => {
        const after = JSON.parse(await readFile(capturePath, 'utf8'));
        expect(after.mcpResult.back).toBeTruthy();
        expect(after.pid).toBe(cap.pid);
        expect(returned, JSON.stringify(after.mcpResult.back)).toBe(true);
      }, {timeout:5000});
      // Explicit thread_handback closes the warm worker immediately and deletes its temporary mcp.json.
      const handback = await closedWorker(JSON.parse(await readFile(capturePath, 'utf8')));
      expect(handback.delegatedThreadTarget).toBeUndefined();
      // The handback also has --resume and the same session id. Don't accept its stale capture.
      await rm(capturePath);
      const text = 'rebind:' + boundWorkerId;
      await client.rpc.request('session.submit', {
        sessionId:binding.sessionId, inputId:'in-cli-2', mode:'followup', content:[{type:'text',text}],
        source:{kind:'human',channel:'web',actorId:'owner-1',messageId:'m2',directHumanText:text},
      });
      await vi.waitFor(async () => {
        expect(rebound).toBe(boundWorkerId);
        const next = JSON.parse(await readFile(capturePath, 'utf8'));
        expect(next.mcpResult.back).toBe(false);
        expect(next.argv).toContain('--resume');
        expect(next.pid).not.toBe(cap.pid);
        expect(next.cliSessionId).toBe(cap.cliSessionId);
        expect(next.mcpServers).toEqual(['nano-thread']);
        expect(JSON.stringify(next.mcpResult.replyRes.content)).toContain('manual_required');
      }, { timeout:6000 });
      // Turn 3 (no handback) stays warm until shutdown cleans up both process and mcp.json.
      const turn3Cap = JSON.parse(await readFile(capturePath, 'utf8'));
      await vi.waitFor(async () => {
        const { record } = JSON.parse(await readFile(workerFile, 'utf8'));
        expect(record.state).toBe('completed');
      }, { timeout: 5000 });
      expect(() => process.kill(turn3Cap.pid, 0)).not.toThrow();
      await client.shutdown();
      client = undefined;
      await closedWorker(turn3Cap);
      expect(logs).not.toContain('Local worker report delivery failed');
    } catch (error) {
      const obs = await client?.rpc.request('session.observe', { sessionId: 'root-cli-thread' }).catch(e => String(e)) as any;
      const summary = obs?.events?.filter((e: any) => !['system/message', 'user/message', 'request/header'].includes(e.type)).map((e: any) => ({ type: e.type, data: e.data }));
      throw new Error(`${String(error)}\nobs=${(JSON.stringify(summary) ?? String(obs)).slice(0, 4000)}\nlogs=${logs}`, { cause: error });
    } finally {
      vi.unstubAllEnvs();
      await client?.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
