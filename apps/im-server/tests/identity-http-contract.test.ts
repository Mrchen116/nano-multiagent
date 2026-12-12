import { channel } from 'node:diagnostics_channel';
import { mkdtemp, rm } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { identityHttp, identityRequests, type IdentityRequest } from '@nano/product-contracts/im-identity-http';
import { createServer } from '../src/server.js';
import { login, logoutApi, refreshTokens, register } from '../../../src/IM/frontend/src/features/auth/auth-api.js';

it('sends the browser identity and membership operations over HTTP and enforces membership after approval and suspension', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-identity-wire-'));
  const origin = 'https://im.example.test';
  const nativeFetch = globalThis.fetch;
  const received: {method:string; path:string; media?:string; bytes:Buffer[]}[] = [];
  let omitMemberList = false;
  const initializing = channel('fastify.initialization');
  const observe = (message: unknown) => {
    const { fastify } = message as { fastify: FastifyInstance };
    fastify.addHook('preParsing', (req, _reply, payload, done) => {
      if (req.url.startsWith('/im/v1/company/')) {
        const frame = {method:req.method, path:req.url, media:req.headers['content-type'], bytes:[] as Buffer[]};
        received.push(frame);
        payload.on('data', (chunk:Buffer | string) => frame.bytes.push(Buffer.from(chunk)));
      }
      done(null,payload);
    });
    fastify.addHook('onSend', async (req,_reply,body) =>
      omitMemberList && req.url.startsWith('/im/v1/company/members?') ? '{"next_cursor":null}' : body);
  };
  function start() {
    initializing.subscribe(observe);
    try { return createServer({dbPath:join(dir,'im.db'), publicUrl:origin, jwtSecret:'test-only'}); }
    finally { initializing.unsubscribe(observe); }
  }
  const app = await start().catch(async error => { await rm(dir,{recursive:true,force:true}); throw error; });
  try {
    const base = await app.listen({host:'127.0.0.1',port:0});
    vi.stubEnv('VITE_IM_API_BASE_URL','');
    let cookie = '';
    // Supply the two browser-managed headers to Node fetch; all requests use the real listener.
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const browser = init?.credentials === 'include';
      if (browser) {
        headers.set('Origin',origin);
        if (cookie) headers.set('Cookie',cookie);
      }
      const target = new URL(url,base);
      expect(target.origin).toBe(base);
      const res = await nativeFetch(target, {...init,headers});
      if (browser && res.ok) {
        const set = res.headers.get('set-cookie');
        expect(set).toMatch(/; HttpOnly; SameSite=Strict; Secure/i);
        cookie = set!.split(';')[0]!;
        expect(await res.clone().json()).not.toHaveProperty('refresh_token');
      }
      return res;
    });
    async function asUser<T>(request: IdentityRequest<T>, token: string) {
      const headers = new Headers(request.init.headers);
      headers.set('Authorization','Bearer ' + token);
      const response = await nativeFetch(new URL(request.path,base), {...request.init,headers});
      expect(response.status,request.path).toBe(200);
      return request.decode(await response.json());
    }
    const adminInput = {username:'admin',password:'test-password',display_name:'Admin'};
    const admin = await app.im.identity.setupInitialAdmin({username:adminInput.username,password:adminInput.password,displayName:'Admin'});
    app.im.identity.updateTeamSettings(app.im.identity.user(admin.user.id)!,{public_application_enabled:true});
    const program = await nativeFetch(base + '/im/v1/auth/login', {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(adminInput),
    });
    expect(program.status).toBe(200);
    expect(program.headers.get('set-cookie')).toBeNull();
    const programPair = identityHttp.login.session.program.parse(await program.json());
    expect(programPair.refresh_token.length).toBeGreaterThan(0);
    expect(() => identityHttp.login.session.browser.parse(programPair)).toThrow();

    const input = {username:'member',password:'member-password',display_name:'New member'};
    const member = await register(input);
    const legacyBind = await nativeFetch(new URL('/im/v1/bind',base), {
      method:'POST', headers:{authorization:`Bearer ${member.access_token}`,'content-type':'application/json'},
      body:JSON.stringify({action:'confirm',bind_token:'fixture'}),
    });
    expect(legacyBind.status).toBe(403);
    const renewed = await refreshTokens();
    expect(renewed.user.id).toBe(member.user.id);
    expect((await asUser(identityRequests.me(), renewed.access_token)).membership_status).toBe('pending');
    app.im.identity.run("INSERT INTO conversations(id,title,visibility,space_id,created_at) VALUES('public-room','Public team room','public','company:default','now')");
    const room = (token:string) => nativeFetch(base + '/im/v1/conversations/public-room',{headers:{Authorization:'Bearer ' + token}});
    expect((await room(renewed.access_token)).status).toBe(403);
    const bare = await nativeFetch(base + '/im/v1/company/join',{method:'POST',headers:{Authorization:'Bearer ' + renewed.access_token}});
    expect(bare.status).toBe(415);
    expect((await asUser(identityRequests.me(),renewed.access_token)).membership_status).toBe('pending');
    const retiredJoin = identityRequests.join();
    const retiredResponse = await nativeFetch(new URL(retiredJoin.path,base),{...retiredJoin.init,headers:{...retiredJoin.init.headers,Authorization:'Bearer '+renewed.access_token}});
    expect(retiredResponse.status).toBe(410);
    expect((await room(renewed.access_token)).status).toBe(403);
    const page = await asUser(identityRequests.members(''),programPair.access_token);
    expect(page.members.find(m => m.id === member.user.id)?.membership_status).toBe('pending');
    expect((await asUser(identityRequests.changeMember(member.user.id,'approve'),programPair.access_token)).membership_status).toBe('active');
    expect((await room(renewed.access_token)).status).toBe(200);
    expect((await asUser(identityRequests.changeMember(member.user.id,'suspend'),programPair.access_token)).membership_status).toBe('suspended');
    expect((await room(renewed.access_token)).status).toBe(401);
    const signedIn = await login(input);
    expect(signedIn.user.membership_status).toBe('suspended');
    expect(signedIn.user).not.toHaveProperty('personal_space_enabled');
    expect((await room(signedIn.access_token)).status).toBe(403);
    expect((await asUser(identityRequests.me(),signedIn.access_token)).id).toBe(member.user.id);
    expect((await logoutApi()).ok).toBe(true);
    await expect(refreshTokens()).rejects.toMatchObject({status:401});

    for (const path of ['/im/v1/company/join', ...['approve','suspend'].map(action => `/im/v1/company/members/${member.user.id}/${action}`)]) {
      const seen = received.find(r => r.path === path && r.media === 'application/json');
      expect(seen, path).toMatchObject({method:'POST',media:'application/json'});
      expect(JSON.parse(Buffer.concat(seen!.bytes).toString('utf8')),path).toEqual({});
    }
    const list = received.find(r => r.path === '/im/v1/company/members?cursor=');
    expect(list).toMatchObject({method:'GET',bytes:[]});
    expect(list?.media).toBeUndefined();
    expect(identityRequests.changeMember('id/%','approve').path).toBe('/im/v1/company/members/id%2F%25/approve');
    omitMemberList = true;
    await expect(asUser(identityRequests.members(''),programPair.access_token)).rejects.toThrow(/members/);
    expect(() => identityRequests.join().decode({id:member.user.id})).toThrow();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app.close();
    await rm(dir,{recursive:true,force:true});
  }
}, 45_000);

it('rejects a missing JSON reply and a handler returning text through the real HTTP serializer', async () => {
  const {default:Fastify} = await import('fastify');
  const {serviceHttp} = await import('@nano/product-contracts/im-service-http');
  const {jsonRouteOptions} = await import('../src/json-response.js');
  const app = Fastify();
  app.route({...jsonRouteOptions(serviceHttp.health), handler:(_request, reply) => reply.code(204).send()});
  app.route({...jsonRouteOptions(serviceHttp.healthz), handler:() => 'ok'});
  try {
    const origin = await app.listen({host:'127.0.0.1',port:0});
    for (const path of ['/health','/healthz']) expect((await fetch(origin + path)).status,path).toBe(500);
  } finally { await app.close(); }
});
