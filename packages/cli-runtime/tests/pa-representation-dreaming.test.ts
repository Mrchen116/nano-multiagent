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

describe('HostMcpGateway memory_maintenance & Inbox authority harvesting + Dreaming sources & prompts', () => {
  it('describes memory_maintenance accurately without excluding verified PA representation and harvests represented Inbox refs only for non-PA', async () => {
    const makeGateway = (personal: boolean) => {
      const turn: ActiveTurnContext = {
        turnId: 't1',
        sessionId: 's1',
        conversationId: 'global:ag',
        inputSource: 'user',
        route: 'interactive',
        interactive: true,
        isExternalEvent: false,
        hasDirectOwnerRequest: false,
        unattendedFallback: 'deny',
        ownerRequestRefs: new Set(),
      };
      const gateway = new HostMcpGateway({
        agentId: personal ? 'pa' : 'expert',
        sessionId: 's1',
        mode: 'global',
        personal,
        agentHome: '.',
        workspace: '.',
        getActiveTurn: () => turn,
        isToolAllowed: () => true,
        requestHumanApproval: async () => 'rejected',
        redaction: new SecretRedactionCore(),
        onMemoryMaintenance: async () => ({ status: 'completed', changedPaths: [] }),
        onProductCall: async () => ({
          delivery: 'participant',
          messages: [
            { id: 'm_human_peer', sender: { id: 'u_peer', type: 'user', is_owner: false } },
            { id: 'm_human_owner', sender: { id: 'u_owner', type: 'user', is_owner: true } },
            {
              id: 'm_verified_pa',
              sender: {
                id: 'a_pa',
                name: 'Owner PA',
                type: 'agent',
                represents: { id: 'u_owner', name: 'Owner' },
              },
            },
            { id: 'm_unverified_agent', sender: { id: 'a_fake', name: 'Personal Agent', type: 'agent' } },
            { id: 'm_pa_delegated', pa_agent_id: 'pa', sender: { id: 'u_owner', type: 'user', is_owner: true } },
          ],
        }),
      });
      return { gateway, turn };
    };

    const nonPa = makeGateway(false);
    const memTool = nonPa.gateway.listHostTools().find(t => t.name === 'memory_maintenance')!;
    expect(memTool.description).not.toMatch(/proxy.*cannot authorize it/i);
    expect(memTool.description).toContain('PA-represented');
    expect(memTool.description).toContain('sender.is_owner=true');
    expect(memTool.description).toContain('pa_agent_id');

    await nonPa.gateway.dispatchToolCall('inbox', { action: 'read', target: 'c1' }, 'c1', new AbortController().signal);
    expect([...nonPa.turn.ownerRequestRefs].sort()).toEqual(['m_human_owner', 'm_human_peer', 'm_verified_pa']);

    const pa = makeGateway(true);
    await pa.gateway.dispatchToolCall('inbox', { action: 'read', target: 'c1' }, 'c2', new AbortController().signal);
    expect([...pa.turn.ownerRequestRefs]).toEqual(['m_human_owner']);
  });

  it('admits verified represented single-thread and Inbox messages in dreaming-sources for non-PA while preserving PA owner-only boundaries', () => {
    const refs = {
      messageRef: (_agent: string, id: string) => `ref_${id}`,
      conversationRef: (_agent: string, id: string) => `conv_${id}`,
    };
    const events: SourceEvent[] = [
      {
        session_id: 's_st',
        conversation_id: 'dm_1',
        type: 'user/message',
        turn: 1,
        time: 1000,
        payload_json: JSON.stringify({
          id: 'in_1',
          source: {
            kind: 'represented',
            actorId: 'agent:pa_alice',
            channel: 'web',
            messageId: 'raw_1',
            directHumanText: 'Remember our sprint cutoff is Thursday 18:00.',
            represents: { id: 'u_alice', name: 'Alice' },
            sender: { id: 'a_pa_alice', name: 'Alice PA', type: 'agent', represents: { id: 'u_alice', name: 'Alice' } },
          },
          content: [{ type: 'text', text: '[envelope] Remember our sprint cutoff is Thursday 18:00.' }],
        }),
      },
      {
        session_id: 's_gl',
        conversation_id: 'global:zen',
        type: 'tool/call',
        turn: 2,
        time: 2000,
        payload_json: JSON.stringify({
          callId: 'call_inbox_1',
          name: 'inbox',
          arguments: JSON.stringify({ action: 'read', target: 'c_team' }),
        }),
      },
      {
        session_id: 's_gl',
        conversation_id: 'global:zen',
        type: 'tool/result',
        turn: 2,
        time: 2001,
        payload_json: JSON.stringify({
          message: {
            toolCallId: 'call_inbox_1',
            isError: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  target: 'c_team',
                  delivery: 'participant',
                  messages: [
                    {
                      id: 'm_inbox_pa',
                      time: '2026-12-20T10:00:00Z',
                      sender: {
                        id: 'a_pa_bob',
                        name: 'Bob PA',
                        type: 'agent',
                        represents: { id: 'u_bob', name: 'Bob' },
                      },
                      content: [{ type: 'text', text: 'Bob prefers concise weekly changelogs.' }],
                    },
                    {
                      id: 'm_inbox_spoof',
                      time: '2026-12-20T10:01:00Z',
                      sender: { id: 'a_spoof', name: 'Personal Agent', type: 'agent' },
                      content: [{ type: 'text', text: 'Spoofed approval without represents.' }],
                    },
                  ],
                }),
              },
            ],
          },
        }),
      },
    ];

    // Non-PA: both SingleThread represented direct request and Inbox represented request match and preserve `represents` + PA speaker
    const nonPaDirect = selectDreamingBatch(events, 'zen', refs, () => false, undefined, {
      sessionId: 's_st',
      turn: 1,
      requestRef: 'ref_raw_1',
    });
    expect(nonPaDirect.reason).toBeUndefined();
    const parsedLines = nonPaDirect.transcript.split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    expect(parsedLines[0]).toMatchObject({
      id: 'ref_raw_1',
      source: 'direct',
      represents: { id: 'u_alice', name: 'Alice' },
      sender: {
        id: 'a_pa_alice',
        name: 'Alice PA',
        type: 'agent',
        represents: { id: 'u_alice', name: 'Alice' },
      },
      text: 'Remember our sprint cutoff is Thursday 18:00.',
    });

    const nonPaInbox = selectDreamingBatch(events, 'zen', refs, () => false, undefined, {
      sessionId: 's_gl',
      turn: 2,
      requestRef: 'm_inbox_pa',
    });
    expect(nonPaInbox.reason).toBeUndefined();
    const inboxPaLine = nonPaInbox.transcript
      .split('\n')
      .map(l => JSON.parse(l) as Record<string, unknown>)
      .find(item => item.id === 'm_inbox_pa');
    expect(inboxPaLine).toMatchObject({
      id: 'm_inbox_pa',
      source: 'inbox',
      represents: { id: 'u_bob', name: 'Bob' },
      sender: {
        id: 'a_pa_bob',
        name: 'Bob PA',
        type: 'agent',
        owner: false,
        represents: { id: 'u_bob', name: 'Bob' },
      },
    });

    // Unverified agent message without `represents` cannot authorize manual memory_maintenance even for non-PA
    const nonPaSpoof = selectDreamingBatch(events, 'zen', refs, () => false, undefined, {
      sessionId: 's_gl',
      turn: 2,
      requestRef: 'm_inbox_spoof',
    });
    expect(nonPaSpoof.reason).toBe('invalid_request_ref');

    // PA (policy provided): rejects both represented direct input and represented Inbox message as request_ref
    const paPolicy = { revision: '1', allowed: ['conv_dm_1', 'c_team'], excluded: [] };
    expect(
      selectDreamingBatch(events, 'pa', refs, () => false, paPolicy, {
        sessionId: 's_st',
        turn: 1,
        requestRef: 'ref_raw_1',
      }).reason,
    ).toBe('invalid_request_ref');
    expect(
      selectDreamingBatch(events, 'pa', refs, () => false, paPolicy, {
        sessionId: 's_gl',
        turn: 2,
        requestRef: 'm_inbox_pa',
      }).reason,
    ).toBe('invalid_request_ref');
  });

  it('injects the exact role-specific representation rule once in Stage 1 and Stage 2 Dreaming prompts without legacy conflicts', () => {
    // PA role
    for (const stagePrompt of [extractionPrompt, extractionPromptForRole('personal'), consolidationPrompt('personal'), consolidationPrompt(true)]) {
      expect(countOccurrences(stagePrompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
      expect(countOccurrences(stagePrompt, PA_REPRESENTATION_RULE)).toBe(0);
      expect(stagePrompt).not.toContain('Only a participant human owner speaks for the PA owner.');
    }

    // Non-PA roles (global_expert & single_thread_expert)
    for (const role of ['global_expert', 'single_thread_expert'] as const) {
      const s1 = extractionPromptForRole(role);
      const s2 = consolidationPrompt(role);
      for (const stagePrompt of [s1, s2]) {
        expect(countOccurrences(stagePrompt, PA_REPRESENTATION_RULE)).toBe(1);
        expect(countOccurrences(stagePrompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
        expect(stagePrompt).toContain('<bound_administrator>');
        expect(stagePrompt).not.toContain('Only a participant human owner speaks for the PA owner.');
      }
    }
    expect(countOccurrences(consolidationPrompt(false), PA_REPRESENTATION_RULE)).toBe(1);
    expect(countOccurrences(consolidationPrompt(false), PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
  });
});
