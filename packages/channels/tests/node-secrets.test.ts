import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ChannelKey } from '../src/channel-credentials.js';

it('opens only v2 envelopes for the bound purpose, target and receiving node', async () => {
  const home = await mkdtemp(join(tmpdir(), 'node-secret-'));
  try {
    const sender = await ChannelKey.load(join(home, 's.pem'));
    const receiver = await ChannelKey.load(join(home, 'r.pem'));
    const values = {api_key:'test-only-示例'};
    const aad = {node_id:'r', input:{base_url:'https://example.test', model:'m'}};
    const envelope = sender.sealSecret('model',values,aad,receiver.registration.credential_public_key);
    expect(envelope.version).toBe(2);
    expect(JSON.stringify(envelope)).not.toContain(values.api_key);
    expect(receiver.openSecret('model',envelope,{...aad, input:{model:'m',base_url:aad.input.base_url}})).toEqual(values);
    expect(() => sender.openSecret('model',envelope,aad)).toThrow();
    expect(() => receiver.openSecret('browser',envelope,aad)).toThrow();
    expect(() => receiver.openSecret('model',envelope,{...aad,node_id:'x'})).toThrow();
    expect(() => receiver.openSecret('model',{...envelope,version:1},aad)).toThrow();
  } finally { await rm(home,{recursive:true,force:true}); }
});
