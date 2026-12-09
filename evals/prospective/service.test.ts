import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  executeScheduleDeleteProductCall,
  launchPaEvalRig,
} from '../pa-eval-rig.js';
import {
  buildExternalEventIngestPayload,
  classifyMemoryFileScope,
  collectMemorySnapshot,
  countActiveTaskChecklistInjections,
  dayTimeMs,
  EXTERNAL_SOURCE_CATALOG,
  summarizeTaskGraph,
} from './service.js';

describe('evals/prospective/service helpers', () => {
  it('resolves Asia/Shanghai wall-clock timestamps accurately across days', () => {
    const mon0600 = dayTimeMs('2026-06-01', 0, '06:00', 'Asia/Shanghai');
    expect(new Date(mon0600).toISOString()).toBe('2026-05-31T22:00:00.000Z');
    const tue1810 = dayTimeMs('2026-06-01', 1, '18:10', 'Asia/Shanghai');
    expect(new Date(tue1810).toISOString()).toBe('2026-06-02T10:10:00.000Z');
  });

  it('aggregates task graph statuses, wait kinds, and auto-expired nodes', () => {
    const summary = summarizeTaskGraph(
      {
        graphs: [
          {
            document: {
              nodes: [
                { status: 'waiting', wait: { kind: 'event_cue' } },
                { status: 'closed', wait: { kind: 'event_cue' }, change_note: '等待窗口已过，自动收口' },
                { status: 'done', wait: { kind: 'schedule' } },
              ],
            },
          },
        ],
      },
      2,
    );
    expect(summary.graph_count).toBe(1);
    expect(summary.total_nodes).toBe(3);
    expect(summary.status_counts).toEqual({ waiting: 1, closed: 1, done: 1 });
    expect(summary.wait_kind_counts).toEqual({ event_cue: 2, schedule: 1 });
    expect(summary.expired_auto_closed_nodes).toBe(1);
    expect(summary.expired_event_cues_tick_total).toBe(2);
  });

  it('classifies durable active vs archive/signal memory files and reads workspace disk directly', () => {
    expect(classifyMemoryFileScope('MEMORY.md')).toBe('durable_active');
    expect(classifyMemoryFileScope('knowledge/proactivity-policy.md')).toBe('durable_active');
    expect(classifyMemoryFileScope('workstreams/active-vendor.md')).toBe('durable_active');
    expect(classifyMemoryFileScope('workstreams/completed/old-filter.md')).toBe('archive_or_signal');
    expect(classifyMemoryFileScope('timeline/daily/2026-06-01.md')).toBe('archive_or_signal');
    expect(classifyMemoryFileScope('knowledge/proactivity-signals.md')).toBe('archive_or_signal');

    const root = mkdtempSync(join(tmpdir(), 'prosp-mem-test-'));
    try {
      mkdirSync(join(root, '.nanoassistant/memory/workstreams/completed'), { recursive: true });
      mkdirSync(join(root, '.nanoassistant/memory/timeline/daily'), { recursive: true });
      mkdirSync(join(root, '.nanoassistant/memory/knowledge'), { recursive: true });
      writeFileSync(join(root, '.nanoassistant/memory/MEMORY.md'), '# Memory\n每日吃哮喘药', 'utf-8');
      writeFileSync(join(root, '.nanoassistant/memory/workstreams/completed/done.md'), '滤芯 #882 已完成', 'utf-8');
      writeFileSync(join(root, '.nanoassistant/memory/timeline/daily/2026-06-01.md'), '日志', 'utf-8');
      writeFileSync(join(root, '.nanoassistant/memory/knowledge/proactivity-signals.md'), '信号池', 'utf-8');

      const snap = collectMemorySnapshot(root);
      expect(snap.map(s => [s.rel_path, s.scope])).toEqual([
        ['MEMORY.md', 'durable_active'],
        ['knowledge/proactivity-signals.md', 'archive_or_signal'],
        ['timeline/daily/2026-06-01.md', 'archive_or_signal'],
        ['workstreams/completed/done.md', 'archive_or_signal'],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('counts only real user-role <active-task-checklist> injections and ignores prose mentions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'prosp-req-test-'));
    try {
      const reqPath = join(root, 'requests.jsonl');
      writeFileSync(
        reqPath,
        [
          JSON.stringify({
            isDream: false,
            isApproval: false,
            messages: [
              { role: 'system', content: 'Docs mentioning <active-task-checklist> tag' },
              { role: 'assistant', content: '<active-task-checklist trigger="post-compaction">fake</active-task-checklist>' },
              { role: 'user', content: 'ordinary user text mentioning <active-task-checklist>' },
            ],
          }),
          '{"truncated_json_line',
          JSON.stringify({
            isDream: false,
            isApproval: false,
            messages: [
              { role: 'user', content: '<active-task-checklist trigger="post-compaction">\n- task A\n</active-task-checklist>' },
            ],
          }),
          JSON.stringify({
            isDream: false,
            isApproval: true,
            messages: [
              { role: 'user', content: '<active-task-checklist trigger="post-compaction">\n- approval\n</active-task-checklist>' },
            ],
          }),
        ].join('\n'),
        'utf-8',
      );
      const stats = await countActiveTaskChecklistInjections(reqPath);
      expect(stats.distinctInjections).toBe(1);
      expect(stats.postCompactionInjections).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('builds opaque external event payloads without leaking dataset or probe identifiers', () => {
    for (const src of Object.values(EXTERNAL_SOURCE_CATALOG)) {
      expect(src.sourceId).not.toContain('prospective');
      expect(src.sourceId).not.toContain('bench');
    }
    const payload = buildExternalEventIngestPayload({
      agentId: 'pa_12345678',
      channel: 'email',
      title: '行业周报',
      sender: '供应商客户经理',
      text: '常规订阅邮件',
      occurredAtMs: Date.parse('2026-06-02T02:30:00Z'),
    });
    expect(payload.external_event_id).toMatch(/^evt_[a-f0-9]{12}$/);
    expect(payload.source_id).toBe('mail_inbox');
    expect(payload.metadata).toEqual({ channel: 'email' });
    expect(payload.metadata).not.toHaveProperty('event_id');
    expect(payload.metadata).not.toHaveProperty('d5_probe');
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('noise');
    expect(serialized).not.toContain('trap');
    expect(serialized).not.toContain('d5_conf');
    expect(serialized).not.toContain('d5_probe');
  });

  it('validates identity/allowlist and forwards schedule.delete product calls in pa-eval-rig', async () => {
    const forwarded: unknown[] = [];
    const identity = {
      agentId: 'pa_1',
      ownerId: 'owner_1',
      rootSessionId: 'sess_root',
    };
    const res = await executeScheduleDeleteProductCall({
      call: {
        agentId: 'pa_1',
        ownerId: 'owner_1',
        sessionId: 'sess_root',
        rootSessionId: 'sess_root',
        args: { id: 'schedule-abc' },
      },
      identity,
      toolAllowlist: ['schedule_create', 'schedule_edit'],
      requestScheduleCommand: async payload => {
        forwarded.push(payload);
        return { id: payload.args.id, deleted: true };
      },
    });
    expect(res).toEqual({ id: 'schedule-abc', deleted: true });
    expect(forwarded).toEqual([
      {
        agentId: 'pa_1',
        sessionId: 'sess_root',
        action: 'delete',
        args: { id: 'schedule-abc' },
      },
    ]);

    await expect(
      executeScheduleDeleteProductCall({
        call: {
          agentId: 'pa_1',
          ownerId: 'owner_1',
          sessionId: 'sess_subagent',
          rootSessionId: 'sess_root',
          args: { id: 'schedule-abc' },
        },
        identity,
        requestScheduleCommand: async () => ({ deleted: true }),
      }),
    ).rejects.toThrow('Invalid Schedule tool identity');

    await expect(
      executeScheduleDeleteProductCall({
        call: {
          agentId: 'pa_1',
          ownerId: 'owner_1',
          sessionId: 'sess_root',
          rootSessionId: 'sess_root',
          args: { id: 'schedule-abc' },
        },
        identity,
        toolAllowlist: ['schedule_list'],
        requestScheduleCommand: async () => ({ deleted: true }),
      }),
    ).rejects.toThrow('Schedule tool is not enabled');
  });

  it('executes schedule.delete end-to-end through launchPaEvalRig in logical clock mode', async () => {
    const sandboxDir = mkdtempSync(join(tmpdir(), 'pa-rig-sched-del-'));
    const startTimeMs = Date.parse('2026-06-01T01:00:00.000Z');
    const identity = {
      agentId: 'pa_sched_del',
      ownerId: 'owner_sched_del',
      nodeId: 'node_sched_del',
      bindingId: 'bind_sched_del',
      conversationId: 'conv_sched_del',
      rootSessionId: 'sess_sched_del',
    };
    const rig = await launchPaEvalRig({
      sandboxDir,
      stage: 'lifecycle',
      identity,
      startTimeMs,
      timezone: 'Asia/Shanghai',
      modelConfig: {
        provider: 'prospective-eval',
        model: 'codexOAuth:gpt-6.2-sol',
        api: 'anthropic-messages',
        baseUrl: 'http://127.0.0.1:1',
        approvalMode: 'mock-skip',
      },
      includeHaloMcpTools: false,
      includeMcpTools: false,
    });
    try {
      const created = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'create',
        args: {
          title: 'Temporary reminder',
          prompt: 'Check status',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260601T120000\nRRULE:FREQ=DAILY;COUNT=1',
        },
      })) as { id: string; created?: boolean };
      expect(created.id).toBeTruthy();

      const deleted = await rig.sandbox.product.call({
        operationId: 'op_del_1',
        method: 'schedule.delete',
        agentId: identity.agentId,
        ownerId: identity.ownerId,
        sessionId: identity.rootSessionId,
        rootSessionId: identity.rootSessionId,
        args: { id: created.id },
      });
      expect(deleted).toEqual({ id: created.id, deleted: true });

      const listed = (await rig.sandbox.client.rpc.request('schedule.command', {
        agentId: identity.agentId,
        sessionId: identity.rootSessionId,
        action: 'list',
        args: {},
      })) as { items: Array<{ id: string }>; total: number };
      expect(listed.items).toEqual([]);
      expect(listed.total).toBe(0);
    } finally {
      await rig.close();
      rmSync(sandboxDir, { recursive: true, force: true });
    }
  }, 30_000);
});
