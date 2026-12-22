// Loaded only into the candidate's isolated processes. Never change machine networking.
const fs = require('node:fs');
const {join} = require('node:path');
const {Server} = require('node:http');
const dir = process.env.CREWDEN_FAULT_DIR;
const marker = name => join(dir,name);
const active = name => fs.existsSync(marker(name));
const record = (name, data) => fs.appendFileSync(marker(name),JSON.stringify(data) + '\n');

if (dir && process.env.IM_DB_PATH && /im-server[\\/]lib[\\/]main\.js$/.test(process.argv[1])) {
  if (active('slow')) {
    fs.unlinkSync(marker('slow'));
    const before = Date.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40000);
    record('delay',{pid:process.pid,elapsed:Date.now()-before});
  }
  const emit = Server.prototype.emit;
  Server.prototype.emit = function(event,...args) {
    if (event === 'upgrade' && args[0].url.startsWith('/im/ws/gateway')) {
      const socket = args[1];
      record('relay',{pid:process.pid});
      const tick = setInterval(() => {
        if (active('offline')) {
          record('drop',{pid:process.pid});
          socket.destroy();
        }
      },100);
      socket.once('close',() => clearInterval(tick));
    }
    return emit.call(this,event,...args);
  };
}

if (dir && process.argv.includes('--foreground')) {
  const send = globalThis.fetch;
  const targets = {};
  // Change a single event on the wire. IM itself must reject it and the real
  // gateway must isolate the same record across retries and journal rotation.
  globalThis.fetch = async (url,init) => {
    if (!/\/work-sync\/journals\/[^/]+\/events$/.test(String(url))) return send(url,init);
    const batch = JSON.parse(init.body);
    const journal = String(url).split('/').at(-2);
    for (const fault of ['forbidden','malformed']) {
      if (active(fault)) targets[fault] ??= batch.events[0].event_id;
      const item = batch.events.find(e => e.event_id === targets[fault]);
      if (!item) continue;
      if (fault === 'forbidden') item.root_agent_id = 'missing-ci-agent';
      else item.payload.run_id = false;
      const response = await send(url,{...init,body:JSON.stringify(batch)});
      record(fault + '.results',{journal,id:item.event_id,status:response.status,count:batch.events.length,
        detail:(await response.clone().json()).detail});
      return response;
    }
    const response = await send(url,init);
    if (response.ok) record('accepted',{journal,id:batch.events.at(-1).event_id});
    return response;
  };
}
