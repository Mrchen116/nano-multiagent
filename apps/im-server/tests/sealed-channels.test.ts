import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ChannelKey } from '@nano/channels';
import { channelSecretAad } from '@nano/product-contracts/node-rpc';
import { ChannelService } from '../src/channels.js';
import { openChannelNode, provisionWechatNode } from './channel-node-fixture.js';
import { temporaryDirectory } from './server-fixture.js';

it('keeps sealed and legacy channel commits on the same manifest with authenticated consumer identities', async () => {
  const dir = temporaryDirectory('im-channel-v2-');
  const key = await ChannelKey.load(join(dir,'key'));
  const {credential_key_id:key_id,credential_public_key} = key.registration;
  const {app,connect,close} = await openChannelNode(dir,'isolated-channel-v2-test-secret');
  try {
    const {db} = app.im, now = new Date().toISOString();
    provisionWechatNode(db,now);
    db.prepare("UPDATE node_credential_keys SET public_key=?,key_id=? WHERE node_id='node'").run(credential_public_key,key_id);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('a','owner','node','Agent','/a','global','owner_only','company:default',?,?)").run(now,now);
    app.im.identity.authenticateRequest = () => app.im.identity.user('owner')!;
    const frames:string[] = [];
    const socket = connect({send:raw => {frames.push(raw);}});
    socket.nodeSecrets = true;
    const service = new ChannelService(db,app.im);
    const id = randomUUID(),config = {app_id:'cli-a'};
    const aad = channelSecretAad('owner',{agent_id:'a',node_id:'node',credential_key_id:key_id,credential_revision:1,provider:'feishu',config,channel_id:id});
    const envelope = key.sealSecret('channel',{app_secret:'synthetic-feishu-secret'},aad);
    const credentials = {mode:'sealed',channel_id:id,key_id,credential_revision:1,envelope};
    const url = '/im/v1/agents/a/channels', payload = {provider:'feishu',config,credentials};
    const post = (body:object) => app.inject({method:'POST',url:url+'/sealed',payload:body});
    expect((await post({...payload,credentials:{...credentials,app_secret:'not-allowed'}})).statusCode).toBe(422);
    expect((await post({...payload,credentials:{...credentials,key_id:'wrong'}})).statusCode).toBe(409);
    expect((await post(payload)).statusCode).toBe(201);
    expect((await post(payload)).statusCode).toBe(201);
    expect(service.manifest('node')?.manifest_revision).toBe(1);
    expect(service.bootstrap('node',[]).state).toBe('already_initialized');
    const edit = (credentials:object,revision:number) => app.inject({method:'PATCH',url:url+'/'+id,payload:{config,enabled:true,channel_revision:revision,credentials}});
    expect((await edit({mode:'replace',app_secret:'legacy-feishu-secret'},1)).statusCode).toBe(200);
    const feishu = service.manifest('node')!.channels[0]!;
    expect(feishu.credential_revision).toBe(2);
    expect(key.openSecret('channel',feishu.credential_envelope,channelSecretAad('owner',feishu))).toEqual({app_secret:'legacy-feishu-secret'});
    const next = {...credentials,credential_revision:3,envelope:key.sealSecret('channel',{app_secret:'synthetic-rotated-secret'},{...aad,credential_revision:3})};
    const replace = () => app.inject({method:'PATCH',url:url+'/'+id+'/sealed',payload:{config,enabled:true,channel_revision:2,credentials:next}});
    expect((await replace()).statusCode).toBe(200);
    expect((await replace()).statusCode).toBe(200);
    vi.stubEnv('IM_NODE_SECRET_POLICY','sealed-only');
    expect((await edit({mode:'replace',app_secret:'legacy-feishu-secret'},3)).statusCode).toBe(409);
    expect((await edit({mode:'keep'},3)).statusCode).toBe(200);
    const candidate = {key_id,channel_id:randomUUID(),credential_revision:1,reply_public_key:credential_public_key};
    const wechat = {bot_id:'bot',owner_user_id:'wx',base_url:'https://ilinkai.weixin.qq.com'};
    const bot = key.sealSecret('channel',{bot_token:'synthetic-wechat-token'},channelSecretAad('owner',{
      ...candidate,node_id:'node',agent_id:'a',provider:'wechat',config:wechat,credential_key_id:key_id,
    }));
    const rpc = vi.spyOn(app.im.gateway,'request');
    const wxUrl = url+'/wechat/setup/sealed';
    expect((await app.inject({method:'GET',url:wxUrl})).json()).toBeNull();
    rpc.mockResolvedValueOnce({state:'failed',setup_id:'blocked',error_code:'verify_code_blocked',reply:envelope})
      .mockResolvedValueOnce({state:'waiting_scan',setup_id:'setup',reply:envelope})
      .mockResolvedValueOnce({state:'confirmed',setup_id:'setup',binding:{...wechat,envelope:bot}});
    const blocked = await app.inject({method:'POST',url:wxUrl,payload:{...candidate,action:'start'}});
    expect(blocked.json()).toMatchObject({state:'failed',reply:envelope});
    expect((await app.inject({method:'GET',url:wxUrl})).json()).toBeNull();
    rpc.mockClear();
    const start = await app.inject({method:'POST',url:wxUrl,payload:{...candidate,action:'start'}});
    expect(start.statusCode).toBe(200);
    expect((await app.inject({method:'GET',url:wxUrl})).json()).toMatchObject({setup_id:'setup',channel_id:candidate.channel_id});
    const verify = () => app.inject({method:'POST',url:wxUrl,payload:{...candidate,action:'verify_code',setup_id:'setup',envelope}});
    const response = await verify();
    expect(response.json()).toMatchObject({state:'confirmed',channel:{provider:'wechat',channel_id:candidate.channel_id}});
    expect(response.body).not.toContain('envelope');
    expect((await verify()).json()).toEqual(response.json());
    expect(rpc).toHaveBeenCalledTimes(2);
    const saved = service.manifest('node')!.channels.find(item => item.provider==='wechat')!;
    expect(key.openSecret('channel',saved.credential_envelope,channelSecretAad('owner',saved))).toEqual({bot_token:'synthetic-wechat-token'});
    expect(JSON.stringify([frames,rpc.mock.calls,db.prepare('SELECT * FROM agent_channels').all()])).not.toMatch(/synthetic-wechat-token|synthetic-feishu-secret|legacy-feishu-secret|synthetic-rotated-secret/);
  } finally {vi.unstubAllEnvs();vi.restoreAllMocks();await close();}
});
