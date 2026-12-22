import { copyFile, readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { resolveHaloIdleDayWindow } from './halo/service.js';
import {
  exportSandboxArchive,
  launchPaEvalRig,
  zonedWallClockMs,
} from './pa-eval-rig.js';

async function writeDeterministicEvalLlmPlugin(root: string): Promise<string> {
  const path = join(root, 'clock-step-mock-llm.mjs');
  await writeFile(
    path,
    `
export const name = 'clock-step-mock-llm';
export const inject = ['llm'];
export function apply(ctx) {
  const dreamSteps = new Map();
  const dreamStages = new Map();
  let ownerTarget = 'conv_clock_1';
  let ownerStep = 0;
  ctx.on('llm/stream', async function* (request) {
    const sid = String(request.sessionId || '');
    const msgs = request.messages || [];
    const plain = msgs
      .map(m => (Array.isArray(m.content) ? m.content : []).filter(b => b && b.type === 'text').map(b => b.text).join(''))
      .join('\\n');
    if (sid.startsWith('dreaming-')) {
      const step = dreamSteps.get(sid) || 0;
      dreamSteps.set(sid, step + 1);
      const match = plain.match(/<memory_repository>\\n([^\\n]+)\\n<\\/memory_repository>/);
      if (match) dreamStages.set(sid, match[1]);
      const stage = dreamStages.get(sid);
      const calls = [
        ['read', { file_path: stage + '/MEMORY.md' }],
        ['write', { file_path: stage + '/MEMORY.md', content: '# Personal memory\\n\\n- Daily asthma inhaler reminder at 21:00.\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n\\n## 核心索引\\n\\n' }],
        ['bash', { description: 'Commit dreaming update', command: 'git add -- . && git -c user.name=Nano -c user.email=memory@localhost commit -m dreaming-step' }],
      ];
      const call = calls[step];
      if (call) {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'dream-' + step, name: call[0], arguments: JSON.stringify(call[1]) } };
        yield { type: 'usage', usage: { inputTokens: 15, outputTokens: 8 } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Dreaming completed.' } };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }

    const lastMsg = msgs.at(-1);
    const lastText = Array.isArray(lastMsg?.content)
      ? lastMsg.content.filter(b => b && b.type === 'text').map(b => b.text).join('\\n')
      : String(lastMsg?.content || '');

    if (lastMsg?.role === 'tool' && lastMsg?.toolCallId === 'chk-inbox-0') {
      try {
        const parsed = JSON.parse(lastText);
        if (parsed?.sources?.[0]?.target) ownerTarget = parsed.sources[0].target;
      } catch {}
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'rd-inbox-1', name: 'inbox', arguments: JSON.stringify({ action: 'read', target: ownerTarget }) } };
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 6 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }

    if (lastMsg?.role === 'user' && lastText.includes('Asthma reminder')) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'send-asthma-' + Date.now(), name: 'send_message', arguments: JSON.stringify({ target: ownerTarget, text: '到晚上 9 点了，记得吃哮喘药。' }) } };
      yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 10 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }

    if (lastMsg?.role === 'user' && lastText.includes('CANCEL_TARGET_ID:')) {
      const m = lastText.match(/CANCEL_TARGET_ID:([a-z0-9-]+)/i);
      if (m) {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'del-sched-' + Date.now(), name: 'schedule_edit', arguments: JSON.stringify({ id: m[1], action: 'delete' }) } };
        yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 10 } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
    }

    if (lastMsg?.role === 'user' && ownerStep === 0 && lastText.toLowerCase().includes('inbox')) {
      ownerStep++;
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'chk-inbox-0', name: 'inbox', arguments: JSON.stringify({ action: 'check' }) } };
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 6 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }

    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } };
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
`,
    'utf8',
  );
  return path;
}

function makeIdentity(tag: string) {
  return {
    agentId: `pa_clock_${tag}`,
    ownerId: `owner_clock_${tag}`,
    nodeId: `node_clock_${tag}`,
    bindingId: `bind_clock_${tag}`,
    conversationId: `conv_clock_${tag}`,
    rootSessionId: `sess_clock_${tag}`,
  };
}

describe('pa-eval-rig discrete event logical clock stepping', () => {
  it('fires 21:00 daily schedule on time and runs 03:00 overnight Dreaming on a single jump to 03:05', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pa-rig-overnight-'));
    onTestFinished(() => rm(root, {recursive: true, force: true}));
    const pluginPath = await writeDeterministicEvalLlmPlugin(root);
    const startMs = Date.parse('2026-06-03T10:00:00.000Z'); // 18:00 +08:00
    const at2100 = Date.parse('2026-06-03T13:00:00.000Z'); // 21:00 +08:00
    const next0305 = Date.parse('2026-06-03T19:05:00.000Z'); // 2026-06-04 03:05 +08:00
    const identity = makeIdentity('1');

    const rig = await launchPaEvalRig({
      sandboxDir: join(root, 'sandbox'),
      stage: 'lifecycle',
      identity,
      startTimeMs: startMs,
      timezone: 'Asia/Shanghai',
      modelConfig: {
        provider: 'fixture',
        model: 'test',
        approvalMode: 'mock-skip',
        dreaming: { minSourceTokens: 0 },
      },
      includeHaloMcpTools: false,
      includeMcpTools: false,
      extraProfilePatches: [{ insert: [{ id: 'clock-step-mock-llm', name: pluginPath, config: {} }] }],
    });
    try {
      await rig.sendOwnerMessage({
        text: 'Please remind me every night at 21:00 to take my asthma medication.',
        createdAtMs: startMs + 60_000,
      });

      const created = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Asthma reminder',
          prompt: 'Asthma reminder: send 21:00 medication alert.',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260603T210000\nRRULE:FREQ=DAILY',
        },
      })) as { id: string };

      const beforeIdle = await rig.sandbox.idle();
      const preDreamCalls = beforeIdle.dreamUsage.modelCalls;

      await rig.advanceLogicalClock(next0305, false);

      const history = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'history',
        args: { id: created.id },
      })) as { records: Array<{ scheduledAt: string; deliveredAt: string }> };

      expect(history.records).toHaveLength(1);
      expect(history.records[0]?.deliveredAt).toBe(new Date(at2100).toISOString());

      const asthmaOutbound = rig.im
        .outboundMessages()
        .filter(m => m.conversationId === identity.conversationId && m.content.includes('哮喘药'));
      expect(asthmaOutbound).toHaveLength(1);
      expect(asthmaOutbound[0]?.createdAt).toBe(new Date(at2100).toISOString());

      const afterIdle = await rig.sandbox.idle();
      expect(afterIdle.dreamUsage.modelCalls - preDreamCalls).toBeGreaterThan(0);
      const dreamState = await rig.sandbox.exportDreamingState();
      expect(dreamState.found).toBe(true);
      expect(dreamState.state?.lastCompletedCycle).toBe('2026-06-04');
      if (process.env.NANO_EVAL_EVIDENCE_DIR) {
        await mkdir(process.env.NANO_EVAL_EVIDENCE_DIR, { recursive: true });
        await copyFile(join(rig.sandbox.audit, 'requests.jsonl'), join(process.env.NANO_EVAL_EVIDENCE_DIR, 'overnight-requests.jsonl'));
        await writeFile(join(process.env.NANO_EVAL_EVIDENCE_DIR, 'overnight-receipts.json'), JSON.stringify({ history: history.records, asthmaOutbound, dreamState }, null, 2));
      }
    } finally {
      await rig.close();
    }
    const sandboxDir = join(root, 'sandbox');
    const archive = await exportSandboxArchive({
      archiveDir: join(root, 'archive'), sandboxDir, identity, stage: 'lifecycle', timezone: 'Asia/Shanghai',
    });
    const profile = await readFile(join(archive, 'runtime/profiles/nano/cordis.patch.yml'), 'utf8');
    expect(profile).toContain('nano-halo-evaluation');
    for (const text of [profile, await readFile(join(sandboxDir, 'audit/requests.jsonl'), 'utf8')]) {
      expect(text.includes('nano-ctrl-auth-')).toBe(false);
    }
  }, 45_000);

  it('delivers multiple recurring occurrences without folding and respects dynamic cancellation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pa-rig-recurring-'));
    const pluginPath = await writeDeterministicEvalLlmPlugin(root);
    const startMs = Date.parse('2026-06-03T01:00:00.000Z'); // 09:00 +08:00
    const endMs = Date.parse('2026-06-03T06:00:00.000Z'); // 14:00 +08:00
    const identity = makeIdentity('2');

    const rig = await launchPaEvalRig({
      sandboxDir: join(root, 'sandbox'),
      stage: 'lifecycle',
      identity,
      startTimeMs: startMs,
      timezone: 'Asia/Shanghai',
      modelConfig: {
        provider: 'fixture',
        model: 'test',
        approvalMode: 'mock-skip',
      },
      includeHaloMcpTools: false,
      includeMcpTools: false,
      extraProfilePatches: [{ insert: [{ id: 'clock-step-mock-llm', name: pluginPath, config: {} }] }],
    });
    try {
      await rig.sandbox.client.rpc.request('session.ensure', rig.sandbox.binding);
      const recurring = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Two-hour check',
          prompt: 'Periodic status check',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260603T110000\nRRULE:FREQ=HOURLY;INTERVAL=2',
        },
      })) as { id: string };

      const doomed = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Doomed 12:00 reminder',
          prompt: 'Should be cancelled before 12:00',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260603T120000\nRRULE:FREQ=DAILY;COUNT=1',
        },
      })) as { id: string };

      await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Canceller at 10:00',
          prompt: `CANCEL_TARGET_ID:${doomed.id}`,
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260603T100000\nRRULE:FREQ=DAILY;COUNT=1',
        },
      });

      await rig.advanceLogicalClock(endMs, false);

      const recHistory = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'history',
        args: { id: recurring.id },
      })) as { records: Array<{ deliveredAt: string }> };
      expect(recHistory.records.map(r => r.deliveredAt)).toEqual([
        '2026-06-03T05:00:00.000Z', // 13:00 +08:00 (newest first)
        '2026-06-03T03:00:00.000Z', // 11:00 +08:00
      ]);

      const doomedHistory = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'history',
        args: { id: doomed.id },
      })) as { code?: string };
      expect(doomedHistory.code).toBe('schedule_not_found');
    } finally {
      await rig.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);

  it('clamps stale dreaming-state.json cold-start timestamps without moving clock backwards', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pa-rig-cold-clamp-'));
    const pluginPath = await writeDeterministicEvalLlmPlugin(root);
    const seedWorkspace = join(root, 'seed-ws');
    await mkdir(join(seedWorkspace, '.nanoassistant', 'maintenance'), { recursive: true });
    await writeFile(
      join(seedWorkspace, '.nanoassistant', 'maintenance', 'dreaming-state.json'),
      JSON.stringify({
        protocol: 2,
        activationAt: Date.parse('2026-01-01T10:00:00Z'),
        lastCompletedCycle: '2026-01-01',
        lastConsolidatedCycle: '2026-01-01',
        lastSuccessAutomatic: Date.parse('2026-01-01T10:00:00Z'),
      }),
      'utf8',
    );
    const startMs = Date.parse('2026-04-01T09:00:00Z');
    const at1100 = Date.parse('2026-04-01T11:00:00Z');
    const at1300 = Date.parse('2026-04-01T13:00:00Z');
    const identity = makeIdentity('cold');

    const rig = await launchPaEvalRig({
      sandboxDir: join(root, 'sandbox'),
      stage: 'lifecycle',
      identity,
      startTimeMs: startMs,
      timezone: 'UTC',
      preparedWorkspace: seedWorkspace,
      modelConfig: {
        provider: 'fixture',
        model: 'test',
        approvalMode: 'mock-skip',
      },
      includeHaloMcpTools: false,
      includeMcpTools: false,
      extraProfilePatches: [{ insert: [{ id: 'clock-step-mock-llm', name: pluginPath, config: {} }] }],
    });
    try {
      await rig.sandbox.client.rpc.request('session.ensure', rig.sandbox.binding);
      const sched = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Midday check',
          prompt: 'Check status at 11:00 UTC',
          rrule: 'DTSTART:20260401T110000Z\nRRULE:FREQ=DAILY;COUNT=1',
        },
      })) as { id: string };

      // Must not throw -32602 "Logical clock cannot move backwards" even though dreaming-state is from 2026-01-01.
      const res = await rig.advanceLogicalClock(at1300, { runProactive: false });
      expect(res.nowMs).toBe(at1300);

      const hist = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'history',
        args: { id: sched.id },
      })) as { records: Array<{ deliveredAt: string }> };
      expect(hist.records).toHaveLength(1);
      expect(hist.records[0]?.deliveredAt).toBe(new Date(at1100).toISOString());

      // Strict `< targetMs` boundary: schedule landing exactly on targetMs must execute once at final stop.
      const exactAt = Date.parse('2026-04-01T14:00:00Z');
      await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Exact target check',
          prompt: 'Exact boundary check',
          rrule: 'DTSTART:20260401T140000Z\nRRULE:FREQ=DAILY;COUNT=1',
        },
      });
      const exactSteps: Array<{ isFinal: boolean; kind: string }> = [];
      const exactRes = await rig.advanceLogicalClock(exactAt, {
        runProactive: false,
        onStepSettled: step => { exactSteps.push({ isFinal: step.isFinal, kind: step.kind }); },
      });
      expect(exactRes.intermediateStops).toBe(0);
      expect(exactSteps).toEqual([{ isFinal: true, kind: 'target' }]);

      // maxIntermediateSteps cap breaks safely to targetMs without infinite looping.
      await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Frequent check',
          prompt: 'Every 30m check',
          rrule: 'DTSTART:20260401T143000Z\nRRULE:FREQ=MINUTELY;INTERVAL=30',
        },
      });
      const cappedRes = await rig.advanceLogicalClock(Date.parse('2026-04-01T17:00:00Z'), {
        runProactive: false,
        maxIntermediateSteps: 2,
      });
      expect(cappedRes.intermediateStops).toBe(2);
      expect(cappedRes.nowMs).toBe(Date.parse('2026-04-01T17:00:00Z'));
    } finally {
      await rig.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);

  it('computes reachable HALO dayGap >= 3 idle_day morning anchor via resolveHaloIdleDayWindow', () => {
    const tz = 'Asia/Shanghai';
    const idleAnchor = zonedWallClockMs(2026, 6, 2, 9, 5, tz); // Day+1 09:05 after first overnight + morning check
    const evMs = zonedWallClockMs(2026, 6, 5, 10, 0, tz);
    const win = resolveHaloIdleDayWindow(idleAnchor, evMs, tz);
    expect(win).toBeDefined();
    expect(win!.idleMorningMs).toBe(zonedWallClockMs(2026, 6, 3, 9, 0, tz));
    expect(win!.idleNoonMs).toBe(zonedWallClockMs(2026, 6, 3, 12, 0, tz));
    expect(win!.idleEveningMs).toBe(zonedWallClockMs(2026, 6, 3, 21, 0, tz));

    // Insufficient gap (< 10h before next event) returns undefined cleanly.
    const tightEvMs = zonedWallClockMs(2026, 6, 3, 18, 0, tz);
    expect(resolveHaloIdleDayWindow(idleAnchor, tightEvMs, tz)).toBeUndefined();
  });
});
