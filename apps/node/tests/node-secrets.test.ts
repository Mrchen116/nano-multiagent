import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it,vi } from 'vitest';
import { ChannelKey } from '@nano/channels';
import { secretAad, type CredentialTarget } from '@nano/product-contracts/node-secrets';
import { SecretRequests,rejectSecretEcho } from '../src/node-secrets.js';

it('deduplicates live submissions, rejects changed requests and expires the binding on reconnect',async()=>{
  const home=await mkdtemp(join(tmpdir(),'credential-window-'));
  const key=await ChannelKey.load(join(home,'key.pem'));
  const relay={ready:true,registration:{node_epoch:3,node_secret_policy:'compatible'}};
  const requests=new SecretRequests(key,relay,{node_id:'computer',user_id:'owner'});
  const input={action:'discover',base_url:'https://example.test'};
  const issue=()=>{
    const binding={...requests.issue(),node_epoch:3,key_id:key.registration.credential_key_id};
    const target:CredentialTarget={...binding,mode:'sealed',node_id:'computer',owner_id:'owner',public_key:key.registration.credential_public_key};
    const operation_id=binding.challenge;
    const envelope=key.sealSecret('model',{api_key:'local-secret'},secretAad('model',target,operation_id,input));
    return {input,submission:{...binding,operation_id,envelope}};
  };
  const consume=vi.fn(async(fields:Record<string,string>)=>({accepted:fields.api_key==='local-secret'}));
  try {
    const request=issue();
    const result=await Promise.all([requests.run('model',request,consume),requests.run('model',request,consume)]);
    expect(result).toEqual([{accepted:true},{accepted:true}]);
    const rejected={error_code:'credential_invalid'};
    expect(await requests.run('model',{...request,input:{...input,base_url:'https://other.test'}},consume)).toMatchObject(rejected);
    const waiting=issue();
    relay.registration={...relay.registration};
    expect(await requests.run('model',waiting,consume)).toMatchObject(rejected);
    const stale=issue();
    const later=performance.now()+61_000;
    vi.spyOn(performance,'now').mockReturnValue(later);
    expect(await requests.run('model',stale,consume)).toMatchObject(rejected);
    expect(consume).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    await rm(home,{recursive:true,force:true});
  }
});

it('filters provider-supplied identifiers before projecting discovery results',()=>{
  expect(()=>rejectSecretEcho([{name:'echo %2Bfake%2B'}],['+fake+'])).toThrow('Unsafe credential response');
});
