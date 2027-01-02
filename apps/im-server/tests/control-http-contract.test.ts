import { registerActiveUser } from './helpers/team-fixture.js';
import {channel} from 'node:diagnostics_channel';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {FastifyInstance} from 'fastify';
import {expect, it, vi} from 'vitest';
import {createServer} from '../src/server.js';
import type {ImContext} from '../src/context.js';
import {useAuthStore} from '../../../src/IM/frontend/src/features/auth/auth-store.js';
import {getAgentConfig, getAgentDetailState, getAgentSettingsSection, listNodes, listAgentChannels, setupWeChatChannel} from '../../../src/IM/frontend/src/features/settings/agents/im-agent-config-api.js';

it('sends the Web settings and channel operations to the IM listener and rejects a missing profile field', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'im-control-contract-'));
  const frames: {url:string; method:string; media?:string; bytes:Buffer[]}[] = [];
  let corruptProfile = false;
  const initializing = channel('fastify.initialization');
  const observe = (message:unknown) => {
    const {fastify} = message as {fastify:FastifyInstance};
    fastify.addHook('preParsing', (request, _reply, payload, done) => {
      const frame = {url:request.url,method:request.method,media:request.headers['content-type'],bytes:[] as Buffer[]};
      frames.push(frame);
      payload.on('data',chunk => frame.bytes.push(Buffer.from(chunk)));
      done(null,payload);
    });

  };
  let app: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    initializing.subscribe(observe);
    let opening;
    try { opening = createServer({publicUrl:'http://127.0.0.1',dbPath:join(directory,'im.db'),uploadDir:join(directory,'uploads'),jwtSecret:'control-test'}); }
    finally { initializing.unsubscribe(observe); }
    app = await opening;
    const {db,identity} = app.getDecorator<ImContext>('im');
    const owner = await registerActiveUser(identity, 'control-owner','isolated-password','Owner');
    identity.initializeCompany(owner.user.id);
    const agent = 'sales/alpha', node = 'control-node';
    db.prepare('INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,?,?)').run(node,owner.user.owner_id,'Computer','offline');
    db.prepare('INSERT INTO agent_profiles(agent_id,node_id,owner_id,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(agent,node,owner.user.owner_id,'Operations agent','today','today');
    const origin = await app.listen({host:'127.0.0.1',port:0});
    vi.stubGlobal('window',{location:{origin}});
    vi.stubGlobal('document',{getElementById:() => null});
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch',async (url:string, init:RequestInit) => {
      const response = await realFetch(new URL(url,origin),init);
      // Exercise a pre-upgrade IM response so the legacy listener remains covered.
      if (url.endsWith('/im/v1/auth/config')) {
        const {node_secret_policy: _policy,...legacy} = await response.json();
        return Response.json(legacy);
      }
      if (!corruptProfile || !response.ok || !url.includes('/config?')) return response;
      // Corrupt the reply after the provider's serializer so the independent Web decoder receives it.
      const profile = await response.json();
      delete profile.profile_version;
      return Response.json(profile);
    });
    useAuthStore.setState({accessToken:owner.access_token});

    expect(await getAgentConfig(agent)).toMatchObject({agent_id:agent,workspace_root:null,profile_version:1});
    expect(await getAgentDetailState(agent,undefined,true)).toMatchObject({ready:false,liveCapabilities:false});
    expect(await getAgentSettingsSection(agent,'plugins')).toMatchObject({source:'unavailable',data:null});
    expect(await listAgentChannels(agent)).toEqual([]);
    await expect(setupWeChatChannel(agent,{action:'start'},{nodeId:node})).rejects.toMatchObject({status:409,code:'agent_node_offline'});
    expect(frames[0]).toMatchObject({url:'/im/v1/agents/sales%2Falpha/config?source=mirror',method:'GET',bytes:[]});
    expect(frames.at(-1)).toMatchObject({url:'/im/v1/agents/sales%2Falpha/channels/wechat/setup',method:'POST',media:'application/json'});
    expect(JSON.parse(Buffer.concat(frames.at(-1)!.bytes).toString('utf8'))).toEqual({action:'start'});

    // A malformed persisted projection must fail at the provider even if a client accepts arbitrary JSON.
    db.prepare("UPDATE nodes SET agent_count='bad-count' WHERE node_id=?").run(node);
    await expect(listNodes()).rejects.toMatchObject({status:500});

    corruptProfile = true;
    await expect(getAgentConfig(agent)).rejects.toThrow(/profile_version/);
  } finally {
    useAuthStore.getState().clear();
    vi.unstubAllGlobals();
    try { await app?.close(); } finally { await rm(directory,{recursive:true,force:true}); }
  }
});
