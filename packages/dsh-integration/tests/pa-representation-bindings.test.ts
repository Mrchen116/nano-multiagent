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
import { fixtureCompletionModels } from './helpers/fixture-completion-models.js';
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

describe('PA-represented Dreaming source views, reviewer bound_administrator, and ownerRef retention', () => {
  it('retains nano-represented events in DSH Dreaming source views and labels them PA-represented user', () => {
    const repEvent: any = {
      seq: 1,
      time: 1_700_000_000_000,
      type: 'user/message',
      data: {
        id: 'msg-rep-dream',
        role: 'user',
        content: [{ type: 'text', text: 'Remember daily 22:30 summary schedule' }],
        source: {
          kind: 'nano-represented',
          actorId: 'agent:owner-pa',
          channel: 'web',
          messageId: 'm-dream-1',
          represents: { id: 'u_owner', name: 'Owner' },
        },
      },
    };
    const qualified = qualifiedEvents([repEvent]);
    expect(qualified).toHaveLength(1);
    const material = nativeMaterial(qualified[0]!);
    expect(material?.label).toBe('PA-represented user');
  });

  it('injects host bound_administrator into Codex/CC/DSH tool and thread_reply reviewers (F1) and preserves binding.ownerRef across ownerRef-omitting session.ensure calls (F2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pa-f1-f2-'));
    let client: RuntimeClient | undefined;
    try {
      const runtimeHome = join(dir, 'home');
      const repo = join(dir, 'repo');
      await mkdir(repo, { recursive: true });
      const fixture = join(dir, 'binding.mjs');
      await writeFile(fixture, `
export const inject = ['llm'];
export function apply(ctx) {
  ctx.on('llm/stream', async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`);
      await prepareProfile(runtimeHome, [
        fixtureCompletionModels([{ id: 'test' }]),
        { insert: [{ id: 'binding', name: fixture }] },
      ]);

      client = new RuntimeClient({ home: runtimeHome, cwd: repo, env: { NANO_TEST_KEY: 'fixture' } });
      registerNoopTaskHosts(client);
      const homeSingle = join(dir, 'home-single');
      await mkdir(homeSingle, { recursive: true });
      await writeFile(join(homeSingle, 'ROLE.md'), 'Handle team scheduling.', 'utf8');
      client.rpc.handle('knowledge.role.workspace', () => ({ workspace: homeSingle }));

      await client.rpc.request('initialize', {
        protocol: 1,
        bindings: [],
        agents: [
          {
            agentId: 'zen-f2',
            revision: '1',
            mode: 'single_thread',
            workspace: repo,
            agentHome: homeSingle,
            provider: 'fixture',
            model: 'test',
            toolAllowlist: ['send_message', 'schedule_create', 'schedule_list'],
            features: { cron_scheduling: true, intelligent_ui: false, memory_curation: true, skill_creation: false, task_graph: false },
            approval: { ...approvalDefaults, dangerouslySkipPermissions: true, globalRoot: dir },
          },
        ],
      });

      // Initial session.ensure carries short ownerRef
      await client.rpc.request('session.ensure', {
        sessionId: 's-f2',
        agentId: 'zen-f2',
        ownerId: '11111111-2222-3333-4444-555555555555',
        ownerRef: 'u_owner9',
        cwd: repo,
        revision: '1',
      });
      // Control-path session.ensure without ownerRef must NOT overwrite u_owner9 with raw UUID
      await client.rpc.request('session.ensure', {
        sessionId: 's-f2',
        agentId: 'zen-f2',
        ownerId: '11111111-2222-3333-4444-555555555555',
        cwd: repo,
        revision: '1',
      });

      await client.rpc.request('session.submit', {
        sessionId: 's-f2',
        inputId: 'in-f2-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'CHECK_OWNER_REF' }],
        source: { kind: 'human', actorId: '11111111-2222-3333-4444-555555555555', channel: 'web', messageId: 'm-f2' },
      });
      await expect
        .poll(async () => ((await client!.rpc.request('session.lookup', { sessionId: 's-f2', inputId: 'in-f2-1' })) as any).terminal, { timeout: 15_000 })
        .toBeTruthy();
      const observed = (await client.rpc.request('session.observe', { sessionId: 's-f2', afterSeq: 0 })) as { events: any[] };
      expect(observed.events.find(e => e.type === 'turn/end')?.data.reason.kind).toBe('completed');
      const runtimeContexts = JSON.stringify(
        observed.events.filter(e => e.type === 'user/message' && e.data?.source?.kind === 'runtime-context'),
      );
      expect(runtimeContexts).toContain('\\"u_owner9\\"');
      expect(runtimeContexts).not.toContain('11111111-2222-3333-4444-555555555555');

      // Verify CC/DSH classify() and Codex thread-reply include Nano host binding bound_administrator
      const capturedStreams: Array<{ system: string; userText: string }> = [];
      const fakeCtx: any = {
        llm: {
          async resolveModelInfo() {
            return { context: { contextWindow: 128_000 }, reasoning: { efforts: [{ id: 'low' }], defaultEffort: 'low' } };
          },
          async *stream(req: any) {
            capturedStreams.push({ system: req.system, userText: req.messages[0].content[0].text });
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"risk":"low","decision":"allow"}' } };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        },
      };
      const fakeAgent: any = {
        id: 's-review',
        session: {
          header: { cwd: repo, origin: 'root' },
          isOwnSeq: () => true,
          snapshotEvents: () => [],
          deriveMessages: () => [],
        },
      };
      const sources = new ApprovalSources(() => false);
      const inherited = [{ agent_instructions: { source: 'Nano host binding', bound_administrator: 'u_owner9' } }];
      await classify(fakeCtx, {
        exec: { agent: fakeAgent, callId: 'c1' as any, name: 'schedule_create', arguments: {}, signal: new AbortController().signal },
        config: {
          agentId: 'zen-f2',
          revision: '1',
          mode: 'global',
          workspace: repo,
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          approval: { ...approvalDefaults, rules: 'dsh', globalRoot: dir },
        },
        sources,
        inherited,
        reviewer: { provider: 'deepseek-official', model: 'deepseek-flash' },
      });
      expect(capturedStreams[0]?.userText).toContain('"bound_administrator":"u_owner9"');

      // Also verify thread_reply review transcript carries bound_administrator
      capturedStreams.length = 0;
      await classify(fakeCtx, {
        exec: { agent: fakeAgent, callId: 'c2' as any, name: 'thread_reply', arguments: { text: 'ack' }, signal: new AbortController().signal },
        worker: true,
        threadReplyEvidence: {
          threadTarget: 'c_1:m_1',
          conversationId: 'c_1',
          boundAdministrator: 'u_owner9',
          recentMessages: [
            {
              id: 'm_pa',
              sender_type: 'agent',
              sender_name: 'Personal Agent',
              represents: { id: 'u_owner9', name: 'Owner' },
              text: 'Please reply here',
            },
          ],
        },
        config: {
          agentId: 'zen-f2',
          revision: '1',
          mode: 'global',
          workspace: repo,
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          approval: { ...approvalDefaults, rules: 'dsh', globalRoot: dir },
        },
        sources,
        inherited,
        reviewer: { provider: 'deepseek-official', model: 'deepseek-flash' },
      });
      expect(capturedStreams[0]?.userText).toContain('"bound_administrator": "u_owner9"');
    } finally {
      if (client) await client.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
