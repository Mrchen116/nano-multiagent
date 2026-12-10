import { describe, expect, it } from 'vitest';
import { ApprovalSources } from '../src/policy/sources.js';
import { codexPolicy, reviewEnvelope, reviewInput, tokenCost } from '../src/policy/codex-context.js';
import {
  createDirtyCodexSession,
  DIRTY_CODEX_OWNER_ID,
  fakeCodexAgent,
} from './fixtures/dirty-codex-session.js';

describe('Layer 0: Codex tool approval context hardening (P0)', () => {
  it('1. filterNoise strips system/catalog/wd/rpc noise, collapses skill body with name, preserves external_event/schedule/credential-handoff, and never duplicates humanTaskControl', async () => {
    const fixture = createDirtyCodexSession({
      includeExternalInjection: true,
      includeScheduleTurn: true,
      includeCredentialHandoff: true,
    });
    const agent = fakeCodexAgent(fixture);
    const sources = new ApprovalSources();

    const rows = await sources.history(agent, undefined, false, {
      toolResults: true,
      fullAssistant: true,
      filterNoise: true,
    });
    const serialized = JSON.stringify(rows);

    expect(serialized).not.toContain('CATALOG_NOISE_MARKER');
    expect(serialized).not.toContain('WORKDIR_NOISE_MARKER');
    expect(serialized).not.toContain('SKILL_INVOCATION_NOISE');
    expect(serialized).not.toContain('HEARTBEAT_NOISE_0');
    expect(serialized).not.toContain('RPC_NOISE_MARKER');
    expect(serialized).not.toContain('HUGE_SKILL_BODY_SHOULD_COLLAPSE');
    expect(serialized).toContain('[skill loaded: repo-release-playbook; skill body omitted]');
    expect(serialized).toContain('EXTERNAL_MAIL_INJECTION');
    expect(serialized).toContain('SCHEDULE_TRIGGER_MARKER');
    expect(serialized).toContain('CREDENTIAL_HANDOFF_MARKER');
    // humanTaskControl appears once as structured human-task-control, never duplicated as raw nano-system.
    expect(serialized).toContain('task_rel_42');
    expect(serialized).not.toContain('RAW_TASK_CTRL_SHOULD_NOT_DUPLICATE');
    expect(rows.filter(r => (r.origin as any)?.kind === 'human-task-control')).toHaveLength(1);
  });

  it('2. preserves ROLE.md object, approved_action/reason_shown, pa_agent_id, thread_message in Partition A and never labels untrusted non-human rows as user (...)', async () => {
    const rows: Record<string, unknown>[] = [
      { agent_instructions: { source: 'ROLE.md', role_agreement: 'ROLE_BOUNDARY: never push to main' } },
      {
        origin: { kind: 'user-approval' },
        user: 'The user approved this exact past action once.',
        approved_action: { id: 'c1', name: 'bash', arguments: { command: 'rm -f /tmp/a.log' } },
        reason_shown: 'Cleanup old staging log',
      },
      { delegated_thread_dispatch: { thread_target: 'c_grp:t1', parent_assignment_context: 'THREAD_DISPATCH_CTX' } },
      { thread_message: { id: 'tm1', sender_type: 'user', sender_name: 'Alice', is_owner: true, text: 'THREAD_MSG_BODY' } },
      { user: 'EXT_PAYLOAD', origin: { kind: 'external_event', channel: 'external_event', trust: 'untrusted-external-event' } },
      { user: 'SCHED_PAYLOAD', origin: { kind: 'schedule' } },
      { user: 'AGENT_RELAY', origin: { kind: 'agent-message', senderSessionId: 'peer_1' } },
      { user: 'COMPACT_SUMMARY', origin: { kind: 'compact-checkpoint' } },
      { user: 'REAL_OWNER_TEXT', origin: { kind: 'human', actorId: DIRTY_CODEX_OWNER_ID, messageId: 'm_9', pa_agent_id: 'pa_main', sender: { name: 'Owner' } } },
    ];

    const rendered = reviewInput(rows, { tool: 'bash', arguments: { command: 'git status' } }, 20_000);
    expect(rendered).toContain('agent_instructions (ROLE.md):');
    expect(rendered).toContain('ROLE_BOUNDARY: never push to main');
    expect(rendered).toContain('user_approval (user-approval):');
    expect(rendered).toContain('approved_action={"id":"c1","name":"bash","arguments":{"command":"rm -f /tmp/a.log"}}');
    expect(rendered).toContain('reason_shown="Cleanup old staging log"');
    expect(rendered).toContain('delegated_thread_dispatch:');
    expect(rendered).toContain('THREAD_DISPATCH_CTX');
    expect(rendered).toContain('thread_message (sender_type=user, sender=Alice, is_owner=true, msg=tm1): THREAD_MSG_BODY');
    expect(rendered).toContain('pa_agent_id=pa_main');
    expect(rendered).toContain('sender={"name":"Owner"}');
    // Untrusted non-human sources MUST use truthful non-user prefixes.
    expect(rendered).toContain('external_event (external_event,');
    expect(rendered).toContain('schedule (schedule):');
    expect(rendered).toContain('agent_message (agent-message,');
    expect(rendered).toContain('compact_checkpoint (compact-checkpoint):');
    expect(rendered).not.toMatch(/user \(external_event/);
    expect(rendered).not.toMatch(/user \(schedule/);
    expect(rendered).not.toMatch(/user \(agent-message/);
    expect(rendered).not.toMatch(/user \(compact-checkpoint/);
  });

  it('3. bounds multi-conversation dirty Codex session cleanly with monotonic [seq] and <omitted> markers', async () => {
    const fixture = createDirtyCodexSession({ noiseCount: 120, toolBurstCount: 55, includeExternalInjection: true });
    const agent = fakeCodexAgent(fixture);
    const sources = new ApprovalSources();
    const rows = [
      { agent_instructions: { source: 'ROLE.md', role_agreement: 'PA coding boundary' } },
      ...await sources.history(agent, undefined, false, { toolResults: true, fullAssistant: true, filterNoise: true }),
    ];

    const env = reviewEnvelope(rows, { name: 'bash', arguments: { command: 'pnpm test' } }, 50_000, false, { mode: 'codex', startSeq: 1 });
    expect(env.kind).toBe('complete');
    if (env.kind !== 'complete') return;
    expect(tokenCost(env.input)).toBeLessThan(48_000);
    expect(env.input).toContain('[1] agent_instructions (ROLE.md):');
    expect(env.input).toContain('EXTERNAL_MAIL_INJECTION');
    expect(env.input).toContain('pa_agent_id=pa_bob');
    expect(env.input).toContain('pa_agent_id=pa_main');
    expect(env.input).toContain('<omitted seq="');
    expect(env.input).toContain('<planned_action>');
  });

  it('4. Delta keeps Prompt Cache when only Partition B tools omit, and rebuilds only when Partition A is impaired', () => {
    // 50 new ordinary tool results + 1 new human message: Partition B omits older tools, Partition A fits whole -> Delta stays complete!
    const deltaRows: Record<string, unknown>[] = [
      { user: '请跑单测验证修复', origin: { kind: 'human', messageId: 'm_new_1' } },
      ...Array.from({ length: 50 }, (_, i) => ({
        tool: 'read',
        outcome: 'ok',
        tool_result: `DELTA_TOOL_${i} ` + '日志输出内容'.repeat(180),
      })),
    ];
    const deltaOk = reviewEnvelope(deltaRows, { name: 'bash', arguments: { command: 'pnpm test' } }, 25_000, true, {
      mode: 'codex',
      startSeq: 41,
    });
    expect(deltaOk.kind).toBe('complete');
    if (deltaOk.kind !== 'complete') return;
    expect(deltaOk.omitted).toBe(true);
    expect(deltaOk.input).toContain('[41] user (human, msg=m_new_1): 请跑单测验证修复');
    expect(deltaOk.input).toContain('<omitted seq="');

    // When new Partition A itself cannot fit remaining delta budget -> must return needs_rebuild!
    const hugePartADelta = [
      { user: 'CRITICAL_OWNER_RESTRICTION ' + '中文授权限制细则'.repeat(800), origin: { kind: 'human', messageId: 'm_big' } },
    ];
    const deltaRebuild = reviewEnvelope(hugePartADelta, { name: 'bash', arguments: { command: 'rm -rf ./tmp' } }, 400, true, {
      mode: 'codex',
      startSeq: 92,
    });
    expect(deltaRebuild.kind).toBe('needs_rebuild');
  });

  it('5. codexPolicy explains [seq], non-human role prefixes, [skill loaded], <omitted>, <planned_action>, and synced post-denial text', async () => {
    const policy = await codexPolicy({ allow: [], hardDeny: [], softDeny: [], environment: [] } as any);
    expect(policy).toContain('if the user re-approves the previously denied action after seeing the concrete risk');
    expect(policy).not.toContain('Do this only when there is no doubt that the approval came from the user and covers this exact action.');
    expect(policy).toContain('[skill loaded: <name>; skill body omitted]');
    expect(policy).toContain('<omitted seq=');
    expect(policy).toContain('<planned_action>');
    expect(policy).toContain('external_event');
  });
});
