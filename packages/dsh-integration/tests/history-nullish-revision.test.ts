import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it } from 'vitest';
import { NativeHistory } from '../src/history.js';

function createMemoryStorageDomain() {
  const tables = new Map<string, Map<string, any>>();
  const getTable = (name: string) => {
    let t = tables.get(name);
    if (!t) {
      t = new Map();
      tables.set(name, t);
    }
    return {
      get: (k: string) => t!.get(k),
      put: async (k: string, v: any) => {
        t!.set(k, v);
      },
    };
  };
  return { open: async () => ({ table: getTable, close: async () => {} }) };
}

describe('NativeHistory.configuration nullish revision guard', () => {
  it('returns desired configuration without crashing when both saved override and desired.revision are undefined', async () => {
    const ctx = new Context();
    ctx.provide('storageDomain', createMemoryStorageDomain() as any);
    const history = new NativeHistory(ctx, '/tmp/nano-history-nullish');
    try {
      const agent: any = {
        id: 'session-no-override',
        session: {
          header: { isSeeded: false, origin: 'main', cwd: '/tmp' },
        },
      };
      const desired: any = {
        agentId: 'agent_1',
        provider: 'fixture',
        model: 'test-model',
        revision: undefined,
      };
      const resolved = await history.configuration(agent, desired);
      expect(resolved).toEqual({
        agentId: 'agent_1',
        provider: 'fixture',
        model: 'test-model',
      });
    } finally {
      await ctx.fiber.dispose();
    }
  });
});
