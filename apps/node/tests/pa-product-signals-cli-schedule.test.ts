import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type AgentConfiguration } from '@nano/product-contracts';
import { createHostSchedule } from '../src/runtime-product-bridge.js';

describe('external CLI PA HostScheduler product-signal piggyback', () => {
  it('attaches piggyback_schedule <product-event-clues> and acks receipts after durable submission', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-cli-pa-schedule-clues-'));
    try {
      const paAgent: AgentConfiguration = {
        agentId: 'pa-cli',
        agentHome: join(home, 'agents', 'pa-cli'),
        workspace: join(home, 'workspace'),
        mode: 'global',
        mainRuntime: 'codex',
        model: 'gpt-5',
        modelProvider: 'openai',
        personal: {
          bindingId: 'b_cli',
          ownerId: 'o1',
          ownerDisplayName: 'Owner',
          conversationId: 'c_owner_dm',
        },
        toolAllowlist: ['send_message', 'crewden'],
      };
      const submissions: Array<{ content: Array<{ type: string; text: string }>; source: Record<string, unknown> }> = [];
      const acked: Array<{ object_key: string; signal_version: number }> = [];
      const cluesText = '<product-event-clues authority="none" delivery="piggyback_schedule" local_time="2026-12-31T09:00:00+08:00">\n- [team.join_requests] pending_count=2\n</product-event-clues>';

      const schedule = createHostSchedule({
        configuration: { agentHome: (id: string) => join(home, 'agents', id) } as any,
        agents: [paAgent],
        store: {
          lifecycle: { allowed: () => true },
          bindingFor: () => ({ sessionId: 's_pa_cli', conversationId: 'global:pa-cli' }),
          ownerTimezone: 'Asia/Shanghai',
        } as any,
        inbox: { isCliPausedDegraded: () => false } as any,
        home,
        catalog: {} as any,
        nodeRedaction: {} as any,
        reportError: (err) => { throw err; },
        stopping: () => false,
        recovering: () => false,
        hosts: {
          runtime: {
            availableFor: () => true,
            product: {
              request: vi.fn(async (_method: string, params: Record<string, unknown>) => {
                submissions.push(params as any);
                return { accepted: true, durable: true };
              }),
            },
          },
        } as any,
        product: {} as any,
        globalProduct: {
          heartbeatBinding: vi.fn(async () => ({ sessionId: 's_pa_cli', conversationId: 'global:pa-cli' })),
          collectProductClues: vi.fn(async (_agent: AgentConfiguration, delivery: string) => {
            expect(delivery).toBe('piggyback_schedule');
            return {
              text: cluesText,
              receipts: [{ object_key: 'team:join_requests', signal_version: 3 }],
            };
          }),
          ackProductClues: vi.fn(async (_agent: AgentConfiguration, receipts: Array<{ object_key: string; signal_version: number }>) => {
            acked.push(...receipts);
          }),
        } as any,
      });

      const created = await schedule.hostScheduler.create('pa-cli', 's_pa_cli', {
        title: '早间播报',
        prompt: '给主人做早间播报',
        rrule: 'DTSTART;TZID=Asia/Shanghai:20991231T090000\nRRULE:FREQ=DAILY;COUNT=1',
      });
      expect(created.id).toBeTruthy();

      await schedule.hostScheduler.tickDue(Date.parse('2099-12-31T01:01:00.000Z'));

      expect(submissions).toHaveLength(1);
      expect(submissions[0]!.content).toHaveLength(2);
      expect(submissions[0]!.content[0]!.text).toContain('[Scheduled reminder: 早间播报');
      expect(submissions[0]!.content[1]!.text).toBe(cluesText);
      expect(acked).toEqual([{ object_key: 'team:join_requests', signal_version: 3 }]);
      schedule.hostScheduler.stop();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
