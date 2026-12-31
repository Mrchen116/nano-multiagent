import {expect, it} from 'vitest';
import {identityHttp} from '@nano/product-contracts/im-identity-http';
import {createServerFixture} from './server-fixture.js';

it('keeps both legacy credential-bearing routes separate from PA invitations for all admins', async () => {
  const {app, db, register, request} = await createServerFixture('https://example.test');
  const owner = await register('owner'), other = await register('admin'), member = await register('member');
  db.prepare('UPDATE users SET is_company_admin=1 WHERE id=?').run(other.user.id);
  const ordinary = (await request(owner.access_token, 'POST','/im/v1/company/invites', {})).json();
  const invite = app.im.identity.createInvite(owner.user.id, {maxUses: 1}, app.im.publicUrl);
  db.prepare('INSERT INTO pa_protected_invites(invite_id,owner_user_id) VALUES (?,?)').run(invite.id, owner.user.id);
  const list = '/im/v1/company/protected-invites';
  const target = list + '/' + invite.id;
  for (const account of [owner, other]) {
    const legacy = await request(account.access_token,'GET','/im/v1/company/invites');
    expect(legacy.body).not.toContain(invite.code);
    expect(identityHttp.invites.response.parse(legacy.json()).invites).toContainEqual(ordinary);
    const revoke = await request(account.access_token,'POST','/im/v1/company/invites/'+invite.id+'/revoke',{});
    expect(revoke.statusCode).toBe(404);
    expect(revoke.body).not.toContain(invite.code);
    const metadata = await request(account.access_token,'GET',list);
    expect(metadata.body).not.toContain(invite.code);
    expect(metadata.json()).toMatchObject({invites:[{id:invite.id,status:'active',can_claim:account===owner}]});
  }
  expect((await request(member.access_token,'GET',list)).statusCode).toBe(403);
  expect((await request(other.access_token,'POST',target+'/claim',{})).statusCode).toBe(403);
  const claim = await request(owner.access_token,'POST',target+'/claim',{});
  expect(claim.json()).toEqual({invite_url:invite.invite_url});
  expect(claim.headers['cache-control']).toContain('no-store');
  db.prepare('UPDATE users SET is_company_admin=0 WHERE id=?').run(owner.user.id);
  expect((await request(owner.access_token,'POST',target+'/claim',{})).statusCode).toBe(403);
  db.prepare('UPDATE users SET is_company_admin=1 WHERE id=?').run(owner.user.id);
  const revoked = await request(other.access_token,'POST',target+'/revoke',{});
  expect(revoked.json()).toMatchObject({id:invite.id,status:'revoked',can_claim:false});
  expect(revoked.body).not.toContain(invite.code);
  expect((await request(owner.access_token,'POST',target+'/claim',{})).statusCode).toBe(409);
  expect((await request(owner.access_token,'POST',list+'/'+ordinary.id+'/claim',{})).statusCode).toBe(404);
  expect((await request(other.access_token,'POST','/im/v1/company/invites/'+ordinary.id+'/revoke',{})).json())
    .toMatchObject({status:'revoked',code:ordinary.code});
});
