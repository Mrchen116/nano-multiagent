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

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('External CLI Dreaming unified contract (feat-1176)', () => {
  it('enforces Asia/Shanghai 03:00 anchor, sleep catch-up without drift, 30m quiet gate, deferral + human decision bypass, backoff, and proactive_nightly gating', async () => {
    const root = makeTempDir('nano-cli-sched-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(agentHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(agentHome, 'ROLE.md'), '# Role\nOwn release coordination.\n', 'utf8');
    const capturePath = join(root, 'prompts.jsonl');
    const codexWrite = writeFakeCodex(root, 'write_signal', capturePath);
    const codexPromote = writeFakeCodex(root, 'promote_and_clear', capturePath);
    const codexFail = writeFakeCodex(root, 'fail_extract', capturePath);

    // Seed non-empty formal memory so minSourceTokens deferral applies.
    const docFs = createNodeDocumentFileSystem();
    const docs = await MemoryDocuments.open(agentHome, 'global_expert', docFs);
    const seedVersions = await docs.versions();
    await docs.apply({
      operationId: 'seed-mem',
      path: 'MEMORY.md',
      beforeHash: seedVersions['MEMORY.md'] ?? null,
      content: '# Memory\n\n## 领域背景与稳定规范\n\n- Existing baseline memory.\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n',
    });
    await docs.apply({
      operationId: 'seed-page',
      path: 'knowledge/existing.md',
      beforeHash: null,
      content: '# Existing\n\nBaseline fact.\n',
    });
    await docs.close();

    // 2026-12-26 14:00 Asia/Shanghai = 2026-12-26T06:00:00Z
    let clockMs = Date.parse('2026-12-26T06:00:00Z');
    const cfg: AgentConfiguration = {
      agentId: 'expert-cli',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'global',
      revision: 'rev-1',
      features: { dreaming: true, proactive_planning: true },
    };

    const overrides: { codex: string } = { codex: codexWrite };
    let foregroundBusy = false;
    let pendingTasks: Array<{ messageId: string; conversationId: string; conversationRef?: string; timeMs: number; text: string }> = [];
    const workReviews: Array<Record<string, unknown>> = [];

    const runtime = new CliMainRuntime({
      agents: [cfg],
      now: () => clockMs,
    });
    await runtime.start();
    const runner = new CliDreamingRunner({
      getConfig: () => cfg,
      getMemoryContext: id => runtime.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      timeZone: () => 'Asia/Shanghai',
      now: () => clockMs,
      isForegroundBusy: () => foregroundBusy,
      getLastActivityAt: id => runtime.getLastActivityAtForAgent(id),
      refreshSources: async () => ({ synchronized: true, pendingTaskContext: pendingTasks }),
      executableOverrides: overrides,
      onMemoryUpdated: (_id, _facts, review) => workReviews.push(review),
    });

    try {
      const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
      ledger.ensureSession({
        sessionId: 'root-1',
        agentId: cfg.agentId,
        conversationId: 'global:expert-cli',
        mainRuntime: 'codex',
        revision: 'rev-1',
        cwd: workspace,
        ownerId: 'u_owner',
      });
      // Small daytime interactive-card + attachment send (below 2,000 tokens).
      ledger.appendEvent('root-1', 1, 'tool/call', {
        name: 'send_message',
        callId: 'c-card',
        arguments: JSON.stringify({
          target: 'c_team',
          interactive: { kind: 'card', title: 'Release Checklist' },
          attachments: [{ name: 'notes.pdf', mime_type: 'application/pdf' }],
        }),
      }, clockMs);
      ledger.appendEvent('root-1', 1, 'tool/result', {
        message: {
          toolCallId: 'c-card',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ status: 'sent', message_id: 'm-card-1', conversation_id: 'c_team' }) }],
        },
      }, clockMs);

      // 1. Daytime 14:30 Asia/Shanghai (after 30m quiet) must NOT trigger!
      clockMs = Date.parse('2026-12-26T06:30:00Z');
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('already_ran_cycle');

      // 2. Night 1 at 2026-12-27 03:05 Asia/Shanghai (19:05Z), quiet > 30m, but low volume (< 2,000 tokens, < 3 days, no human decision) -> silent defer!
      clockMs = Date.parse('2026-12-26T19:05:00Z');
      expect(shouldDeferProactiveNightly(await runner.nightlyStatus(cfg.agentId, clockMs))).toBe(true);
      const deferRes = await runner.tick(cfg.agentId, clockMs);
      expect(deferRes).toMatchObject({ status: 'skipped', reason: 'deferred_below_min_volume' });
      expect(workReviews).toHaveLength(0);
      // proactive_nightly is now unblocked because lastCompletedCycle advanced to 2026-12-27!
      expect(shouldDeferProactiveNightly(await runner.nightlyStatus(cfg.agentId, clockMs))).toBe(false);

      // 3. Night 2 (2026-12-28 03:05 Asia/Shanghai = 2026-12-27T19:05:00Z) with foreground busy -> skips quietly.
      clockMs = Date.parse('2026-12-27T19:05:00Z');
      foregroundBusy = true;
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('foreground_busy');
      foregroundBusy = false;

      // 4. Human proposal decision arrives -> bypasses minSourceTokens deferral! First run fails -> Work failure record + 5m backoff!
      pendingTasks = [{
        messageId: 'task-dec-1',
        conversationId: 'c_team',
        conversationRef: 'c_team',
        timeMs: clockMs - 60 * 60_000,
        text: JSON.stringify({
          type: 'task_graph',
          actor: { type: 'user', id: 'u_owner' },
          previous_status: 'proposed',
          status: 'closed',
          title: 'Draft release notes',
        }),
      }];
      overrides.codex = codexFail;
      const failRes = await runner.tick(cfg.agentId, clockMs);
      expect(failRes.status).toBe('failed');
      expect(workReviews).toHaveLength(1);
      expect(workReviews[0]).toMatchObject({ status: 'failed', kind: 'dreaming' });
      // Backoff: 2 minutes later is still not_due; proactive_nightly stays deferred until retry completes!
      clockMs += 2 * 60_000;
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('not_due');
      expect(shouldDeferProactiveNightly(await runner.nightlyStatus(cfg.agentId, clockMs))).toBe(true);

      // 5. After 5m backoff expires, retry succeeds -> writes signal to SQLite (absent on memory/ disk!), injects ROLE.md & interactive card!
      clockMs += 4 * 60_000;
      overrides.codex = codexWrite;
      const okRes1 = await runner.tick(cfg.agentId, clockMs);
      expect(okRes1.status).toBe('completed');
      expect(existsSync(join(agentHome, 'memory', PROACTIVITY_SIGNALS_REL))).toBe(false);
      expect(ledger.getProactivitySignals(cfg.agentId)).toContain('seen: 1');
      const prompts1 = readFileSync(capturePath, 'utf8');
      expect(prompts1).toContain('<role_content>');
      expect(prompts1).toContain('Own release coordination.');
      expect(prompts1).toContain('<memory_index>');
      expect(prompts1).toContain('knowledge/existing.md');
      expect(prompts1).toContain('[interactive card]');
      expect(prompts1).toContain('notes.pdf (application/pdf)');
      expect(prompts1).not.toContain(join(agentHome, 'memory', PROACTIVITY_SIGNALS_REL));

      // 6. Sleep-wake catch-up on Night 3: node wakes at 10:15 Asia/Shanghai (02:15Z) with 2nd human decision -> catches up, promotes to MEMORY.md, and clears SQLite signals to null!
      clockMs = Date.parse('2026-12-29T02:15:00Z');
      pendingTasks = [{
        messageId: 'task-dec-2',
        conversationId: 'c_team',
        conversationRef: 'c_team',
        timeMs: clockMs - 60 * 60_000,
        text: JSON.stringify({
          type: 'task_graph',
          actor: { type: 'user', id: 'u_owner' },
          previous_status: 'proposed',
          status: 'closed',
          title: 'Draft another release notes',
        }),
      }];
      overrides.codex = codexPromote;
      const okRes2 = await runner.tick(cfg.agentId, clockMs);
      expect(okRes2.status).toBe('completed');
      expect(readFileSync(join(agentHome, 'memory', 'MEMORY.md'), 'utf8')).toContain('免打扰禁区');
      expect(existsSync(join(agentHome, 'memory', PROACTIVITY_SIGNALS_REL))).toBe(false);
      // Clearing proactivity-signals.md in sandbox MUST explicitly clear SQLite to null!
      expect(ledger.getProactivitySignals(cfg.agentId)).toBeNull();

      // 7. Catch-up at 10:15 MUST NOT drift next cycle: 2026-12-29 22:00 Asia/Shanghai is still already_ran_cycle,
      // and 2026-12-30 03:05 Asia/Shanghai (2026-12-29T19:05Z) IS due again!
      clockMs = Date.parse('2026-12-29T14:00:00Z');
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('already_ran_cycle');
      const statusSnap = await runner.status(cfg.agentId, clockMs);
      expect(statusSnap).toMatchObject({
        status: 'ready',
        agent_id: cfg.agentId,
        maintenance: { last_completed_cycle: '2026-12-29', failures: 0 },
      });
    } finally {
      await runtime.shutdown();
    }
  });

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

  it('enforces single-night 3-retry cap without 2-hourly spam, recovers lastActivityAt across restart, and omits DSH contradictions in sandbox prompt', async () => {
    // G1-F3: sandbox consolidationPrompt must not instruct git commit or DSH-only tools
    const sandboxSys = consolidationPrompt('global_expert', { sandbox: true });
    expect(sandboxSys).not.toContain('source_history');
    expect(sandboxSys).not.toContain('make one descriptive git commit');
    expect(sandboxSys).toContain('Do NOT run git commands');
    expect(sandboxSys).toContain('two repair attempts');

    const root = makeTempDir('nano-cli-cap-restart-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(agentHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const capturePath = join(root, 'cap-prompts.jsonl');
    const codexFail = writeFakeCodex(root, 'fail_extract', capturePath);
    const codexOk = writeFakeCodex(root, 'write_signal', capturePath);

    let clockMs = Date.parse('2026-12-26T18:50:00Z'); // 2026-12-27 02:50 Asia/Shanghai
    const cfg: AgentConfiguration = {
      agentId: 'expert-cap',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'global',
      revision: 'rev-1',
      features: { dreaming: true, proactive_planning: true },
    };

    // Phase A: seed business event at 02:50 Asia/Shanghai, then shut down runtime to simulate node restart!
    const rt1 = new CliMainRuntime({ agents: [cfg], now: () => clockMs });
    await rt1.start();
    const { ledger: l1 } = (await rt1.dreamingContext(cfg.agentId))!;
    l1.ensureSession({
      sessionId: 'root-cap',
      agentId: cfg.agentId,
      conversationId: 'global:expert-cap',
      mainRuntime: 'codex',
      revision: 'rev-1',
      cwd: workspace,
      ownerId: 'u_owner',
    });
    l1.appendEvent('root-cap', 1, 'tool/call', { name: 'inbox', callId: 'c1', arguments: JSON.stringify({ action: 'read', target: 'dm' }) }, clockMs);
    l1.appendEvent('root-cap', 1, 'tool/result', {
      message: {
        toolCallId: 'c1',
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ target: 'dm', messages: [{ id: 'm-cap-1', sender: { type: 'user', is_owner: true }, content: 'Remember this across restart.' }] }) }],
      },
    }, clockMs);
    await rt1.shutdown();

    // Phase B: fresh runtime after restart (empty in-memory slots) MUST recover lastActivityAt from SQLite!
    const overrides: { codex: string } = { codex: codexFail };
    const workReviews: Array<Record<string, unknown>> = [];
    const rt2 = new CliMainRuntime({ agents: [cfg], now: () => clockMs });
    await rt2.start();
    const runner = new CliDreamingRunner({
      getConfig: () => cfg,
      getMemoryContext: id => rt2.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      timeZone: () => 'Asia/Shanghai',
      now: () => clockMs,
      getLastActivityAt: id => rt2.getLastActivityAtForAgent(id),
      executableOverrides: overrides,
      onMemoryUpdated: (_id, _facts, review) => workReviews.push(review),
    });
    try {
      // At 03:05 Asia/Shanghai (only 15m after 02:50 business event) -> MUST enforce 30m quiet gate across restart!
      clockMs = Date.parse('2026-12-26T19:05:00Z');
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('not_quiet');

      // At 03:25 Asia/Shanghai (35m quiet) -> Attempt 1 fails (5m backoff)
      clockMs = Date.parse('2026-12-26T19:25:00Z');
      expect((await runner.tick(cfg.agentId, clockMs)).status).toBe('failed');
      // Attempt 2 at +5m (03:30) fails (30m backoff)
      clockMs += 5 * 60_000;
      expect((await runner.tick(cfg.agentId, clockMs)).status).toBe('failed');
      // Attempt 3 at +30m (04:00) fails -> reaches DREAMING_MAX_NIGHTLY_RETRIES (3)!
      clockMs += 30 * 60_000;
      expect((await runner.tick(cfg.agentId, clockMs)).status).toBe('failed');
      expect(workReviews.filter(r => r.status === 'failed')).toHaveLength(3);

      // G1-F1: 2.5h later (06:30) and 8h later (12:00) in the SAME nightly slot MUST NOT fire a 4th automatic run!
      clockMs += 150 * 60_000;
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('not_due');
      clockMs += 330 * 60_000;
      expect((await runner.tick(cfg.agentId, clockMs)).reason).toBe('not_due');
      expect(workReviews.filter(r => r.status === 'failed')).toHaveLength(3);

      // Next day 03:05 Asia/Shanghai (2026-12-28 03:05 = 2026-12-27T19:05:00Z): fresh slot resets retry budget!
      // Verify Night 2 Attempt 1 failure resets failures -> 1 (not 4) and retries at +5m (03:10) to succeed!
      clockMs = Date.parse('2026-12-27T19:05:00Z');
      expect((await runner.tick(cfg.agentId, clockMs)).status).toBe('failed');
      const night2Snap = (await runner.status(cfg.agentId, clockMs)) as { maintenance: { failures: number } };
      expect(night2Snap.maintenance.failures).toBe(1);
      clockMs += 5 * 60_000;
      overrides.codex = codexOk;
      const nextDayRes = await runner.tick(cfg.agentId, clockMs);
      expect(nextDayRes.status).toBe('completed');
    } finally {
      await rt2.shutdown();
    }
  });
});
