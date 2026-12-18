import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EvaluationChat } from '../src/evaluation.js';

function makeIdentity(startTime: number) {
  return {
    agentId: randomUUID(),
    ownerId: randomUUID(),
    nodeId: randomUUID(),
    bindingId: randomUUID(),
    conversationId: randomUUID(),
    rootSessionId: randomUUID(),
    startTime,
  };
}

describe('EvaluationChat logical clock for prospective waiting and expiry', () => {
  it('accepts historical logical wait.expires_at, validates schedule waits, and auto-expires event_cue via gateway', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-im-eval-prospective-'));
    // Deliberately historical date (HALO 2026-07 style) well before host wall clock.
    const startTime = Date.UTC(2026, 6, 1, 9, 0, 0);
    const id = makeIdentity(startTime);
    const frames: Array<{ type: string; payload: unknown }> = [];
    let fallbackMs = startTime + 4 * 3_600_000;

    const chat = new EvaluationChat({
      ...id,
      path: join(root, 'im.sqlite'),
      onGatewayFrame: frame => frames.push(frame),
      taskRuntimeHooks: {
        validateWait: input => {
          const next = input.schedule_id === 'sched_moved' ? fallbackMs : startTime + 2 * 3_600_000;
          const valid = next > chat.getLogicalNow();
          return {
            valid,
            checked_at: new Date(chat.getLogicalNow()).toISOString(),
            owner_agent_id: String(input.agent_id ?? id.agentId),
            session_id: input.bound_session_id ? 'rotated' : id.rootSessionId,
            ...(input.bound_session_id && { rebound_from_session_id: input.bound_session_id }),
            next_check_at: new Date(next).toISOString(),
            ...(!valid && { reason_code: 'expired' }),
          };
        },
      },
    });

    try {
      const createRes = await chat.executeRelayCall(
        'task_graph.command',
        {
          agent_id: id.agentId,
          action: 'create',
          request_id: randomUUID(),
          args: {
            conversation_id: id.conversationId,
            request_key: 'req-create-1',
            title: 'Historical prospective watches',
            mode: 'dag',
            status: 'doing',
            assignee: { type: 'agent', id: id.agentId },
          },
        },
        { timestampMs: startTime },
      );

      expect(createRes.payload.ok, JSON.stringify(createRes.payload)).toBe(true);
      const created = createRes.payload.result as { graph_id: string };

      const expiresAt = new Date(startTime + 4 * 3_600_000).toISOString();
      const applyRes = await chat.executeRelayCall(
        'task_graph.command',
        {
          agent_id: id.agentId,
          action: 'apply',
          request_id: randomUUID(),
          args: {
            graph_id: created.graph_id,
            base_revision: 1,
            request_key: 'req-apply-1',
            change_note: 'Add event_cue and scheduled waits',
            operations: [
              {
                op: 'add_task',
                client_ref: 'c_cue',
                container_id: 'n1',
                title: 'Watch for flight message',
                status: 'waiting',
                assignee: { type: 'agent', id: id.agentId },
                wait: {
                  kind: 'event_cue',
                  reason: 'Wait for travel ping',
                  condition: 'Sender asks about flights',
                  expires_at: expiresAt,
                },
              },
              {
                op: 'add_task',
                client_ref: 'c_composite',
                container_id: 'n1',
                title: 'Reply with fallback',
                status: 'waiting',
                assignee: { type: 'agent', id: id.agentId },
                wait: {
                  kind: 'event_cue',
                  reason: 'Reply or nudge',
                  schedule_id: 'sched_moved',
                  expires_at: expiresAt,
                },
              },
              {
                op: 'add_task',
                client_ref: 'c_sched',
                container_id: 'n1',
                title: 'Timed check-in',
                status: 'waiting',
                assignee: { type: 'agent', id: id.agentId },
                wait: {
                  kind: 'scheduled',
                  reason: 'Follow up at 11:00',
                  schedule_id: 'sched_hist_1',
                },
              },
            ],
          },
        },
        { timestampMs: startTime },
      );

      expect(applyRes.payload.ok, JSON.stringify(applyRes.payload)).toBe(true);
      expect(frames.some(f => f.type === 'task.execution.changed')).toBe(true);

      // Before expiry: expire_waiting expires 0 nodes and reports next_expiry_at.
      chat.setLogicalNow(startTime + 3 * 3_600_000);
      const beforeExp = await chat.executeRelayCall('task.execution.expire_waiting', {
        agent_id: id.agentId,
        request_id: randomUUID(),
        now_iso: new Date(startTime + 3 * 3_600_000).toISOString(),
      });
      expect(beforeExp.payload.ok).toBe(true);
      expect((beforeExp.payload.result as { expired_count: number }).expired_count).toBe(0);
      expect((beforeExp.payload.result as { next_expiry_at: string | null }).next_expiry_at).toBe(expiresAt);

      // Move the same schedule ID without editing its graph, then sweep at the original time.
      const afterMs = fallbackMs;
      fallbackMs += 2 * 3_600_000;
      chat.setLogicalNow(afterMs);
      const afterExp = await chat.executeRelayCall('task.execution.expire_waiting', {
        agent_id: id.agentId,
        request_id: randomUUID(),
        now_iso: new Date(afterMs).toISOString(),
      });
      expect(afterExp.payload.ok).toBe(true);
      expect(afterExp.payload.result).toMatchObject({ expired_count: 1, next_expiry_at: new Date(fallbackMs).toISOString() });

      const getRes = await chat.executeRelayCall('task_graph.command', {
        agent_id: id.agentId,
        action: 'get',
        request_id: randomUUID(),
        args: { graph_id: created.graph_id, view: 'all' },
      });
      expect(getRes.payload.ok).toBe(true);
      const nodes = ((getRes.payload.result as { nodes?: Array<{ title: string; status: string }> }).nodes ?? []);
      const cueNode = nodes.find(n => n.title === 'Watch for flight message');
      const schedNode = nodes.find(n => n.title === 'Timed check-in');
      expect(cueNode?.status).toBe('closed');
      expect(schedNode?.status).toBe('waiting');
      expect(nodes.find(n => n.title === 'Reply with fallback')?.status).toBe('waiting');

      chat.setLogicalNow(fallbackMs);
      const atFallback = await chat.executeRelayCall('task.execution.expire_waiting', {
        agent_id: id.agentId,
        request_id: randomUUID(),
        now_iso: new Date(fallbackMs).toISOString(),
      });
      expect(atFallback.payload).toMatchObject({ ok: true, result: { expired_count: 1, next_expiry_at: null } });
    } finally {
      chat.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects wait.expires_at that is in the past relative to EvaluationChat logical clock', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-im-eval-past-'));
    const startTime = Date.UTC(2026, 6, 10, 12, 0, 0);
    const id = makeIdentity(startTime);
    const chat = new EvaluationChat({ ...id, path: join(root, 'im.sqlite') });
    try {
      const createRes = await chat.executeRelayCall(
        'task_graph.command',
        {
          agent_id: id.agentId,
          action: 'create',
          request_id: randomUUID(),
          args: {
            conversation_id: id.conversationId,
            request_key: 'req-past-create',
            title: 'Invalid past expiry root',
            mode: 'none',
            status: 'doing',
            assignee: { type: 'agent', id: id.agentId },
          },
        },
        { timestampMs: startTime },
      );
      expect(createRes.payload.ok).toBe(true);
      const graphId = (createRes.payload.result as { graph_id: string }).graph_id;

      const res = await chat.executeRelayCall(
        'task_graph.command',
        {
          agent_id: id.agentId,
          action: 'apply',
          request_id: randomUUID(),
          args: {
            graph_id: graphId,
            base_revision: 1,
            request_key: 'req-past-expiry',
            change_note: 'Attempt past expiry',
            operations: [
              {
                op: 'update_task',
                node_id: 'n1',
                patch: {
                  status: 'waiting',
                  wait: {
                    kind: 'event_cue',
                    reason: 'Too late',
                    expires_at: new Date(startTime - 60_000).toISOString(),
                  },
                },
              },
            ],
          },
        },
        { timestampMs: startTime },
      );
      expect(res.payload.ok).toBe(false);
      expect((res.payload.error as { code?: string })?.code).toBe('task_wait_expiry_invalid');
    } finally {
      chat.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('supports attachTaskRuntimeHooks field-level merge without clobbering constructor state hook', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-im-eval-hooks-'));
    const startTime = Date.UTC(2026, 6, 10, 12, 0, 0);
    const id = makeIdentity(startTime);
    const observedFrames: Array<{ type: string; payload: unknown }> = [];
    const validateWaitInputs: Array<Record<string, unknown>> = [];
    const stateAgents: string[] = [];

    const chat = new EvaluationChat({
      ...id,
      path: join(root, 'im.sqlite'),
      taskRuntimeHooks: {
        state: agentId => {
          stateAgents.push(agentId);
          return { state: 'running' as const };
        },
      },
    });
    chat.attachTaskRuntimeHooks({
      onGatewayFrame: frame => {
        observedFrames.push(frame);
      },
      taskRuntimeHooks: {
        validateWait: input => {
          validateWaitInputs.push(input);
          return {
            valid: true,
            owner_agent_id: id.agentId,
            session_id: id.rootSessionId,
            checked_at: new Date(startTime).toISOString(),
            next_check_at: new Date(startTime + 3_600_000).toISOString(),
          };
        },
      },
    });

    try {
      const createRes = await chat.executeRelayCall(
        'task_graph.command',
        {
          agent_id: id.agentId,
          action: 'create',
          request_id: randomUUID(),
          args: {
            conversation_id: id.conversationId,
            request_key: 'req-hooks-create',
            title: 'Schedule wait hook test',
            mode: 'none',
            status: 'doing',
            assignee: { type: 'agent', id: id.agentId },
          },
        },
        { timestampMs: startTime },
      );
      expect(createRes.payload.ok).toBe(true);
      const graphId = (createRes.payload.result as { graph_id: string }).graph_id;

      const waitRes = await chat.executeRelayCall(
        'task_graph.command',
        {
          agent_id: id.agentId,
          action: 'apply',
          request_id: randomUUID(),
          args: {
            graph_id: graphId,
            base_revision: 1,
            request_key: 'req-hooks-wait',
            change_note: 'Enter schedule wait',
            operations: [
              {
                op: 'update_task',
                node_id: 'n1',
                patch: {
                  status: 'waiting',
                  wait: {
                    kind: 'scheduled',
                    reason: 'Check back in 1 hour',
                    schedule_id: 'sched_hook_1',
                  },
                },
              },
            ],
          },
        },
        { timestampMs: startTime },
      );
      expect(waitRes.payload.ok).toBe(true);
      expect(validateWaitInputs.some(input => input.schedule_id === 'sched_hook_1')).toBe(true);
      expect(observedFrames.some(frame => frame.type === 'task.execution.changed')).toBe(true);

      // Verify constructor-supplied state hook survived attachTaskRuntimeHooks.
      const internal = chat as unknown as {
        taskRuntimeHooks?: { state?: (agentId: string) => { state: string } };
      };
      expect(internal.taskRuntimeHooks?.state?.(id.agentId)).toEqual({ state: 'running' });
      expect(stateAgents).toEqual([id.agentId]);
    } finally {
      chat.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
