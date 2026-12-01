import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

if (process.argv[2] === 'bridge') {
  const {LocalNodeBridge} = await import('../../node/lib/local-bridge.js');
  const config = join(process.argv[3], 'config.yaml');
  const bridge = new LocalNodeBridge({
    configPath:config, nodeId:'fixture-node', ownerId:()=>'fixture-owner', nodeEpoch:()=>7,
    ready:()=>true, connected:()=>true, activeTasks:()=>3,
    bindings:()=>[{agentId:'a',ownerId:'fixture-owner',conversationId:'global:a',sessionId:'root',cwd:process.argv[3],revision:'1'}],
    runtime:{async request(method) {
      if (method === 'trajectory.prepare') return {version:'fixture-version'};
      if (method === 'trajectory.call') return {ok:true,value:{sources:[{kind:'workspace',path:'result.png'}]}};
      if (method === 'trajectory.close') return {closed:true};
      throw Error('Unexpected fixture runtime method');
    }},
  });
  await bridge.start();
  process.stdout.write(bridge.address + '\n');
  process.stdin.resume();
  process.stdin.once('end', () => { void bridge.close(); });
} else if (process.argv[2] === 'read-boot') {
  const {JSDOM} = await import('jsdom');
  const chunks=[];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const dom = new JSDOM(Buffer.concat(chunks).toString('utf8'), {runScripts:'dangerously',url:'http://127.0.0.1/chat'});
  globalThis.window=dom.window;
  globalThis.document=dom.window.document;
  globalThis.fetch=()=>{ throw Error('Boot context must come from the injected HTML'); };
  const {getDesktopBootContext} = await import('../../../src/IM/frontend/src/desktop/desktop-context.ts');
  process.stdout.write(JSON.stringify(getDesktopBootContext()) + '\n');
  dom.window.close();
} else if (process.argv[2] === 'host-http') {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const {url, cookie} = JSON.parse(Buffer.concat(chunks));
  const {JSDOM} = await import('jsdom');
  const dom = new JSDOM('<html></html>', {url});
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const fetchFromHost = globalThis.fetch;
  let corrupt;
  globalThis.fetch = async (path, init) => {
    const headers = new Headers(init?.headers);
    headers.set('cookie', cookie);
    const res = await fetchFromHost(new URL(path, url), {...init, headers});
    if (!corrupt || !res.ok) return res;
    const data = await res.json();
    delete data[corrupt];
    return Response.json(data);
  };
  // Use the product's Vite transform for import.meta.env in its authenticated fetch path.
  const root = resolve('src/IM/frontend');
  const local = createRequire(join(root, 'package.json'));
  const {createServer} = await import(pathToFileURL(local.resolve('vite')).href);
  const vite = await createServer({root, configFile:false, server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}});
  try {
    const api = await vite.ssrLoadModule('/src/desktop/desktop-api.ts');
    const {useAuthStore} = await vite.ssrLoadModule('/src/features/auth/auth-store.ts');
    useAuthStore.setState({accessToken:'fixture'});
    const context = await api.getDesktopContext();
    assert.ok(context.context_epoch >= 1);
    assert.ok(context.host_log_path);
    const attention = await api.reportDesktopAttention({current_route:'/settings',has_unsaved_form:false});
    assert.equal(attention.route, '/settings');
    assert.equal((await api.dismissPendingDesktopServerSwitch()).ok, true);
    const snapshot = await api.getDesktopUpdaterSnapshot();
    assert.equal(snapshot.phase, 'source_mode');
    assert.equal((await api.setDesktopAutoUpdatePreference({auto_update:!snapshot.auto_update})).auto_update, !snapshot.auto_update);
    assert.equal((await api.checkDesktopUpdates()).current_version, snapshot.current_version);
    assert.equal((await api.dismissDesktopUpdaterNotice({kind:'capsule'})).current_version, snapshot.current_version);
    const localNode = await api.inspectDesktopLocalNode();
    assert.equal(localNode.ownership, 'unbound');
    assert.ok(localNode.node_name);
    const prepared = await api.prepareDesktopLocalTrajectory({agent_id:'a', session_id:'root'});
    assert.deepEqual(prepared, {mode:'remote'});
    for (const [field, call] of [['context_epoch',api.getDesktopContext], ['phase',api.getDesktopUpdaterSnapshot], ['node_name', api.inspectDesktopLocalNode]]) {
      corrupt = field;
      await assert.rejects(() => call(), error => error.issues?.some(issue=>issue.path.includes(field)));
    }
  } finally {
    await vite.close();
    dom.window.close();
  }
} else throw Error('Unknown fixture mode');
