import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {desktop as openDesktop} from './windows/desktop.mjs';
import {scan} from './windows/logs.mjs';
import {lan, model} from './windows/probes.mjs';

const win = process.platform === 'win32';
const root = realpathSync(mkdtempSync(join(tmpdir(),'crewden-ci-')));
// Only the disposable runner uses the real checkout beneath its Desktop root.
const staged = win && process.env.RUNNER_ENVIRONMENT === 'github-hosted' && !process.argv.includes('--nightly');
const sourceRoot = staged ? join(process.env.GITHUB_WORKSPACE,'w') : root;
if (staged) {
  assert.equal(resolve(sourceRoot,'desktop/dev/src').toLowerCase(),process.cwd().toLowerCase());
  assert(!existsSync(join(sourceRoot,'nano')));
}
const stub = await model();
const desktop = (dir, exe, installed = false) => openDesktop(dir, exe, installed, stub);

try {
  if (process.argv.includes('--nightly')) {
    const {nightly} = await import('./windows/nightly.mjs');
    await nightly(desktop,root,stub);
  } else {
    try { await lan(root); } catch (error) { console.error(error); process.exitCode = 1; }
    const app = await desktop(sourceRoot,resolve('apps/desktop/target/debug/crewden-desktop' + (win ? '.exe' : '')));
    try {
      await app.start();
      await app.create();
      await app.chat(1);
      await app.crash();
    } finally { app.stop(); }
  }
} finally {
  stub.close();
  try { if (!process.argv.includes('--nightly')) scan(sourceRoot,false); }
  finally { rmSync(root,{recursive:true,force:true,maxRetries:5}); }
}
