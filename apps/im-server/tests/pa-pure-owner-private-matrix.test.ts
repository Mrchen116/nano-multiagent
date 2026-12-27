import { expect, it } from 'vitest';
import type { Connection } from '../src/gateway.js';
import { createMatrixFixture } from './pa-pure-owner-private-fixture.js';

it('executes create/apply/delete task mutations directly without LLM review across all pure-owner-private domains (Web, Feishu, WeChat, owner_only) while preserving fail-closed gateway-task-commands', async () => {
  const { db, service, gateway, principal, args, destinations } = createMatrixFixture();

  // 1) Web owner DM: returns { owner_private: true } with zero pa_operations rows.
  const webPrep = await service.actions.prepareChecked(principal, {
    ...args,
    request_key: 'task-web-create',
    task: {
      action: 'create',
      arguments: { conversation_id: destinations.ownerWebDm, title: 'Web private task', mode: 'dag', request_key: 'tg-web-1' },
    },
  });
  expect(webPrep).toEqual({ owner_private: true, conversation_id: destinations.ownerWebDm });
  expect(db.prepare('SELECT count(*) n FROM pa_operations').get()).toEqual({ n: 0 });

  // 2) Bound Feishu owner DM, bound WeChat owner DM, and owner_only native DM:
  //    all commit directly via executeDelegated with state='confirmed' and pure_owner_private evidence.
  for (const [label, conversationId] of [
    ['feishu', destinations.ownerFeishuDm],
    ['wechat', destinations.ownerWechatDm],
    ['owner_only', destinations.ownerOnlyDm],
  ] as const) {
    const createArgs = {
      conversation_id: conversationId,
      title: `${label} private plan`,
      mode: 'dag',
      request_key: `tg-${label}-create`,
    };
    const created = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-${label}-create`,
      task: { action: 'create', arguments: createArgs },
    });
    expect(created, `${label} create should confirm directly`).toMatchObject({
      state: 'confirmed',
      conversation_id: conversationId,
      result: { revision: 1 },
    });
    const opRow = db.prepare('SELECT state, evidence_json, verdict_json FROM pa_operations WHERE request_key=?').get(`op-${label}-create`) as any;
    expect(opRow).toEqual({
      state: 'confirmed',
      evidence_json: JSON.stringify({ pure_owner_private: true }),
      verdict_json: null,
    });

    // Idempotent retry returns the cached confirmed result; payload conflict throws 409.
    const retried = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-${label}-create`,
      task: { action: 'create', arguments: createArgs },
    });
    expect(retried).toEqual(created);
    await expect(service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-${label}-create`,
      task: { action: 'create', arguments: { ...createArgs, title: 'Tampered title' } },
    })).rejects.toMatchObject({ statusCode: 409, message: 'operation_key_content_conflict' });

    // Apply & delete also confirm directly without independent disclosure review.
    const graphId = created.result.graph_id as string;
    const applied = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-${label}-apply`,
      task: {
        action: 'apply',
        arguments: {
          graph_id: graphId,
          base_revision: 1,
          request_key: `tg-${label}-apply`,
          change_note: 'Update in private domain',
          operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'doing', result: 'In progress' } }],
        },
      },
    });
    expect(applied).toMatchObject({ state: 'confirmed', conversation_id: conversationId, result: { graph_id: graphId, revision: 2 } });

    const deleted = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-${label}-delete`,
      task: {
        action: 'delete',
        arguments: { graph_id: graphId, node_id: 'n1', base_revision: 2, request_key: `tg-${label}-delete` },
      },
    });
    expect(deleted).toMatchObject({ state: 'confirmed', conversation_id: conversationId });
    expect(db.prepare('SELECT 1 FROM task_graphs WHERE graph_id=?').get(graphId)).toBeUndefined();

    // Direct task_graph.command remains fail-closed for non-Web destinations.
    const directRes = await gateway.handle(principal as Connection, 'task_graph.command', {
      node_id: 'n',
      request_id: `direct-${label}`,
      agent_id: 'a',
      action: 'create',
      args: { conversation_id: conversationId, title: 'Direct bypass attempt', mode: 'dag', request_key: `direct-${label}` },
    });
    expect(directRes).toMatchObject({
      payload: { ok: false, error: { code: 'personal_reviewed_delivery_required' } },
    });
  }
});

it('still forces independent disclosure review for task mutations across all non-pure-owner-private domains and rejects excluded/malformed calls', async () => {
  const { db, service, principal, args, destinations } = createMatrixFixture();

  const reviewedTargets = [
    ['project_dm', destinations.projectDm],
    ['team_dm', destinations.teamDm],
    ['external_colleague_dm', destinations.externalColleagueDm],
    ['external_group', destinations.externalGroup],
    ['feishu_stranger_dm', destinations.feishuStrangerDm],
  ] as const;

  for (const [label, conversationId] of reviewedTargets) {
    const proposal = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-reviewed-${label}`,
      task: {
        action: 'create',
        arguments: { conversation_id: conversationId, title: `${label} task`, mode: 'dag', request_key: `tg-reviewed-${label}` },
      },
    });
    expect(proposal, `${label} must require independent review`).toMatchObject({
      state: 'prepared',
      proposal_ref: expect.any(String),
      evidence: expect.objectContaining({
        recipient: expect.objectContaining({ conversation_id: conversationId }),
      }),
    });
  }

  // Rebinding Feishu owner_open_id to another person immediately turns feishu-owner-dm into a reviewed domain.
  db.prepare("UPDATE agent_channels SET provider_runtime_json='{\"owner_open_id\":\"ou_other\"}' WHERE channel_id='ch-feishu'").run();
  const reboundProposal = await service.actions.prepareChecked(principal, {
    ...args,
    request_key: 'op-feishu-rebound',
    task: {
      action: 'create',
      arguments: { conversation_id: destinations.ownerFeishuDm, title: 'After owner rebind', mode: 'dag', request_key: 'tg-rebound' },
    },
  });
  expect(reboundProposal).toMatchObject({ state: 'prepared', proposal_ref: expect.any(String) });

  // Disabling the Feishu channel drops owner-private status: transport fails 403 and task falls back to reviewed.
  db.prepare("UPDATE agent_channels SET enabled=0 WHERE channel_id='ch-feishu'").run();
  await expect(service.actions.prepareChecked(principal, {
    ...args,
    request_key: 'op-feishu-disabled-transport',
    conversation_id: destinations.ownerFeishuDm,
    content: 'Disabled channel reply',
    transport: {
      kind: 'feishu',
      destination: { app_id: 'cli_app', source_id: 'feishu:cli_app:dm:ou_owner', chat_id: 'oc_owner' },
    },
  })).rejects.toMatchObject({ statusCode: 403, message: 'external_destination_not_verified' });
  const disabledTask = await service.actions.prepareChecked(principal, {
    ...args,
    request_key: 'op-feishu-disabled-task',
    task: {
      action: 'create',
      arguments: { conversation_id: destinations.ownerFeishuDm, title: 'Disabled channel task', mode: 'dag', request_key: 'tg-disabled' },
    },
  });
  expect(disabledTask).toMatchObject({ state: 'prepared', proposal_ref: expect.any(String) });

  // Malformed task+transport smuggling is rejected with 422.
  db.prepare("UPDATE agent_channels SET enabled=1, provider_runtime_json='{\"owner_open_id\":\"ou_owner\"}' WHERE channel_id='ch-feishu'").run();
  await expect(service.actions.prepareChecked(principal, {
    ...args,
    request_key: 'op-task-plus-transport',
    conversation_id: destinations.ownerFeishuDm,
    content: 'Smuggle attempt',
    task: {
      action: 'create',
      arguments: { conversation_id: destinations.ownerFeishuDm, title: 'Smuggled', mode: 'dag', request_key: 'tg-smuggle' },
    },
    transport: {
      kind: 'feishu',
      destination: { app_id: 'cli_app', source_id: 'feishu:cli_app:dm:ou_owner', chat_id: 'oc_owner' },
    },
  })).rejects.toMatchObject({ statusCode: 422, message: 'invalid_task_proposal' });

  // Excluding the conversation rejects with 403 destination_not_accessible.
  service.updatePolicy('o1', { expected_revision: 1, excluded_conversation_ids: [destinations.ownerFeishuDm] });
  await expect(service.actions.prepareChecked(principal, {
    ...args,
    request_key: 'op-feishu-excluded',
    task: {
      action: 'create',
      arguments: { conversation_id: destinations.ownerFeishuDm, title: 'Excluded', mode: 'dag', request_key: 'tg-excluded' },
    },
  })).rejects.toMatchObject({ statusCode: 403, message: 'destination_not_accessible' });
});

it('allows an owner_only PA to commit pure-owner-private Feishu/WeChat tasks directly while blocking external chats with collaboration_scope_restricted', async () => {
  const { db, service, principal, args, destinations } = createMatrixFixture();
  db.prepare("UPDATE agent_profiles SET collaboration_scope='owner_only' WHERE agent_id='a'").run();

  for (const [label, conversationId] of [
    ['feishu', destinations.ownerFeishuDm],
    ['wechat', destinations.ownerWechatDm],
  ] as const) {
    const res = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-priv-pa-${label}`,
      task: {
        action: 'create',
        arguments: { conversation_id: conversationId, title: `${label} owner_only PA task`, mode: 'dag', request_key: `tg-priv-pa-${label}` },
      },
    });
    expect(res).toMatchObject({ state: 'confirmed', conversation_id: conversationId, result: { revision: 1 } });
  }

  for (const blockedTarget of [destinations.externalColleagueDm, destinations.feishuStrangerDm]) {
    await expect(service.actions.prepareChecked(principal, {
      ...args,
      request_key: `op-priv-pa-blocked-${blockedTarget}`,
      task: {
        action: 'create',
        arguments: { conversation_id: blockedTarget, title: 'Blocked external task', mode: 'dag', request_key: `tg-blocked-${blockedTarget}` },
      },
    })).rejects.toMatchObject({ statusCode: 403, detail: { code: 'collaboration_scope_restricted' } });
  }
});
