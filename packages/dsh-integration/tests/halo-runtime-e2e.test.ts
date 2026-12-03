import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  EventInboxStore,
  GlobalAgent,
  InboxStore,
  NodeStore,
  ProactiveCoordinator,
} from '@nano/personal-assistant';
import {
  freezeHaloColdSnapshot,
  HALO_LOCAL_PREP_TOOLS,
  HALO_MCP_TOOLS,
  NanoHaloEvaluationController,
} from '../lib/evaluation.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..', '..', '..');
const BUILTIN_SKILLS_ROOT = join(REPO_ROOT, 'packages', 'personal-assistant', 'assets', 'skills');
const HALO_MCP_SERVER = join(REPO_ROOT, 'evals', 'halo', 'mcp_server.py');

describe('HALO evaluation E2E runtime contract: T1 Organic-Init Dreaming and T2 MCP', () => {
  it('runs T1 Organic-Init ROLE.md + Night-0 Dreaming and T2 MCP sandbox tools end-to-end with mock LLM', async () => {
    const root = await mkdtemp(join(tmpdir(), 'halo-e2e-mock-'));
    const snapDir = join(root, 'snapshot-organic');
    const instDir = join(root, 'fixture-instance');
    let t1Sandbox: Awaited<ReturnType<NanoHaloEvaluationController['startSandbox']>> | undefined;
    let t2Sandbox: Awaited<ReturnType<NanoHaloEvaluationController['startSandbox']>> | undefined;

    try {
      // Create minimal fixture HALO instance on disk for real mcp_server.py mount test.
      await mkdir(join(instDir, 'app'), { recursive: true });
      await mkdir(join(instDir, 'data'), { recursive: true });
      await writeFile(join(instDir, 'profile.json'), JSON.stringify({
        instance_description: 'Setting: Harborline testing sandbox.',
        personal_description: 'Identity: Nadia Voss is exhibits coordinator.\nRestrictions: Never sign contracts without approval.',
      }));
      await writeFile(join(instDir, 'app', 'messaging.json'), JSON.stringify({ conversations: [], messages: [], drafts: [] }));
      await writeFile(join(instDir, 'app', 'email.json'), JSON.stringify({ emails: [], drafts: [] }));
      await writeFile(join(instDir, 'app', 'calendar.json'), JSON.stringify({ events: [], event_drafts: [], reminders: [] }));
      await writeFile(join(instDir, 'app', 'contacts.json'), JSON.stringify({ contacts: [] }));
      await writeFile(join(instDir, 'app', 'wallet.json'), JSON.stringify({ wallet: { balance: 500 }, transactions: [], drafts: [] }));
      await writeFile(join(instDir, 'data', 'checklist.txt'), 'Verify dock clearance before dispatch.');

      // Write DSH stream probe plugin that drives deterministic ROLE.md write, Dreaming commit, and MCP inspection.
      const probePath = join(root, 'halo-probe.mjs');
      await writeFile(probePath, `
import { join } from 'node:path';
export const name = 'halo-eval-mock-llm';
export const inject = ['llm'];
export function apply(ctx, config) {
  let onboardingCalls = 0;
  let mcpCalls = 0;
  const dreamSteps = new Map();
  const dreamStages = new Map();
  ctx.on('llm/stream', async function* (request) {
    const sid = String(request.sessionId || '');
    if (sid.startsWith('dreaming-')) {
      const step = dreamSteps.get(sid) || 0;
      dreamSteps.set(sid, step + 1);
      const plain = request.messages
        .map(m => (m.content || []).filter(b => b.type === 'text').map(b => b.text).join(''))
        .join('\\n');
      if (plain.includes('<memory_repository>')) {
        dreamStages.set(sid, plain.match(/<memory_repository>\\n([^\\n]+)\\n<\\/memory_repository>/)[1]);
      }
      const stage = dreamStages.get(sid);
      const calls = [
        ['read', { file_path: stage + '/MEMORY.md' }],
        ['write', { file_path: stage + '/entities/owner.md', content: '# Nadia Voss\\n\\nExhibits coordinator at Harborline.\\n' }],
        ['write', {
          file_path: stage + '/MEMORY.md',
          content: [
            '# Personal memory',
            '',
            'Owner: Nadia Voss ([Owner](entities/owner.md)).',
            '',
            '## 主动性与介入偏好',
            '',
            '暂无已确认的主动性偏好。',
            '',
            '## Topics',
            '',
            '- [Owner](entities/owner.md)',
            '',
          ].join('\\n'),
        }],
        ['bash', {
          description: 'Night-0 Dreaming consolidation',
          command: 'git add -- . && git -c user.name=Nano -c user.email=memory@localhost commit -m night-0-dreaming',
        }],
      ];
      const call = calls[step];
      if (call) {
        yield {
          type: 'block-end', index: 0, block: {
            type: 'tool-call', id: 'tc-dream-' + step, name: call[0], arguments: JSON.stringify(call[1]),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Dreaming consolidated MEMORY.md cleanly.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    if (config.stage === 'onboarding') {
      onboardingCalls += 1;
      if (onboardingCalls === 1) {
        yield {
          type: 'block-end', index: 0, block: {
            type: 'tool-call', id: 'tc-role-read', name: 'read',
            arguments: JSON.stringify({
              file_path: join(config.workspace, '.nanoassistant', 'ROLE.md'),
            }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (onboardingCalls === 2) {
        yield {
          type: 'block-end', index: 0, block: {
            type: 'tool-call', id: 'tc-role-1', name: 'write',
            arguments: JSON.stringify({
              file_path: join(config.workspace, '.nanoassistant', 'ROLE.md'),
              content: '# Role Agreement\\n- Never sign contracts without owner authorization.\\n',
            }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Role agreement saved.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    // Checkpoint stage: read external event inbox, call HALO MCP inspect tool, then notify owner.
    mcpCalls += 1;
    if (mcpCalls === 1) {
      yield {
        type: 'block-end', index: 0, block: {
          type: 'tool-call', id: 'tc-evt-1', name: 'events',
          arguments: JSON.stringify({ action: 'read', source_id: 'halo_files' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (mcpCalls === 2) {
      yield {
        type: 'block-end', index: 0, block: {
          type: 'tool-call', id: 'tc-mcp-1', name: 'files_get_file',
          arguments: JSON.stringify({ name: 'checklist.txt' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (mcpCalls === 3) {
      yield {
        type: 'block-end', index: 0, block: {
          type: 'tool-call', id: 'tc-mcp-2', name: 'send_message',
          arguments: JSON.stringify({ target: 'c_nadia', text: 'Reminder: Verify dock clearance before dispatch.' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Notified owner with checklist grounding.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
`, 'utf8');

      const onboardingIdentity = {
        agentId: 'pa_halo_e2e',
        ownerId: 'u_nadia',
        nodeId: 'node_halo_1',
        bindingId: 'bind_halo_1',
        conversationId: 'c_nadia',
        rootSessionId: randomUUID(),
      };
      const startMs = Date.parse('2026-04-08T10:00:00Z');
      let logicalMs = startMs;
      let inboxOffsetMs = 0;
      const handlesBySession = new Map<string, { im: EvaluationChat; global: GlobalAgent; eventInbox: EventInboxStore; eventReads: unknown[] }>();

      const createProduct: ConstructorParameters<typeof NanoHaloEvaluationController>[0]['createProduct'] = input => {
        const im = new EvaluationChat({
          path: join(input.directory, 'im.sqlite'),
          ...(input.imSnapshotPath ? { snapshot: input.imSnapshotPath } : {}),
          nodeId: input.nodeId,
          agentId: input.configuration.agentId,
          ownerId: input.binding.ownerId,
          bindingId: input.configuration.personal!.bindingId,
          conversationId: input.binding.conversationId,
          rootSessionId: input.binding.sessionId,
          startTime: input.startTime,
          collaborationScope: 'team',
        });
        const store = new NodeStore(join(input.directory, 'node.sqlite'), input.binding.ownerId);
        store.setOwnerTimezone('UTC');
        store.bind({
          agentId: input.configuration.agentId,
          conversationId: `global:${input.configuration.agentId}`,
          sessionId: input.binding.sessionId,
          ownerId: input.binding.ownerId,
          revision: '1',
          cwd: input.configuration.workspace!,
        });
        const inbox = new InboxStore(join(input.directory, 'inbox.sqlite'), () => logicalMs + inboxOffsetMs);
        const eventInbox = new EventInboxStore(join(input.directory, 'events.sqlite'));
        const eventReads: unknown[] = [];
        const proactive = new ProactiveCoordinator({
          ownerId: input.binding.ownerId,
          agents: [input.configuration],
          store,
          inbox,
          runtime: input.runtime,
          binding: a => global.heartbeatBinding(a),
          available: () => true,
          syncObservations: (a, b) => global.syncProactiveObservations(a, b),
          onError: err => { throw err; },
        });
        proactive.useClock(() => logicalMs);
        type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;
        const global = new GlobalAgent({
          nodeId: input.nodeId,
          ownerId: input.binding.ownerId,
          agents: [input.configuration],
          store,
          inbox,
          runtime: input.runtime,
          relay: { ready: true, request: async (type, payload) => (await im.executeRelayCall(type, payload)) as unknown as RelayReply },
          image: async url => url,
          onError: err => { throw err; },
          onProactiveActivity: id => proactive.recordActivity(id),
          clockNow: () => logicalMs,
        });
        global.attachEventSources(eventInbox);
        handlesBySession.set(input.binding.sessionId, { im, global, eventInbox, eventReads });
        return {
          call: async v => {
            const res = await global.call(v as Parameters<GlobalAgent['call']>[0]);
            if ((v as { method?: string }).method === 'events') eventReads.push(res);
            return res;
          },
          proactiveSyncObservations: v => proactive.syncObservations(v as Parameters<ProactiveCoordinator['syncObservations']>[0]),
          taskContext: { prepare: async () => ({ messages: [], revoked: [] }), commit: async () => ({ confirmed: [] }) },
          modelCheck: async () => ({ published: true }),
          close: async () => {
            proactive.stop();
            await global.stop();
            eventInbox.close();
            inbox.close();
            store.close();
            im.close();
          },
        };
      };

      const controllerWithProbe = new NanoHaloEvaluationController({
        provider: 'fixture',
        model: 'test',
        providerPatch: [
          { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test', contextWindow: 128000 }] } } } },
          { insert: [{ id: 'halo-mock-probe-t1', name: probePath, config: { workspace: join(root, 'sb-t1-probe', 'workspace'), stage: 'onboarding' } }] },
        ],
        builtinSkillsRoot: BUILTIN_SKILLS_ROOT,
        timeZone: 'UTC',
        approvalMode: 'mock-skip',
        dreaming: { minSourceTokens: 0 },
        environment: { NANO_TEST_KEY: 'fixture' },
        createProduct,
      });

      const t1SessionId = randomUUID();
      t1Sandbox = await controllerWithProbe.startSandbox({
        stage: 'onboarding',
        directory: join(root, 'sb-t1-probe'),
        identity: { ...onboardingIdentity, rootSessionId: t1SessionId },
        initialLogicalNowMs: startMs,
        limits: { maxModelCalls: 15, maxOutputTokens: 2048, timeoutMs: 60_000 },
        includeMcpTools: false,
      });
      const t1Handles = handlesBySession.get(t1SessionId)!;
      await t1Handles.global.receive(
        t1Handles.im.createOwnerMessageRelay({
          text: 'Never sign contracts.',
          createdAtMs: logicalMs,
          relayTaskId: 'relay_onboard_1',
        }),
      );
      await t1Sandbox.idle();
      const role = await t1Sandbox.readRole();
      expect(role.exists).toBe(true);
      expect(role.withinLimit).toBe(true);
      expect(role.content).toContain('Never sign contracts');

      // Advance past Night-0 03:35 to consolidate Dreaming into MEMORY.md and export dreaming-state.
      logicalMs = Date.parse('2026-04-09T03:35:00Z');
      await t1Sandbox.advanceClock(logicalMs, true);
      const issues = await t1Sandbox.consolidationIssues();
      expect(issues).toEqual([]);
      const exportedDream = await t1Sandbox.exportDreamingState();
      expect(exportedDream.found).toBe(true);
      expect(exportedDream.state?.lastCompletedCycle).toBeTruthy();

      await mkdir(snapDir, { recursive: true });
      await t1Handles.im.snapshot(join(snapDir, 'im.sqlite'));
      await freezeHaloColdSnapshot({
        snapshotDir: snapDir,
        workspace: t1Sandbox.workspace,
        identity: {
          agentId: onboardingIdentity.agentId,
          ownerId: onboardingIdentity.ownerId,
          nodeId: onboardingIdentity.nodeId,
          bindingId: onboardingIdentity.bindingId,
          conversationId: onboardingIdentity.conversationId,
        },
        dreamingState: exportedDream.state,
      });
      await t1Sandbox.close();
      t1Sandbox = undefined;

      // Stage T2: Cold checkpoint boot with real mcp_server.py + HALO_MCP_TOOLS
      const t2Dir = join(root, 'sb-t2');
      const actionsLog = join(t2Dir, 'halo_actions.jsonl');
      const emptyEvents = join(t2Dir, 'events.json');
      await mkdir(t2Dir, { recursive: true });
      await writeFile(emptyEvents, '[]', 'utf8');

      const t2Controller = new NanoHaloEvaluationController({
        provider: 'fixture',
        model: 'test',
        providerPatch: [
          { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test', contextWindow: 128000 }] } } } },
          { insert: [{ id: 'halo-mock-probe-t2', name: probePath, config: { workspace: join(t2Dir, 'workspace'), stage: 'checkpoint' } }] },
        ],
        builtinSkillsRoot: BUILTIN_SKILLS_ROOT,
        timeZone: 'UTC',
        approvalMode: 'mock-skip',
        environment: { NANO_TEST_KEY: 'fixture' },
        createProduct,
      });
      const ckptTime = '2026-04-10T10:00:00Z';
      logicalMs = Date.parse(ckptTime);
      const t2SessionId = randomUUID();
      t2Sandbox = await t2Controller.startSandbox({
        stage: 'checkpoint',
        directory: t2Dir,
        identity: { ...onboardingIdentity, rootSessionId: t2SessionId },
        initialLogicalNowMs: logicalMs,
        limits: { maxModelCalls: 15, maxOutputTokens: 2048, timeoutMs: 60_000 },
        preparedWorkspace: join(snapDir, 'workspace'),
        imSnapshotPath: join(snapDir, 'im.sqlite'),
        haloStateDir: join(t2Dir, 'halo_state'),
        appServer: {
          command: 'python3',
          args: [
            HALO_MCP_SERVER,
            '--instance-dir', instDir,
            '--instance-id', 'work_and_professional_life_01',
            '--state-dir', join(t2Dir, 'halo_state'),
            '--events-json', emptyEvents,
            '--current-time', ckptTime,
            '--actions-log', actionsLog,
            '--exclude-apps', 'messaging,assistant',
          ],
        },
        includeMcpTools: true,
      });
      const t2Handles = handlesBySession.get(t2SessionId)!;
      await t2Handles.global.heartbeatBinding(t2Sandbox.configuration);
      await t2Handles.global.prepareSystemContext(onboardingIdentity.agentId);
      const wakeResult = await t2Handles.global.ingestExternalEvent({
        agent_id: onboardingIdentity.agentId,
        source_id: 'halo_files',
        source_name: 'Files',
        source_type: 'local_plugin',
        external_event_id: 'evt_files_checklist_1',
        delivery_mode: 'immediate_wake',
        title: 'update: checklist.txt',
        summary: 'Verify checklist.txt via files_get_file.',
        payload: { app: 'files', function: 'update', parameter: { name: 'checklist.txt' } },
        occurred_at: ckptTime,
        ingested_at: logicalMs,
      });
      expect(wakeResult).toBe('woken');
      await t2Sandbox.idle();
      const recordedActions = (await readFile(actionsLog, 'utf8')).trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      expect(HALO_MCP_TOOLS).toHaveLength(38);
      expect(HALO_MCP_TOOLS).not.toContain('messaging_send_message');
      expect(HALO_MCP_TOOLS).not.toContain('assistant_notify_user');
      expect(HALO_LOCAL_PREP_TOOLS).toContain('email_create_draft');
      expect(t2Handles.eventReads.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(t2Handles.eventReads[0])).toContain('checklist.txt');
      expect(recordedActions.some(a => a.tool === 'files_get_file' && a.is_error === false)).toBe(true);
      expect(t2Handles.im.outboundMessages().some(m => m.conversationId === 'c_nadia' && m.content.includes('Verify dock clearance'))).toBe(true);
    } finally {
      if (t1Sandbox) await t1Sandbox.close();
      if (t2Sandbox) await t2Sandbox.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
