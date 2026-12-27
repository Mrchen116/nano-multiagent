import { maintenanceRuntimeCases } from '../../../tests/maintenance-runtime-cases.js';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { createLocalNodeService } from '../src/local-node-service.js';

it('rechecks live retirement and workspace ownership on the same local Work connection', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-work-retirement-'));
  const ownerId = 'alice';
  const retired = new Set<string>();
  const deleted = new Set<string>();
  const agents = [
    { agentId: 'a', mode: 'global' },
    { agentId: 'b', mode: 'global' },
    { agentId: 'local', mode: 'single_thread' },
  ];
  const bridge = createLocalNodeService({
    home,
    configPath: join(home, 'config.yaml'),
    agents,
    configuration: { value: { node: { node_id: 'node', user_id: ownerId } } },
    connection: { relay: { ready: false } },
    workers: {},
    hosts: { runtime: {} },
    store: {
      bindings: () =>
        agents.map(({ agentId }) => ({
          agentId,
          conversationId: 'global:' + agentId,
          sessionId: 'session-' + agentId,
        })),
    },
    inbox: { isDeletedAgent: (id: string) => deleted.has(id) },
    deletionLedger: { read: (id: string) => retired.has(id) },
    stopping: () => false,
  } as unknown as Parameters<typeof createLocalNodeService>[0]);
  try {
    await bridge.start();
    const socket = connect(bridge.address);
    try {
      await once(socket, 'connect');
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      let index = 0;
      async function check(agentId: string, owner = ownerId) {
        const id = String(++index);
        socket.write(JSON.stringify({ id, method: 'local.work.check', ownerId: owner, agentId }) + '\n');
        const response = JSON.parse((await lines.next()).value);
        expect(response.id).toBe(id);
        return response;
      }
      expect(await check('a', 'bob')).toMatchObject({ ok: false, code: 'foreign_owner' });
      expect(await check('local')).toMatchObject({ result: { available: false, main_session_id: null } });
      expect(await check('a')).toMatchObject({ result: { available: true, main_session_id: 'session-a' } });
      // Ledger precedes the Inbox purge. Both states must independently hide the previous binding.
      retired.add('a');
      expect(await check('a')).toMatchObject({ result: { available: false, main_session_id: null } });
      retired.clear();
      deleted.add('a');
      expect(await check('a')).toMatchObject({ result: { available: false, main_session_id: null } });
      expect(await check('b')).toMatchObject({ result: { available: true, main_session_id: 'session-b' } });
    } finally {
      socket.destroy();
    }
  } finally {
    await bridge.close();
    await rm(home, { recursive: true, force: true });
  }
});

it.each(maintenanceRuntimeCases)('pages local combined history through IPC after reopening a link-only projection $old to $current ($parent/$child)', async ({old, current, parent, child, expected}) => {
  const { InboxStore } = await import('@nano/personal-assistant');
  const { DatabaseSync } = await import('node:sqlite');
  const home = await mkdtemp(join(tmpdir(), 'nano-local-dream-'));
  const path = join(home, 'inbox.db');
  let inbox = new InboxStore(path);
  const root_agent_id = 'a';
  let n = 0;
  function append(session_id: string, type: string, payload: object, turn_id?: string) {
    inbox.append({root_agent_id, session_id, type, payload, turn_id, event_id: String(++n), observed_at: new Date().toISOString()} as Parameters<InboxStoreType['append']>[0]);
  }
  type InboxStoreType = typeof inbox;
  function dream(parent: string) {
    const child = parent + '-dream';
    append(parent, 'session_linked', {parent_session_id:parent,child_session_id:child,maintenance_kind:'dreaming',maintenance_stage:'extract'});
    append(child, 'turn_started', {origin:'dreaming'},child);
    append(child, 'message', {role:'assistant',text:'saved '+child},child);
  }
  append('old','session_registered',{scope:'global_main',runtime:old});
  append('old','turn_started',{origin:'inbox'},'excluded');
  dream('old');
  append('old','session_registered',{scope:'global_main',retired:true,retired_reason:'runtime_switch'});
  append('new','session_registered',{scope:'global_main',runtime:current,supersedes_session_id:'old'});
  dream('new');
  for (let i=0;i<19;i++) append('new','turn_started',{origin:'inbox'},'turn-'+i);
  inbox.close();
  const db = new DatabaseSync(path);
  db.exec("DELETE FROM node_work_sessions WHERE session_id='old-dream'; DELETE FROM metadata WHERE key='dreaming_links_v1'");
  db.close();
  inbox = new InboxStore(path);
  const history = new DatabaseSync(path);
  if (parent !== old) history.prepare("UPDATE node_work_sessions SET runtime=? WHERE session_id='old'").run(parent);
  if (child) history.prepare("UPDATE node_work_sessions SET runtime=? WHERE session_id='old-dream'").run(child);
  history.close();
  const bridge = createLocalNodeService({
    home, configPath:join(home,'config.yaml'), agents:[{agentId:'a',mode:'global'}],
    configuration:{value:{node:{node_id:'node',user_id:'alice'}}},
    connection:{relay:{},localWorkHub:{latestProgress:()=>null,subscribe:()=>()=>{}}},
    workers:{},hosts:{runtime:{}},
    store:{bindings:()=>[],lifecycle:{snapshot:()=>null}}, inbox,
    deletionLedger:{read:()=>false},stopping:()=>false,
  } as unknown as Parameters<typeof createLocalNodeService>[0]);
  try {
    await bridge.start();
    const socket = connect(bridge.address);
    try {
      await once(socket,'connect');
      const lines = createInterface({input:socket})[Symbol.asyncIterator]();
      const send = async (request:object) => {
        socket.write(JSON.stringify({id:'rpc',observerId:'obs',...request})+'\n');
        return JSON.parse((await lines.next()).value);
      };
      const {snapshot} = await send({method:'local.work.prepare',agentId:'a',ownerId:'alice'});
      expect(snapshot.timeline).toBe('combined');
      expect(snapshot.turns).toHaveLength(20);
      expect(snapshot.other_executions.map((s: { session_id: string }) => s.session_id)).toEqual(['old']);
      expect(snapshot.turns.at(-1)).toMatchObject({session_id:'new-dream',native_trajectory_supported:current === 'dsh'});
      const {value} = await send({method:'local.work.request',action:'turns',sessionId:'new',requestId:'more',beforeSeq:Number(snapshot.next_cursor)});
      expect(value.turns).toMatchObject([{session_id:'old-dream',native_trajectory_supported:expected === 'dsh'}]);
      expect(JSON.stringify(value.turns[0].items)).toContain('saved old-dream');
      expect(value.next_cursor).toBeNull();
    } finally { socket.destroy(); }
  } finally {
    await bridge.close();
    inbox.close();
    await rm(home,{recursive:true,force:true});
  }
});

it('serves persisted DSH health from InboxStore SSOT on local.work.prepare and pushes live health recovery over IPC', async () => {
  const { InboxStore } = await import('@nano/personal-assistant');
  const { LocalWorkHub } = await import('../src/local-work-hub.js');
  const home = await mkdtemp(join(tmpdir(), 'nano-local-health-ssot-'));
  const inbox = new InboxStore(join(home, 'inbox.db'));
  const localWorkHub = new LocalWorkHub();
  inbox.onHealthChanged((agentId, health) => localWorkHub.publishHealth(agentId, health));
  inbox.append({
    root_agent_id: 'chan',
    session_id: 'main-chan',
    type: 'session_registered',
    payload: { scope: 'global_main', runtime: 'dsh' },
    event_id: 'reg-1',
    observed_at: '2026-12-25T07:00:00.000Z',
  } as Parameters<typeof inbox.append>[0]);
  inbox.saveHealthReport('chan', {
    state: 'degraded',
    failure_category: 'network_error',
    failed_model: 'gpt-6.3-astra',
    turn_id: '929',
    detail: 'pi-ai stream idle timeout after 300000ms',
    occurred_at: '2026-12-25T07:31:50.887Z',
  });

  const bridge = createLocalNodeService({
    home,
    configPath: join(home, 'config.yaml'),
    agents: [{ agentId: 'chan', mode: 'global', mainRuntime: 'dsh' }],
    configuration: { value: { node: { node_id: 'node', user_id: 'alice' } } },
    connection: { relay: {}, localWorkHub },
    workers: {},
    hosts: { runtime: {} },
    store: { bindings: () => [{ agentId: 'chan', conversationId: 'global:chan', sessionId: 'main-chan' }], lifecycle: { snapshot: () => null } },
    inbox,
    deletionLedger: { read: () => false },
    stopping: () => false,
  } as unknown as Parameters<typeof createLocalNodeService>[0]);

  try {
    await bridge.start();
    const socket = connect(bridge.address);
    try {
      await once(socket, 'connect');
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      socket.write(JSON.stringify({ id: 'prep', observerId: 'obs-1', method: 'local.work.prepare', agentId: 'chan', ownerId: 'alice' }) + '\n');
      const ready = JSON.parse((await lines.next()).value);
      expect(ready.type).toBe('work_ready');
      expect(ready.snapshot.health).toMatchObject({
        state: 'degraded',
        failure_category: 'network_error',
        failed_model: 'gpt-6.3-astra',
        last_failure_turn_id: '929',
      });

      inbox.saveHealthReport('chan', { state: 'healthy', occurred_at: '2026-12-25T07:34:39.659Z' });
      const liveEv = JSON.parse((await lines.next()).value);
      expect(liveEv).toMatchObject({
        type: 'work_event',
        observerId: 'obs-1',
        event: { kind: 'health', health: { state: 'healthy' } },
      });
    } finally {
      socket.destroy();
    }
  } finally {
    localWorkHub.close();
    await bridge.close();
    inbox.close();
    await rm(home, { recursive: true, force: true });
  }
});
