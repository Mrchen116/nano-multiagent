import { TEST_AUTH_USER } from '../test/render-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { secretAad } from '@nano/product-contracts/node-secrets';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createReplyKey, useCredentialProtection, credentialTarget } from './node-secrets';
import { setupNode } from './onboarding/onboarding-api';
import { useAuthStore } from './auth/auth-store';
import { manageNodeBrowser } from './settings/im-settings-api';
import { probeNodeAcpWorker, upsertNodeAcpWorker } from './settings/agents/im-agent-config-api';

const keys=createReplyKey();
const target={mode:'sealed' as const,node_id:'node',owner_id:'owner',node_epoch:3,
  key_id:'sha256:'+Buffer.from(sha256(new Uint8Array(Buffer.from(keys.publicKey,'base64')))).toString('hex'),
  public_key:keys.publicKey,challenge:'unit',connection_id:'pair'};
const config={registration_mode:'open',email_enabled:false,email_verification_required:false,password_reset_mode:'admin',
  oauth_providers:[],team_name:'Test',public_application_enabled:true};
const marker='example-credential';
const calls:string[]=[];
let mode:'legacy'|'compatible'|'error'|'old-node';
beforeEach(()=>{
  useAuthStore.setState({accessToken:'test',user:{...TEST_AUTH_USER,owner_id:'owner'}});
  mode='compatible';
  calls.length=0;
  vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
    if(url.endsWith('/auth/config')) return Response.json(mode==='legacy'?config:{...config,node_secret_policy:'compatible'});
    if(url.endsWith('/credential-target')) {
      if(mode==='error') throw new Error('connection lost');
      return Response.json(mode==='old-node'?{mode:'legacy'}:target);
    }
    calls.push(url);
    if(!url.endsWith('/sealed')) return Response.json({detail:'Unexpected cleartext'}, {status:400});
    expect(String(init.body)).not.toContain(marker);
    const {input,submission}=JSON.parse(String(init.body));
    if (input.action === 'verify_save') expect(input).toMatchObject({
      usage_revision:'uses', replacements:[{from:'old',to:'kept'}], models:[{id:'m',original_name:'kept'}],
    });
    const purpose=url.includes('setup/')?'model':url.includes('/browser/')?'browser':url.includes('/probe/')?'acp-probe':'acp-upsert';
    const plain=keys.open(purpose,submission.envelope,secretAad(purpose,target,submission.operation_id,input));
    expect(JSON.stringify(plain)).toContain(marker);
    return Response.json({detail:'Verified fixture'}, {status:422});
  }));
});
afterEach(()=>{vi.unstubAllGlobals();useAuthStore.setState({accessToken:null,user:null});});

it('seals discovery, verification, browser pairing, ACP probe and save even without secure context APIs',async()=>{
  vi.stubGlobal('crypto',{getRandomValues:crypto.getRandomValues.bind(crypto)});
  const endpoint={protocol:'openai-completions' as const,base_url:'https://provider.test',api_key:marker};
  const worker={command:'fixture',args:[],env_updates:[{key:'APP_TOKEN',value:marker}]};
  for(const invoke of [
    ()=>setupNode('node',{...endpoint,action:'discover'}),
    ()=>setupNode('node',{...endpoint,action:'verify_save',operation_id:'op',revision:'r',usage_revision:'uses',replacements:[{from:'old',to:'kept'}],models:[{id:'m',original_name:'kept'}]}),
    ()=>manageNodeBrowser('node',{action:'pair',token:marker}),
    ()=>probeNodeAcpWorker('node',worker),
    ()=>upsertNodeAcpWorker('node','acp:fixture',{...worker,display_name:'Fixture'}),
  ]) await expect(invoke()).rejects.toThrow(/Verified fixture/);
  expect(calls).toHaveLength(5);
  expect(calls.every(url=>url.endsWith('/sealed'))).toBe(true);
  for (mode of ['old-node','error','legacy'] as const) {
    await expect(setupNode('node',{...endpoint,action:'discover'})).rejects.toThrow();
    expect(calls).toHaveLength(5);
  }
});

it('shows the legacy warning before a fast submit can overtake the preview', async () => {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const fetch = vi.mocked(globalThis.fetch);
  fetch.mockImplementationOnce(() => pending);
  mode = 'old-node';
  const preview = renderHook(() => useCredentialProtection('slow-node', 'model'));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(preview.result.current).toBe('unknown');
  await act(async () => {
    expect(await credentialTarget('slow-node', 'browser')).toBeNull();
    expect(preview.result.current).toBe('unknown');
    expect(await credentialTarget('slow-node', 'model')).toBeNull();
    expect(preview.result.current).toBe('legacy');
  });
  release(Response.json({...config, node_secret_policy:'compatible'}));
  preview.unmount();
});

it('clears a legacy warning when the same open form negotiates a sealed operation', async () => {
  mode = 'old-node';
  const preview = renderHook(() => useCredentialProtection('node', 'new-session'));
  await waitFor(() => expect(preview.result.current).toBe('legacy'));
  mode = 'compatible';
  await act(async () => {
    expect(await credentialTarget('node', 'new-session')).toEqual(target);
    expect(preview.result.current).toBe('sealed');
  });
  preview.unmount();
});
