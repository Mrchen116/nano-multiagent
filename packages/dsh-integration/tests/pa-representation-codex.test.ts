import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { approvalDefaults } from '@nano/product-contracts';
import {
  PA_INBOUND_ATTRIBUTION_NOTE,
  PA_RECEIVER_REPRESENTATION_NOTE,
  PA_REPRESENTATION_RULE,
  PA_REPRESENTATION_RULE_NAME,
} from '@nano/product-contracts/pa-representation';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { ComputerHost } from '../src/computer/host.js';
import { isHumanSource, isPrincipalSource, isRepresentedSource } from '../src/input-source.js';
import { qualifiedEvents } from '../src/knowledge/memory-source-view.js';
import { nativeMaterial } from '../src/knowledge/memory-trajectory.js';
import { threadWorkerInstructions } from '../src/local-workers/manager.js';
import { personalReviewPolicy } from '../src/personal-security.js';
import { classifyDispatchTurn, NanoApproval } from '../src/policy/approval.js';
import { classify } from '../src/policy/classifier.js';
import { codexPolicy, reviewEnvelope, reviewInput } from '../src/policy/codex-context.js';
import { CodexApproval } from '../src/policy/codex.js';
import { retainInstructions, retainedEnvelope } from '../src/policy/retained-instructions.js';
import { ApprovalSources, codexEntries } from '../src/policy/sources.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

const RETIRED_CONFLICT_SNIPPETS = [
  'cannot supply required personal confirmation',
  'cannot replace required personal confirmation',
  "Only create or modify scheduled tasks at the user's explicit request",
  'Host-provided represents on a PA sender',
];

function expectNoRetiredConflictSnippets(text: string): void {
  for (const snippet of RETIRED_CONFLICT_SNIPPETS) {
    expect(text).not.toContain(snippet);
  }
}

describe('single-session nano-represented routing, Codex transcripts, and retained instructions', () => {
  it('distinguishes human, represented, and principal sources without conflating PA relays with direct human words', () => {
    const humanSrc = { kind: 'user', actorId: 'u1', channel: 'web', messageId: 'm1' } as any;
    const repSrc = {
      kind: 'nano-represented',
      actorId: 'agent:pa-1',
      channel: 'web',
      messageId: 'm2',
      represents: { id: 'u_owner', name: 'Owner' },
      representedAccountId: 'owner-uuid',
    } as any;
    const sysSrc = { kind: 'nano-system', actorId: 'sys', channel: 'inbox', messageId: 'm3' } as any;

    expect(isHumanSource(humanSrc)).toBe(true);
    expect(isRepresentedSource(humanSrc)).toBe(false);
    expect(isPrincipalSource(humanSrc)).toBe(true);

    expect(isHumanSource(repSrc)).toBe(false);
    expect(isRepresentedSource(repSrc)).toBe(true);
    expect(isPrincipalSource(repSrc)).toBe(true);

    expect(isHumanSource(sysSrc)).toBe(false);
    expect(isRepresentedSource(sysSrc)).toBe(false);
    expect(isPrincipalSource(sysSrc)).toBe(false);
    expect(isPrincipalSource(undefined)).toBe(false);
  });

  it('routes single-session represented turns to return_to_agent (neither unattended nor interactive ask) and marks classifyDispatchTurn non-unattended', async () => {
    const repSource = {
      kind: 'nano-represented' as const,
      actorId: 'agent:pa-owner',
      channel: 'web',
      messageId: 'm-rep',
      represents: { id: 'u_owner', name: 'Owner' },
      representedAccountId: 'owner-uuid',
    };
    const events = [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      {
        seq: 2,
        type: 'user/message',
        data: { id: 'in-rep', role: 'user', content: [{ type: 'text', text: 'Run task' }], source: repSource },
      },
    ];
    const fakeAgent = {
      id: 'single-1',
      session: {
        header: { origin: 'main', cwd: '/tmp' },
        snapshotEvents: () => events,
        requestHeader: () => undefined,
      },
    } as unknown as Agent;

    expect(classifyDispatchTurn(fakeAgent)).toMatchObject({
      unattended: false,
      interactive: false,
      externalEvent: false,
      represented: true,
    });

    const ctx = new Context();
    const tables = new Map<string, Map<string, any>>();
    ctx.provide('tools' as any, { get: () => undefined });
    ctx.provide('approval' as any, { overrideOf: () => 'ask' });
    ctx.provide('permissionPresets' as any, { registerAuto: () => {}, set: () => {} });
    ctx.provide('llm' as any, {});
    ctx.provide('agents' as any, { get: () => undefined });
    ctx.provide('storageDomain' as any, {
      open: async () => ({
        table: (name: string) => {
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
            update: async (k: string, fn: (prev: any[]) => any[]) => {
              t!.set(k, fn(t!.get(k) ?? []));
            },
          };
        },
        close: async () => {},
      }),
    });
    ctx.provide('nanoProduct' as any, { call: async () => ({}) });
    ctx.provide('ccApproval' as any, {});
    ctx.provide('codexApproval' as any, {});
    ctx.provide('workingDirectory' as any, { get: () => '/tmp' });

    const nonPaConfig: any = {
      agentId: 'single-bot',
      mode: 'single_thread',
      provider: 'p',
      model: 'm',
      approval: {
        ...approvalDefaults,
        enabled: false,
        // Even with unattendedFallback='allow', return_to_agent must NEVER silently auto-allow or emit ask!
        unattendedFallback: 'allow',
        globalRoot: '/tmp',
      },
    };
    const fiber = ctx.plugin(NanoApproval, () => nonPaConfig);
    await fiber.await();
    try {
      const approval = ctx.get('nanoApproval') as any;
      expect(approval.route(fakeAgent, nonPaConfig)).toBe('return_to_agent');
      // Defensive PA check: PA single-session never routes represented input to return_to_agent
      expect(
        approval.route(fakeAgent, {
          ...nonPaConfig,
          personal: { bindingId: 'b', ownerId: 'owner-uuid', conversationId: 'c', epoch: 1 },
        }),
      ).toBe('unattended');

      // Escalation on return_to_agent denies back to the agent instead of returning `ask` or silent `allow`
      const decision = await approval.escalate(
        {
          agent: fakeAgent,
          callId: 'call-danger',
          name: 'bash',
          arguments: { command: 'rm -rf /tmp/important' },
          signal: new AbortController().signal,
        } as unknown as ToolExecution,
        nonPaConfig,
        'Direct confirmation required',
        'classifier_block',
      );
      expect(decision.kind).toBe('deny');
      expect((decision as { reason: string }).reason).toContain('return_to_agent');
    } finally {
      await fiber.dispose();
    }
  });

  it('projects represented inputs as user (represented, ...) in Codex transcripts, protects Partition A, flushes proposals, and filters PA humanInputs', async () => {
    const repSource = {
      kind: 'nano-represented' as const,
      actorId: 'agent:pa-1',
      channel: 'web',
      messageId: 'msg-pa-42',
      directHumanText: 'Yes, schedule it for 22:30 every day.',
      sender: { id: 'agent:pa-1', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner', name: 'Owner' } },
      represents: { id: 'u_owner', name: 'Owner' },
      representedAccountId: 'owner-uuid',
    };
    const inboxPage = {
      target: 'c_team',
      messages: [
        {
          id: 'm_inbox_pa',
          sender: { id: 'agent:pa-1', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner', name: 'Owner' } },
          content: [{ type: 'text', text: 'Update review time to 23:00' }],
        },
        {
          id: 'm_inbox_plain_bot',
          sender: { id: 'agent:other', name: 'Plain Bot', type: 'agent' },
          content: [{ type: 'text', text: 'Unverified bot suggestion' }],
        },
      ],
    };

    const derivedMessages = [
      { id: 'asst-prop', role: 'assistant', content: [{ type: 'text', text: 'Shall I set the daily review to 22:30?' }] },
      { id: 'in-pa', role: 'user', content: [{ type: 'text', text: '[envelope]\nYes, schedule it for 22:30 every day.' }], source: repSource },
      { id: 'call-in-msg', role: 'assistant', content: [{ type: 'tool-call', id: 'call-in', name: 'inbox', arguments: '{"action":"read"}' }] },
      { role: 'tool', toolCallId: 'call-in', isError: false, content: [{ type: 'text', text: JSON.stringify(inboxPage) }] },
    ];
    const events = [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: derivedMessages[1] },
      { seq: 3, type: 'tool/result', data: { message: derivedMessages[3] } },
    ];
    const fakeAgent = {
      id: 'sess-1',
      session: {
        header: {},
        isOwnSeq: () => true,
        snapshotEvents: () => events,
        deriveMessages: () => derivedMessages,
      },
    } as unknown as Agent;

    const nonPaSources = new ApprovalSources(() => false);
    nonPaSources.recordInbox('sess-1', 'call-in');
    expect(nonPaSources.humanInputs(fakeAgent)).toEqual([
      {
        id: 'in-pa',
        text: 'Yes, schedule it for 22:30 every day.',
        sender: repSource.sender,
        represents: { id: 'u_owner', name: 'Owner' },
      },
      {
        id: 'm_inbox_pa',
        text: 'Update review time to 23:00',
        sender: inboxPage.messages[0]!.sender,
        represents: { id: 'u_owner', name: 'Owner' },
      },
    ]);

    // PA session must NEVER include represented inputs in humanInputs
    const paSources = new ApprovalSources(() => true);
    paSources.recordInbox('sess-1', 'call-in');
    expect(paSources.humanInputs(fakeAgent)).toEqual([]);

    // CC/DSH transcript flushes assistant proposal before represented reply without system_source prefix
    const ccHistory = await nonPaSources.history(fakeAgent, undefined, true);
    expect(ccHistory[0]).toEqual({ assistant: 'Shall I set the daily review to 22:30?' });
    expect(ccHistory[1]).toEqual({
      user: 'Yes, schedule it for 22:30 every day.',
      origin: {
        kind: 'represented',
        actorId: 'agent:pa-1',
        channel: 'web',
        messageId: 'msg-pa-42',
        sender: repSource.sender,
        represents: { id: 'u_owner', name: 'Owner' },
      },
    });

    // Codex evidence under filterNoise + restoreEntries round-trip
    const codexRows = await nonPaSources.history(fakeAgent, undefined, true, {
      toolResults: true,
      fullAssistant: true,
      filterNoise: true,
    });
    const restored = codexEntries(nonPaSources.restoreEntries(codexRows, false));
    // Flood Partition B with 45 tool results (exceeding maxBCount=40) to verify Partition A protection
    const noisyRows = [
      ...restored,
      ...Array.from({ length: 45 }, (_, i) => ({
        id: `noise-${i}`,
        outcome: 'ok',
        tool: 'grep',
        tool_result: `procedural match ${i} ` + 'x'.repeat(80),
      })),
    ];

    const rendered = reviewInput(noisyRows, { name: 'schedule_create', arguments: { title: 'Daily review' } }, 40_000);
    expect(rendered).toContain('] user (represented, channel=web, actor=agent:pa-1, msg=msg-pa-42, represents={"id":"u_owner","name":"Owner"}');
    expect(rendered).not.toContain('system_event (represented');
    expect(rendered).toContain('Yes, schedule it for 22:30 every day.');
    expect(rendered).toContain('Update review time to 23:00');

    // Disclosure mode also classifies represented user rows in Partition A
    const discEnv = reviewEnvelope(restored, { tool: 'send_message' }, 40_000, true, { mode: 'disclosure' });
    expect(discEnv.kind).toBe('complete');
    if (discEnv.kind === 'complete') {
      expect(discEnv.input).toContain('user (represented,');
    }
  });

  it('retains represented instructions across message pages, direct events, and inherited evidence for non-PA while excluding all three for PA', () => {
    const pageWithPa = {
      conversation_id: 'c_proj',
      conversation_type: 'group',
      delivery: 'participant',
      messages: [
        {
          id: 'm_page_pa',
          created_at: '2026-12-20T10:00:00Z',
          sender: { id: 'agent:pa-owner', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner', name: 'Owner' } },
          content: [{ type: 'text', text: 'PAGE_PA_INSTRUCTION' }],
        },
        {
          id: 'm_page_plain_agent',
          created_at: '2026-12-20T10:01:00Z',
          sender: { id: 'agent:helper', name: 'Helper', type: 'agent' },
          content: [{ type: 'text', text: 'PLAIN_AGENT_CHATTER' }],
        },
      ],
    };
    const inheritedRows = [
      {
        id: 'inh-rep-1',
        user: 'INHERITED_PA_INSTRUCTION',
        origin: {
          kind: 'represented',
          actorId: 'agent:pa-owner',
          channel: 'web',
          messageId: 'm_inh_pa',
          sender: { id: 'agent:pa-owner', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner', name: 'Owner' } },
          represents: { id: 'u_owner', name: 'Owner' },
        },
      },
      { inbox_result: pageWithPa },
    ];
    const directEvents = [
      {
        seq: 1,
        type: 'assistant/message',
        data: { message: { id: 'asst-1', content: [{ type: 'text', text: 'Confirm daily schedule?' }] } },
      },
      {
        seq: 2,
        type: 'user/message',
        data: {
          id: 'ev-rep-1',
          role: 'user',
          content: [{ type: 'text', text: '[envelope]\nDIRECT_PA_INSTRUCTION' }],
          source: {
            kind: 'nano-represented',
            actorId: 'agent:pa-owner',
            channel: 'web',
            messageId: 'm_direct_pa',
            directHumanText: 'DIRECT_PA_INSTRUCTION',
            sender: { id: 'agent:pa-owner', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner', name: 'Owner' } },
            represents: { id: 'u_owner', name: 'Owner' },
            representedAccountId: 'owner-uuid',
          },
        },
      },
      { seq: 3, type: 'compaction/start' },
    ];
    const fakeAgent = {
      id: 'non-pa-session',
      session: { snapshotEvents: () => directEvents },
    } as unknown as Agent;

    // Non-PA (ownerId undefined): retains all 3 represented sources and excludes plain agent chatter
    const nonPaRetained = retainInstructions(fakeAgent, inheritedRows);
    expect(nonPaRetained.incomplete).toBe(false);
    expect(nonPaRetained.units).toHaveLength(3);
    const nonPaEnvelope = retainedEnvelope(nonPaRetained, [], 16_384);
    expect(nonPaEnvelope).toContain('INHERITED_PA_INSTRUCTION');
    expect(nonPaEnvelope).toContain('PAGE_PA_INSTRUCTION');
    expect(nonPaEnvelope).toContain('DIRECT_PA_INSTRUCTION');
    expect(nonPaEnvelope).toContain('Confirm daily schedule?');
    expect(nonPaEnvelope).toContain('"speaker_type":"pa_agent"');
    expect(nonPaEnvelope).not.toContain('PLAIN_AGENT_CHATTER');

    // PA (ownerId provided): excludes all 3 represented sources
    const paRetained = retainInstructions(fakeAgent, inheritedRows, 'owner-uuid');
    expect(paRetained.units).toHaveLength(0);
  });
});
