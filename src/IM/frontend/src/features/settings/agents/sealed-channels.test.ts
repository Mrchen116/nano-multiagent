import { afterEach, expect, it, vi } from 'vitest';
import { channelSecretAad, wechatSetupAad } from '@nano/product-contracts/node-secrets';
import { credentialTarget, createReplyKey, sealSecret } from '../../node-secrets';
import { authFetch } from '../../auth/auth-fetch';
import { createAgentChannel, updateAgentChannel } from './im-agent-config-api';
import { setupWeChatChannel } from './wechat-channel-setup-api';

vi.mock('../../auth/auth-fetch', () => ({authFetch:vi.fn()}));
vi.mock('../../node-secrets', async importOriginal => ({
  ...await importOriginal<typeof import('../../node-secrets')>(), credentialTarget:vi.fn(),
}));
const node = createReplyKey();
const target = {mode:'sealed' as const,key_id:'key',public_key:node.publicKey,node_id:'node',owner_id:'owner',
  node_epoch:1,connection_id:'connection',challenge:'challenge'};
const fetchMock = vi.mocked(authFetch);
afterEach(() => {vi.resetAllMocks();vi.unstubAllGlobals();});

it('seals the App Secret on LAN HTTP, binds the next credential revision, and fails closed without randomness',async () => {
  vi.mocked(credentialTarget).mockResolvedValue(target);
  vi.stubGlobal('crypto',{getRandomValues:crypto.getRandomValues.bind(crypto)});
  const config = {app_id:'cli_test'};
  const credentials = {mode:'replace' as const,app_secret:'synthetic-secret'};
  const resource = {config,provider:'feishu',enabled:true,secret_configured:true,channel_revision:3,
    sync_state:'pending',apply_error:null,observed:null,updated_at:'today'};
  fetchMock.mockImplementation(async (url,init) => {
    const {credentials:sealed} = JSON.parse(String(init?.body));
    expect(url).toMatch(/\/sealed$/);
    expect(String(init?.body)).not.toContain('synthetic-secret');
    const credential_revision = init?.method==='POST' ? 1 : 3;
    const {channel_id} = sealed;
    expect(sealed.credential_revision).toBe(credential_revision);
    expect(node.open('channel',sealed.envelope,channelSecretAad('owner',{
      node_id:'node',agent_id:'a',credential_key_id:'key',provider:'feishu',config,channel_id,credential_revision,
    }))).toEqual({app_secret:credentials.app_secret});
    return Response.json({...resource,channel_id,credential_revision});
  });
  const created = await createAgentChannel('a',{config,credentials,provider:'feishu'},'node');
  await updateAgentChannel('a',created.channel_id,{config,credentials,enabled:true,channel_revision:4},'node',2);
  vi.stubGlobal('crypto',{});
  await expect(createAgentChannel('a',{config,credentials,provider:'feishu'},'node')).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('reissues the pending QR to a fresh page, encrypts the PIN and never reopens a setup after failure',async () => {
  vi.mocked(credentialTarget).mockResolvedValue(target);
  const setup_id = 'pending', channel_id = 'candidate', credential_revision = 1;
  const context = {nodeId:'node'};
  fetchMock.mockImplementation(async (url,init) => {
    expect(url).toMatch(/wechat\/setup\/sealed$/);
    if (init?.method === 'GET') return Response.json({setup_id,channel_id,credential_revision});
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({channel_id,setup_id,credential_revision});
    const aad = wechatSetupAad({...body,owner_id:'owner',node_id:'node',agent_id:'a'},setup_id);
    if (body.action === 'status') {
      return Response.json({setup_id,state:'waiting_scan',
        reply:sealSecret(body.reply_public_key,'wechat.reply',{qr_svg:'<svg/>'},aad)});
    }
    expect(body.action).toBe('verify_code');
    expect(String(init?.body)).not.toContain('873610');
    expect(node.open('wechat',body.envelope,aad)).toEqual({code:'873610'});
    throw new Error('network lost');
  });
  expect(await setupWeChatChannel('a',{action:'start'},context)).toMatchObject({setup_id,qr_svg:'<svg/>'});
  await expect(setupWeChatChannel('a',{action:'verify_code',setup_id,code:'873610'},context)).rejects.toThrow('network lost');
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
