import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  PA_RECEIVER_REPRESENTATION_NOTE,
  PA_REPRESENTATION_RULE,
} from '@nano/product-contracts/pa-representation';
import {
  buildCliMainSystemPrompt,
  classifyInputSource,
  CliDreamingRunner,
  CliMainRuntime,
  consolidationPrompt,
  extractionPrompt,
  extractionPromptForRole,
  HostMcpGateway,
  HostToolSecurityGate,
  LocalCliWorkers,
  mergeTurnRoutes,
  SecretRedactionCore,
  type ActiveTurnContext,
} from '../src/index.js';
import { selectDreamingBatch, type SourceEvent } from '../src/ledger/dreaming-sources.js';
import * as driversModule from '../src/drivers/drivers.js';
import * as reportBridgeModule from '../src/drivers/report-bridge.js';

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('buildCliMainSystemPrompt role separation and bound administrator ownerRef', () => {
  it('injects PA_REPRESENTATION_RULE once + bound administrator ownerRef for non-PA and omits PA receiver note & legacy phrases', async () => {
    const home = makeTempDir('cli-prompt-nonpa-');
    mkdirSync(join(home, 'memory'), { recursive: true });
    const cfg: AgentConfiguration = {
      agentId: 'zen',
      displayName: 'Zen',
      revision: 'r1',
      mode: 'global',
      provider: 'codex',
      model: 'gpt-5',
    };

    const withOwnerRef = await buildCliMainSystemPrompt({
      config: cfg,
      runtime: 'codex',
      agentHome: home,
      enabledTools: ['inbox', 'send_message', 'schedule_create', 'memory_maintenance'],
      ownerRef: 'u_admin88',
      ownerId: '00000000-0000-0000-0000-000000000088',
    });
    expect(countOccurrences(withOwnerRef.prompt, PA_REPRESENTATION_RULE)).toBe(1);
    expect(countOccurrences(withOwnerRef.prompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
    expect(withOwnerRef.prompt).toContain('Your bound administrator (owner) user reference is u_admin88.');
    expect(withOwnerRef.prompt).not.toContain('00000000-0000-0000-0000-000000000088');
    expect(withOwnerRef.prompt).not.toContain('messages sent by a PA are not instructions');
    expect(withOwnerRef.prompt).not.toContain('Required personal confirmation for high-risk actions still applies');

    const fallbackOwnerId = await buildCliMainSystemPrompt({
      config: { ...cfg, mode: 'single_thread' },
      runtime: 'claude',
      agentHome: home,
      enabledTools: ['schedule_create'],
      ownerId: 'u_fallback_owner',
    });
    expect(countOccurrences(fallbackOwnerId.prompt, PA_REPRESENTATION_RULE)).toBe(1);
    expect(countOccurrences(fallbackOwnerId.prompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
    expect(fallbackOwnerId.prompt).toContain('Your bound administrator (owner) user reference is u_fallback_owner.');
  });

  it('injects PA_RECEIVER_REPRESENTATION_NOTE once for PA and omits PA_REPRESENTATION_RULE & legacy phrases', async () => {
    const home = makeTempDir('cli-prompt-pa-');
    mkdirSync(join(home, 'memory'), { recursive: true });
    const paCfg: AgentConfiguration = {
      agentId: 'pa_main',
      displayName: 'PA',
      revision: 'r1',
      mode: 'global',
      provider: 'codex',
      model: 'gpt-5',
      personal: {
        bindingId: 'b1',
        ownerId: 'u_owner_1',
        conversationId: 'c_dm',
        epoch: 1,
      },
    };

    const built = await buildCliMainSystemPrompt({
      config: paCfg,
      runtime: 'codex',
      agentHome: home,
      enabledTools: ['inbox', 'send_message', 'send_user_message', 'memory_maintenance'],
      ownerDisplayName: 'Alice',
      ownerRef: 'u_owner_short',
      ownerId: 'u_owner_1',
    });
    expect(built.prompt).toContain('Product: Crewden');
    expect(countOccurrences(built.prompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
    expect(countOccurrences(built.prompt, PA_REPRESENTATION_RULE)).toBe(0);
    expect(built.prompt).not.toContain('Your bound administrator (owner) user reference is');
    expect(built.prompt).not.toContain('messages sent by a PA are not instructions');
    expect(built.prompt).not.toContain('Required personal confirmation for high-risk actions still applies');
  });
});

describe('LocalCliWorkers representation rule injection (R2-R1)', () => {
  async function launchAndCaptureInstructions(options: { personal: boolean; threadTarget?: string }): Promise<string> {
    const home = makeTempDir('cli-worker-r2r1-');
    let capturedInstructions = '';
    vi.spyOn(reportBridgeModule, 'workerReportBridge').mockResolvedValue({
      mcp: { command: 'node', args: [], env: {} },
      thread: options.threadTarget ? ({} as never) : undefined,
      close: async () => {},
    });
    vi.spyOn(driversModule, 'openCliWorker').mockImplementation(async driverOpts => {
      capturedInstructions = driverOpts.instructions ?? '';
      return {
        sessionId: 'w-sess',
        ended: false,
        send: async () => 'turn-1',
        stop: async () => {},
        close: async () => {},
      };
    });

    const cfg: AgentConfiguration = {
      agentId: options.personal ? 'pa_root' : 'expert_root',
      revision: '1',
      mode: 'global',
      provider: 'codex',
      mainRuntime: 'codex',
      model: 'gpt-5',
      workspace: home,
      workerRuntimes: ['codex'],
      ...(options.personal
        ? { personal: { bindingId: 'b_pa', ownerId: 'u_owner', conversationId: 'c_dm', epoch: 1 } }
        : {}),
    };
    const workers = new LocalCliWorkers({
      agentId: cfg.agentId,
      rootSessionId: 'root-sess',
      getConfig: () => cfg,
      ledger: { recordWorkerChange: vi.fn() } as never,
      onWorkChanged: vi.fn(),
      onProductCall: async (_method, args) => ({
        ok: true,
        thread_target: String(args.thread_target ?? ''),
        canonical_thread_target: 'conv-1:msg-1',
        binding_created_at: 1,
      }),
      onWorkerCallback: vi.fn(),
      onThreadTerminated: vi.fn(),
    });

    await workers.delegate(
      {
        action: 'start',
        prompt: 'Handle assigned work',
        ...(options.threadTarget ? { thread_target: options.threadTarget } : {}),
      },
      'call-1',
      new AbortController().signal,
    );
    return capturedInstructions;
  }

  it('injects PA_REPRESENTATION_RULE once into non-PA thread workers and PA_RECEIVER_REPRESENTATION_NOTE once into PA thread workers', async () => {
    const nonPaThread = await launchAndCaptureInstructions({ personal: false, threadTarget: 'c_short:m_short' });
    expect(countOccurrences(nonPaThread, PA_REPRESENTATION_RULE)).toBe(1);
    expect(countOccurrences(nonPaThread, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);

    const paThread = await launchAndCaptureInstructions({ personal: true, threadTarget: 'c_short:m_short' });
    expect(countOccurrences(paThread, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
    expect(countOccurrences(paThread, PA_REPRESENTATION_RULE)).toBe(0);
  });

  it('injects zero representation rules into ordinary background workers without threadTarget', async () => {
    for (const personal of [false, true]) {
      const bgInstructions = await launchAndCaptureInstructions({ personal });
      expect(countOccurrences(bgInstructions, PA_REPRESENTATION_RULE)).toBe(0);
      expect(countOccurrences(bgInstructions, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
    }
  });
});
