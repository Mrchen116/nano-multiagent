import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { nodeCommands } from '@nano/product-contracts/node-rpc';
import { runtimeMethods } from '@nano/product-contracts/runtime-rpc';
import { compareImRoutes, inventoryImRoutes, type ImRequest } from './im-routes.js';
import { discoverNative } from './native.js';
import { discoverTypeScript } from './typescript.js';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
  cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
}).split('\0');
const sources = [...new Set(paths)].filter(file =>
  /\.(?:[cm]?[jt]sx?|swift|rs|py|sh|bash|ps1)$/.test(file)
  && !/^(?:tests|docs)\//.test(file)
  && !/(?:^|\/)(?:__tests__|__mocks__|tests|test|type-tests|Tests|UITests)(?:\/|$)/.test(file)
  && !/(?:\.test\.|\.spec\.|\/test_[^/]+\.py$)/.test(file)
  && !file.startsWith('scripts/contract-inventory/')
  && existsSync(resolve(root, file))
).sort();

const [typescript, native] = await Promise.all([
  discoverTypeScript(root, sources), discoverNative(root, sources),
]);
const findings = [...typescript, ...native].sort((a, b) =>
  a.file.localeCompare(b.file, 'en') || a.line - b.line || a.operation.localeCompare(b.operation, 'en'));
const byBoundary: Record<string, number> = {};
for (const finding of findings) byBoundary[finding.boundary] = (byBoundary[finding.boundary] ?? 0) + 1;
// Only submit concrete paths to the live router. Parameterized and dynamic call sites
// remain visible as source observations until their operation is authoritatively mapped.
const requests = new Map<string, ImRequest>();
for (const finding of findings) {
  if (finding.role === 'provider' || finding.boundary !== 'im-http') continue;
  const match = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) (\/im\/v1\/[A-Za-z0-9._~%/-]+)(?:\?[^\s]*)?$/.exec(finding.operation);
  if (match) requests.set(match[1] + ' ' + match[2], { method: match[1], path: match[2] });
}
const { routes, probes } = await inventoryImRoutes([...requests.values()]);
const imRegistration = compareImRoutes(routes);
const mountedProfiles: Record<string, number> = {};
for (const route of routes) {
  for (const profile of route.profiles) mountedProfiles[profile] = (mountedProfiles[profile] ?? 0) + 1;
}
const declaredRpcOperations = { node: Object.keys(nodeCommands).sort(), runtime: [...runtimeMethods].sort() };
const summary = {
  stage: 'discovery',
  sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  filesConsidered: sources.length,
  imMethodPathPairs: routes.length,
  mountedProfiles,
  imRegistration,
  declaredRpcCounts: { node: declaredRpcOperations.node.length, runtime: declaredRpcOperations.runtime.length },
  sourceObservations: findings.length,
  observationsByBoundary: byBoundary,
  concreteImRequestsProbed: probes.length,
  unmountedConcreteImRequests: probes.filter(request => !request.profiles.length),
};
const report = process.argv.includes('--json')
  ? { summary, mountedImRoutes: routes, concreteImRequests: probes, declaredRpcOperations, sourceFindings: findings }
  : summary;
console.log(JSON.stringify(report, null, 2));
if (imRegistration.missingFromServer.length || imRegistration.missingFromContract.length) process.exitCode = 1;
