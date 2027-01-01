import {expect, it} from 'vitest';
import {identityHttp} from '@nano/product-contracts/im-identity-http';
import {createServerFixture} from './server-fixture.js';
import {planAdminOperation} from '../src/pa-admin-operations.js';

it('shares delegated invitations with every current administrator through ordinary routes', async () => {
  const {app, db, register, request} = await createServerFixture('https://example.test');
  const owner = await register('owner'), other = await register('admin'), member = await register('member');
  db.prepare('UPDATE users SET is_company_admin=1 WHERE id=?').run(other.user.id);
  const path='/im/v1/company/invites';
  const actor=app.im.identity.user(owner.user.id)!;
  const {invite}=planAdminOperation(app.im,actor,'team.invite',{max_uses:1,expires_in_hours:24}).execute!();
  for (const account of [owner,other]) {
    const list=await request(account.access_token,'GET',path);
    expect(identityHttp.invites.response.parse(list.json()).invites).toContainEqual(invite);
  }
  expect((await request(member.access_token,'GET',path)).statusCode).toBe(403);
  const target=path+'/'+invite.id+'/revoke';
  expect((await request(member.access_token,'POST',target,{})).statusCode).toBe(403);
  expect((await request(other.access_token,'POST',target,{})).json()).toMatchObject({id:invite.id,status:'revoked'});
  expect(app.im.identity.listInvites(app.im.publicUrl).find(item=>item.id===invite.id)?.status).toBe('revoked');
});
