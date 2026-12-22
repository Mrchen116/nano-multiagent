import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {privateIp,wait} from './probes.mjs';
import {scan} from './logs.mjs';

const ps = command => execFileSync('pwsh',['-NoProfile','-Command',command],{encoding:'utf8',timeout:20000}).trim();
const read = path => JSON.parse(readFileSync(path,'utf8'));
const flags = ['/VERYSILENT','/NORESTART','/SUPPRESSMSGBOXES'];
function install(path,args=[]) {
  console.log('installer start',path);
  execFileSync(path,[...flags,...args],{timeout:300000,stdio:'ignore'});
  console.log('installer finished');
}
const setup = 'Crewden-Desktop-Setup-x64.exe';

function kill(pid,parent,match) {
  assert(Number.isSafeInteger(pid) && pid > 1);
  const info = JSON.parse(ps('(Get-CimInstance Win32_Process -Filter "ProcessId=' + pid +
    '") | Select-Object ParentProcessId,CommandLine | ConvertTo-Json -Compress'));
  assert.equal(info.ParentProcessId,parent,'unexpected process parent');
  // The Desktop emits mixed separators in the IM argument on Windows.
  const normalize = value => value.toLowerCase().replaceAll('/','\\').replaceAll('"','');
  assert(normalize(info.CommandLine).includes(normalize(match)),'unexpected process command');
  execFileSync('taskkill',['/F','/PID',String(pid)]);
}

export async function nightly(desktop,root,stub) {
  assert.equal(process.platform,'win32');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(ps("Test-Path 'HKCU:\\Software\\Crewden\\Desktop'"),'False');
  const base = 'D:\\Crewden CI ' + crypto.randomUUID().slice(0,8);
  const dir = join(base,'data');
  for (const key of ['NANO_INSTALL_ROOT','CREWDEN_DESKTOP_HOME','CREWDEN_WEBVIEW_DATA_DIR']) {
    assert(!process.env[key],'unexpected installed data override ' + key);
  }
  const verifyRoot = () => assert.equal(
    ps("Get-ItemPropertyValue 'HKCU:\\Software\\Crewden\\Desktop' DataRoot").toLowerCase(),dir.toLowerCase());
  const exe = join(base,'CrewdenDesktop.exe');
  const candidate = resolve('dist/desktop-windows-release');
  const hash = read(join(candidate,'manifest.desktop-win32-x64.json')).sha256;
  const marker = name => join(root,name);
  const signal = name => writeFileSync(marker(name),'1');
  const clear = name => unlinkSync(marker(name));
  const records = name => existsSync(marker(name)) ? readFileSync(marker(name),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const im = () => read(join(dir,'nano','solo-im','.solo-im.pid'));
  const version = () => read(join(dir,'nano','connections','solo-local','.desktop-active.json')).version_root;
  const env = {
    NODE_OPTIONS:'--require=' + JSON.stringify(resolve('tests/integration/windows/faults.cjs')),
    CREWDEN_FAULT_DIR:root,
    CREWDEN_TEST_LAN_IPS:'192.168.88.111',
  };
  const app = await desktop(dir,exe,true);
  let forbidden = '';
  assert(!existsSync(base));
  install(join(process.env.RUNNER_TEMP,setup),['/DIR=' + base]);
  try {
    verifyRoot();
    await app.start();
    const prior = await app.create();
    await app.chat(1);
    app.stop();
    const old = version();
    assert(existsSync(join(old,'runtime','node.exe')));
    assert(existsSync(join(dir,'nano','connections','solo-local','config.yaml')));
    assert(existsSync(join(dir,'nano','solo-im','im_service.sqlite3')));
    console.log('old version',old);
    install(join(candidate,setup));
    verifyRoot();
    signal('slow');
    await app.start(env);
    const delay = records('delay')[0];
    assert(delay?.elapsed >= 40000 && delay.pid === im().pid,'slow IM did not recover');
    assert.equal(version().toLowerCase(),join(dir,'desktop','versions',hash).toLowerCase());
    assert.notEqual(version(),old);
    console.log('upgraded',hash,'after delay',delay.elapsed);
    await app.history(prior);
    await app.crash();

    const {pid:imPid,entry_path} = im();
    const owner = read(join(dir,'desktop','host-state.json')).pid;
    assert.equal(resolve(entry_path).toLowerCase(),join(version(),'apps','im-server','lib','main.js').toLowerCase());
    kill(imPid,owner,entry_path);
    app.stop();
    await app.start(env);
    assert.notEqual(im().pid,imPid);
    await app.history(prior);
    await app.chat(4);
    console.log('IM recovered after desktop restart');

    const row = await app.chat(5,true);
    const port = Number(stub.state.port);
    const child = Number(ps('(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ' + port + ' -State Established).OwningProcess'));
    kill(child,app.gateway().pid,'--profile nano');
    stub.state.pending = null;
    await app.settled(row);
    await app.chat(6);
    console.log('DSH child recovered');

    const rejected = new Map();
    for (const [fault,turn,status,code] of [['forbidden',7,403,'scope_not_allowed'],['malformed',8,400,'invalid_event']]) {
      const file = fault + '.results';
      const cut = records('accepted').length;
      signal(fault);
      await app.chat(turn);
      const first = await wait(fault + ' rejected',() => records(file)[0]);
      await wait('healthy Work event after ' + fault,() => records('accepted').slice(cut).some(e =>
        e.journal !== first.journal && e.id !== first.id &&
        app.query('SELECT 1 FROM agent_work_events WHERE event_id=? AND journal_id=?',e.id,e.journal) &&
        !app.query('SELECT 1 FROM agent_work_events WHERE event_id=?',first.id) &&
        records(file).some(r => r.count === 1)),90000);
      clear(fault);
      const results = records(file);
      assert(results.every(r => r.status === status && r.detail === code && r.id === first.id));
      rejected.set(file,results.length);
      assert(results.length <= 20,'unbounded retries');
      if (status === 403) {
        forbidden = first.id;
        const lines = app.log().split('\n').filter(l => l.includes('event_id=' + first.id + ' '));
        assert.equal(lines.filter(l => l.includes('work_sync_forbidden_retry')).length,3);
        assert(lines.some(l => l.includes('work_sync_forbidden_quarantined')));
      }
      console.log(fault,code,results.length,'attempts');
    }

    const count = records('relay').length;
    const offset = app.log().length;
    signal('offline');
    await wait('gateway disconnected',() => records('drop').length && app.log().slice(offset).includes('"event":"disconnected"'));
    clear('offline');
    await wait('new relay and online',() => records('relay').length > count && app.online());
    await app.chat(9);
    const network = '/desktop/v1/solo/network';
    await app.api(network,{lan_enabled:true},180000,'PUT');
    const priorIp = await wait('first LAN publication',async () => {
      const status = await app.api('/desktop/v1/lan/status');
      return status.current_origin?.includes(env.CREWDEN_TEST_LAN_IPS) && status.current_origin;
    });
    app.stop();
    const ip = privateIp();
    assert(ip && !priorIp.includes(ip));
    await app.start({...env,CREWDEN_TEST_LAN_IPS:ip});
    const changed = await wait('LAN address changed',async () => {
      const status = await app.api('/desktop/v1/lan/status');
      return status.previous_origin === priorIp && status.current_origin &&
        new URL(status.current_origin).hostname === ip && status.pending && status;
    });
    await app.history(prior);
    const {text} = await app.api('/desktop/v1/lan/notice',{version:changed.version});
    assert(text.includes(changed.current_origin));
    await app.chat(10,false,changed.current_origin);
    await app.api('/desktop/v1/lan/acknowledge',{version:changed.version});
    assert.equal((await app.api('/desktop/v1/lan/status')).pending,false);
    for (const [file,count] of rejected) assert.equal(records(file).length,count,'poison event retried after recovery');
    await app.api(network,{lan_enabled:false},180000,'PUT');
  } finally {
    try { app.stop(); } finally {
      try {
        scan(dir,true,forbidden);
        assert(!existsSync(marker('unexpected400')),'unexpected WorkSync HTTP 400');
      } finally { install(join(base,'unins000.exe')); }
    }
  }
}
