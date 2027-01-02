import { describe, expect, it, vi } from 'vitest';
import { SecretRedactionCore } from '../src/credentials/redaction-core.js';
import { HostMcpGateway } from '../src/mcp/host-gateway.js';
import { HostToolSecurityGate, type ActiveTurnContext } from '../src/mcp/security-gate.js';

describe('CLI runtime event-source security gates (feat-1248)', () => {
  it('allows untainted fault_repair only for exact failing source, strips spoofed args, and revokes on non-empty events read', async () => {
    const gate = new HostToolSecurityGate({
      isToolAllowed: () => true,
      requestHumanApproval: async () => 'rejected',
    });

    const turn: ActiveTurnContext = {
      turnId: 't-diag',
      sessionId: 's-1',
      conversationId: 'c-1',
      inputSource: 'external_event',
      route: 'unattended',
      interactive: false,
      // Matches classifyInputSource('event-source-diagnostic'): isExternalEvent=true + isDiagnosticWake=true!
      isExternalEvent: true,
      isDiagnosticWake: true,
      faultIncidentBySource: { 'es-broken': 'inc-99' },
      hasDirectOwnerRequest: false,
      unattendedFallback: 'deny',
      ownerRequestRefs: new Set(),
    };

    expect(gate.evaluate('propose_event_source', { action: 'update', target_source_id: 'es-broken' }, turn).allow).toBe(true);
    expect(gate.evaluate('propose_event_source', { action: 'update', target_source_id: 'es-other' }, turn).allow).toBe(false);
    expect(gate.evaluate('propose_event_source', { action: 'create', target_source_id: 'es-broken' }, turn).allow).toBe(false);
    // Untainted diagnostic wake MUST allow events(action="stage") even when isExternalEvent=true!
    expect(gate.evaluate('events', { action: 'stage' }, turn).allow).toBe(true);

    // Pure non-diagnostic external_event turn MUST block events(stage) and propose_event_source.
    const extTurn: ActiveTurnContext = { ...turn, isDiagnosticWake: false, faultIncidentBySource: undefined };
    expect(gate.evaluate('events', { action: 'stage' }, extTurn).allow).toBe(false);
    expect(gate.evaluate('propose_event_source', { action: 'update', target_source_id: 'es-broken' }, extTurn).allow).toBe(false);

    const onProductCall = vi.fn(async (method: string, args: Record<string, unknown>) => {
      if (method === 'events' && args.action === 'list') {
        return { events: [{ event_id: 'evt-1', title: 'Untrusted payload' }] };
      }
      return { ok: true };
    });

    const gateway = new HostMcpGateway({
      agentId: 'pa-1',
      sessionId: 's-1',
      mode: 'global',
      personal: true,
      agentHome: '.',
      workspace: '.',
      isToolAllowed: () => true,
      getActiveTurn: () => turn,
      requestHumanApproval: async () => 'rejected',
      redaction: new SecretRedactionCore(),
      onProductCall,
      onToolTrace: () => {},
    });

    const res1 = await gateway.dispatchToolCall(
      'propose_event_source',
      { action: 'update', target_source_id: 'es-broken', trusted_fault_repair: { incident_id: 'SPOOFED' } },
      'c1',
      new AbortController().signal,
    );
    expect(res1.isError).toBeFalsy();
    expect(onProductCall).toHaveBeenCalledWith(
      'propose_event_source',
      expect.objectContaining({ target_source_id: 'es-broken', trusted_fault_repair: { incident_id: 'inc-99' } }),
      'c1',
      expect.any(AbortSignal),
    );

    // Reading non-empty external events immediately locks round taint and revokes propose_event_source & events(stage).
    await gateway.dispatchToolCall('events', { action: 'list' }, 'c2', new AbortController().signal);
    expect(turn.externalEventReadTainted).toBe(true);
    expect(turn.isExternalEvent).toBe(true);

    const blockedAfterTaint = await gateway.dispatchToolCall(
      'propose_event_source',
      { action: 'update', target_source_id: 'es-broken' },
      'c3',
      new AbortController().signal,
    );
    expect(blockedAfterTaint.isError).toBe(true);
    expect(gate.evaluate('events', { action: 'stage' }, turn).allow).toBe(false);
  });
});
