import { contactsRevision } from '../src/contact-changes.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type WebSocket from 'ws';
import { PersonalAgentCreation } from '../src/personal-agent-creation.js';
import { createServer } from '../src/server.js';
import { connectStubbedSoloHostNode, VALID_SECRET } from './helpers/solo-multidevice-harness.js';

describe('Solo in-place small team hosting, server-side owner_only defaults, and colleague isolation', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-solo-team-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('forces owner_only across all creation entrypoints before team hosting, auto-activates invited teammates, isolates PA, and serves Solo /install.sh', async () => {
    const dir = makeDir();
    const releaseDir = join(dir, 'release');
    mkdirSync(releaseDir, { recursive: true });
    writeFileSync(
      join(releaseDir, 'manifest.json'),
      JSON.stringify({
        version: '1.2.3',
        source_commit: 'b'.repeat(40),
        sha256: 'a'.repeat(64),
        package: 'nano-node.tgz',
        node_major: 24,
        pnpm_version: '11.7.0',
        updater_protocol: 1,
        data_epoch: 1,
        download_url: 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz',
      }),
    );

    const app = await createServer({
      dbPath: join(dir, 'solo-team.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
      nodeReleaseDir: releaseDir,
      soloMode: true,
      soloAllowLan: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    const addr = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(addr).port;
    let hostWs: WebSocket | undefined;
    try {
      const boot = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/auth/solo-bootstrap',
          remoteAddress: '127.0.0.1',
          headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
          payload: { display_name: 'Alice Owner' },
        })
      ).json();
      const ownerToken = boot.access_token as string;
      const ownerUserId = boot.user.id as string;
      const ownerId = boot.user.owner_id as string;

      const initialCfg = (await app.inject({ method: 'GET', url: '/im/v1/auth/config' })).json();
      expect(initialCfg).toMatchObject({
        registration_mode: 'invite',
        solo_mode: true,
        public_application_enabled: false,
      });
      const blockedJoin = await app.inject({
        method: 'POST',
        url: '/im/v1/company/join',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(blockedJoin.statusCode).toBe(410);

      hostWs = await connectStubbedSoloHostNode(app, port, ownerToken);

      const paRes = await app.inject({
        method: 'POST',
        url: '/im/v1/personal-agent',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {
          node_id: 'node-host',
          display_name: 'Alice PA',
          request_key: 'pa-req-1',
          collaboration_scope: 'team',
        },
      });
      expect(paRes.statusCode).toBe(201);
      expect(paRes.json().binding.collaboration_scope).toBe('owner_only');
      const paBinding = app.im.personal!.binding(ownerId)!;

      const createReviewerRes = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/node-host/agents',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {
          agent_id: 'code-reviewer',
          display_name: 'Code Reviewer',
          collaboration_scope: 'team',
        },
      });
      expect(createReviewerRes.statusCode).toBe(201);
      expect(createReviewerRes.json().collaboration_scope).toBe('owner_only');

      const sourceMsg = app.im.messaging.insertMessage(
        paBinding.conversation_id,
        ownerUserId,
        'user',
        'Please create a helper agent',
        [],
        'create-request',
        'completed',
      );
      const paCreator = new PersonalAgentCreation(app.im.personal!, () => {});
      const paOptions = await paCreator.handle(paBinding, { action: 'options' });
      expect(paOptions.defaults.collaboration_scope).toBe('owner_only');
      const paCreated = await paCreator.handle(paBinding, {
        action: 'create',
        request_key: 'pa-tool-agent-1',
        source_message_id: sourceMsg.id as string,
        configuration: {
          agent_id: 'pa-built-helper',
          display_name: 'PA Built Helper',
          collaboration_scope: 'team',
        },
      });
      expect(paCreated.status).toBe('created');
      expect(paCreated.agent.collaboration_scope).toBe('owner_only');

      const beforeHosting = contactsRevision(app.im.db);
      const enableNoShare = await app.inject({
        method: 'PUT',
        url: '/im/v1/solo/team-hosting',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: { invite_enabled: true },
      });
      expect(enableNoShare.statusCode).toBe(200);
      expect(contactsRevision(app.im.db)).not.toBe(beforeHosting);
      expect(enableNoShare.json()).toMatchObject({
        invite_enabled: true,
        team_hosting_enabled: true,
        invite_code: expect.any(String),
        invite_url: null,
      });

      const shareOrigin = `http://192.168.1.55:${port}`;
      await app.inject({
        method: 'PUT',
        url: '/im/v1/auth/solo-access-policy',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: {
          allowed_origins: [shareOrigin],
          share_origin: shareOrigin,
          primary_host_node_id: 'node-host',
        },
      });

      const installScript = await app.inject({ method: 'GET', url: '/install.sh' });
      expect(installScript.statusCode).toBe(200);
      expect(installScript.body).toContain(`NANO_ORIGIN='${shareOrigin}'`);
      expect(installScript.body).toContain('--pairing-code "$PAIRING_CODE"');

      const hostingWithShare = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/solo/team-hosting',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json();
      const firstInviteCode = hostingWithShare.invite_code as string;
      expect(hostingWithShare.invite_url?.startsWith(`${shareOrigin}/register?invite=${firstInviteCode}`)).toBe(true);

      const cfgActive = (await app.inject({ method: 'GET', url: '/im/v1/auth/config' })).json();
      expect(cfgActive).toMatchObject({
        registration_mode: 'invite',
        solo_mode: true,
        public_application_enabled: false,
      });

      const rotated = (
        await app.inject({
          method: 'PUT',
          url: '/im/v1/solo/team-hosting',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { rotate_invite: true },
        })
      ).json();
      expect(rotated.invite_code).not.toBe(firstInviteCode);

      const oldInviteAttempt = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        remoteAddress: '192.168.1.60',
        headers: { 'content-type': 'application/json' },
        payload: {
          username: 'bob_old',
          password: 'Password123!',
          display_name: 'Bob',
          invite_code: firstInviteCode,
        },
      });
      expect(oldInviteAttempt.statusCode).toBe(403);

      const bobReg = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        remoteAddress: '192.168.1.61',
        headers: { 'content-type': 'application/json' },
        payload: {
          username: 'bob',
          password: 'Password123!',
          display_name: 'Bob Colleague',
          invite_code: rotated.invite_code,
        },
      });
      expect(bobReg.statusCode).toBe(201);
      const bobBody = bobReg.json();
      expect(bobBody.user).toMatchObject({
        username: 'bob',
        membership_status: 'active',
        is_company_admin: false,
        is_solo_owner: false,
      });
      const bobToken = bobBody.access_token as string;

      const resetLinkRes = await app.inject({
        method: 'POST',
        url: `/im/v1/company/members/${bobBody.user.id}/password-reset-link`,
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(resetLinkRes.statusCode).toBe(200);
      expect(resetLinkRes.json().reset_url.startsWith(`${shareOrigin}/reset-password#token=`)).toBe(true);

      const companyInvitesRes = await app.inject({
        method: 'GET',
        url: '/im/v1/company/invites',
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(companyInvitesRes.statusCode).toBe(200);
      expect(companyInvitesRes.json().invites[0].invite_url.startsWith(`${shareOrigin}/register?invite=`)).toBe(true);

      for (const [method, url] of [
        ['GET', '/im/v1/solo/devices'],
        ['GET', '/im/v1/solo/team-hosting'],
        ['PUT', '/im/v1/solo/team-hosting'],
        ['POST', '/im/v1/solo/pairings'],
      ] as const) {
        const forbidden = await app.inject({
          method,
          url,
          headers: {
            authorization: `Bearer ${bobToken}`,
            ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}),
          },
          ...(method !== 'GET'
            ? { payload: method === 'POST' ? { kind: 'client', share_origin: shareOrigin } : {} }
            : {}),
        });
        expect(forbidden.statusCode, `${method} ${url} for colleague`).toBe(403);
      }

      const bobAgentContactsBefore = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/contacts?kind=agent',
          headers: { authorization: `Bearer ${bobToken}` },
        })
      ).json();
      expect((bobAgentContactsBefore.items ?? bobAgentContactsBefore).map((c: any) => c.id)).toEqual([]);

      const reviewerMirror = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/agents/code-reviewer/config?source=mirror',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json();
      const unconfirmedWiden = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/code-reviewer/config',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {
          display_name: reviewerMirror.display_name,
          profile_version: reviewerMirror.profile_version,
          collaboration_scope: 'team',
        },
      });
      expect(unconfirmedWiden.statusCode).toBe(409);

      const confirmedWiden = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/code-reviewer/config',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {
          display_name: reviewerMirror.display_name,
          profile_version: reviewerMirror.profile_version,
          collaboration_scope: 'team',
          confirm_scope_widen: true,
        },
      });
      expect(confirmedWiden.statusCode).toBe(200);
      expect(confirmedWiden.json().collaboration_scope).toBe('team');

      const bobPeople = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/contacts',
          headers: { authorization: `Bearer ${bobToken}` },
        })
      ).json();
      const bobContactIds = (bobPeople.items ?? bobPeople).map((c: any) => c.id ?? c.user_id);
      expect(bobContactIds).toContain(ownerUserId);
      expect(
        (bobPeople.items ?? bobPeople).some((c: any) => c.agent_id === 'code-reviewer' || c.username === 'agent:code-reviewer'),
      ).toBe(true);
      expect(
        (bobPeople.items ?? bobPeople).some(
          (c: any) => c.agent_id === paBinding.agent_id || c.agent_id === 'pa-built-helper',
        ),
      ).toBe(false);

      const disabledHosting = (
        await app.inject({
          method: 'PUT',
          url: '/im/v1/solo/team-hosting',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { invite_enabled: false },
        })
      ).json();
      expect(disabledHosting).toMatchObject({
        invite_enabled: false,
        team_hosting_enabled: true,
        invite_code: null,
        invite_url: null,
      });

      const lateVisitor = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        remoteAddress: '192.168.1.62',
        headers: { 'content-type': 'application/json' },
        payload: {
          username: 'charlie',
          password: 'Password123!',
          invite_code: rotated.invite_code,
        },
      });
      expect(lateVisitor.statusCode).toBe(403);

      const bobStillActive = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/me',
        headers: { authorization: `Bearer ${bobToken}` },
      });
      expect(bobStillActive.statusCode).toBe(200);
      expect(bobStillActive.json().membership_status).toBe('active');
    } finally {
      hostWs?.close();
      await app.close();
    }
  });
});
