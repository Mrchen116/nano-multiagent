/** Rebuild the customized browser UI sources from the pinned package and unified diffs. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { applyPatch, createTwoFilesPatch } from 'diff';

const root = import.meta.dirname;
const require = createRequire(import.meta.url);
const upstream = JSON.parse(readFileSync(join(root, 'upstream.json'), 'utf8'));
const names = [
  'TrajectoryTable.tsx',
  'TrajectoryTimeline.tsx',
  'TrajectoryTimeline.module.css',
  'trajectory-snapshot-builder.ts',
  'trajectory-request-header-definition.ts',
  'TrajectoryView.tsx',
];
const historyNames = new Set([
  'trajectory-snapshot-builder.ts',
  'trajectory-request-header-definition.ts',
]);
const generatedDir = join(root, 'src/client/generated');
const digest = text => createHash('sha256').update(text).digest('hex');
const patchFor = (name, source, result) => createTwoFilesPatch(name, name, source, result);

function atomicWrite(path, text) {
  const temporary = path + '.tmp-' + process.pid;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

function generatedSource(path) {
  if (!existsSync(path)) return undefined;
  const contents = readFileSync(path, 'utf8');
  const header = /^\/\* Nano UI fork: patch ([a-f0-9]{64}), body ([a-f0-9]{64}) \*\/\r?\n/.exec(contents);
  if (!header) throw new Error('Refusing to replace an unmarked file: ' + path);
  const body = contents.slice(header[0].length).replaceAll('\r\n', '\n');
  return { body, patchHash: header[1], edited: digest(body) !== header[2] };
}

const args = process.argv.slice(2);
const record = args.length === 2 && args[0] === '--record' && names.includes(args[1]) ? args[1] : undefined;
const testHistory = args.length === 1 && args[0] === '--history-test';
if (args.length && !record && !testHistory) throw new Error('Expected no arguments, --history-test, or --record followed by a fork filename');
if (require(upstream.package + '/package.json').version !== upstream.version) {
  throw new Error('Installed trajectory UI version differs from upstream.json');
}

const writes = [];
const targets = testHistory ? names.filter(name => historyNames.has(name)) : record ? [record] : names;
for (const name of targets) {
  const key = 'src/client/' + name;
  const source = readFileSync(require.resolve(upstream.package + '/' + key), 'utf8');
  if (digest(source) !== upstream.sourceSha256[key]) throw new Error('Upstream SHA-256 mismatch: ' + key);
  const patchPath = join(root, 'patches', name + '.patch');
  const path = join(generatedDir, name);
  const prior = generatedSource(path);
  let patch = readFileSync(patchPath, 'utf8').replaceAll('\r\n', '\n');
  let body = applyPatch(source, patch);
  // jsdiff also accepts matching context at an offset. Require the recorded coordinates.
  if (typeof body !== 'string' || patchFor(name, source, body) !== patch) {
    throw new Error('Invalid or misplaced trajectory UI patch: ' + basename(patchPath));
  }
  if (name === record) {
    if (!prior || prior.patchHash !== digest(patch)) throw new Error('Reconcile the changed patch before recording ' + name);
    body = prior.body;
    const revised = patchFor(name, source, body);
    if (revised !== patch) writes.push([patchPath, revised]);
    patch = revised;
  } else if (prior?.edited && prior.body !== body) {
    // A source test should exercise the developer's edit when its base patch is still current.
    if (testHistory && prior.patchHash === digest(patch)) continue;
    throw new Error('Unrecorded edit in ' + path + '. Run node materialize-fork.mjs --record ' + name + ' from the package.');
  }
  const patchHash = digest(patch);
  if (prior?.body !== body || prior.patchHash !== patchHash || prior.edited) {
    writes.push([path, `/* Nano UI fork: patch ${patchHash}, body ${digest(body)} */\n${body}`]);
  }
}

// Validate the full set before publishing any generated source.
for (const [path, text] of writes) {
  mkdirSync(dirname(path), { recursive: true });
  atomicWrite(path, text);
}
