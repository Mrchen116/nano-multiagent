// Loaded only into the candidate's isolated processes. Never change machine networking.
const fs = require('node:fs');
const {join} = require('node:path');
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
  // Scheduled Windows gateways don't inherit the Desktop launch environment.
  // Observe and perturb only the local IM, after decoding and before route handling.
  require('node:diagnostics_channel').subscribe('fastify.initialization',({fastify}) => {
    fastify.server.on('upgrade',(request,socket) => {
      if (!request.url.startsWith('/im/ws/gateway')) return;
      record('relay',{pid:process.pid});
      const tick = setInterval(() => {
        if (active('offline')) {
          record('drop',{pid:process.pid});
          socket.destroy();
        }
      },100);
      socket.once('close',() => clearInterval(tick));
    });
    observeWorkSync(fastify,active,record);
  });
}

function observeWorkSync(fastify,active,record) {
  const targets = {};
  const pending = new WeakMap();
  fastify.addHook('preHandler',async request => {
    if (!/\/work-sync\/journals\/[^/]+\/events$/.test(request.url)) return;
    const events = request.body?.events;
    if (!Array.isArray(events) || !events[0]?.event_id) return;
    const journal = request.url.split('/').at(-2);
    for (const fault of ['forbidden','malformed']) {
      if (active(fault)) targets[fault] ??= events[0].event_id;
      const item = events.find(e => e.event_id === targets[fault]);
      if (!item) continue;
      if (fault === 'forbidden') item.root_agent_id = 'missing-ci-agent';
      else item.payload.run_id = false;
      pending.set(request,{fault,journal,id:item.event_id,count:events.length});
      return;
    }
    pending.set(request,{journal,id:events.at(-1).event_id});
  });
  fastify.addHook('onSend',async (request,reply,payload) => {
    const observation = pending.get(request);
    const status = reply.statusCode;
    const detail = observation?.fault ? JSON.parse(payload).detail : undefined;
    // The gateway logs only the error detail. Check the actual response even
    // for cursors, upload parts and failures before preHandler.
    if (status === 400 && request.routeOptions.config.workSync &&
        !(observation?.fault === 'malformed' && active('malformed') && detail === 'invalid_event')) {
      record('unexpected400',{status,method:request.method});
    }
    if (observation?.fault) record(observation.fault + '.results',{...observation,status,detail});
    else if (observation && status === 200) record('accepted',observation);
    return payload;
  });
}

exports.observeWorkSync = observeWorkSync;
