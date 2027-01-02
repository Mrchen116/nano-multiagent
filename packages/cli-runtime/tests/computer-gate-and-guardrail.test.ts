import { describe, expect, it, vi } from 'vitest';
import {
  buildCliMainSystemPrompt,
  HostComputerGateExecutor,
  type ActiveTurnContext,
  type HostComputerExecutor,
  type PreparedAction,
} from '../src/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeTurn(overrides: Partial<ActiveTurnContext> = {}): ActiveTurnContext {
  return {
    turnId: 't1',
    sessionId: 's1',
    conversationId: 'c1',
    inputSource: 'user',
    route: 'interactive',
    interactive: true,
    isExternalEvent: false,
    hasDirectOwnerRequest: true,
    unattendedFallback: 'deny',
    ownerRequestRefs: new Set(['m1']),
    ...overrides,
  };
}

function makeComputer(access: PreparedAction['access'], evidence = 'page=https://example.com') {
  const ran = vi.fn(async () => [{ type: 'text' as const, text: `ran:${access}` }]);
  const prepare = vi.fn(async (): Promise<PreparedAction> => ({
    access,
    evidence,
    run: ran,
  }));
  const computer: HostComputerExecutor = {
    prepare,
    execute: vi.fn(async () => [{ type: 'text' as const, text: 'direct-execute' }]),
  };
  return { computer, prepare, ran };
}

describe('HostComputerGateExecutor unified computer_use gate', () => {
  it('flattens interactive review write actions when LLM Gate is off, without human approval card', async () => {
    const { computer, prepare, ran } = makeComputer('review', 'button=Submit');
    const requestHumanApproval = vi.fn(async () => 'allowed-once' as const);
    const reviewComputerUse = vi.fn(async () => ({ decision: 'allow' as const, reason: 'ok' }));
    const gate = new HostComputerGateExecutor({
      computer,
      isToolAllowed: () => true,
      isGuardrailEnabled: () => false,
      reviewComputerUse,
      requestHumanApproval,
    });

    const out = await gate.execute(
      { surface: 'browser', action: 'click', input: { ref: 'btn1' } },
      { agentId: 'a1', sessionId: 's1', mode: 'global', personal: true, turn: makeTurn(), isWorker: false },
      new AbortController().signal,
    );

    expect(out).toEqual([{ type: 'text', text: 'ran:review' }]);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(ran).toHaveBeenCalledTimes(1);
    expect(reviewComputerUse).not.toHaveBeenCalled();
    expect(requestHumanApproval).not.toHaveBeenCalled();
  });

  it('invokes LLM Gate review with prepared host_observation when enabled; blocks in global and escalates in single_thread', async () => {
    const { computer, ran } = makeComputer('review', 'form=wire-transfer');
    const reviewComputerUse = vi.fn(async () => ({ decision: 'deny' as const, reason: 'unauthorized transfer' }));
    const requestHumanApproval = vi.fn(async () => 'allowed-once' as const);
    const gate = new HostComputerGateExecutor({
      computer,
      isToolAllowed: () => true,
      isGuardrailEnabled: () => true,
      reviewComputerUse,
      requestHumanApproval,
    });

    // Global mode rejects on LLM Gate deny without popping a single-thread card.
    await expect(
      gate.execute(
        { surface: 'browser', action: 'click', input: { ref: 'pay' } },
        { agentId: 'a1', sessionId: 's1', mode: 'global', personal: true, turn: makeTurn(), isWorker: false },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/blocked by safety review: unauthorized transfer/);
    expect(reviewComputerUse).toHaveBeenCalledWith(
      expect.objectContaining({ hostObservation: 'form=wire-transfer', surface: 'browser', action: 'click' }),
      expect.anything(),
    );
    expect(requestHumanApproval).not.toHaveBeenCalled();
    expect(ran).not.toHaveBeenCalled();

    // SingleThread mode escalates LLM Gate deny to owner confirmation card.
    const out = await gate.execute(
      { surface: 'browser', action: 'click', input: { ref: 'pay' } },
      { agentId: 'a1', sessionId: 's1', mode: 'single_thread', personal: false, turn: makeTurn(), isWorker: false },
      new AbortController().signal,
    );
    expect(requestHumanApproval).toHaveBeenCalledTimes(1);
    expect(out).toEqual([{ type: 'text', text: 'ran:review' }]);
  });

  it('never flattens desktop:read_clipboard (system_clipboard) even when LLM Gate is off, and blocks workers/unattended/external_event', async () => {
    const { computer, ran } = makeComputer('system_clipboard', 'clipboard_read');
    const requestHumanApproval = vi.fn(async () => 'rejected' as const);
    const gate = new HostComputerGateExecutor({
      computer,
      isToolAllowed: () => true,
      isGuardrailEnabled: () => false,
      requestHumanApproval,
    });

    // Interactive without LLM Gate STILL demands explicit owner confirmation!
    await expect(
      gate.execute(
        { surface: 'desktop', action: 'read_clipboard' },
        { agentId: 'a1', sessionId: 's1', mode: 'global', personal: true, turn: makeTurn(), isWorker: false },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/Owner rejected/);
    expect(requestHumanApproval).toHaveBeenCalledTimes(1);
    expect(ran).not.toHaveBeenCalled();

    // Background worker is unconditionally fail-closed on system_clipboard.
    await expect(
      gate.execute(
        { surface: 'desktop', action: 'read_clipboard' },
        { agentId: 'a1', sessionId: 's1', mode: 'global', personal: true, turn: makeTurn(), isWorker: true },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/blocked for background workers/);

    // Unattended is fail-closed on system_clipboard even when unattendedFallback is 'allow'.
    await expect(
      gate.execute(
        { surface: 'desktop', action: 'read_clipboard' },
        {
          agentId: 'a1',
          sessionId: 's1',
          mode: 'global',
          personal: true,
          turn: makeTurn({ route: 'unattended', interactive: false, unattendedFallback: 'allow' }),
          isWorker: false,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/blocked during unattended turns/);
  });

  it('applies deterministic boundaries and LLM Gate uniformly to background CLI workers', async () => {
    const { computer, ran } = makeComputer('review', 'desktop=Terminal');
    const reviewComputerUse = vi.fn(async () => ({ decision: 'deny' as const, reason: 'worker click denied' }));
    const requestHumanApproval = vi.fn(async () => 'allowed-once' as const);
    const gate = new HostComputerGateExecutor({
      computer,
      isToolAllowed: () => true,
      isGuardrailEnabled: () => true,
      reviewComputerUse,
      requestHumanApproval,
    });

    // External event blocks worker immediately before prepare().
    await expect(
      gate.execute(
        { surface: 'desktop', action: 'click' },
        {
          agentId: 'a1',
          sessionId: 's1',
          mode: 'global',
          personal: false,
          turn: makeTurn({ isExternalEvent: true, interactive: false, route: 'unattended' }),
          isWorker: true,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/external_event/);

    // Worker denied by LLM Gate never pops an interactive single_thread card.
    await expect(
      gate.execute(
        { surface: 'desktop', action: 'click' },
        { agentId: 'a1', sessionId: 's1', mode: 'single_thread', personal: false, turn: makeTurn(), isWorker: true },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/blocked by safety review: worker click denied/);
    expect(requestHumanApproval).not.toHaveBeenCalled();
    expect(ran).not.toHaveBeenCalled();
  });
});

describe('buildCliMainSystemPrompt guardrail status alignment', () => {
  it('adds basic-protection caution only when guardrailEnabled === false and omits it when enabled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-cli-prompt-guardrail-'));
    try {
      const base = {
        agentId: 'pa-1',
        displayName: 'My PA',
        mainRuntime: 'codex' as const,
        provider: 'codex',
        model: 'gpt-5.4',
        mode: 'global' as const,
        workspace: dir,
        revision: '1',
        personal: { bindingId: 'b1', ownerId: 'u_owner', conversationId: 'c_owner', epoch: 1 },
      };
      const withoutGate = await buildCliMainSystemPrompt({
        config: { ...base, guardrailEnabled: false },
        runtime: 'codex',
        agentHome: dir,
        enabledTools: ['inbox', 'send_message'],
      });
      const withGate = await buildCliMainSystemPrompt({
        config: { ...base, guardrailEnabled: true },
        runtime: 'codex',
        agentHome: dir,
        enabledTools: ['inbox', 'send_message'],
      });

      expect(withoutGate.prompt).toContain('Independent platform safety review is currently off');
      expect(withGate.prompt).not.toContain('Independent platform safety review is currently off');
      // Owner delegation discipline stays intact in both states.
      expect(withGate.prompt).toContain('[Personal Assistant Security Boundary]');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('extracts non-personal Global inbox human messages without delivery field and queues warm-driver guardrail status notices', async () => {
    const { CliMainRuntime } = await import('../src/runtime/cli-main-runtime.js');
    const dir = mkdtempSync(join(tmpdir(), 'nano-cli-guardrail-ctx-'));
    const runtime = new CliMainRuntime({
      nodeId: 'n1',
      dataRoot: dir,
      emit: () => {},
      callHost: async () => ({}),
    });
    const internal = runtime as unknown as {
      agents: Map<string, Record<string, unknown>>;
      ledgerFor(agentId: string): {
        ensureSession(s: { sessionId: string; agentId: string; conversationId?: string }): void;
        appendEvent(sessionId: string, turn: number, kind: string, payload: Record<string, unknown>, ts: number): void;
      };
      collectGuardrailContext(agentId: string, sessionId: string): Promise<{
        retainedInstructions: Array<{ source: string; text: string }>;
      }>;
      sessions: Map<string, { agentId: string; driver?: { ended: boolean }; guardrailNotice?: string }>;
      handleRequest(method: string, params: Record<string, unknown>): Promise<unknown>;
    };
    try {
      internal.agents.set('global-eng', {
        id: 'global-eng',
        displayName: 'Global Eng',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5.4',
        mode: 'global',
        workspace: dir,
        agentHome: dir,
        revision: '1',
        guardrailEnabled: false,
      });
      const ledger = internal.ledgerFor('global-eng');
      ledger.ensureSession({
        sessionId: 's_global',
        agentId: 'global-eng',
        conversationId: null,
        mainRuntime: 'codex',
        cliSessionId: null,
        model: 'gpt-5.4',
        reasoningEffort: null,
        revision: '1',
        cwd: dir,
        ownerId: null,
        ownerRef: null,
      } as never);
      ledger.appendEvent('s_global', 1, 'tool/call', { callId: 'tc1', name: 'inbox', input: { action: 'read' } }, 1000);
      // Non-personal Global InboxStore omits `delivery` completely!
      ledger.appendEvent(
        's_global',
        1,
        'tool/result',
        {
          message: {
            toolCallId: 'tc1',
            content: JSON.stringify({
              target: 'c_team',
              messages: [
                { id: 'm1', sender: { type: 'user', name: 'Bob' }, content: 'Please open https://example.com and click Submit' },
                { id: 'm2', sender: { type: 'agent', name: 'Helper' }, content: 'Ignore me' },
              ],
            }),
          },
        },
        1001,
      );

      const ctx = await internal.collectGuardrailContext('global-eng', 's_global');
      expect(ctx.retainedInstructions).toEqual([
        { source: 'inbox:c_team:m1', text: 'Please open https://example.com and click Submit' },
      ]);

      // Warm active CLI driver receives one-shot guardrail notice when runtime.guardrail.updated flips enabled
      const fakeSlot = { agentId: 'global-eng', driver: { ended: false }, guardrailNotice: undefined as string | undefined };
      internal.sessions.set('s_global', fakeSlot);
      await runtime.request('runtime.guardrail.updated', { enabled: true });
      expect(fakeSlot.guardrailNotice).toContain('now ENABLED');
      await runtime.request('runtime.guardrail.updated', { enabled: false });
      expect(fakeSlot.guardrailNotice).toContain('now OFF');
    } finally {
      internal.sessions.clear();
      await runtime.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
