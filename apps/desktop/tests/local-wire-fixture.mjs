import {join} from 'node:path';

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
} else throw Error('Unknown fixture mode');
