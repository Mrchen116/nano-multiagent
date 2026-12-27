import { describe, expect, it } from 'vitest';
import { createServerFixture } from './server-fixture.js';

describe('GET /im/v1/auth/invite-preview optional public agent summary', () => {
  it('returns only public signature and integer avatar_variant for active team-scoped digital employees, and hides private/project/PA/disabled/deleting/suspended-owner agents', async () => {
    const { app, register, request, db } = await createServerFixture();
    const owner = await register('owner');
    const invite = (await request(owner.access_token, 'POST', '/im/v1/company/invites', {})).json();

    const memberInvite = (await request(owner.access_token, 'POST', '/im/v1/company/invites', {})).json();
    const suspendedMember = (await app.inject({
      method: 'POST',
      url: '/im/v1/auth/register',
      payload: { username: 'suspended_owner', password: 'password-123', invite_code: memberInvite.code },
    })).json();
    expect((await request(owner.access_token, 'POST', `/im/v1/company/members/${suspendedMember.user.id}/suspend`, {})).statusCode).toBe(200);

    const insertAgent = (opts: {
      id: string;
      name: string;
      ownerId?: string;
      scope?: 'team' | 'project' | 'owner_only';
      description?: string;
      signature?: string | null;
      avatarVariant?: number | null;
      spaceId?: string;
      isStale?: number;
      lifecycleDesired?: 'enabled' | 'disabled';
      isPa?: boolean;
      deleting?: boolean;
    }) => {
      const ownerId = opts.ownerId ?? owner.user.owner_id;
      db.prepare(
        `INSERT INTO agent_profiles (agent_id, owner_id, display_name, description, collaboration_scope, avatar_variant, space_id, is_stale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
      ).run(
        opts.id,
        ownerId,
        opts.name,
        opts.description ?? 'TOP_SECRET_OWNER_ONLY_DESCRIPTION',
        opts.scope ?? 'team',
        opts.avatarVariant ?? null,
        opts.spaceId ?? 'company:default',
        opts.isStale ?? 0,
      );
      if (opts.signature) {
        db.prepare(
          `INSERT INTO agent_signatures (agent_id, owner_id, mode, signature, status, generation) VALUES (?, ?, 'custom', ?, 'ready', '1')`,
        ).run(opts.id, ownerId, opts.signature);
      }
      if (opts.lifecycleDesired) {
        db.prepare(
          `INSERT OR REPLACE INTO agent_lifecycle (agent_id, desired, revision, requested_at, observed) VALUES (?, ?, 1, '2026-12-26T00:00:00Z', ?)`,
        ).run(opts.id, opts.lifecycleDesired, opts.lifecycleDesired);
      }
      if (opts.isPa) {
        db.prepare(
          `INSERT INTO personal_agent_bindings (binding_id, owner_id, owner_user_id, agent_id, node_id, node_epoch, conversation_id, display_name, request_key, status, created_at)
           VALUES (?, ?, ?, ?, 'node-1', 1, ?, ?, ?, 'active', '2026-12-26T00:00:00Z')`,
        ).run(`bind-${opts.id}`, ownerId, owner.user.id, opts.id, `conv-${opts.id}`, opts.name, `req-${opts.id}`);
      }
      if (opts.deleting) {
        db.prepare(
          `INSERT INTO agent_deletions (agent_id, operation_id, request_id, owner_id, node_id, node_epoch, revision, profile_version, state)
           VALUES (?, ?, ?, ?, 'node-1', 1, 1, 1, 'pending')`,
        ).run(opts.id, `op-${opts.id}`, `req-${opts.id}`, ownerId);
      }
    };

    insertAgent({
      id: 'code-reviewer',
      name: '代码审查官',
      scope: 'team',
      description: 'PRIVATE_NOTES_DO_NOT_LEAK',
      signature: '专注 PR 架构与安全审查',
      avatarVariant: 7,
    });
    insertAgent({ id: 'no-sig-agent', name: '无签名助手', scope: 'team', description: 'PRIVATE_ONLY', signature: null, avatarVariant: 0 });
    insertAgent({ id: 'private-agent', name: '私有助手', scope: 'owner_only', signature: '不可公开' });
    insertAgent({ id: 'project-agent', name: '项目助手', scope: 'project', signature: '仅私密群' });
    insertAgent({ id: 'pa-agent', name: '个人助手', scope: 'team', signature: 'PA 不可预览', isPa: true });
    insertAgent({ id: 'disabled-agent', name: '停用助手', scope: 'team', signature: '已停用', lifecycleDesired: 'disabled' });
    insertAgent({ id: 'deleting-agent', name: '待删助手', scope: 'team', signature: '待删除', deleting: true });
    insertAgent({ id: 'stale-agent', name: '陈旧助手', scope: 'team', signature: '陈旧', isStale: 1 });
    insertAgent({ id: 'other-space-agent', name: '私域助手', scope: 'team', signature: '非默认空间', spaceId: 'personal:owner' });
    insertAgent({ id: 'suspended-owner-agent', name: '停用成员助手', ownerId: suspendedMember.user.owner_id, scope: 'team', signature: '主人已停用' });

    const getPreview = async (code: string, agent?: string) => {
      const qs = agent ? `code=${encodeURIComponent(code)}&agent=${encodeURIComponent(agent)}` : `code=${encodeURIComponent(code)}`;
      const res = await app.inject({ url: `/im/v1/auth/invite-preview?${qs}` });
      expect(res.statusCode).toBe(200);
      return res.json();
    };

    // Valid team digital employee with public signature & integer avatar_variant; never leaks description
    const ok = await getPreview(invite.code, 'code-reviewer');
    expect(ok).toMatchObject({
      valid: true,
      agent: {
        agent_id: 'code-reviewer',
        display_name: '代码审查官',
        signature: '专注 PR 架构与安全审查',
        avatar_variant: 7,
      },
    });
    expect(JSON.stringify(ok)).not.toContain('PRIVATE_NOTES_DO_NOT_LEAK');
    expect(ok.agent).not.toHaveProperty('description');

    // Valid team digital employee with no public signature -> never falls back to description
    const noSig = await getPreview(invite.code, 'no-sig-agent');
    expect(noSig.agent).toEqual({
      agent_id: 'no-sig-agent',
      display_name: '无签名助手',
      avatar_variant: 0,
    });
    expect(JSON.stringify(noSig)).not.toContain('PRIVATE_ONLY');

    // Filtered cases must omit `agent` completely
    for (const hiddenId of [
      'private-agent',
      'project-agent',
      'pa-agent',
      'disabled-agent',
      'deleting-agent',
      'stale-agent',
      'other-space-agent',
      'suspended-owner-agent',
      'missing-agent',
    ]) {
      const res = await getPreview(invite.code, hiddenId);
      expect(res.valid, `valid for ${hiddenId}`).toBe(true);
      expect(res.agent, `agent omitted for ${hiddenId}`).toBeUndefined();
    }

    // Invalid invite code must never leak agent even if public
    const badInvite = await getPreview('invalid-code-xyz', 'code-reviewer');
    expect(badInvite.valid).toBe(false);
    expect(badInvite.agent).toBeUndefined();
  });
});
