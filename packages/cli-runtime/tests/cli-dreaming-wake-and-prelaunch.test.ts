import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliDreamingRunner,
  CliMainRuntime,
  consolidationPrompt,
  createNodeDocumentFileSystem,
  MemoryDocuments,
  PROACTIVITY_SIGNALS_REL,
  shouldDeferProactiveNightly,
} from '../src/index.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFakeCodex(dir: string, behavior: 'promote_and_clear' | 'write_signal' | 'fail_extract', capturedPromptsPath: string): string {
  const scriptPath = join(dir, `fake-codex-${behavior}.mjs`);
  const script = `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const captureFile = ${JSON.stringify(capturedPromptsPath)};
const behavior = ${JSON.stringify(behavior)};
let cwd = process.cwd();
let turn = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    cwd = msg.params?.cwd || process.cwd();
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: 't-dream' }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 'turn-' + (++turn);
    const prompt = msg.params?.input?.[0]?.text ?? '';
    appendFileSync(captureFile, JSON.stringify({ cwd, prompt }) + '\\n', 'utf8');
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 't-dream', turn: { id: turnId } } }) + '\\n');
    if (behavior === 'fail_extract' && prompt.includes('<recent-transcript>')) {
      process.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: 't-dream', turn: { id: turnId, status: 'failed', error: { message: 'simulated_cli_error' } } } }) + '\\n');
      return;
    }
    let answer = 'done';
    if (prompt.includes('<recent-transcript>') && !prompt.includes('<rollout-summary>')) {
      answer = JSON.stringify({ rollout_summary: 'Owner rejected unsolicited release-note proposal card.', rollout_slug: 'proactivity' });
    } else {
      mkdirSync(join(cwd, 'knowledge'), { recursive: true });
      if (behavior === 'write_signal') {
        writeFileSync(join(cwd, 'knowledge', 'proactivity-signals.md'), '# Signals\\n\\n- Release note proposals: dismissed by owner (seen: 1, 2026-12-26)\\n', 'utf8');
        writeFileSync(join(cwd, 'MEMORY.md'), '# Memory\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n', 'utf8');
      } else if (behavior === 'promote_and_clear') {
        rmSync(join(cwd, 'knowledge', 'proactivity-signals.md'), { force: true });
        writeFileSync(join(cwd, 'MEMORY.md'), '# Memory\\n\\n## 主动性与介入偏好\\n\\n### 免打扰禁区\\n- 发版说明提议卡 → 不主动发起（已连续两次未采纳）\\n', 'utf8');
      }
      answer = 'consolidated';
    }
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: { threadId: 't-dream', turn: { id: turnId, status: 'completed', items: [{ id: 'm-' + turn, type: 'agentMessage', phase: 'final_answer', text: answer }] } },
    }) + '\\n');
  }
});
`;
  writeFileSync(scriptPath, script, 'utf8');
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0, tempDirs.length);
  if (dirs.length > 0) {
    await reapTestProcesses({ markerPaths: dirs });
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('External CLI Dreaming proactive wake dedup and pre-launch failures (feat-1176)', () => {
  it('records pre-launch Work failure when PA refreshSources fails or external CLI is degraded with backlog', async () => {
    const root = makeTempDir('nano-cli-prelaunch-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const cfg: AgentConfiguration = {
      agentId: 'pa-prelaunch',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'global',
      revision: 'rev-1',
      personal: { bindingId: 'pa-prelaunch', ownerId: 'u_owner', conversationId: 'dm', epoch: 1 },
    };
    const reviews: Array<Record<string, unknown>> = [];
    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
      ledger.ensureSession({
        sessionId: 'root-pa',
        agentId: cfg.agentId,
        conversationId: 'global:pa-prelaunch',
        mainRuntime: 'codex',
        revision: 'rev-1',
        cwd: workspace,
        ownerId: 'u_owner',
      });
      ledger.appendEvent('root-pa', 1, 'tool/call', { name: 'inbox', callId: 'c1', arguments: JSON.stringify({ action: 'read', target: 'dm' }) });
      ledger.appendEvent('root-pa', 1, 'tool/result', {
        message: {
          toolCallId: 'c1',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ target: 'dm', delivery: 'participant', messages: [{ id: 'm1', sender: { type: 'user', is_owner: true }, content: 'Save my preference.' }] }) }],
        },
      });
      const runnerFailRefresh = new CliDreamingRunner({
        getConfig: () => cfg,
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        refreshSources: async () => { throw new Error('im_relay_offline'); },
        onMemoryUpdated: (_id, _facts, review) => reviews.push(review),
      });
      const r1 = await runnerFailRefresh.run(cfg.agentId);
      expect(r1.status).toBe('failed');
      expect(r1.reason).toContain('sources_refresh_failed');
      expect(reviews[0]).toMatchObject({
        status: 'failed',
        workMetrics: { tool_count: 0, model_request_state: 'none' },
        summary: expect.stringContaining('im_relay_offline'),
      });

      await runtime.request('knowledge.sources.sync', {
        agentId: cfg.agentId,
        snapshot: { revision: '1', allowed: ['dm'], excluded: [] },
      });
      const runnerDegraded = new CliDreamingRunner({
        getConfig: () => cfg,
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        pausedReason: () => 'codex_not_logged_in',
        onMemoryUpdated: (_id, _facts, review) => reviews.push(review),
      });
      const r2 = await runnerDegraded.run(cfg.agentId);
      expect(r2.status).toBe('failed');
      expect(r2.reason).toContain('codex_not_logged_in');
      expect(reviews[1]).toMatchObject({
        status: 'failed',
        workMetrics: { tool_count: 0, model_request_state: 'none' },
        summary: expect.stringContaining('codex_not_logged_in'),
      });
    } finally {
      await runtime.shutdown();
    }
  });

  it('gates proactive_nightly behind CliDreamingRunner, deduplicates <updated-formal-memory> across wake turns, and persists consumed passive_task_context + handoff', async () => {
    const root = makeTempDir('nano-cli-wake-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(agentHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const docs = await MemoryDocuments.open(agentHome, 'global_expert', createNodeDocumentFileSystem());
    const versions = await docs.versions();
    await docs.apply({
      operationId: 'init-mem',
      path: 'MEMORY.md',
      beforeHash: versions['MEMORY.md'] ?? null,
      content: '# Memory\n\n## 主动性与介入偏好\n\n### 积极盯紧与提前备料\n- 发版风险 → 提前核对\n',
    });
    await docs.apply({
      operationId: 'init-pol',
      path: 'knowledge/proactivity-policy.md',
      beforeHash: versions['knowledge/proactivity-policy.md'] ?? null,
      content: '# Proactive Policy\n\n- Check open release blockers at 03:00.\n',
    });
    await docs.close();

    const captureWake = join(root, 'wake-prompts.jsonl');
    const fakeCli = writeFakeCodex(root, 'write_signal', captureWake);
    let clockMs = Date.parse('2026-12-26T06:00:00Z');
    const cfg: AgentConfiguration = {
      agentId: 'expert-wake',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'global',
      revision: 'rev-1',
      features: { dreaming: true, proactive_planning: true },
    };
    const runner = new CliDreamingRunner({
      getConfig: () => cfg,
      getMemoryContext: id => runtime.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      timeZone: () => 'Asia/Shanghai',
      now: () => clockMs,
      executableOverrides: { codex: fakeCli },
    });
    const runtime = new CliMainRuntime({
      agents: [cfg],
      dreamingRunner: runner,
      now: () => clockMs,
      executableOverrides: { codex: fakeCli },
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'root-wake',
        agentId: cfg.agentId,
        conversationId: 'global:expert-wake',
        cwd: workspace,
        ownerId: 'u_owner',
        revision: 'rev-1',
      });
      // Seed initial state on Day 1, then jump to Day 2 03:05 Asia/Shanghai where Dreaming is NOT yet complete.
      const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
      ledger.setProactivitySignals(cfg.agentId, '# Signals\n\n- Sample signal (seen: 1)\n', clockMs);
      clockMs = Date.parse('2026-12-26T19:05:00Z');
      // proactive_nightly MUST defer while Dreaming has not completed today's slot!
      const deferred = (await runtime.request('session.submit', {
        sessionId: 'root-wake',
        inputId: 'nightly-1',
        mode: 'followup',
        onlyIfIdle: true,
        content: [{ type: 'text', text: '<proactive-nightly-wake>\nguidance: nightly\n</proactive-nightly-wake>' }],
        source: { kind: 'system', actorId: cfg.agentId, channel: 'proactive_nightly', messageId: 'nightly-1' },
      })) as { accepted: boolean; busy?: boolean };
      expect(deferred).toMatchObject({ accepted: false, busy: true });
      await runner.whenSettled(cfg.agentId);

      // Enqueue a passive_task_context before waking so consumption persists it into events!
      await runtime.request('task.context.passive', {
        sessionId: 'root-wake',
        messages: [{
          inputId: 'ptc-1',
          conversationId: 'c_team',
          content: [{ type: 'text', text: JSON.stringify({ actor: { type: 'user' }, previous_status: 'proposed', status: 'closed' }) }],
        }],
      });

      // Now Dreaming completed (no_new_transcript advanced lastCompletedCycle) -> proactive_nightly is admitted with <updated-formal-memory> & <proactive-policy>!
      const admitted1 = (await runtime.request('session.submit', {
        sessionId: 'root-wake',
        inputId: 'nightly-2',
        mode: 'followup',
        onlyIfIdle: true,
        content: [{ type: 'text', text: '<proactive-nightly-wake>\nguidance: nightly\n</proactive-nightly-wake>' }],
        source: { kind: 'system', actorId: cfg.agentId, channel: 'proactive_nightly', messageId: 'nightly-2' },
      })) as { accepted: boolean };
      expect(admitted1.accepted).toBe(true);
      await runtime.drainAgent(cfg.agentId);

      // Second proactive wake with unchanged memory/policy on same cliSessionId MUST deduplicate tags!
      const admitted2 = (await runtime.request('session.submit', {
        sessionId: 'root-wake',
        inputId: 'review-1',
        mode: 'followup',
        onlyIfIdle: true,
        content: [{ type: 'text', text: '<proactive-review-wake>\nguidance: review\n</proactive-review-wake>' }],
        source: { kind: 'system', actorId: cfg.agentId, channel: 'proactive_review', messageId: 'review-1' },
      })) as { accepted: boolean };
      expect(admitted2.accepted).toBe(true);
      await runtime.drainAgent(cfg.agentId);

      const prompts = readFileSync(captureWake, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { prompt: string });
      expect(prompts[0]!.prompt).toContain('<updated-formal-memory');
      expect(prompts[0]!.prompt).toContain('<proactive-policy>');
      expect(prompts[0]!.prompt).not.toContain('proactivity-signals');
      expect(prompts[1]!.prompt).not.toContain('<updated-formal-memory');
      expect(prompts[1]!.prompt).not.toContain('<proactive-policy>');

      // Consumed passive_task_context MUST be durably recorded in events as channel='task-context' for nightly Dreaming!
      const batch = ledger.dreamingBatch(cfg.agentId, { messageRef: (_, id) => id, conversationRef: (_, id) => id });
      expect(batch.readTaskSignals).toContainEqual(expect.objectContaining({ messageId: 'ptc-1', human: true }));

      // Export & import Dreaming handoff preserves cycle slot and proactivitySignalsMd!
      const exported = runtime.exportDreamingHandoff(cfg.agentId);
      expect(exported?.lastCompletedCycle).toBe('2026-12-27');
      expect(exported?.proactivitySignalsMd).toContain('Sample signal');

      // G1-F2 regression: when ONLY proactivity-policy.md changes (not MEMORY.md) and memoryNotice is pending,
      // proactive wake MUST keep <memory_update> alongside <proactive-policy>!
      const policyDocs = await MemoryDocuments.open(agentHome, 'global_expert', createNodeDocumentFileSystem());
      const v2 = await policyDocs.versions();
      await policyDocs.apply({
        operationId: 'update-policy-only',
        path: 'knowledge/proactivity-policy.md',
        beforeHash: v2['knowledge/proactivity-policy.md'] ?? null,
        content: '# Proactive Policy\n\n- Check open release blockers at 03:00 and summarize weekly.\n',
      });
      await policyDocs.close();
      runtime.notifyMemoryUpdated(cfg.agentId, [{ path: 'knowledge/existing.md' }]);
      const admitted3 = (await runtime.request('session.submit', {
        sessionId: 'root-wake',
        inputId: 'review-policy-only',
        mode: 'followup',
        onlyIfIdle: true,
        content: [{ type: 'text', text: '<proactive-review-wake>\nguidance: review-policy-only\n</proactive-review-wake>' }],
        source: { kind: 'system', actorId: cfg.agentId, channel: 'proactive_review', messageId: 'review-policy-only' },
      })) as { accepted: boolean };
      expect(admitted3.accepted).toBe(true);
      await runtime.drainAgent(cfg.agentId);
      const allPrompts = readFileSync(captureWake, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { prompt: string });
      const thirdPrompt = allPrompts[2]!.prompt;
      expect(thirdPrompt).toContain('<proactive-policy>');
      expect(thirdPrompt).not.toContain('<updated-formal-memory');
      expect(thirdPrompt).toContain('<memory_update>');
    } finally {
      await runtime.shutdown();
    }
  });

});
