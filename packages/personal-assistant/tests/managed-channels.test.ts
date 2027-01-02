import {checkNodeChatOperation} from '@nano/product-contracts/im-chat-http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { ChannelKey, type ProtocolFrame } from '@nano/channels';
import { ManagedChannels, type ChannelManifest, type ManagedChannel } from '../src/managed-channels.js';

it('validates whole generations before changing listeners and recovers encrypted desired state offline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-managed-')); const key = await ChannelKey.load(join(directory, 'key')); const path = join(directory, 'state.sqlite3');
  let ready = false; const events: string[] = []; const frames: ProtocolFrame[] = [];
  const options = { nodeId: 'node', ownerId: 'owner', key, hasAgent: (id: string) => ['a', 'b'].includes(id), remove: (id: string) => { events.push(`remove:${id}`); }, onError: () => {},
    relay: { get ready() { return ready; }, async request(type: string, payload: Record<string, unknown>) { frames.push({ type, payload }); return { type: 'result', payload: type === 'channel.reconcile.result' ? { head_outcome: 'accepted', removal_token_outcomes: [] } : { outcome: 'accepted' } }; } },
    create: (item: ManagedChannel, secret: Record<string, string>, callbacks: { status(state: string): void }) => {
      expect(secret.app_secret).toBe('sensitive');
      return { async start() { events.push(`start:${item.agent_id}:${item.channel_revision}`); callbacks.status('ready'); }, stop() { events.push(`stop:${item.agent_id}`); } };
    },
  };
  const item = (id: string, revision = 1): ManagedChannel => ({ channel_id: id, agent_id: id, node_id: 'node', provider: 'feishu', enabled: true, config: { app_id: id }, provider_runtime: {}, credential_key_id: key.registration.credential_key_id,
    credential_revision: revision, channel_revision: revision, provider_identity_revision: 1, provider_identity_fingerprint: createHash('sha256').update(`feishu\0${id}`).digest('hex'),
    credential_envelope: key.seal({ app_secret: 'sensitive' }, { owner_id: 'owner', node_id: 'node', agent_id: id, channel_id: id, provider: 'feishu', credential_revision: revision }),
  });
  const manifest = (revision: number, channels: ManagedChannel[]): ChannelManifest => ({ request_id: `r${revision}`, node_id: 'node', owner_id: 'owner', manifest_revision: revision, channels, removals: [] });
  const apply = (manager: ManagedChannels, value: ChannelManifest) => manager.handle({ type: 'channel.reconcile', payload: value as unknown as Record<string, unknown> });
  let manager = new ManagedChannels(path, options);
  try {
    const first = manifest(1, [item('a')]); await apply(manager, first); await apply(manager, first);
    expect(events).toEqual(['start:a:1']);
    const invalid = item('b'); invalid.credential_revision = 2;
    await expect(apply(manager, manifest(2, [item('a', 2), invalid]))).rejects.toThrow();
    expect(events).toEqual(['start:a:1']);
    await manager.stop(); events.length = 0;
    manager = new ManagedChannels(path, options); manager.seed([{ agentId: 'b', enabled: true, appId: 'wrong', appSecret: 'wrong' }]); await manager.start();
    expect(events).toEqual(['start:a:1']);
    await apply(manager, manifest(2, [item('a', 2)]));
    expect(events).toEqual(['start:a:1', 'remove:a', 'stop:a', 'start:a:2']);
    await apply(manager, { ...manifest(3, []), removals: [{ removal_token: 'delete-a', channel_id: 'a', deletion_manifest_revision: 3 }] });
    await apply(manager, manifest(4, [])); ready = true; await manager.flush();
    expect(frames.some(frame => JSON.stringify(frame.payload).includes('delete-a'))).toBe(true);
    expect(JSON.stringify(frames)).not.toContain('sensitive');
    const statuses = frames.filter(frame => frame.type === 'channel.status');
    expect(statuses[0]?.payload).toMatchObject({ status_sequence: 1, instance_started: true });
    for (const {payload} of statuses) {
      expect(()=>checkNodeChatOperation('channel.status',payload)).not.toThrow();
      const {connection_state, ...other}=payload;
      expect(()=>checkNodeChatOperation('channel.status',{...other, connection_sate:connection_state})).toThrow();
    }
    const db = new DatabaseSync(path); expect(JSON.stringify(db.prepare('SELECT * FROM state').all())).not.toContain('sensitive'); db.close();
  } finally { await manager.stop(); await rm(directory, { recursive: true, force: true }); }
});

it('coalesces offline channel.status bounces while preserving instance_started=true and purges SQLite state/outbox on revoke()', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-managed-revoke-'));
  const key = await ChannelKey.load(join(directory, 'key'));
  const path = join(directory, 'channels.sqlite3');
  let ready = false;
  let fatalMismatch = false;
  const events: string[] = [];
  const sentFrames: ProtocolFrame[] = [];
  const statusCallbacks = new Map<string, (state: string) => void>();

  const makeItem = (id: string): ManagedChannel => ({
    channel_id: id,
    agent_id: id,
    node_id: 'node',
    provider: 'feishu',
    enabled: true,
    config: { app_id: id },
    provider_runtime: {},
    credential_key_id: key.registration.credential_key_id,
    credential_revision: 1,
    channel_revision: 1,
    provider_identity_revision: 1,
    provider_identity_fingerprint: createHash('sha256').update(`feishu\0${id}`).digest('hex'),
    credential_envelope: key.seal(
      { app_secret: 'secret-val' },
      { owner_id: 'owner', node_id: 'node', agent_id: id, channel_id: id, provider: 'feishu', credential_revision: 1 },
    ),
  });

  const makeOptions = () => ({
    nodeId: 'node',
    ownerId: 'owner',
    key,
    hasAgent: (id: string) => id === 'a',
    remove: (id: string) => { events.push(`remove:${id}`); },
    onError: () => {},
    relay: {
      get ready() { return ready; },
      async request(type: string, payload: Record<string, unknown>) {
        sentFrames.push({ type, payload });
        if (fatalMismatch) return { type: 'result', payload: { outcome: 'fatal_owner_mismatch' } };
        return {
          type: 'result',
          payload: type === 'channel.reconcile.result'
            ? { head_outcome: 'accepted', removal_token_outcomes: [] }
            : { outcome: 'accepted' },
        };
      },
    },
    create: (item: ManagedChannel, _secret: Record<string, string>, callbacks: { status(state: string): void }) => {
      statusCallbacks.set(item.channel_id, state => callbacks.status(state));
      return {
        async start() {
          events.push(`start:${item.agent_id}`);
          callbacks.status('ready');
        },
        stop() {
          events.push(`stop:${item.agent_id}`);
        },
      };
    },
  });

  let manager = new ManagedChannels(path, makeOptions());
  try {
    await manager.handle({
      type: 'channel.reconcile',
      payload: { request_id: 'r1', node_id: 'node', owner_id: 'owner', manifest_revision: 1, channels: [makeItem('a')], removals: [] },
    });

    // Simulate dozens of offline reconnect status bounces while IM is unreachable!
    const reportStatus = statusCallbacks.get('a')!;
    for (let i = 0; i < 20; i++) {
      reportStatus('reconnecting');
      reportStatus('ready');
    }

    const dbCheck = new DatabaseSync(path);
    const queuedStatuses = dbCheck.prepare("SELECT payload FROM outbox WHERE type='channel.status'").all() as { payload: string }[];
    const queuedReconciles = dbCheck.prepare("SELECT payload FROM outbox WHERE type='channel.reconcile.result'").all();
    dbCheck.close();

    // Coalesced down to exactly 1 status row carrying latest 'connected' state + preserved instance_started=true & status_sequence=1!
    expect(queuedStatuses).toHaveLength(1);
    expect(queuedReconciles).toHaveLength(1);
    const coalescedPayload = JSON.parse(queuedStatuses[0]!.payload);
    expect(coalescedPayload).toMatchObject({
      channel_id: 'a',
      connection_state: 'connected',
      instance_started: true,
      status_sequence: 1,
    });
    expect(() => checkNodeChatOperation('channel.status', coalescedPayload)).not.toThrow();

    // Reconnect and flush coalesced status + reconcile receipt.
    ready = true;
    await manager.flush();
    expect(sentFrames.filter(f => f.type === 'channel.status')).toHaveLength(1);

    // Subsequent status update on the ALREADY-started incarnation keeps monotonic sequence > 1 with instance_started=false.
    ready = false;
    reportStatus('reconnecting');
    reportStatus('ready');
    ready = true;
    sentFrames.length = 0;
    await manager.flush();
    const postStartStatuses = sentFrames.filter(f => f.type === 'channel.status');
    expect(postStartStatuses).toHaveLength(1);
    expect(postStartStatuses[0]!.payload).toMatchObject({
      connection_state: 'connected',
      instance_started: false,
    });
    expect(Number(postStartStatuses[0]!.payload.status_sequence)).toBeGreaterThan(1);

    // Trigger fatal_owner_mismatch during flush -> revoke() stops active listeners AND wipes SQLite state & outbox!
    fatalMismatch = true;
    reportStatus('reconnecting');
    await manager.flush();
    expect(events).toContain('stop:a');
    expect(events).toContain('remove:a');

    await manager.stop();
    events.length = 0;
    fatalMismatch = false;

    // Restarting Node after revoke() MUST NOT reload or reconnect revoked channels!
    manager = new ManagedChannels(path, makeOptions());
    await manager.start();
    expect(events).toEqual([]);
    const dbAfter = new DatabaseSync(path);
    expect(dbAfter.prepare('SELECT * FROM state').all()).toEqual([]);
    expect(dbAfter.prepare('SELECT * FROM outbox').all()).toEqual([]);
    dbAfter.close();
  } finally {
    await manager.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it('reseals a local v1 seed only for negotiated bootstrap and authenticates the complete v2 target before replacing cache', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-managed-bootstrap-'));
  const key = await ChannelKey.load(join(directory, 'key'));
  const path = join(directory, 'channels.sqlite3');
  const sent: ManagedChannel[] = [];
  const manager = new ManagedChannels(path, {
    nodeId: 'node', ownerId: 'owner', key, hasAgent: id => id === 'a',
    remove() {}, onError() {}, create: () => ({ async start() {}, stop() {} }),
    relay: {ready:false, async request(type, payload) {
      expect(type).toBe('channels.bootstrap');
      sent.push(...payload.items as ManagedChannel[]);
      return {type:'result', payload:{}};
    }},
  });
  try {
    manager.seed([{agentId:'a', appId:'original', appSecret:'synthetic-secret', enabled:true}]);
    const bootstrap = () => manager.handle({type:'channels.bootstrap.request',payload:{owner_id:'owner',node_id:'node',request_id:'req'}});
    await bootstrap();
    expect(sent[0]?.credential_envelope.version).toBe(1);
    key.secretPolicy = 'compatible';
    await bootstrap();
    expect(sent[1]?.credential_envelope.version).toBe(2);
    expect(JSON.stringify(sent)).not.toContain('synthetic-secret');
    expect(manager.openCachedChannel('feishu:a','a','feishu')?.channel.credential_envelope.version).toBe(1);
    const apply = (item:ManagedChannel, revision:number) => manager.handle({type:'channel.reconcile',payload:{
      owner_id:'owner',node_id:'node',request_id:'req',manifest_revision:revision,channels:[item],removals:[],
    }});
    await apply(sent[1]!,1);
    const same = {...sent[1]!, credential_revision:2};
    await expect(apply(same,2)).rejects.toThrow();
    expect(manager.openCachedChannel('feishu:a','a','feishu')?.channel.enabled).toBe(true);
    const changed = {...sent[1]!, config:{app_id:'changed'}, provider_identity_fingerprint:createHash('sha256').update('feishu\0changed').digest('hex')};
    await expect(apply(changed,2)).rejects.toThrow();
    expect(manager.openCachedChannel('feishu:a','a','feishu')?.channel).toMatchObject({enabled:false,config:{app_id:'original'}});
    await expect(apply({...changed,enabled:false},3)).rejects.toThrow();
    expect(manager.openCachedChannel('feishu:a','a','feishu')?.channel).toMatchObject({enabled:false,config:{app_id:'original'}});
  } finally { await manager.stop(); await rm(directory,{recursive:true,force:true}); }
});
