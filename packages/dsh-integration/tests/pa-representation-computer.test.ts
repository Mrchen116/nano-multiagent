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

describe('PA-represented computer_use authorization and non-owner fail-closed boundaries', () => {
  it('authorizes computer_use for owner PA (ownerRef short ref or representedAccountId UUID) and fails closed for another user PA across direct and worker paths', async () => {
    let events: any[] = [];
    let isPersonal = false;
    const listeners = new Map<string, Array<(...args: any[]) => void>>();
    const productCalls: Array<{ method: string; args: Record<string, unknown> }> = [];
    const root = {
      id: 'root-comp',
      session: {
        header: { cwd: '/tmp' },
        snapshotEvents: () => events,
      },
    } as unknown as Agent;

    const ctx = {
      provide() {},
      on(event: string, fn: (...args: any[]) => void) {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      effect() {},
      get(name: string) {
        if (name === 'agents') return { get: (id: string) => (id === 'root-comp' ? root : undefined) };
        if (name === 'nanoApproval') return { sources: { isLiveInbox: () => true } };
        if (name === 'nanoConfiguration') return { refreshTools: () => {} };
        if (name === 'attachments') return { admitPromptContent: async (c: unknown) => c };
        if (name === 'nanoProduct') {
          return {
            call: async (method: string, args: Record<string, unknown>) => {
              productCalls.push({ method, args });
              if (method === 'computer.claim') return true;
              if (method === 'computer.request') {
                if (args.ref === 'm_owner_pa_inbox') {
                  return { id: 'm_owner_pa_inbox', text: '把我刚复制的内容整理一下' };
                }
                return null;
              }
              return null;
            },
          };
        }
        return undefined;
      },
    };

    const bindings = new Map([
      [
        'root-comp',
        {
          sessionId: 'root-comp',
          agentId: 'zen',
          ownerId: '00000000-0000-4000-8000-000000000001',
          ownerRef: 'u_owner1',
          revision: '1',
          cwd: '/tmp',
        },
      ],
    ]);
    const host = new ComputerHost(
      ctx as unknown as Context,
      bindings,
      () => ({
        toolAllowlist: ['computer_use'],
        ...(isPersonal ? { personal: { bindingId: 'b', ownerId: '00000000-0000-4000-8000-000000000001', conversationId: 'c', epoch: 1 } } : {}),
      } as any),
    );
    const emit = (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    };
    const signal = new AbortController().signal;

    // 1. Direct single-session owner PA request (matched via ownerRef + representedAccountId)
    const ownerPaEvent = {
      seq: 2,
      type: 'user/message',
      data: {
        id: 'in-owner-pa',
        role: 'user',
        content: [{ type: 'text', text: '把我刚复制的内容整理一下' }],
        source: {
          kind: 'nano-represented',
          actorId: 'agent:owner-pa',
          channel: 'web',
          messageId: 'm_owner_pa_1',
          directHumanText: '把我刚复制的内容整理一下',
          computerOwnerRequest: 'm_owner_pa_1',
          represents: { id: 'u_owner1', name: 'Owner' },
          representedAccountId: '00000000-0000-4000-8000-000000000001',
        },
      },
    };
    events = [{ seq: 1, type: 'turn/start' }, ownerPaEvent];
    emit('session/event', { id: 'root-comp' }, ownerPaEvent);

    const token1 = Symbol('op1') as any;
    const prepared = await host.prepare({
      agent: root,
      callId: 'c-1' as any,
      token: token1,
      signal,
      name: 'computer_use',
      arguments: { surface: 'desktop', action: 'read_clipboard' },
    } as unknown as ToolExecution);
    expect(prepared).toMatchObject({
      access: 'system_clipboard',
      ownerRequest: '把我刚复制的内容整理一下',
      source: 'm_owner_pa_1',
    });
    host.release({ token: token1 });

    // Worker auto-auth also succeeds for owner PA direct input and survives follow-up withdrawal check
    const releaseDirect = await host.bindWorker(root, 'w-direct', signal, { preserveExisting: false });
    expect(releaseDirect).toBeDefined();
    expect(host.workerSeat('w-direct')?.request?.id).toBe('m_owner_pa_1');
    // Follow-up worker report turn with no new human message preserves seat via verifyWorkerAuthNotWithdrawn
    events = [
      ...events,
      { seq: 3, type: 'turn/end' },
      { seq: 4, type: 'turn/start' },
      {
        seq: 5,
        type: 'user/message',
        data: { id: 'w-rep', role: 'user', content: [{ type: 'text', text: 'report' }], source: { kind: 'nano-system', actorId: 'zen', channel: 'worker-report', messageId: 'w-rep' } },
      },
    ];
    const releasePreserved = await host.bindWorker(root, 'w-direct', signal, { preserveExisting: true });
    expect(releasePreserved).toBeDefined();
    releasePreserved?.();

    // 2. Another user's PA (represents u_bob / uuid-bob) MUST fail closed on both direct prepare and bindWorker!
    emit('session/event', { id: 'root-comp' }, { type: 'turn/end' });
    const otherPaEvent = {
      seq: 11,
      type: 'user/message',
      data: {
        id: 'in-bob-pa',
        role: 'user',
        content: [{ type: 'text', text: '把我刚复制的内容整理一下' }],
        source: {
          kind: 'nano-represented',
          actorId: 'agent:bob-pa',
          channel: 'web',
          messageId: 'm_bob_pa_1',
          directHumanText: '把我刚复制的内容整理一下',
          computerOwnerRequest: 'm_bob_pa_1',
          represents: { id: 'u_bob999', name: 'Bob' },
          representedAccountId: '00000000-0000-4000-8000-000000000099',
        },
      },
    };
    events = [{ seq: 10, type: 'turn/start' }, otherPaEvent];
    emit('session/event', { id: 'root-comp' }, otherPaEvent);

    await expect(
      host.prepare({
        agent: root,
        callId: 'c-bob' as any,
        token: Symbol('bob') as any,
        signal,
        name: 'computer_use',
        arguments: { surface: 'desktop', action: 'read_clipboard' },
      } as unknown as ToolExecution),
    ).rejects.toThrow(/Identify one complete owner instruction/);

    const releaseBob = await host.bindWorker(root, 'w-bob', signal, { preserveExisting: false });
    expect(releaseBob).toBeUndefined();
    expect(host.hasWorkerSeat('w-bob')).toBe(false);

    // 3. Global Inbox scan: forwards non-PA represented agent message to computer.request; owner PA succeeds, non-owner PA fails closed
    events = [
      { seq: 20, type: 'turn/start' },
      {
        seq: 21,
        type: 'tool/result',
        data: {
          message: {
            toolCallId: 'inbox-owner-pa',
            isError: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  messages: [
                    {
                      id: 'm_owner_pa_inbox',
                      sender: { id: 'agent:owner-pa', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner1', name: 'Owner' } },
                    },
                  ],
                }),
              },
            ],
          },
        },
      },
    ];
    const releaseInboxOwner = await host.bindWorker(root, 'w-inbox-owner', signal, { preserveExisting: false });
    expect(releaseInboxOwner).toBeDefined();
    expect(productCalls.some(c => c.method === 'computer.request' && c.args.ref === 'm_owner_pa_inbox')).toBe(true);
    releaseInboxOwner?.();

    events = [
      { seq: 30, type: 'turn/start' },
      {
        seq: 31,
        type: 'tool/result',
        data: {
          message: {
            toolCallId: 'inbox-bob-pa',
            isError: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  messages: [
                    {
                      id: 'm_bob_pa_inbox',
                      sender: { id: 'agent:bob-pa', name: 'Bob PA', type: 'agent', represents: { id: 'u_bob999', name: 'Bob' } },
                    },
                  ],
                }),
              },
            ],
          },
        },
      },
    ];
    const releaseInboxBob = await host.bindWorker(root, 'w-inbox-bob', signal, { preserveExisting: false });
    expect(releaseInboxBob).toBeUndefined();

    // PA root session itself never queries computer.request for agent senders in Inbox
    isPersonal = true;
    productCalls.length = 0;
    events = [
      { seq: 40, type: 'turn/start' },
      {
        seq: 41,
        type: 'tool/result',
        data: {
          message: {
            toolCallId: 'inbox-pa-root',
            isError: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  messages: [
                    {
                      id: 'm_owner_pa_inbox',
                      sender: { id: 'agent:owner-pa', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner1', name: 'Owner' } },
                    },
                  ],
                }),
              },
            ],
          },
        },
      },
    ];
    const releasePaRoot = await host.bindWorker(root, 'w-pa-root', signal, { preserveExisting: false });
    expect(releasePaRoot).toBeUndefined();
    expect(productCalls).toHaveLength(0);
  });
});
