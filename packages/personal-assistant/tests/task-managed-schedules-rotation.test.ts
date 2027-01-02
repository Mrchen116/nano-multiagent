import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NodeStore } from '../src/store.js';

describe('NodeStore task_managed_schedules rotation across SingleThread /new and sibling conversations', () => {
  it('rebinds both active and /new-retained reset sessions per conversation without clobbering siblings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-managed-rot-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const now = new Date().toISOString();

    // conv-1 starts at s1-old, user runs /new -> s1-active (s1-old retained as history:s1-old for conv-1)
    const oldBinding = { sessionId: 's1-old', agentId: 'a', conversationId: 'conv-1', ownerId: 'owner-1', cwd: '/w', revision: '1' };
    const activeBinding = { ...oldBinding, sessionId: 's1-active' };
    store.bind(oldBinding);
    store.reset(oldBinding, activeBinding, 'cmd-new-1');
    // conv-2 is a sibling conversation at s2-active
    store.bind({ sessionId: 's2-active', agentId: 'a', conversationId: 'conv-2', ownerId: 'owner-1', cwd: '/w', revision: '1' });

    store.saveManagedSchedule({
      scheduleId: 'sched-reset',
      agentId: 'a',
      sessionId: 's1-old',
      conversationId: 'conv-1',
      graphId: 'g1',
      nodeId: 'n1',
      createdAt: now,
      updatedAt: now,
    });
    store.saveManagedSchedule({
      scheduleId: 'sched-active',
      agentId: 'a',
      sessionId: 's1-active',
      conversationId: 'conv-1',
      graphId: 'g1',
      nodeId: 'n2',
      createdAt: now,
      updatedAt: now,
    });
    store.saveManagedSchedule({
      scheduleId: 'sched-sibling',
      agentId: 'a',
      sessionId: 's2-active',
      conversationId: 'conv-2',
      graphId: 'g2',
      nodeId: 'n1',
      createdAt: now,
      updatedAt: now,
    });

    const ids = ['s1-new', 's2-new'];
    const rotated = store.rotateAgentSessions('a', '2', () => ids.shift()!);
    const c1 = rotated.find(r => r.conversationId === 'conv-1')!;
    const c2 = rotated.find(r => r.conversationId === 'conv-2')!;
    expect(c1.retiredResetSessionIds).toEqual(['s1-old']);
    expect(c2.retiredResetSessionIds).toEqual([]);

    expect(store.managedScheduleById('a', 'sched-reset')?.sessionId).toBe(c1.newBinding.sessionId);
    expect(store.managedScheduleById('a', 'sched-active')?.sessionId).toBe(c1.newBinding.sessionId);
    expect(store.managedScheduleById('a', 'sched-sibling')?.sessionId).toBe(c2.newBinding.sessionId);
    expect(c1.newBinding.sessionId).not.toBe(c2.newBinding.sessionId);

    store.close();
  });
});
