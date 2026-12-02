import { desktopBootGlobal, localAdminCommands, desktopBridgeRequests, nodeAdminBridgeRequests, type LocalAdminCommand } from '../../packages/product-contracts/src/desktop-local-wire.js';
import type {SourceFinding} from './source.js';

const variant = (label: string) => label[0].toUpperCase() + label.slice(1).replace(/-(\w)/g, (_, c:string) => c.toUpperCase());
export const localAdminArgv = (name: string) => Object.hasOwn(localAdminCommands, name)
  ? 'local-admin ' + localAdminCommands[name as LocalAdminCommand].argv.join(' ') : undefined;
export const rustAdminCommands = new Map(Object.keys(localAdminCommands).map(key=>[variant(key),localAdminArgv(key)!]));
export const rustBridgeMethods = new Map(Object.entries(desktopBridgeRequests).map(([key,spec])=>[variant(key),spec.shape.method.value]));
const nodeAdminMethods: ReadonlySet<string> = new Set(Object.values(nodeAdminBridgeRequests).map(s=>s.shape.method.value));
export {desktopBootGlobal};

/** Require a declared sender and receiver for every local operation; surface additions on either side. */
export function compareDesktopLocalSources(rows: readonly SourceFinding[]): string[] {
  const missing: string[] = [];
  for (const [boundary, names] of [
    ['desktop-local-cli',[...rustAdminCommands.values()]], ['desktop-local-ipc',[...rustBridgeMethods.values(), ...nodeAdminMethods]],
    ['host-bridge',[desktopBootGlobal]],
  ] as const) {
    const found = rows.filter(row => row.boundary === boundary && (boundary === 'host-bridge'
      ? row.operation === desktopBootGlobal : !row.operation.includes('<dynamic:')));
    for (const name of names) for (const role of ['provider','consumer'] as const) {
      const owner = boundary === 'host-bridge'
        ? role === 'provider' ? 'apps/desktop/src/' : 'src/IM/frontend/src/'
        : role === 'provider' || nodeAdminMethods.has(name) ? 'apps/node/src/' : 'apps/desktop/src/';
      if (!found.some(r=>r.file.startsWith(owner) && r.operation===name && (r.role===role || r.role==='both')))
        missing.push(`${boundary} missing ${role} ${name} in ${owner}`);
    }
    for (const r of found) if (!(names as readonly string[]).includes(r.operation)) missing.push(`${r.file}:${r.line} undeclared ${boundary} ${r.operation}`);
  }
  return missing.sort();
}
