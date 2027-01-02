import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { seedDatabaseFile } from './helpers/database-file.js';
import { createServerFixture, temporaryDirectory } from './server-fixture.js';

it('keeps registration closed to uninvited visitors, admits invites directly, and never lets an invalid invitation fall back to an application', async () => {
  const {app,register,request} = await createServerFixture();
  const owner=await register('owner');
  const post=(username:string,invite_code?:string)=>app.inject({method:'POST',url:'/im/v1/auth/register',payload:{username,password:'password-123',invite_code}});
  const config=(await app.inject({url:'/im/v1/auth/config'})).json();
  expect(config).toMatchObject({public_application_enabled:false,registration_mode:'invite',team_name:"owner's Crew"});
  expect(owner.user).toMatchObject({membership_status:'active',team_role:'owner',team:{active_member_count:1,pending_request_count:0}});
  expect(owner.user).not.toHaveProperty('personal_space_enabled');
  expect((await post('uninvited')).json()).toMatchObject({detail:{code:'invite_required'}});
  const invite=(await request(owner.access_token,'POST','/im/v1/company/invites',{})).json();
  expect((await app.inject({url:'/im/v1/auth/invite-preview?code='+invite.code})).json()).toMatchObject({valid:true,team_name:config.team_name});
  const member=(await post('member',invite.code)).json();
  expect(member.user).toMatchObject({membership_status:'active',team_role:'member'});
  expect((await request(member.access_token,'PUT','/im/v1/team/settings',{public_application_enabled:true})).statusCode).toBe(403);
  expect((await request(owner.access_token,'PUT','/im/v1/team/settings',{name:'Design Crew',public_application_enabled:true})).statusCode).toBe(200);
  const invalid=await post('bad-invite','not-an-invitation');
  expect(invalid.statusCode).toBe(403);
  expect(invalid.json()).toMatchObject({detail:{code:'invite_invalid'}});
  expect(app.im.identity.get("SELECT id FROM users WHERE username='bad-invite'")).toBeUndefined();
});

it('registers an application once, keeps pending accounts restricted, and allows invitation recovery from rejection but not suspension', async () => {
  const {app,register,request,db}=await createServerFixture();
  const owner=await register('owner');
  await request(owner.access_token,'PUT','/im/v1/team/settings',{public_application_enabled:true});
  const applicant=(await app.inject({method:'POST',url:'/im/v1/auth/register',payload:{username:'applicant',password:'password-123'}})).json();
  expect(applicant.user).toMatchObject({membership_status:'pending',team_role:null});
  expect(applicant.user).not.toHaveProperty('team');
  expect((await request(applicant.access_token,'GET','/im/v1/auth/me')).statusCode).toBe(200);
  expect((await request(applicant.access_token,'GET','/im/v1/contacts')).statusCode).toBe(403);
  expect((await request(applicant.access_token,'POST','/im/v1/company/join',{})).statusCode).toBe(410);
  await request(owner.access_token,'PUT','/im/v1/team/settings',{public_application_enabled:false});
  expect((await request(owner.access_token,'GET','/im/v1/auth/me')).json().team).toMatchObject({public_application_enabled:false,pending_request_count:1});
  const pending=(await request(owner.access_token,'GET','/im/v1/company/members?status=pending')).json();
  expect(pending.members.map((user:any)=>user.id)).toEqual([applicant.user.id]);
  expect((await request(owner.access_token,'POST',`/im/v1/company/members/${applicant.user.id}/reject`,{})).json().membership_status).toBe('rejected');
  expect((await request(owner.access_token,'POST',`/im/v1/company/members/${applicant.user.id}/approve`,{})).statusCode).toBe(409);
  const invite=(await request(owner.access_token,'POST','/im/v1/company/invites',{max_uses:1})).json();
  const admitted=await request(applicant.access_token,'POST','/im/v1/team/redeem-invite',{code:invite.code});
  expect(admitted.statusCode).toBe(200);
  expect(admitted.json()).toMatchObject({membership_status:'active',team_role:'member',team:{pending_request_count:0}});
  expect(db.prepare('SELECT use_count FROM auth_invite_codes WHERE id=?').get(invite.id)).toEqual({use_count:1});
  expect((await request(applicant.access_token,'GET','/im/v1/contacts')).statusCode).toBe(200);
  expect((await request(owner.access_token,'POST',`/im/v1/company/members/${applicant.user.id}/suspend`,{})).statusCode).toBe(200);
  expect((await request(applicant.access_token,'GET','/im/v1/auth/me')).statusCode).toBe(401);
  const suspended=(await app.inject({method:'POST',url:'/im/v1/auth/login',payload:{username:'applicant',password:'password-123'}})).json();
  expect(suspended.user).toMatchObject({membership_status:'suspended',team_role:null});
  expect((await request(suspended.access_token,'POST','/im/v1/team/redeem-invite',{code:invite.code})).statusCode).toBe(409);
  expect((await request(suspended.access_token,'GET','/im/v1/contacts')).statusCode).toBe(403);
});

it('does not let another administrator suspend the team owner', async () => {
  const {register,request,db}=await createServerFixture();
  const owner=await register('owner'),admin=await register('administrator');
  db.prepare('UPDATE users SET is_company_admin=1 WHERE id=?').run(admin.user.id);
  const response=await request(admin.access_token,'POST',`/im/v1/company/members/${owner.user.id}/suspend`,{});
  expect(response.statusCode).toBe(409);
  expect((await request(owner.access_token,'GET','/im/v1/auth/me')).json()).toMatchObject({membership_status:'active',team_role:'owner'});
});

it('names only the creator of a usable invitation without consuming it', async () => {
  const { app, register } = await createServerFixture();
  await register('owner');
  const creator = await register('lin', '林遥');
  const { identity } = app.im;
  const invite = identity.createInvite(creator.user.id, { maxUses: 1 }, 'http://localhost');
  const preview = async (code: string) => (await app.inject({ url: '/im/v1/auth/invite-preview?code=' + code })).json();
  const team_name = identity.teamSettings().name;
  expect(await preview(invite.code)).toEqual({ valid: true, team_name, inviter_display_name: '林遥' });
  expect(await preview(invite.code)).toEqual({ valid: true, team_name, inviter_display_name: '林遥' });
  for (const field of ['expires_at = 1', 'revoked_at = 1', 'use_count = 1']) {
    const other = identity.createInvite(creator.user.id, { maxUses: 1 }, 'http://localhost');
    app.im.db.prepare(`UPDATE auth_invite_codes SET ${field} WHERE code = ?`).run(other.code);
    expect(await preview(other.code)).toEqual({ valid: false, team_name });
  }
  expect(await preview('missing')).toEqual({ valid: false, team_name });
});

it('supports capped no-approval open join on centralized servers, falls back to pending at capacity, and lets invites and manual approvals through', async () => {
  const { app, register, request } = await createServerFixture();
  const owner = await register('owner');

  const updated = await request(owner.access_token, 'PUT', '/im/v1/team/settings', {
    name: '内源交流广场',
    welcome_note: '内网公共交流与体验空间，欢迎加入一起玩耍',
    open_join_enabled: true,
    open_join_max_members: 2,
  });
  expect(updated.statusCode).toBe(200);
  expect(updated.json()).toMatchObject({
    name: '内源交流广场',
    welcome_note: '内网公共交流与体验空间，欢迎加入一起玩耍',
    public_application_enabled: true,
    open_join_enabled: true,
    open_join_max_members: 2,
  });

  const beforeCap = (await app.inject({ url: '/im/v1/auth/config' })).json();
  expect(beforeCap).toMatchObject({
    team_name: '内源交流广场',
    team_welcome_note: '内网公共交流与体验空间，欢迎加入一起玩耍',
    public_application_enabled: true,
    admission_mode: 'open_instant',
    open_join_capacity_reached: false,
  });

  // Member #2 joins without an invite and becomes active immediately.
  const second = (await app.inject({
    method: 'POST',
    url: '/im/v1/auth/register',
    payload: { username: 'alice', password: 'password-123' },
  })).json();
  expect(second.user).toMatchObject({ membership_status: 'active', team_role: 'member' });

  // Active member count is now 2 === cap -> public config flips to approval fallback without leaking exact counts.
  const atCap = (await app.inject({ url: '/im/v1/auth/config' })).json();
  expect(atCap).toMatchObject({
    public_application_enabled: true,
    admission_mode: 'approval_required',
    open_join_capacity_reached: true,
  });
  expect(atCap).not.toHaveProperty('active_member_count');

  // Member #3 registers without invite -> gracefully falls back to pending approval.
  const third = (await app.inject({
    method: 'POST',
    url: '/im/v1/auth/register',
    payload: { username: 'bob', password: 'password-123' },
  })).json();
  expect(third.user).toMatchObject({ membership_status: 'pending', team_role: null });

  // Valid invite still admits immediately even when above the auto-join cap.
  const invite = (await request(owner.access_token, 'POST', '/im/v1/company/invites', {})).json();
  const invited = (await app.inject({
    method: 'POST',
    url: '/im/v1/auth/register',
    payload: { username: 'charlie', password: 'password-123', invite_code: invite.code },
  })).json();
  expect(invited.user).toMatchObject({ membership_status: 'active', team_role: 'member' });

  // Admin manual approval also still works above the auto-join cap.
  const approved = await request(owner.access_token, 'POST', `/im/v1/company/members/${third.user.id}/approve`, {});
  expect(approved.statusCode).toBe(200);
  expect(approved.json()).toMatchObject({ membership_status: 'active' });

  // Suspending members frees auto-join capacity again.
  await request(owner.access_token, 'POST', `/im/v1/company/members/${second.user.id}/suspend`, {});
  await request(owner.access_token, 'POST', `/im/v1/company/members/${invited.user.id}/suspend`, {});
  await request(owner.access_token, 'POST', `/im/v1/company/members/${third.user.id}/suspend`, {});
  const afterFree = (await app.inject({ url: '/im/v1/auth/config' })).json();
  expect(afterFree).toMatchObject({
    admission_mode: 'open_instant',
    open_join_capacity_reached: false,
  });
});

it('rejects open join on local solo crews and enforces IM_OPEN_JOIN_MAX_MEMBERS ceiling on centralized servers', async () => {
  const dir = temporaryDirectory('im-solo-open-join-');
  const soloSecret = 'a'.repeat(64);
  const soloApp = await createServer({
    dbPath: seedDatabaseFile(join(dir, 'im.db')),
    publicUrl: 'http://127.0.0.1:8011',
    jwtSecret: 'im-solo-test-secret',
    soloMode: true,
    soloBootstrapSecret: soloSecret,
  });
  try {
    const bootstrapped = (await soloApp.inject({
      method: 'POST',
      url: '/im/v1/auth/solo-bootstrap',
      headers: { 'x-crewden-solo-bootstrap': soloSecret },
      payload: { display_name: 'Solo Owner', locale: 'zh-CN' },
    })).json();
    const soloRes = await soloApp.inject({
      method: 'PUT',
      url: '/im/v1/team/settings',
      headers: { authorization: `Bearer ${bootstrapped.access_token}` },
      payload: { open_join_enabled: true },
    });
    expect(soloRes.statusCode).toBe(422);
  } finally {
    await soloApp.close();
  }

  const prevCeiling = process.env.IM_OPEN_JOIN_MAX_MEMBERS;
  process.env.IM_OPEN_JOIN_MAX_MEMBERS = '50';
  try {
    const central = await createServerFixture();
    const owner = await central.register('owner');
    const tooHigh = await central.request(owner.access_token, 'PUT', '/im/v1/team/settings', {
      open_join_enabled: true,
      open_join_max_members: 100,
    });
    expect(tooHigh.statusCode).toBe(422);
    const ok = await central.request(owner.access_token, 'PUT', '/im/v1/team/settings', {
      open_join_enabled: true,
      open_join_max_members: 50,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      open_join_enabled: true,
      open_join_max_members: 50,
      open_join_max_members_ceiling: 50,
    });
  } finally {
    if (prevCeiling === undefined) delete process.env.IM_OPEN_JOIN_MAX_MEMBERS;
    else process.env.IM_OPEN_JOIN_MAX_MEMBERS = prevCeiling;
  }
});

it('does not freeze IM_TEAM_WELCOME_NOTE env fallback into SQLite during setup or partial team settings updates', async () => {
  const prevNote = process.env.IM_TEAM_WELCOME_NOTE;
  process.env.IM_TEAM_WELCOME_NOTE = 'Env preset welcome';
  try {
    const { app, register, request } = await createServerFixture();
    const owner = await register('owner');
    // Partial update omitting welcome_note must keep DB welcome_note NULL so env changes remain live.
    await request(owner.access_token, 'PUT', '/im/v1/team/settings', { name: 'Renamed Crew' });
    expect((await app.inject({ url: '/im/v1/auth/config' })).json().team_welcome_note).toBe('Env preset welcome');
    process.env.IM_TEAM_WELCOME_NOTE = 'Updated env welcome';
    expect((await app.inject({ url: '/im/v1/auth/config' })).json().team_welcome_note).toBe('Updated env welcome');
    delete process.env.IM_TEAM_WELCOME_NOTE;
    expect((await app.inject({ url: '/im/v1/auth/config' })).json().team_welcome_note).toBeNull();
  } finally {
    if (prevNote === undefined) delete process.env.IM_TEAM_WELCOME_NOTE;
    else process.env.IM_TEAM_WELCOME_NOTE = prevNote;
  }
});
