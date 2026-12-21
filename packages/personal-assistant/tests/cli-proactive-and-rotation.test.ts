import { describe, expect, it } from 'vitest';
import { NodeStore, isProactivePlanningEnabled, renderProactiveNightlyWake } from '../src/index.js';

describe('External CLI proactive nightly handoff and NodeStore session rotation', () => {
  it('atomically rotates NodeStore session bindings per conversation while keeping historical lookup intact', () => {
    const store = new NodeStore(':memory:', 'owner-1');
    try {
      const b1 = store.bind({ agentId: 'st-1', conversationId: 'dm-1', sessionId: 'old-1', ownerId: 'owner-1', cwd: '/tmp', revision: '1' });
      store.bind({ agentId: 'st-1', conversationId: 'dm-2', sessionId: 'old-2', ownerId: 'owner-1', cwd: '/tmp', revision: '1' });
      store.markCanonical(b1);

      const rotated = store.rotateAgentSessions('st-1', '2');
      expect(rotated).toHaveLength(2);
      expect(store.bindingFor('st-1', 'dm-1')?.sessionId).not.toBe('old-1');
      expect(store.bindingFor('st-1', 'dm-2')?.sessionId).not.toBe('old-2');
      expect(store.canonical('st-1')?.sessionId).toBe(store.bindingFor('st-1', 'dm-1')?.sessionId);
      expect(store.bindingForSession('old-1')?.conversationId).toBe('history:old-1');
      expect(store.bindings('st-1').find(b => b.sessionId === 'old-1')?.conversationId).toBe('history:old-1');

      // Second runtime switch only rotates the 2 currently active bindings and never re-rotates retired history rows.
      const rotatedAgain = store.rotateAgentSessions('st-1', '3');
      expect(rotatedAgain).toHaveLength(2);
      expect(rotatedAgain.map(r => r.oldBinding.sessionId)).not.toContain('old-1');
      expect(store.bindings('st-1').filter(b => b.conversationId.startsWith('history:'))).toHaveLength(4);
    } finally {
      store.close();
    }
  });

  it('branches nightly proactive wake between DSH notes and external CLI <agentHome>/proactive/', () => {
    const dshPrompt = renderProactiveNightlyWake({
      localTime: '2026-07-01T03:30:00+08:00',
      quietMinutes: 45,
      quietHours: true,
      personal: true,
      mainRuntime: 'dsh',
    });
    expect(dshPrompt).toContain('in notes under [Pending Morning Brief]');
    expect(dshPrompt).not.toContain('pending-morning-brief.md');

    const cliPaPrompt = renderProactiveNightlyWake({
      localTime: '2026-07-01T03:30:00+08:00',
      quietMinutes: 45,
      quietHours: true,
      personal: true,
      mainRuntime: 'codex',
      agentHome: '/home/pa',
    });
    expect(cliPaPrompt).toContain('/home/pa/proactive/pending-morning-brief.md');
    expect(cliPaPrompt).toContain('do NOT write into memory/');

    const cliGlobalPrompt = renderProactiveNightlyWake({
      localTime: '2026-07-01T03:30:00+08:00',
      quietMinutes: 45,
      quietHours: true,
      personal: false,
      mainRuntime: 'claude',
      agentHome: '/home/g1',
    });
    expect(cliGlobalPrompt).toContain('/home/g1/proactive/pending-handoff-<target>.md');
    expect(cliGlobalPrompt).toContain('do NOT write into memory/');

    const winPaPrompt = renderProactiveNightlyWake({
      localTime: '2026-07-01T03:30:00+08:00',
      quietMinutes: 45,
      quietHours: true,
      personal: true,
      mainRuntime: 'codex',
      agentHome: 'C:\\Users\\alice\\.nanoassistant\\agents\\pa',
    });
    expect(winPaPrompt).toContain('C:\\Users\\alice\\.nanoassistant\\agents\\pa\\proactive\\pending-morning-brief.md');
    expect(winPaPrompt).not.toContain('agents\\pa/proactive');

    const winGlobalPrompt = renderProactiveNightlyWake({
      localTime: '2026-07-01T03:30:00+08:00',
      quietMinutes: 45,
      quietHours: true,
      personal: false,
      mainRuntime: 'antigravity',
      agentHome: 'D:\\NanoData\\agents\\eng-1',
    });
    expect(winGlobalPrompt).toContain('D:\\NanoData\\agents\\eng-1\\proactive\\pending-handoff-<target>.md');
    expect(winGlobalPrompt).not.toContain('eng-1/proactive');

    expect(
      isProactivePlanningEnabled({
        agentId: 'pa-cli',
        revision: '1',
        workspace: '/tmp',
        mode: 'global',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        personal: { bindingId: 'pa-cli', ownerId: 'owner-1', conversationId: 'dm', epoch: 1 },
        features: { proactive_planning: true, task_graph: true },
      }),
    ).toBe(true);
  });
});
