import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it.each([[false,false],[true,false],[false,true],[true,true]])('reads cold history without activation, disabled=%s initialBatch=%s, then follows explicit activation', async (disabled, initialBatch) => {
  const home = await mkdtemp(join(tmpdir(), 'nano-trajectory-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  const binding = { sessionId: 'native-history', agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
  const configuration = { protocol: 1, agents: [{ agentId: 'a', revision: '1', mode: 'global', provider: 'deepseek-official', model: 'deepseek-flash' }], bindings: [binding] };
  const scope = { observerId: 'viewer', rootAgentId: 'a', rootSessionId: binding.sessionId, sessionId: binding.sessionId, ownerId: 'owner', nodeId: 'node', nodeEpoch: 1 };
  const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAABNklEQVR4nO3ZwQmAMBQFwVRjY5ZtB9qD2ILkILgZ+PdJ2OMb235N33He08f9xh2rfXg1V+C4K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrvjj4/mvj+B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx37cFxV+C4K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx117cNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBx1x4cdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNy1B8ddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdx+RTJHLcoVInQAAAABJRU5ErkJggg==';
  const source = { kind: 'chat', conversationId: 'private-chat', messageId: 'input', url: '/im/v1/conversations/private-chat/images/photo' };
  const start = async (disabled = false) => {
    client = new RuntimeClient({ home, cwd: home, onLog: value => { logs += value; } });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', {...configuration, ...(disabled ? {lifecycle:{a:{revision:2,disabled:true,disabledThroughRevision:2}}} : {})});
  };
  try {
    await writeFile(join(home, 'lifecycle.mjs'), `import{appendFile}from'node:fs/promises';export const name='trajectory-lifecycle';export const inject=['agents'];export function apply(ctx){ctx.on('agent/created',async({agent})=>{await appendFile(process.env.DSH_HOME+'/created',agent.id+'\\n')});}`);
    await prepareProfile(home, [{ insert: [{ id: 'trajectory-lifecycle', name: join(home, 'lifecycle.mjs') }] }]);
    await start();
    await client!.rpc.request('session.ensure', binding);
    await client!.rpc.request('session.submit', { sessionId: binding.sessionId, inputId: 'cold-input', mode: 'inject', content: [{ type: 'text', text: 'Read without waking' }, { type: 'image', data: imageData, mediaType: 'image/png' }], attachmentSources: [null, source], source: { kind: 'system', actorId: 'owner', channel: 'test', messageId: 'input' } });
    await client!.shutdown();
    const before = await readFile(join(home, 'created'), 'utf8');
    await start(disabled);
    const prepared = await client!.rpc.request('trajectory.prepare', scope) as any;
    expect(prepared).toMatchObject({ version: '0.2.2-rc.5', initialCatalog: { result: {ok:true,value:{items:[{sessionId:binding.sessionId}]}} } });
    expect(prepared.initialCatalog.result).toEqual(await client!.rpc.request('trajectory.call',{observerId:'viewer',method:'session/list',params:{args:{request:{}}}}));
    expect(JSON.stringify(prepared.initialCatalog)).not.toContain(imageData);
    await expect(client!.rpc.request('trajectory.prepare', { ...scope, observerId: 'wrong', rootAgentId: 'other' })).rejects.toThrow(/scope/i);
    expect(await client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'trajectory/runs' })).toEqual({ ok: true, value: [] });
    await expect(client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'trajectory/runs', params: { args: { request: { sessionId: 'other' } } } })).rejects.toThrow(/scope/i);
    const opened = await client!.rpc.request('trajectory.open', { observerId: 'viewer', method: 'session/follow', initialBatch, params: { args: { request: { assistantStream: true, maxMessages: 50, turnWindow: {minMessages: 50, minTurns: 2} } } } }) as { streamId: string; initialBatch?: { frames: any[] } };
    expect(opened.initialBatch !== undefined).toBe(initialBatch);
    const batch = opened.initialBatch ?? await client!.rpc.request('trajectory.next', { observerId: 'viewer', streamId: opened.streamId }) as { frames: any[] };
    expect(batch.frames[0]).toMatchObject({ type: 'snapshot', header: { id: binding.sessionId }, assistantStream: { revision: 0 } });
    const cursor = batch.frames[0].cursor;
    const page = await client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'session/page', params: { args: { request: { throughSeq: cursor, maxMessages: 50, turnWindow: {minMessages: 50, minTurns: 2} } } } }) as any;
    expect(page.ok).toBe(true);
    expect(page.value.records.length).toBeGreaterThan(0);
    const refs: any[] = [];
    const collect = (value: any) => { if (value?.type === 'image' && value.attachment) refs.push(value.attachment); if (value && typeof value === 'object') Object.values(value).forEach(collect); };
    collect(page.value.records);
    expect(refs.length).toBeGreaterThan(0);
    const params = { args: { request: { attachment: refs[0] } } };
    const provenance = await client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'trajectory/attachment-source', params }) as any;
    expect(provenance.value.sources).toContainEqual(source);
    await expect(client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'session/attachment', params })).rejects.toThrow(/附件/);
    const image = await client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'session/attachment', params, attachmentAuthorized: true }) as any;
    expect(image.ok).toBe(true);
    expect(JSON.stringify(image.value)).toContain('image/png');
    await expect(client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'session/cancel', params: {} })).rejects.toThrow(/read.only/i);
    expect(await readFile(join(home, 'created'), 'utf8')).toBe(before);
    const exported = await client!.rpc.request('session.export', {sessionId:binding.sessionId}) as {path:string};
    expect(await readFile(exported.path,'utf8')).toContain('cold-input');
    if (disabled) {
      await expect(client!.rpc.request('session.ensure', binding)).rejects.toThrow('agent_disabled');
      await client!.rpc.request('model.setup.snapshot', {});
      await client!.rpc.request('agent.enable', {agentId:'a',revision:3,disabledThroughRevision:2});
    }
    // Only normal business activation may acquire an Agent owner.
    await client!.rpc.request('session.ensure', binding);
    await expect(client!.rpc.request('trajectory.next', { observerId: 'viewer', streamId: opened.streamId })).rejects.toThrow(/generation_changed/);
    await client!.rpc.request('trajectory.close', { observerId: 'viewer' });
    await expect(client!.rpc.request('trajectory.call', { observerId: 'viewer', method: 'session/list', params: {} })).rejects.toThrow(/observer/i);
    await client!.shutdown(); client = undefined;
  } catch (error) { throw new Error(`${String(error)}\n${logs}`, { cause: error }); }
  finally { if (client && client.process.exitCode === null) { client.process.kill('SIGKILL'); await client.exited; } await rm(home, { recursive: true, force: true }); }
}, 30_000);

it('serves historicalTrajectoryBindings read-only after cold restart when the agent has switched off DSH', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-trajectory-hist-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  const binding = { sessionId: 'retired-dsh-root', agentId: 'eng', revision: '1', ownerId: 'owner', cwd: home };
  const scope = { observerId: 'hist-viewer', rootAgentId: 'eng', rootSessionId: binding.sessionId, sessionId: binding.sessionId, ownerId: 'owner', nodeId: 'node', nodeEpoch: 1 };
  try {
    await prepareProfile(home);
    client = new RuntimeClient({ home, cwd: home, onLog: value => { logs += value; } });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', {
      protocol: 1,
      agents: [{ agentId: 'eng', revision: '1', mode: 'global', provider: 'deepseek-official', model: 'deepseek-flash' }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await client.rpc.request('session.submit', {
      sessionId: binding.sessionId,
      inputId: 'hist-msg',
      mode: 'inject',
      content: [{ type: 'text', text: 'Historical DSH turn before CLI switch' }],
      source: { kind: 'system', actorId: 'owner', channel: 'test', messageId: 'hist-msg' },
    });
    await client.shutdown();

    // Cold restart with zero active DSH agents (eng switched to cli-main) and only historicalTrajectoryBindings.
    client = new RuntimeClient({ home, cwd: home, onLog: value => { logs += value; } });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', {
      protocol: 1,
      agents: [],
      bindings: [],
      historicalTrajectoryBindings: [binding],
    });
    const prepared = await client.rpc.request('trajectory.prepare', scope) as any;
    expect(prepared.initialCatalog.result.ok).toBe(true);
    expect(prepared.initialCatalog.result.value.items[0].sessionId).toBe(binding.sessionId);
    // Reject forged ownerId or rootAgentId even for historical bindings.
    await expect(client.rpc.request('trajectory.prepare', { ...scope, observerId: 'forged', ownerId: 'other-owner' }))
      .rejects.toThrow('trajectory_scope_not_allowed');
    await client.rpc.request('trajectory.close', { observerId: 'hist-viewer' });
    await client.shutdown(); client = undefined;
  } catch (error) { throw new Error(`${String(error)}\n${logs}`, { cause: error }); }
  finally { if (client && client.process.exitCode === null) { client.process.kill('SIGKILL'); await client.exited; } await rm(home, { recursive: true, force: true }); }
}, 30_000);
