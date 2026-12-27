// Preload only in the publisher / installer / worker child, before its ESM imports.
// PATH cannot intercept the trusted absolute System32 curl, and a missing shim
// must never fall through to a developer's gh, git or network client.
const cp = require('node:child_process');
const {syncBuiltinESMExports} = require('node:module');
const {basename, join} = require('node:path');
const {existsSync} = require('node:fs');
const {promisify} = require('node:util');

const root = process.env.RELEASE_FIXTURE_DIR;
const {execFile, execFileSync} = cp;
function route(command, args) {
  const name = basename(command).toLowerCase().replace(/\.exe$/, '');
  if (['git', 'gh', 'curl', 'crewden'].includes(name)) {
    const stub = join(root, name + '.cjs');
    if (!existsSync(stub)) throw Error('Missing release fixture: ' + name);
    return [process.execPath, [stub, ...args]];
  }
  if (['tar', 'ps', 'gatewayhost', 'node'].includes(name)) return [command, args];
  throw Error('Unexpected release command: ' + command);
}
cp.execFileSync = (cmd, args, opts) => execFileSync(...route(cmd, args), opts);
cp.execFile = (cmd, args, ...rest) => execFile(...route(cmd, args), ...rest);
cp.execFile[promisify.custom] = (cmd, args, opts) => execFile[promisify.custom](...route(cmd, args), opts);
for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'fork']) {
  cp[key] = () => { throw Error('Unexpected release process API: ' + key); };
}
syncBuiltinESMExports();
