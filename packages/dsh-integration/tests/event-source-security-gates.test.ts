import { describe, expect, it } from 'vitest';
import { ApprovalSources } from '../src/policy/sources.js';

function fakeAgent(id: string, turnSeq: number) {
  return {
    id,
    session: { snapshotEvents: () => [{ type: 'turn/start', seq: turnSeq }] },
  } as never;
}

describe('DSH integration event-source taint & security gates (feat-1248)', () => {
  it('propagates turn external-event taint into ApprovalSources for current turn only', () => {
    const sources = new ApprovalSources();
    expect(sources.isExternalEventTainted(fakeAgent('agent-1', 10))).toBe(false);

    sources.markExternalEventTaint('agent-1', 10);
    expect(sources.isExternalEventTainted(fakeAgent('agent-1', 10))).toBe(true);
    // Different turn sequence is not tainted by an earlier turn.
    expect(sources.isExternalEventTainted(fakeAgent('agent-1', 11))).toBe(false);
    // Different agent is isolated.
    expect(sources.isExternalEventTainted(fakeAgent('agent-2', 10))).toBe(false);
  });
});
