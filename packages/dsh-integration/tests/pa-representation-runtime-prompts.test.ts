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

describe('PA representation real DSH runtime prompt counts and handoff snapshots', () => {
  it('assembles real DSH runtime prompts with exact counts for non-PA/PA roots, thread workers (1x), background workers (0x), internal subagents (0x), and represented handoff snapshots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pa-rep-runtime-'));
    let client: RuntimeClient | undefined;
    try {
      const repo = join(dir, 'repo');
      const runtimeHome = join(dir, 'runtime');
      const captureFile = join(dir, 'llm-requests.jsonl');
      await mkdir(repo, { recursive: true });
      await mkdir(runtimeHome, { recursive: true });

      await writeFile(
        join(runtimeHome, 'probe.mjs'),
        `import { appendFileSync } from 'node:fs';
export const name = 'pa-rep-probe';
export const inject = ['llm', 'agents'];
export function apply(ctx) {
  const seen = new Set();
  ctx.on('llm/stream', async function* (o) {
    const agent = ctx.agents.get(o.sessionId);
    const systemText = [
      typeof o.system === 'string' ? o.system : JSON.stringify(o.system ?? ''),
      ...(o.messages ?? []).filter(m => m.role === 'system' || m.role === 'developer').map(m => JSON.stringify(m.content)),
    ].join('\\n');
    appendFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
      sessionId: o.sessionId,
      parentSession: agent?.session?.header?.parentSession ?? null,
      systemText,
    }) + '\\n');
    const lastUser = [...(o.messages ?? [])].reverse().find(m => m.role === 'user');
    const text = (lastUser?.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\\n');
    const stepKey = o.sessionId + ':' + (lastUser?.id ?? 'init');
    const first = !seen.has(stepKey);
    seen.add(stepKey);
    if (first && o.sessionId === 's-global' && text.includes('SPAWN_WORKERS')) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c-bg', name: 'delegate_worker', arguments: JSON.stringify({ action: 'start', runtime: 'dsh', label: 'BG task', message: 'Run background helper' }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c-th', name: 'delegate_worker', arguments: JSON.stringify({ action: 'start', runtime: 'dsh', label: 'Thread task', message: 'Own thread', thread_target: 'c_team:m_root' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (first && o.sessionId === 's-pa' && text.includes('SPAWN_PA_THREAD')) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c-pa-th', name: 'delegate_worker', arguments: JSON.stringify({ action: 'start', runtime: 'dsh', label: 'PA thread', message: 'Own owner DM thread', thread_target: 'c_dm:m_pa_root' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (first && o.sessionId === 's-single' && text.includes('SPAWN_SUBAGENT')) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c-sub', name: 'subagent', arguments: JSON.stringify({ description: 'Internal child', prompt: 'Check internal detail' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Ack from ' + o.sessionId } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`,
      );

      await prepareProfile(runtimeHome, [
        { insert: [{ id: 'pa-rep-probe', name: join(runtimeHome, 'probe.mjs') }] },
      ]);

      client = new RuntimeClient({ home: runtimeHome, cwd: repo });
      registerNoopTaskHosts(client);
      client.rpc.handle('product.call', (raw: any) => {
        if (raw.method === 'thread_delegation.bind') {
          return {
            ok: true,
            thread_target: raw.args.thread_target,
            canonical_thread_target: raw.args.thread_target,
            binding_created_at: Date.now(),
          };
        }
        return { ok: true };
      });

      const commonTools = [
        'subagent',
        'send_message',
        'inbox',
        'conversations',
        'read_messages',
        'search_messages',
        'threads',
        'download_attachment',
        'schedule_create',
        'schedule_list',
        'schedule_view',
        'schedule_edit',
      ];

      const homeGlobal = join(dir, 'home-global');
      const homeSingle = join(dir, 'home-single');
      await mkdir(homeGlobal, { recursive: true });
      await mkdir(homeSingle, { recursive: true });

      await client.rpc.request('initialize', {
        protocol: 1,
        bindings: [],
        agents: [
          {
            agentId: 'zen-global',
            revision: '1',
            mode: 'global',
            workspace: repo,
            agentHome: homeGlobal,
            provider: 'deepseek-official',
            model: 'deepseek-flash',
            workerRuntime: 'dsh',
            toolAllowlist: commonTools,
            features: { cron_scheduling: true, intelligent_ui: true, memory_curation: false, skill_creation: false, task_graph: false },
            approval: { ...approvalDefaults, dangerouslySkipPermissions: true, globalRoot: dir },
          },
          {
            agentId: 'zen-single',
            revision: '1',
            mode: 'single_thread',
            workspace: repo,
            agentHome: homeSingle,
            provider: 'deepseek-official',
            model: 'deepseek-flash',
            toolAllowlist: commonTools,
            features: { cron_scheduling: true, intelligent_ui: true, memory_curation: false, skill_creation: false, task_graph: false },
            approval: { ...approvalDefaults, dangerouslySkipPermissions: true, globalRoot: dir },
          },
        ],
      });

      await client.rpc.request('session.ensure', {
        sessionId: 's-global',
        agentId: 'zen-global',
        ownerId: 'owner-uuid',
        ownerRef: 'u_owner1',
        cwd: repo,
        revision: '1',
      });
      await client.rpc.request('session.ensure', {
        sessionId: 's-single',
        agentId: 'zen-single',
        ownerId: 'owner-uuid',
        ownerRef: 'u_owner1',
        cwd: repo,
        revision: '1',
      });

      // Trigger Global background + thread workers
      await client.rpc.request('session.submit', {
        sessionId: 's-global',
        inputId: 'in-global-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'SPAWN_WORKERS' }],
        source: { kind: 'human', actorId: 'owner-uuid', channel: 'web', messageId: 'm-g1' },
      });
      await expect
        .poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 's-global', inputId: 'in-global-1' }) as any).terminal, { timeout: 15_000 })
        .toBeTruthy();

      // Trigger SingleThread represented input + internal subagent
      await client.rpc.request('session.submit', {
        sessionId: 's-single',
        inputId: 'in-single-rep',
        mode: 'followup',
        content: [{ type: 'text', text: 'SPAWN_SUBAGENT: create daily 22:30 review schedule' }],
        source: {
          kind: 'represented',
          actorId: 'agent:owner-pa',
          channel: 'web',
          messageId: 'm-rep-1',
          directHumanText: 'create daily 22:30 review schedule',
          sender: { id: 'agent:owner-pa', name: 'Owner PA', type: 'agent', represents: { id: 'u_owner1', name: 'Owner' } },
          represents: { id: 'u_owner1', name: 'Owner' },
          representedAccountId: 'owner-uuid',
        },
      });
      await expect
        .poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 's-single', inputId: 'in-single-rep' }) as any).terminal, { timeout: 15_000 })
        .toBeTruthy();

      // Wait for both Global DSH workers and SingleThread subagent to make their LLM requests and settle
      await expect
        .poll(async () => {
          const raw = await readFile(captureFile, 'utf8').catch(() => '');
          const rows = raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
          const globalChildren = new Set(rows.filter(r => r.parentSession === 's-global').map(r => r.sessionId));
          const singleChildren = new Set(rows.filter(r => r.parentSession === 's-single').map(r => r.sessionId));
          return globalChildren.size >= 2 && singleChildren.size >= 1;
        }, { timeout: 15_000 })
        .toBe(true);

      // Verify handoff snapshot includes represented message attributed to PA + represented user once subagent settles
      await expect
        .poll(async () => {
          const snap = (await client!.rpc.request('session.handoff.snapshot', {
            agentId: 'zen-single',
            sessionId: 's-single',
          })) as { busy: boolean };
          return snap.busy;
        }, { timeout: 15_000 })
        .toBe(false);
      const handoff = (await client.rpc.request('session.handoff.snapshot', {
        agentId: 'zen-single',
        sessionId: 's-single',
      })) as { busy: boolean; summary: string };
      expect(handoff.busy).toBe(false);
      expect(handoff.summary).toContain('PA (Owner PA, representing Owner (u_owner1)):');
      expect(handoff.summary).toContain('create daily 22:30 review schedule');
      expect(handoff.summary).not.toMatch(/^User: SPAWN_SUBAGENT/m);

      const nonPaRows = (await readFile(captureFile, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { sessionId: string; parentSession: string | null; systemText: string });

      const globalRootSys = nonPaRows.find(r => r.sessionId === 's-global')!.systemText;
      expect(countOccurrences(globalRootSys, PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(globalRootSys, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
      expect(globalRootSys).toContain('Only create or modify scheduled tasks when requested or authorized under the source authority rules');
      expectNoRetiredConflictSnippets(globalRootSys);

      const singleRootSys = nonPaRows.find(r => r.sessionId === 's-single')!.systemText;
      expect(countOccurrences(singleRootSys, PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(singleRootSys, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
      expectNoRetiredConflictSnippets(singleRootSys);

      // SingleThread internal subagent: 0 copies of representation rule (no root nano-inbox-source leak)
      const singleChildSys = nonPaRows.find(r => r.parentSession === 's-single')!.systemText;
      expect(countOccurrences(singleChildSys, PA_REPRESENTATION_RULE)).toBe(0);
      expect(countOccurrences(singleChildSys, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);

      // Global children: one is ordinary background worker (0 copies), one is thread-delegated worker (1 copy, never 2)
      const globalChildRows = nonPaRows.filter(r => r.parentSession === 's-global');
      const threadWorkerRow = globalChildRows.find(r => r.systemText.includes('thread-delegated worker'));
      const bgWorkerRow = globalChildRows.find(r => !r.systemText.includes('thread-delegated worker'));
      expect(threadWorkerRow).toBeDefined();
      expect(bgWorkerRow).toBeDefined();
      expect(countOccurrences(threadWorkerRow!.systemText, PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(threadWorkerRow!.systemText, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
      expect(countOccurrences(bgWorkerRow!.systemText, PA_REPRESENTATION_RULE)).toBe(0);
      expect(countOccurrences(bgWorkerRow!.systemText, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);

      await client.shutdown();
      client = undefined;

      // Separate Personal runtime partition: PA root + PA DSH thread-delegated worker
      const paHome = join(dir, 'pa-runtime');
      const paWorkspace = join(dir, 'pa-workspace');
      await mkdir(paHome, { recursive: true });
      await mkdir(paWorkspace, { recursive: true });
      await prepareProfile(paHome, [
        { insert: [{ id: 'pa-rep-probe', name: join(runtimeHome, 'probe.mjs') }] },
      ]);
      client = new RuntimeClient({ home: paHome, cwd: paWorkspace });
      registerNoopTaskHosts(client);
      client.rpc.handle('product.call', (raw: any) => {
        if (raw.method === 'thread_delegation.bind') {
          return {
            ok: true,
            thread_target: raw.args.thread_target,
            canonical_thread_target: raw.args.thread_target,
            binding_created_at: Date.now(),
          };
        }
        return { ok: true };
      });
      await client.rpc.request('initialize', {
        protocol: 1,
        bindings: [],
        agents: [
          {
            agentId: 'owner-pa',
            revision: '1',
            mode: 'global',
            workspace: paWorkspace,
            provider: 'deepseek-official',
            model: 'deepseek-flash',
            workerRuntime: 'dsh',
            personal: { bindingId: 'b-pa', ownerId: 'owner-uuid', conversationId: 'c_dm', epoch: 1 },
            toolAllowlist: [...commonTools, 'personal_sources'],
            features: { cron_scheduling: true, intelligent_ui: true, memory_curation: false, skill_creation: false, task_graph: false },
            approval: { ...approvalDefaults, dangerouslySkipPermissions: true, globalRoot: dir },
          },
        ],
      });
      await client.rpc.request('session.ensure', {
        sessionId: 's-pa',
        agentId: 'owner-pa',
        ownerId: 'owner-uuid',
        cwd: paWorkspace,
        revision: '1',
      });
      await client.rpc.request('session.submit', {
        sessionId: 's-pa',
        inputId: 'in-pa-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'SPAWN_PA_THREAD' }],
        source: { kind: 'human', actorId: 'owner-uuid', channel: 'web', messageId: 'm-pa-1' },
      });
      await expect
        .poll(async () => {
          const raw = await readFile(captureFile, 'utf8').catch(() => '');
          const rows = raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
          return rows.some(r => r.sessionId === 's-pa') && rows.some(r => r.parentSession === 's-pa');
        }, { timeout: 15_000 })
        .toBe(true);

      const allRows = (await readFile(captureFile, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { sessionId: string; parentSession: string | null; systemText: string });
      const paRootSys = allRows.find(r => r.sessionId === 's-pa')!.systemText;
      const paThreadWorkerSys = allRows.find(r => r.parentSession === 's-pa')!.systemText;

      expect(countOccurrences(paRootSys, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
      expect(countOccurrences(paRootSys, PA_REPRESENTATION_RULE)).toBe(0);
      expectNoRetiredConflictSnippets(paRootSys);

      expect(countOccurrences(paThreadWorkerSys, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
      expect(countOccurrences(paThreadWorkerSys, PA_REPRESENTATION_RULE)).toBe(0);
      expectNoRetiredConflictSnippets(paThreadWorkerSys);
    } finally {
      if (client) await client.shutdown().catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  }, 45_000);
});
