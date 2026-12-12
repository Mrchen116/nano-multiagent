import { expect, it } from 'vitest';
import { createServerFixture } from './server-fixture.js';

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
