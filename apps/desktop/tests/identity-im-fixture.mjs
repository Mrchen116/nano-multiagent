import {join} from 'node:path';
import {createServer} from '../../im-server/lib/server.js';

const directory = process.argv[2];
const app = await createServer({
  publicUrl: 'http://127.0.0.1',
  dbPath: join(directory, 'im.sqlite'),
  uploadDir: join(directory, 'uploads'),
  jwtSecret: 'desktop-contract-isolated-jwt-secret',
});
const origin = await app.listen({host:'127.0.0.1', port:0});
process.stdout.write(origin + '\n');
process.stdin.resume();
process.stdin.once('end', () => { void app.close(); });
