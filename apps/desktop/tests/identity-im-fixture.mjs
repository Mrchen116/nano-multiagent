import {join} from 'node:path';
import {createServer} from '../../im-server/lib/server.js';

const directory = process.argv[2];
const app = await createServer({
  // Both flows seed their own state and must run without GitHub discovery.
  officialReleaseFallback: false,
  publicUrl: 'http://127.0.0.1',
  dbPath: join(directory, 'im.sqlite'),
  uploadDir: join(directory, 'uploads'),
  jwtSecret: 'desktop-contract-isolated-jwt-secret',
});
const origin = await app.listen({host:'127.0.0.1', port:0});
if (process.argv[3] === 'node-update') {
  const registration = await app.inject({method:'POST', url:'/im/v1/auth/setup',
    payload:{username:'updater-test', display_name:'Updater test', password:'update-contract-pass-123'}});
  if (registration.statusCode !== 201) throw Error('Fixture registration failed: ' + registration.statusCode);
  const session = registration.json();
  const owner = session.user.owner_id ?? session.user.id;
  const db = app.im.db;
  const stamp = new Date().toISOString();
  const target = {package:'nano-node.tgz', version:'1.2.3', sha256:'b'.repeat(64), source_commit:'a'.repeat(40),
    download_url:'https://example.invalid/release.tgz', node_major:24, pnpm_version:'11.7.0'};
  db.prepare('INSERT INTO nodes(node_id,owner_id,node_name) VALUES(?,?,?)').run('workstation',owner,'Workstation');
  db.prepare('INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES(?,?,?)').run('workstation',owner,1);
  db.prepare(`INSERT INTO node_update_operations
    (id,request_id,node_id,owner_id,node_epoch,target_json,previous_json,state,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run('queued-operation','retry-request','workstation',owner,1,JSON.stringify(target),'null','waiting',stamp,stamp);
  db.prepare('INSERT INTO node_update_requests VALUES(?,?,?,?,?)').run('workstation',owner,1,'retry-request','queued-operation');
  process.stdout.write(JSON.stringify({origin,token:session.access_token}) + '\n');
} else process.stdout.write(origin + '\n');
// The parent closes stdin only after its last assertion. A partial HTTP
// request can otherwise keep Fastify waiting for the client's timeout.
process.stdin.once('end', async () => {
  const closing = app.close();
  app.server.closeAllConnections();
  await closing;
});
process.stdin.resume();
