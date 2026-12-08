import { registerNoopTaskContext } from './helpers/noop-task-context.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';

interface RecordedRequest {
  system: string;
  messages: Array<{ role: string; text: string }>;
}

async function setupHarness(mode: 'global' | 'single_thread', initialNowIso: string) {
  const home = await mkdtemp(join(tmpdir(), `nano-prospective-recovery-${mode}-`));
  const logFile = join(home, 'llm-requests.jsonl');
  await writeFile(join(home, 'probe.mjs'), `import { appendFile } from 'node:fs/promises';
export const name = 'prospective-recovery-probe';
export const inject = ['llm'];
export function apply(ctx) {
  ctx.on('llm/stream', async function* (req) {
    const system = typeof req.system === 'string' && req.system
      ? req.system
      : (req.messages ?? [])
          .filter(m => m.role === 'system')
          .map(m => typeof m.content === 'string' ? m.content : (m.content ?? []).map(b => b.text ?? '').join('\\n'))
          .join('\\n');
    const summary = {
      system,
      messages: (req.messages ?? []).map(m => ({
        role: m.role,
        text: (m.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\\n'),
      })),
    };
    await appendFile(${JSON.stringify(logFile)}, JSON.stringify(summary) + '\\n');
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Acknowledged.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
`);
  await prepareProfile(home, [{ insert: [{ id: 'prospective-recovery-probe', name: join(home, 'probe.mjs') }] }]);
  const client = new RuntimeClient({ home, cwd: home });
  registerNoopTaskContext(client);
  let snapshotTasks: any[] = [];
  client.rpc.handle('product.task_execution.snapshot', async () => ({
    kind: snapshotTasks.some(t => t.status === 'doing' && t.unwoken_doing) ? 'continue' : 'quiescent',
    tasks: snapshotTasks,
  }));
  client.rpc.handle('product.task_execution.ack', () => ({ ok: true }));
  await client.rpc.request('initialize', {
    protocol: 1,
    ownerTimezone: 'Asia/Shanghai',
    initialLogicalNowMs: Date.parse(initialNowIso),
    agents: [{
      agentId: 'a',
      mode,
      revision: '1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      toolAllowlist: ['task_graph'],
      features: { task_graph: true, cron_scheduling: true, proactive_planning: false, dreaming: false },
    }],
    bindings: [{ sessionId: 's', agentId: 'a', ownerId: 'owner', conversationId: 'c_main', cwd: home, revision: '1' }],
  });
  await client.rpc.request('session.ensure', { sessionId: 's', agentId: 'a', ownerId: 'owner', conversationId: 'c_main', cwd: home, revision: '1' });

  const readRequests = async (): Promise<RecordedRequest[]> => {
    const raw = await readFile(logFile, 'utf8').catch(() => '');
    return raw.trim() ? raw.trim().split('\n').map(line => JSON.parse(line)) : [];
  };
  const submitAndWait = async (inputId: string, text: string, source: Record<string, unknown>) => {
    await client.rpc.request('session.submit', {
      sessionId: 's',
      inputId,
      mode: 'followup',
      content: [{ type: 'text', text }],
      source,
    });
    await expect.poll(async () => (await client.rpc.request('session.lookup', { sessionId: 's', inputId }) as { terminal?: unknown }).terminal, { timeout: 15_000 }).toBeTruthy();
  };
  return {
    home,
    client,
    setTasks: (tasks: any[]) => { snapshotTasks = tasks; },
    readRequests,
    submitAndWait,
  };
}

it('injects post-compaction active-task-checklist strictly once, avoids false trigger after empty-task rollover, and refreshes unscheduled waiting across local day rollover', async () => {
  const h = await setupHarness('global', '2026-12-07T14:00:00+08:00');
  try {
    // 1. Start with active unscheduled event_cue waiting task
    h.setTasks([{
      graph_id: 'tg_1',
      node_id: 'n1',
      title: 'XX 明天找我时帮看机票',
      status: 'waiting',
      revision: 2,
      updated_at: '2026-12-07T06:00:00Z',
      conversation: { id: 'c_main' },
      conversation_ref: 'c_0a1b2c',
      delivery_target: 'c_0a1b2c',
      relative_url: '/tasks/tg_1',
      wait: {
        kind: 'event_cue',
        reason: '若明天 XX 联系主人，则帮查机票',
        condition: '2026-12-08 当天 XX 联系主人',
        expires_at: '2026-12-08T23:59:59+08:00',
        source_message_ids: ['01abc2ef'],
      },
    }]);

    // First message in window triggers initial waiting-refresh (no prior task notice in window)
    await h.submitAndWait('m1', 'Inbox update 1', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm1' });
    let reqs = await h.readRequests();
    expect(reqs).toHaveLength(1);
    const req1Text = reqs[0]!.messages.map(m => m.text).join('\n');
    expect(req1Text).toContain('<active-task-checklist trigger="waiting-refresh">');
    expect(req1Text).toContain('"kind":"event_cue"');
    expect(req1Text).toContain('"source_message_ids":["01abc2ef"]');
    expect(req1Text).toContain('Inbox');

    // Second message on SAME day must NOT inject another task-recovery
    await h.submitAndWait('m2', 'Inbox update 2', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm2' });
    reqs = await h.readRequests();
    expect(reqs).toHaveLength(2);
    const req2Count = reqs[1]!.messages.filter(m => m.text.includes('<active-task-checklist')).length;
    expect(req2Count).toBe(1); // Only the historical one from m1, zero new injection

    // Advance logical clock across local calendar day (2026-12-08) -> triggers waiting-refresh once
    await h.client.rpc.request('runtime.clock.advance', { nowMs: Date.parse('2026-12-08T09:10:00+08:00'), settle: true });
    await h.submitAndWait('m3', 'XX says hi on day 2', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm3' });
    reqs = await h.readRequests();
    expect(reqs).toHaveLength(3);
    const req3Checklists = reqs[2]!.messages.filter(m => m.text.includes('<active-task-checklist'));
    expect(req3Checklists).toHaveLength(2);
    expect(req3Checklists[1]!.text).toContain('trigger="waiting-refresh"');

    // Trigger real context rollover (/compact) -> post-compaction fires strictly once on first step!
    await h.client.rpc.request('session.command', { sessionId: 's', id: 'cmp-1', action: 'compact', argument: '' });
    await h.submitAndWait('m4', 'First turn after rollover', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm4' });
    reqs = await h.readRequests();
    expect(reqs).toHaveLength(4);
    const req4Checklists = reqs[3]!.messages.filter(m => m.text.includes('<active-task-checklist'));
    expect(req4Checklists).toHaveLength(1);
    expect(req4Checklists[0]!.text).toContain('trigger="post-compaction"');
    expect(req4Checklists[0]!.text).toContain('01abc2ef');

    // Next turn in same post-compaction window -> still only 1 checklist (zero repeat)
    await h.submitAndWait('m5', 'Second turn after rollover', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm5' });
    reqs = await h.readRequests();
    expect(reqs).toHaveLength(5);
    expect(reqs[4]!.messages.filter(m => m.text.includes('<active-task-checklist'))).toHaveLength(1);

    // Empty-task rollover: compact with zero tasks, run a turn, then add a scheduled waiting task -> must NOT falsely fire post-compaction mid-window!
    h.setTasks([]);
    await h.client.rpc.request('session.command', { sessionId: 's', id: 'cmp-2', action: 'compact', argument: '' });
    await h.submitAndWait('m6', 'Empty rollover turn', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm6' });
    reqs = await h.readRequests();
    expect(reqs[5]!.messages.filter(m => m.text.includes('<active-task-checklist'))).toHaveLength(0);

    h.setTasks([{
      graph_id: 'tg_2',
      node_id: 'n1',
      title: 'Scheduled only',
      status: 'waiting',
      revision: 1,
      updated_at: '2026-12-08T02:00:00Z',
      conversation: { id: 'c_main' },
      relative_url: '/tasks/tg_2',
      wait: { kind: 'scheduled', reason: 'Friday check', schedule_id: 'sched-9', next_check_at: '2026-12-11T09:00:00+08:00' },
    }]);
    await h.submitAndWait('m7', 'Mid-window turn after new task', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'm7' });
    reqs = await h.readRequests();
    expect(reqs[6]!.messages.filter(m => m.text.includes('<active-task-checklist'))).toHaveLength(0);
  } finally {
    await h.client.shutdown();
    await rm(h.home, { recursive: true, force: true });
  }
}, 40_000);

it('uses SingleThread wording without mentioning Inbox in recovery prompt', async () => {
  const h = await setupHarness('single_thread', '2026-12-07T14:00:00+08:00');
  try {
    h.setTasks([{
      graph_id: 'tg_st',
      node_id: 'n1',
      title: 'Wait for deploy confirmation',
      status: 'waiting',
      revision: 1,
      updated_at: '2026-12-07T06:00:00Z',
      conversation: { id: 'c_main' },
      relative_url: '/tasks/tg_st',
      wait: { kind: 'event_cue', reason: 'Notify when CI passes', condition: 'User shares CI green link' },
    }]);
    await h.submitAndWait('st1', 'Checking in', { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'st1' });
    const reqs = await h.readRequests();
    const checklist = reqs[0]!.messages.find(m => m.text.includes('<active-task-checklist'))?.text ?? '';
    expect(checklist).toContain('trigger="waiting-refresh"');
    expect(checklist).toContain('latest messages in this conversation');
    expect(checklist).not.toContain('Inbox');
  } finally {
    await h.client.shutdown();
    await rm(h.home, { recursive: true, force: true });
  }
}, 30_000);

it('delivers general prospective follow-through and non-premature waiting retirement guidance with stable system prompt and aligned skills', async () => {
  const h = await setupHarness('global', '2026-12-08T10:00:00+08:00');
  try {
    await h.submitAndWait('g1', 'First turn', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'g1' });
    await h.submitAndWait('g2', 'Second turn', { kind: 'system', actorId: 'a', channel: 'inbox', messageId: 'g2' });
    const reqs = await h.readRequests();
    expect(reqs).toHaveLength(2);
    const sys1 = reqs[0]!.system;
    const sys2 = reqs[1]!.system;
    // System prompt must stay byte-identical across ordinary turns (prefix cache invariant).
    expect(sys2).toBe(sys1);
    // Point 1: general-purpose follow-through + restraint guidance in nano-global-mode.
    expect(sys1).toContain('satisfies an active pending condition, resumes a paused matter, or reaches the agreed moment');
    expect(sys1).toContain('stay restrained and do not add redundant reminders');
    // Point 2: waiting (event_cue) creation boundary and non-premature retirement in nano-task-graphs.
    expect(sys1).toContain('cross-session or cross-day conditional follow-ups');
    expect(sys1).toContain('do not clutter the task board with brief in-progress pauses');
    expect(sys1).toContain('ONLY AFTER the full activation condition—including any agreed action window or timing—is met');
    expect(sys1).toContain('if only an intermediate prerequisite is confirmed while the agreed action moment has not arrived yet');
    expect(sys1).toContain('keeping status="waiting"');

    // Built-in skills must stay aligned with the same non-premature retirement semantics.
    const proactiveCareSkill = await readFile(
      fileURLToPath(new URL('../../personal-assistant/assets/skills/nano-proactive-care/SKILL.md', import.meta.url)),
      'utf8',
    );
    const ongoingWorkSkill = await readFile(
      fileURLToPath(new URL('../../personal-assistant/assets/skills/nano-ongoing-work/SKILL.md', import.meta.url)),
      'utf8',
    );
    expect(proactiveCareSkill).toContain('intermediate prerequisite was just confirmed or briefly acknowledged in chat');
    expect(proactiveCareSkill).toContain('Never retire a card solely because you acknowledged a prerequisite early in conversation');
    expect(ongoingWorkSkill).toContain('cross-session or cross-day conditional follow-ups');
    expect(ongoingWorkSkill).toContain('confirms an intermediate prerequisite before the agreed action window arrives');
  } finally {
    await h.client.shutdown();
    await rm(h.home, { recursive: true, force: true });
  }
}, 30_000);
