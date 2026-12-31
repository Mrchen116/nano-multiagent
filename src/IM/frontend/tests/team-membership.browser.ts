import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from '../../../../apps/im-server/src/server.js';

const dir = await mkdtemp(join(tmpdir(), 'nano-team-browser-'));
const password = 'isolated-test-password';
const app = await createServer({
  publicUrl: 'http://127.0.0.1', dbPath: join(dir, 'im.db'), jwtSecret: 'test-only',
  frontendDistDir: fileURLToPath(new URL('../dist/', import.meta.url)),
});
let browser: Browser | undefined;
try {
  const admin = await app.im.identity.setupInitialAdmin({username:'browser-admin', password, displayName:'Team Administrator', teamName:'Browser Crew'});
  app.im.identity.updateTeamSettings(app.im.identity.user(admin.user.id)!, {public_application_enabled:true});
  app.im.identity.run("INSERT INTO conversations(id,title,visibility,space_id,created_at) VALUES('browser-room','Team room','public','company:default','now')");
  app.im.db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,display_name,collaboration_scope,created_at,updated_at)
    VALUES('planner',?,'Planner','team','now','now')`).run(admin.user.owner_id);
  app.im.messaging.agentUser('planner');
  const origin = await app.listen({host:'127.0.0.1',port:0});
  process.env.IM_BROWSER_ORIGINS = origin;
  browser = await chromium.launch();
  const applicant = await browser.newPage({locale:'en-US'});
  const manager = await browser.newPage({locale:'en-US'});

  async function signIn(page: Page, username: string) {
    await page.goto(new URL('/login', origin).href);
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password',{exact:true}).fill(password);
    const [login] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + '/im/v1/auth/login'),
      page.getByRole('button',{name:'Sign in',exact:true}).click(),
    ]);
    assert.equal(login.status(), 200);
    const session = await login.json();
    assert.ok(session.access_token);
    assert.equal('refresh_token' in session, false);
    await page.waitForURL(url => url.pathname !== '/login');
    return String(session.access_token);
  }

  async function act(page: Page, name: string, path: string) {
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + path),
      page.getByRole('button',{name,exact:true}).click(),
    ]);
    const request = response.request();
    assert.equal(request.method(),'POST');
    assert.equal(request.headers()['content-type']?.split(';')[0],'application/json');
    assert.deepEqual(request.postDataJSON(),{});
    assert.equal(response.status(),200);
  }

  await applicant.goto(origin + '/register');
  await applicant.getByRole('heading',{name:'Apply to join Browser Crew'}).waitFor();
  await applicant.getByLabel('Username',{exact:true}).fill('browser-member');
  await applicant.getByLabel('Display name',{exact:true}).fill('New Applicant');
  await applicant.getByLabel('Password',{exact:true}).fill(password);
  const [registration] = await Promise.all([
    applicant.waitForResponse(response => response.url() === origin + '/im/v1/auth/register'),
    applicant.getByRole('button',{name:'Submit application',exact:true}).click(),
  ]);
  assert.equal(registration.status(),201);
  const member = await registration.json();
  assert.equal(member.user.membership_status,'pending');
  assert.equal(member.user.team_role,null);
  const token = String(member.access_token);
  const room = (access: string) => applicant.request.get(origin + '/im/v1/conversations/browser-room', {
    headers:{authorization:'Bearer ' + access},
  });
  assert.equal((await room(token)).status(),403);
  await applicant.getByRole('heading',{name:'Waiting for approval'}).waitFor();
  assert.equal((await room(token)).status(),403);
  await signIn(manager,'browser-admin');
  await manager.goto(origin + '/chat');
  await manager.getByRole('button',{name:'1 applications to join the crew'}).click();
  const memberPath = '/im/v1/company/members/' + member.user.id;
  await act(manager,'Approve',memberPath + '/approve');
  assert.equal((await room(token)).status(),200);
  await applicant.waitForURL(url => url.pathname === '/onboarding', {timeout:10_000});
  assert.equal(await applicant.getByRole('button',{name:'Refresh status'}).count(),0);
  await applicant.goto(origin + '/people');
  const [search] = await Promise.all([
    applicant.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/im/v1/people' && url.searchParams.get('q') === 'Administrator';
    }),
    applicant.getByRole('searchbox').fill('Administrator'),
  ]);
  assert.deepEqual((await search.json()).items.map((row: any) => row.person.user_id), [admin.user.id]);
  await applicant.getByRole('link',{name:/Team Administrator/}).click();
  await applicant.getByRole('article').getByText('@browser-admin', {exact: true}).waitFor();

  const planner = applicant.getByRole('link', {name:/Planner/});
  await planner.waitFor();
  assert.equal(await planner.locator('.chat-avatar-status').count(), 0);

  const onlyOwner = app.im.identity.createProtectedInvite(admin.user.id, {maxUses:1,expiresInHours:24,note:'Design team'}, origin);
  const path = '/im/v1/company/protected-invites/' + onlyOwner.id;
  // Keep this isolated credential out of the host clipboard.
  await manager.addInitScript({content: `
    Object.defineProperty(navigator, 'clipboard', {value: {writeText: async value => {window.copiedInvite = value;}}});
  `});
  await manager.goto(origin + '/settings/company');
  await manager.getByText('Design team', {exact:true}).waitFor();
  assert.equal(await manager.evaluate(() => (window as any).copiedInvite), undefined);
  assert.equal(await manager.getByTestId('company-invite-primary-ticket').count(), 0);
  await act(manager, 'Claim and copy', path + '/claim');
  await manager.waitForFunction(() => !!(window as any).copiedInvite);
  const copied = await manager.evaluate(() => (window as any).copiedInvite);
  assert.ok(copied === app.im.identity.claimProtectedInvite(admin.user.id, onlyOwner.id, app.im.publicUrl).invite_url);
  assert.equal(await manager.getByText(copied, {exact:true}).count(), 0);
  await act(manager, 'Revoke', path + '/revoke');
  await manager.getByRole('button', {name:'Claim and copy'}).waitFor({state:'detached'});
  const row = manager.locator('.company-member-row').filter({hasText:'New Applicant'});
  await row.getByRole('button',{name:'Suspend member'}).click();
  await act(manager,'Confirm suspension',memberPath + '/suspend');
  assert.equal((await room(token)).status(),401);
  await applicant.context().clearCookies();
  const newToken = await signIn(applicant,'browser-member');
  assert.equal((await room(newToken)).status(),403);
  console.log('Chromium + IM: application, approval, directory access, suspension and revocation passed');
} finally {
  await browser?.close();
  await app.close();
  await rm(dir,{recursive:true,force:true});
}
