import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliMainRuntime,
  MemoryDocuments,
  createNodeDocumentFileSystem,
} from '../src/index.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';

export function createTempDirTracker() {
  const tempDirs: string[] = [];
  const pidFiles: string[] = [];
  const pids: number[] = [];
  return {
    makeTempDir(prefix: string): string {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    },
    trackPidFile(filePath: string): void {
      pidFiles.push(filePath);
    },
    trackPid(pid: number | undefined): void {
      if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) pids.push(pid);
    },
    async cleanupAsync(): Promise<void> {
      const dirs = tempDirs.splice(0, tempDirs.length);
      const files = pidFiles.splice(0, pidFiles.length);
      const tracked = pids.splice(0, pids.length);
      if (dirs.length > 0 || files.length > 0 || tracked.length > 0) {
        await reapTestProcesses({ markerPaths: dirs, pidFiles: files, pids: tracked });
      }
      for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    cleanup(): void {
      while (tempDirs.length) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
      }
      pidFiles.length = 0;
      pids.length = 0;
    },
  };
}

/**
 * Fake Codex CLI script that emits realistic tool calls (commandExecution / fileChange),
 * permission approval requests (to trigger `onReport`), assistant text, and token usage.
 * Modes:
 * - "succeed_with_repair": extract succeeds with a read tool, consolidate writes oversized MEMORY.md (triggers repair),
 *   repair fixes MEMORY.md cleanly.
 * - "fail_extract_after_tool": extract runs a tool, triggers a denied permission report, then fails with an error containing a secret.
 * - "nothing_to_retain": extract returns empty rollout_summary.
 */
export function makeFakeTraceCodex(dir: string, stateFile: string, mode: string, secret: string, cwdMarker?: string): string {
  const scriptPath = join(dir, `fake-trace-codex-${mode}.mjs`);
  const script = `#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const stateFile = ${JSON.stringify(stateFile)};
const mode = ${JSON.stringify(mode)};
const secret = ${JSON.stringify(secret)};
const rl = createInterface({ input: process.stdin });
let cwd = process.cwd();
${cwdMarker ? `writeFileSync(${JSON.stringify(cwdMarker)}, cwd);` : ''}
let turn = 0;
let pendingApproval = null;

function nextStep() {
  const n = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) + 1 : 1;
  writeFileSync(stateFile, String(n), 'utf8');
  return n;
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

function finishTurn(turnId, status, items, errorMessage, tokens) {
  if (typeof tokens === 'number') {
    send({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'dream-trace-thread',
        turnId,
        tokenUsage: { total: { totalTokens: tokens }, last: { totalTokens: tokens } },
      },
    });
  }
  send({
    method: 'turn/completed',
    params: {
      threadId: 'dream-trace-thread',
      turn: {
        id: turnId,
        status,
        items,
        ...(errorMessage ? { error: { message: errorMessage } } : {}),
      },
    },
  });
}

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method && pendingApproval && msg.id === pendingApproval.id) {
    const cb = pendingApproval.cb;
    pendingApproval = null;
    cb(msg.result);
    return;
  }
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { ok: true } });
    return;
  }
  if (msg.method === 'thread/start') {
    cwd = msg.params.cwd || cwd;
    send({ id: msg.id, result: { thread: { id: 'dream-trace-thread' }, model: 'gpt-5-codex' } });
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    const step = nextStep();
    const text = msg.params.input?.[0]?.text ?? '';
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: 'dream-trace-thread', turn: { id: turnId } } });

    if (mode === 'fail_extract_after_tool') {
      send({
        method: 'item/started',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: { id: 'cmd-1', type: 'commandExecution', command: 'cat secret=' + secret, cwd },
        },
      });
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: {
            id: 'cmd-1',
            type: 'commandExecution',
            command: 'cat secret=' + secret,
            cwd,
            status: 'completed',
            aggregatedOutput: 'read token ' + secret,
            exitCode: 0,
            durationMs: 12,
          },
        },
      });
      // Request an escalated command approval so sandbox onPermission denies it and emits onReport
      const reqId = 900 + step;
      pendingApproval = {
        id: reqId,
        cb: () => {
          finishTurn(
            turnId,
            'failed',
            [{ id: 'msg-fail', type: 'agentMessage', phase: 'final_answer', text: 'Failed while handling ' + secret }],
            'CLI upstream failure with secret ' + secret,
            150,
          );
        },
      };
      send({
        id: reqId,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          itemId: 'cmd-escalate',
          command: 'sudo rm -rf /tmp/x ' + secret,
          cwd,
          availableDecisions: ['accept', 'decline'],
        },
      });
      return;
    }

    if (mode === 'nothing_to_retain') {
      finishTurn(
        turnId,
        'completed',
        [{ id: 'msg-empty', type: 'agentMessage', phase: 'final_answer', text: JSON.stringify({ rollout_summary: '', rollout_slug: '' }) }],
        undefined,
        80,
      );
      return;
    }

    // mode === 'succeed_with_repair'
    if (text.includes('<recent-transcript>')) {
      send({
        method: 'item/started',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: { id: 'cmd-extract', type: 'commandExecution', command: 'echo inspect ' + secret, cwd },
        },
      });
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: {
            id: 'cmd-extract',
            type: 'commandExecution',
            command: 'echo inspect ' + secret,
            cwd,
            status: 'completed',
            aggregatedOutput: 'inspected ' + secret,
            exitCode: 0,
            durationMs: 5,
          },
        },
      });
      finishTurn(
        turnId,
        'completed',
        [{
          id: 'msg-extract',
          type: 'agentMessage',
          phase: 'final_answer',
          text: JSON.stringify({ rollout_summary: 'User prefers dark mode (' + secret + ').', rollout_slug: 'prefs' }),
        }],
        undefined,
        200,
      );
      return;
    }

    if (step === 2) {
      // Consolidate turn: write oversized MEMORY.md to trigger validation issue + repair turn
      writeFileSync(join(cwd, 'MEMORY.md'), '# Memory\\n\\n' + 'x'.repeat(8500) + '\\n', 'utf8');
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: {
            id: 'fc-1',
            type: 'fileChange',
            changes: [{ path: 'MEMORY.md' }],
            status: 'completed',
            durationMs: 9,
          },
        },
      });
      finishTurn(
        turnId,
        'completed',
        [{ id: 'msg-cons', type: 'agentMessage', phase: 'final_answer', text: 'wrote initial draft with ' + secret }],
        undefined,
        300,
      );
      return;
    }

    // Repair turn: fix MEMORY.md cleanly
    mkdirSync(join(cwd, 'knowledge'), { recursive: true });
    writeFileSync(
      join(cwd, 'MEMORY.md'),
      '# Memory\\n\\n## Preferences\\n\\n- User prefers dark mode. See [preferences](knowledge/preferences.md).\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n',
      'utf8',
    );
    writeFileSync(join(cwd, 'knowledge', 'preferences.md'), '# Preferences\\n\\n- Prefers dark mode.\\n', 'utf8');
    send({
      method: 'item/completed',
      params: {
        threadId: 'dream-trace-thread',
        turnId,
        item: {
          id: 'fc-2',
          type: 'fileChange',
          changes: [{ path: 'MEMORY.md' }, { path: 'knowledge/preferences.md' }],
          status: 'completed',
          durationMs: 7,
        },
      },
    });
    finishTurn(
      turnId,
      'completed',
      [{ id: 'msg-repair', type: 'agentMessage', phase: 'final_answer', text: 'repaired memory cleanly' }],
      undefined,
      100,
    );
  }
});
`;
  return writeCliFixture(scriptPath, script);
}

export async function seedAgentWithTranscript(
  root: string,
  agentId: string,
  _rootSessionId: string,
  mainRuntime: AgentConfiguration['mainRuntime'] = 'codex',
) {
  const agentHome = join(root, 'agent-home');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });

  const docFs = createNodeDocumentFileSystem();
  const formal = await MemoryDocuments.open(agentHome, 'personal', docFs);
  await formal.apply({
    operationId: 'seed-signals',
    path: 'knowledge/proactivity-signals.md',
    beforeHash: null,
    content: '# Signals\n\n- Keep private signal untouched\n',
  });
  await formal.syncMemoryIndex();
  await formal.close();

  const cfg: AgentConfiguration = {
    agentId,
    agentHome,
    mainRuntime,
    provider: mainRuntime ?? 'codex',
    model: 'gpt-5',
    workspace,
    mode: 'global',
    revision: 'rev-1',
    personal: { bindingId: agentId, ownerId: 'owner-1', conversationId: 'dm', epoch: 1 },
  };
  return { cfg, agentHome, workspace };
}

export async function addEligibleInboxEvent(
  runtime: CliMainRuntime,
  agentId: string,
  rootSessionId: string,
  workspace: string,
) {
  const { ledger } = (await runtime.dreamingContext(agentId))!;
  await runtime.request('knowledge.sources.sync', {
    agentId,
    snapshot: { revision: '1', allowed: ['dm'], excluded: [] },
  });
  ledger.ensureSession({
    sessionId: rootSessionId,
    agentId,
    conversationId: `global:${agentId}`,
    mainRuntime: 'codex',
    revision: 'rev-1',
    cwd: workspace,
    ownerId: 'owner-1',
  });
  ledger.appendEvent(rootSessionId, 1, 'tool/call', {
    turn: 1,
    name: 'inbox',
    callId: 'inbox-1',
    arguments: JSON.stringify({ action: 'read', target: 'dm' }),
  });
  ledger.appendEvent(rootSessionId, 1, 'tool/result', {
    turn: 1,
    message: {
      toolCallId: 'inbox-1',
      isError: false,
      content: [{
        type: 'text',
        text: JSON.stringify({
          target: 'dm',
          delivery: 'participant',
          messages: [{
            id: 'm1',
            sender: { type: 'user', is_owner: true },
            content: 'I prefer dark mode.',
          }],
        }),
      }],
    },
  });
}
