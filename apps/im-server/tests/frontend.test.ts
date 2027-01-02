import { JSDOM } from 'jsdom';
import { agentPage, publicInstall, readBootstrap } from '@nano/product-contracts/im-bootstrap';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createServer } from "../src/server.js";

it("never caches the frontend entrypoint on direct or SPA routes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nano-frontend-"));
  writeFileSync(join(dir, "index.html"), '<html><script src="/app.js"></script></html>');
  writeFileSync(join(dir, "app.js"), "console.log('app')");
  mkdirSync(join(dir,'assets'));
  writeFileSync(join(dir,'assets','index-abcdefgh.js'),'hashed bundle');
  const app = await createServer({ dbPath: join(dir, "im.sqlite3"), publicUrl: "https://nano.example", frontendDistDir: dir });
  try {
    // Blank instance redirects `/` to `/setup` without caching before initialization.
    const blankRoot = await app.inject("/");
    expect(blankRoot.statusCode).toBe(302);
    expect(blankRoot.headers.location).toBe("/setup");
    expect(blankRoot.headers["cache-control"]).toContain("no-store");

    const setup = await app.inject({
      method: "POST",
      url: "/im/v1/auth/setup",
      payload: { username: "admin", password: "password-123" },
    });
    expect(setup.statusCode).toBe(201);

    for (const url of ["/", "/about", "/blog", "/index.html", "/people", "/settings/agents/personal-agent", "/chat", "/setup", "/join", "/join?reason=invalid"]) {
      const response = await app.inject(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.body).toContain('/app.js');
    }
    const asset = await app.inject("/app.js");
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toBeUndefined();
    expect((await app.inject('/assets/index-abcdefgh.js')).headers['cache-control']).toContain('immutable');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each([
  ['https://nano.example', 'im_refresh', 'im_refresh_8443'],
  ['https://nano.example:8443', 'im_refresh_8443', 'im_refresh'],
])('bootstraps agent HTML with its own cookie session at %s without rotating it or exposing refresh credentials',async(publicUrl, cookieName, otherCookieName)=>{
  const dir=mkdtempSync(join(tmpdir(),'nano-page-bootstrap-'));
  writeFileSync(join(dir,'index.html'),'<html><body><div id="root"></div></body></html>');
  const app=await createServer({dbPath:join(dir,'im.sqlite3'),publicUrl,frontendDistDir:dir});
  const headers={'x-im-session':'browser',origin:publicUrl};
  try {
    const registered=await app.inject({method:'POST',url:'/im/v1/auth/setup',headers,payload:{username:'bootstrap-user',password:'password-123',display_name:'</script><img src=x>'}});
    expect(registered.statusCode).toBe(201);
    const cookie=String(registered.headers['set-cookie']).split(';')[0]!;
    expect(cookie).toMatch(new RegExp(`^${cookieName}=`));
    const wrongCookie=cookie.replace(`${cookieName}=`, `${otherCookieName}=`);
    expect((await app.inject({url:'/settings/agents/missing',headers:{cookie:wrongCookie}})).body).not.toContain('nano-page-bootstrap');
    expect((await app.inject({method:'POST',url:'/im/v1/auth/refresh',headers:{...headers,cookie:wrongCookie},payload:{}})).statusCode).toBe(401);
    const page=await app.inject({url:'/settings/agents/missing?view=work',headers:{cookie}});
    expect(page.headers['cache-control']).toContain('no-store');
    expect(page.headers.vary).toBe('Cookie');
    expect(page.headers['set-cookie']).toBeUndefined();
    const raw=page.body.match(/<script id="nano-page-bootstrap" type="application\/json">(.*?)<\/script>/)![1]!;
    const bootstrap=JSON.parse(raw);
    const { window } = new JSDOM(page.body);
    try {
      expect(readBootstrap(window.document, agentPage)?.session.user.id).toBe(registered.json().user.id);
      expect(readBootstrap(window.document, publicInstall)?.origin).toBe(publicUrl);
    } finally { window.close(); }
    expect(raw).not.toContain('<img');
    expect(raw).not.toContain('refresh_token');
    expect(bootstrap.session.user.id).toBe(registered.json().user.id);
    expect(bootstrap.data).not.toHaveProperty('/im/v1/agents/missing/settings?view=saved');
    expect((await app.inject({url:'/im/v1/auth/me',headers:{authorization:`Bearer ${bootstrap.session.access_token}`}})).statusCode).toBe(200);
    expect((await app.inject({url:'/settings/agents/missing'})).body).not.toContain('nano-page-bootstrap');
    for (const url of ['/', '/chat', '/chat/example', '/settings/agents', '/settings/agents/new']) {
      const entry = await app.inject({url, headers:{cookie}});
      const seed = JSON.parse(entry.body.match(/<script id="nano-page-bootstrap" type="application\/json">(.*?)<\/script>/)![1]!);
      expect(seed.data).toEqual({'/im/v1/nodes?include=creation_capabilities': []});
    }
    const refreshed=await app.inject({method:'POST',url:'/im/v1/auth/refresh',headers:{...headers,cookie},payload:{}});
    expect(refreshed.statusCode).toBe(200);
    const refreshedCookie=String(refreshed.headers['set-cookie']).split(';')[0]!;
    const loggedOut=await app.inject({method:'POST',url:'/im/v1/auth/logout',headers:{...headers,cookie:refreshedCookie},payload:{}});
    expect(loggedOut.statusCode).toBe(200);
    expect(loggedOut.headers['set-cookie']).toContain(`${cookieName}=; Max-Age=0;`);
    expect((await app.inject({url:'/settings/agents/missing',headers:{cookie}})).body).not.toContain('nano-page-bootstrap');
  } finally {await app.close();rmSync(dir,{recursive:true,force:true});}
});

it("only caches native vendor assets under their actual revision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nano-trajectory-assets-"));
  const vendor = join(dir, 'plugins/@deepseek-ai/example');
  mkdirSync(vendor, {recursive: true});
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({rev: 'current'}));
  writeFileSync(join(dir, 'index.html'), 'viewer');
  writeFileSync(join(vendor, 'client.js'), 'current');
  const app = await createServer({dbPath: join(dir, 'im.sqlite3'), publicUrl: 'https://nano.example', trajectoryDistDir: dir});
  try {
    const current = await app.inject('/trajectory/plugins/@deepseek-ai/example/client.js?rev=current');
    expect(current.statusCode).toBe(200);
    expect(current.headers['cache-control']).toContain('immutable');
    expect((await app.inject('/trajectory/plugins/@deepseek-ai/example/client.js?rev=old')).statusCode).toBe(404);
    expect((await app.inject('/trajectory/')).headers['cache-control']).toBe('no-cache');
  } finally { await app.close(); rmSync(dir, {recursive: true, force: true}); }
});

it("keeps only immutable assets of supported previous Web releases addressable", async () => {
  const dir=mkdtempSync(join(tmpdir(),'crewden-web-upgrade-'));
  const previous=join(dir,'previous'),current=join(dir,'current');
  for (const dist of [current,previous]) mkdirSync(join(dist,'assets'),{recursive:true});
  writeFileSync(join(previous,'assets','models-abcdefgh.js'),'previous model editor');
  writeFileSync(join(previous,'assets','config.json'),'stale config');
  writeFileSync(join(previous,'assets','shared-abcdefgh.js'),'stale');
  writeFileSync(join(current,'assets','shared-abcdefgh.js'),'current');
  const app=await createServer({dbPath:join(dir,'im.sqlite3'),publicUrl:'http://localhost',frontendDistDir:current,previousFrontendDistDir:previous});
  try {
    expect((await app.inject('/assets/models-abcdefgh.js')).body).toBe('previous model editor');
    expect((await app.inject('/assets/config.json')).statusCode).toBe(404);
    expect((await app.inject('/assets/shared-abcdefgh.js')).body).toBe('current');
  } finally {
    await app.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
