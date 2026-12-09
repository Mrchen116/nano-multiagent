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
  const admin = await app.im.identity.register('browser-admin', password, 'Team Administrator');
  app.im.identity.initializeCompany(admin.user.id);
  const member = await app.im.identity.register('browser-member', password, 'New Applicant');
  app.im.identity.run("INSERT INTO conversations(id,title,visibility,space_id,created_at) VALUES('browser-room','Team room','public','company:default','now')");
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

  const token = await signIn(applicant,'browser-member');
  const room = (access: string) => applicant.request.get(origin + '/im/v1/conversations/browser-room', {
    headers:{authorization:'Bearer ' + access},
  });
  assert.equal((await room(token)).status(),404);
  await applicant.goto(origin + '/membership');
  await act(applicant,'Apply to join team','/im/v1/company/join');
  await applicant.getByRole('heading',{name:'Waiting for approval'}).waitFor();
  assert.equal((await room(token)).status(),404);
  await signIn(manager,'browser-admin');
  await manager.goto(origin + '/settings/company');
  const memberPath = '/im/v1/company/members/' + member.user.id;
  await act(manager,'Approve',memberPath + '/approve');
  assert.equal((await room(token)).status(),200);
  await applicant.goto(origin + '/people');
  await applicant.getByText('Team Administrator',{exact:true}).first().waitFor();

  const row = manager.locator('.company-member-row').filter({hasText:'New Applicant'});
  await row.getByRole('button',{name:'Suspend member'}).click();
  await act(manager,'Confirm suspension',memberPath + '/suspend');
  assert.equal((await room(token)).status(),401);
  await applicant.context().clearCookies();
  const newToken = await signIn(applicant,'browser-member');
  assert.equal((await room(newToken)).status(),404);
  console.log('Chromium + IM: application, approval, directory access, suspension and revocation passed');
} finally {
  await browser?.close();
  await app.close();
  await rm(dir,{recursive:true,force:true});
}
