import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  hasActiveComputerUseAgent,
  scheduleDesktopControlBootRecovery,
} from '../src/desktop-control-recovery.js';

function fakeAgent(agentId: string, computerUse: boolean): AgentConfiguration {
  return {
    agentId,
    displayName: agentId,
    features: { computer_use: computerUse },
  } as unknown as AgentConfiguration;
}

describe('desktop-control-recovery', () => {
  it('only treats non-disabled agents with computer_use=true as active', () => {
    const store = {
      lifecycle: {
        snapshot: (id: string) => (id === 'disabled-agent' ? { desired: 'disabled' } : { desired: 'enabled' }),
      },
    } as never;

    expect(hasActiveComputerUseAgent([fakeAgent('disabled-agent', true)], store)).toBe(false);
    expect(hasActiveComputerUseAgent([fakeAgent('no-cu', false)], store)).toBe(false);
    expect(hasActiveComputerUseAgent([fakeAgent('disabled-agent', true), fakeAgent('active-agent', true)], store)).toBe(
      true,
    );
  });

  const itDarwin = process.platform === 'darwin' ? it : it.skip;

  itDarwin('does not auto-start driver on boot when no active computer_use agent exists', () => {
    const ensureDriver = vi.fn();
    const store = {
      lifecycle: { snapshot: () => ({ desired: 'disabled' }) },
    } as never;

    const cancel = scheduleDesktopControlBootRecovery({
      agents: [fakeAgent('agent-a', true)],
      store,
      stopping: () => false,
      reportError: vi.fn(),
      ensureDriver,
    });
    cancel();
    expect(ensureDriver).not.toHaveBeenCalled();
  });

  itDarwin('retries once when first boot-time ensure fails and stops after recovery', async () => {
    let calls = 0;
    const ensureDriver = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          status: { platform: 'darwin' as const, available: false, state: 'start_failed' as const },
          recovered: false,
        };
      }
      return {
        status: {
          platform: 'darwin' as const,
          available: true,
          state: 'ready' as const,
          accessibility: true,
          screen_recording: true,
        },
        recovered: true,
      };
    });
    const store = {
      lifecycle: { snapshot: () => ({ desired: 'enabled' }) },
    } as never;

    const cancel = scheduleDesktopControlBootRecovery({
      agents: [fakeAgent('agent-a', true)],
      store,
      stopping: () => false,
      reportError: vi.fn(),
      ensureDriver,
      retryDelayMs: 20,
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    cancel();
    expect(ensureDriver).toHaveBeenCalledTimes(2);
  });
});
