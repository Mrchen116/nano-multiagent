import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync, openSync, readFileSync, closeSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {stream, wait} from './probes.mjs';

const win = process.platform === 'win32';
const load = path => existsSync(path) && JSON.parse(readFileSync(path,'utf8'));
const text = path => existsSync(path) ? readFileSync(path,'utf8') : '';

export async function desktop(dir, exe, installed, stub, benchmark) {
  // Installed runs must discover the previous data through the installer's DataRoot.
  const args = benchmark ? ['--isolated-root',dir] : installed ? [] : ['--isolated-root',dir,'--dev-repo-root',process.cwd()];
  const conn = join(dir,'nano','connections','solo-local');
  const gateway = () => load(join(conn,'.gateway-state.json'));
  const log = () => text(join(conn,'gateway.log'));
  const db = join(dir,'nano','solo-im','im_service.sqlite3');
  const query = (sql,...params) => {
    const client = new DatabaseSync(db,{readOnly:true,timeout:2000});
    try { return client.prepare(sql).get(...params); } finally { client.close(); }
  };
  let owner, spawnError;
  const expected = [];
  let host, base, cookie, session, node, binding;
  const env = {...(benchmark?.env ?? process.env), IM_OFFICIAL_RELEASE_FALLBACK:'0', CREWDEN_SUPPRESS_OS_OPEN:'1'};
  if (!installed) Object.assign(env,{CREWDEN_NODE_BIN:process.execPath, NANO_TEST_AUTOSTART_DIR:join(dir,'autostart')});
  const headers = () => ({origin:base,cookie,...(session ? {authorization:'Bearer ' + session.access_token} : {})});
  async function api(path,body,timeout=15000,method=body ? 'POST':'GET') {
    const res = await fetch(base + path,{method,headers:{...headers(),...(body ? {'content-type':'application/json'} : {})},
      body:body && JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
    if (!res.ok) {
      const {pid,ready,connected} = gateway() || {};
      console.error('gateway at failure',{pid,ready,connected});
      throw Error(path + ' HTTP ' + res.status);
    }
    return res.json();
  }
  const online = async () => (await api('/im/v1/onboarding')).nodes.find(n => n.status === 'online');
  async function start(extra = {}) {
    const begin = Date.now(), budget = installed ? 300000 : 90000;
    mkdirSync(dir,{recursive:true});
    const fd = openSync(join(dir,'host.log'),'a');
    host = spawn(exe,[...args,'--headless-host'],{env:{...env,...extra},stdio:['ignore',fd,fd]});
    closeSync(fd);
    if (benchmark) host.once('error', error => { spawnError = error; });
    const state = await wait('Solo ready', async () => {
      if (spawnError) throw spawnError;
      if (benchmark) assert.equal(host.signalCode,null);
      assert.equal(host.exitCode,null,'host exited');
      const s = load(join(dir,'desktop','host-state.json'));
      if (!s || s.pid !== host.pid) return;
      assert(!s.solo_startup_error,'Solo startup error (see Windows diagnostics)');
      if (!s.ready) return;
      base = 'http://127.0.0.1:' + s.port;
      const res = await fetch(base + '/desktop/internal/status',{headers:{'x-crewden-reload-token':s.reload_token},signal:AbortSignal.timeout(3000)});
      const status = await res.json();
      assert(!status.solo_startup_error,'Solo startup error');
      return status.ready && s;
    },budget);
    const boot = await fetch(base + '/desktop/bootstrap?nonce=' + state.boot_nonce,{redirect:'manual',signal:AbortSignal.timeout(5000)});
    cookie = boot.headers.get('set-cookie').split(';')[0];
    session = null;
    const ctx = await api('/desktop/v1/context');
    assert.equal(ctx.workspace_mode,'solo');
    assert.equal(ctx.solo_startup_state,'ready');
    session = await api('/im/v1/auth/refresh',{});
    if (benchmark) {
      assert(session.user.id);
      owner ??= session.user.id;
      assert.equal(session.user.id,owner);
    }
    node = await wait('node online',online,budget - (Date.now()-begin));
    console.log('Solo + node',Date.now()-begin,'ms');
  }
  function stop() {
    if (host && host.exitCode === null) execFileSync(exe,[...args,'--stop'],{env,timeout:90000,stdio:'ignore'});
  }
  async function shutdown(recovering = false) {
    if (!host?.pid) return;
    const exited = () => host.exitCode !== null || host.signalCode !== null;
    const premature = exited();
    // With the lock released, --stop also reaps detached Gateway and Solo IM processes.
    const requestStop = () => execFileSync(exe,[...args,'--stop'],{env,timeout:90000,stdio:'ignore'});
    try {
      requestStop();
      await wait('host exit',exited,15000);
    } catch (error) {
      if (!exited()) {
        host.kill('SIGKILL');
        await wait('failed host exit',exited,5000);
      }
      requestStop();
      host = undefined;
      if (!recovering) throw error;
      return;
    }
    const code = host.exitCode;
    host = undefined;
    if (!recovering) {
      assert(!premature);
      assert.equal(code,0);
    }
  }
  const personal = '/im/v1/personal-agent';
  async function create() {
    const path = '/im/v1/nodes/' + node.node_id;
    const setup = body => api(path + '/setup',body,!installed && body.action === 'status' ? 15000 : 90000);
    const initial = gateway();
    console.log('initial gateway',initial.pid,'desktop generation present',Boolean(initial.desktop_proxy_generation));
    const status = await setup({action:'status'});
    assert.equal(status.models.length,0);
    if (!installed) {
      // An unmounted custom plugin directory forces the real cold path even with a resident DSH.
      const plugins = join(conn,'plugins');
      mkdirSync(plugins,{recursive:true});
      mkdirSync(join(conn,'workspaces','preview'),{recursive:true});
      writeFileSync(join(plugins,'probe.mjs'),"export const name='cold-probe'; export function apply() {}");
      writeFileSync(join(plugins,'plugins.json'),'[{"module":"./probe.mjs"}]');
    }
    const before = log().length;
    const operation_id = crypto.randomUUID();
    await setup({action:'verify_save',revision:status.revision,operation_id,source:'custom',display_name:'CI',
      protocol:'openai-completions',base_url:stub.url,api_key:'local-fixture',models:[{id:'smoke',context_window:128000,max_tokens:8192}]});
    const poll = async () => {
      await delay(1000); // Match the model service panel while an operation is in progress.
      const value = await setup({action:'status'});
      assert.equal(value.operation?.id,operation_id);
      assert(!value.operation.error,value.operation.error?.code);
      return value;
    };
    await wait('verify model',async () => (await poll()).operation.phase === 'verified',90000);
    await setup({action:'confirm_save',operation_id});
    const saved = await wait('save model',async () => {
      const v = await poll();
      return v.operation.state === 'succeeded' && v;
    },90000);
    assert(saved.default_model);
    const catalog = await api(path + '/capabilities',undefined,120000);
    assert(catalog.models.some(m => m.name === saved.default_model));
    assert(catalog.tools.length);
    if (!installed) {
      const entries = log().slice(before).split('\n').filter(l => l.includes('"component":"node.configuration-inspector"'))
        .map(l => JSON.parse(l.slice(l.indexOf('{"component"'))));
      const cold = entries.find(e => e.event === 'inspection.start' && e.agent_id === 'preview' &&
        e.prewarmed === false && e.resident === false && entries.some(d => d.event === 'inspection.done' &&
          d.refresh_id === e.refresh_id && d.result === 'current'));
      assert(cold,'missing successful cold catalog inspection');
      console.log('cold Inspector',cold.refresh_id);
    }
    binding = (await api(personal,{node_id:node.node_id,request_key:crypto.randomUUID(),display_name:'Smoke PA',
      main_runtime:'dsh',default_model:saved.default_model},410000)).binding;
    assert.equal(binding.status,'active');
    await api('/im/v1/agents/' + binding.agent_id + '/role',undefined,90000);
    console.log('PA active, role read');
    return binding;
  }
  const messages = () => '/im/v1/conversations/' + binding.conversation_id + '/messages';
  async function history(previous) {
    binding = (await api(personal)).binding;
    for (const key of ['binding_id','node_id','conversation_id','agent_id','owner_id']) assert.equal(binding[key],previous[key]);
    assert.equal(binding.node_id,node.node_id);
    const list = await api(messages());
    assert(list.items.some(i => i.message.content === 'SMOKE_OK:1'));
    if (benchmark) {
      assert.equal(binding.status,'active');
      assert.equal(binding.owner_id,owner);
      const replies = query("SELECT COUNT(*) AS n FROM messages WHERE conversation_id=? AND sender_type='agent'",
        binding.conversation_id);
      assert.equal(replies.n,expected.length / 2);
      for (const {id,content} of expected) {
        const matches = list.items.filter(i => i.message.content === content);
        assert.equal(matches.length,1);
        assert.equal(matches[0].message.id,id);
      }
    }
    console.log('PA and history retained');
  }
  async function chat(turn,hold = false,lanOrigin,sample) {
    const {ticket} = await api('/im/v1/auth/ws-ticket',{});
    const content = 'SMOKE_OK:' + turn;
    const matches = e => e.content === content && e.conversation_id === binding.conversation_id &&
      e.sender.type === 'agent' && e.sender.id === binding.agent_id;
    let sent, timer, stored, readError;
    const onMessage = e => {
      if (sample && sent !== undefined && matches(e)) sample.wsMs ??= performance.now() - sent;
    };
    // Stable releases before stream.ready and current candidates both authenticate ping/pong.
    const seed = Boolean(benchmark) || (installed && turn === 1);
    const channel = lanOrigin ? stream(lanOrigin,ticket,{origin:lanOrigin}) :
      stream(base,ticket,headers(),{seed,onMessage});
    try {
      await channel.ready;
      channel.ws.send(JSON.stringify({op:'resume',after_event_id:0}));
      const pending = 'ping-' + crypto.randomUUID();
      Object.assign(stub.state,{pending,turn,hold,blocked:false,calls:0});
      const begin = Date.now();
      sent = performance.now();
      if (sample) {
        // Observe committed rows independently of WS delivery and the POST response.
        timer = setInterval(() => {
          try {
            stored = query("SELECT id FROM messages WHERE conversation_id=? AND content=? AND sender_type='agent'",
              binding.conversation_id,content);
            if (!stored) return;
            sample.persistedMs = performance.now() - sent;
          } catch (error) { readError = error; }
          clearInterval(timer);
        },25);
      }
      const message = await api(messages(),{sender:{type:'user',id:session.user.id},content:pending});
      if (!hold) {
        const reply = await wait('WS reply ' + turn,() => channel.events.find(matches),45000 - (Date.now()-begin));
        // Delivery precedes turn completion. Sending again immediately can coalesce the two inputs.
        await wait('completed turn ' + turn,() => query(
          `SELECT 1 FROM agent_work_events e JOIN agent_work_turns t USING(session_id,turn_id)
           WHERE e.type='message_sent' AND json_extract(e.payload,'$.message_id')=?
           AND json_extract(t.payload,'$.status')='completed'`,
          reply.message_id));
        if (sample) {
          sample.completedMs = performance.now() - sent;
          await wait('committed reply',() => {
            if (readError) throw readError;
            return stored;
          },5000);
          assert.equal(stored.id,reply.message_id);
          assert(Number.isFinite(sample.wsMs));
          assert.equal(stub.state.pending,null);
          expected.push({id:message.id,content:pending},{id:stored.id,content});
        }
        return;
      }
      await wait('model blocked',() => stub.state.blocked);
      const row = await wait('running turn',() => query("SELECT t.session_id,t.turn_id FROM direct_message_turns d JOIN agent_work_turns t USING(session_id,turn_id) WHERE d.message_id=? AND json_extract(t.payload,'$.status')='running'",message.id));
      return row;
    } finally { clearInterval(timer); channel.ws.terminate(); }
  }
  async function crash() {
    const previous = binding;
    const row = await chat(2,true);
    const pid = gateway().pid;
    if (win) {
      const command = execFileSync('pwsh',['-NoProfile','-Command','(Get-CimInstance Win32_Process -Filter "ProcessId=' + Number(pid) + '").CommandLine'],{encoding:'utf8'});
      assert(command.toLowerCase().includes(conn.toLowerCase()));
      execFileSync('taskkill',['/F','/PID',String(pid)]);
    } else {
      assert(execFileSync('ps',['-p',String(pid),'-o','command='],{encoding:'utf8'}).includes(conn));
      process.kill(pid,'SIGKILL');
    }
    stub.state.pending = null;
    await wait('new gateway PID',() => gateway()?.ready && gateway().pid !== pid,120000);
    await wait('reconnected',online);
    await settled(row);
    await history(previous);
    await chat(3);
  }
  async function settled(row) {
    await wait('interrupted turn settled',() => {
      const turn = query("SELECT json_extract(payload,'$.status') status FROM agent_work_turns WHERE session_id=? AND turn_id=?",row.session_id,row.turn_id);
      return ['ended','interrupted','cancelled','failed'].includes(turn?.status);
    },120000);
  }
  return {start,stop,shutdown,create,history,chat,crash,query,gateway,api,settled,online,log};
}
