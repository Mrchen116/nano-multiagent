import {globSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {expect, it} from 'vitest';
import {compareDesktopLocalSources} from '../../../scripts/contract-inventory/desktop-local.js';
import {discoverNative} from '../../../scripts/contract-inventory/native.js';
import {discoverTypeScript} from '../../../scripts/contract-inventory/typescript.js';

it('identifies a missing Node subcommand, Rust IPC sender, or boot writer independently of the other peers', () => {
  // Let TypeScript resolve the actual workspace exports without a cross-drive node_modules junction.
  const root = mkdtempSync(resolve('.nano-local-contract-'));
  const host = 'apps/desktop/src/host_server.rs', cli = 'apps/node/src/local-admin-cli.ts';
  const lan = 'apps/desktop/src/lan.rs';
  const hostModules = globSync('apps/desktop/src/host_server/*.rs').map(file => file.replaceAll('\\', '/'));
  const native = [host, ...hostModules, lan, ...['local_node','lib','tray','updater'].map(s=>'apps/desktop/src/'+s+'.rs')];
  const ts = [cli, 'apps/node/src/local-bridge.ts','apps/node/src/local-admin.ts','apps/node/src/local-admin-bridge.ts','src/IM/frontend/src/desktop/desktop-context.ts'];
  try {
    for (const file of [...native,...ts]) {
      mkdirSync(dirname(join(root,file)),{recursive:true});
      writeFileSync(join(root,file),readFileSync(file));
    }
    // Each mutation changes only one side. Reuse the untouched peer's observations
    // so a new Rust counterexample does not rebuild the entire TypeScript program.
    const tsBaseline = discoverTypeScript(root, ts);
    const nativeBaseline = discoverNative(root, native);
    const inspectRust = () => compareDesktopLocalSources([...tsBaseline, ...discoverNative(root, native)]);
    const inspectTypeScript = () => compareDesktopLocalSources([...discoverTypeScript(root, ts), ...nativeBaseline]);
    expect(compareDesktopLocalSources([...tsBaseline, ...nativeBaseline])).toEqual([]);
    const lanSource = readFileSync(lan, 'utf8');
    writeFileSync(join(root,lan),lanSource.replace('LocalBridgeMethod::HoldLanMove,','LocalBridgeMethod::Close,'));
    expect(inspectRust()).toContainEqual(expect.stringContaining('missing consumer local.lan.hold'));
    writeFileSync(join(root,lan),lanSource);
    const admin = 'apps/node/src/local-admin-bridge.ts';
    const initial = readFileSync(admin, 'utf8');
    writeFileSync(join(root,admin),initial.replace('method: localBridgeRequests.workerSnapshot.shape.method.value', "method: 'local.workers.unregistered'"));
    expect(inspectTypeScript()).toEqual(expect.arrayContaining([expect.stringContaining('missing consumer local.workers.snapshot'),expect.stringContaining('undeclared desktop-local-ipc local.workers.unregistered')]));
    writeFileSync(join(root,admin),initial);
    writeFileSync(join(root,cli),readFileSync(cli,'utf8').replace("config: handle('config'", "config: handle('unregistered-action'"));
    expect(inspectTypeScript()).toEqual(expect.arrayContaining([expect.stringContaining('missing provider local-admin config'),expect.stringContaining('undeclared desktop-local-cli local-admin unregistered-action')]));
    writeFileSync(join(root,cli),readFileSync(cli));
    const ping = 'apps/desktop/src/host_server/local_bridge.rs';
    const boot = 'apps/desktop/src/host_server/boot_context.rs';
    const mutate = (file: string, from: string, to: string) => {
      const target = join(root, file);
      const source = readFileSync(target, 'utf8');
      expect(source, file).toContain(from);
      writeFileSync(target, source.replace(from, to));
    };
    const removePing = () => mutate(ping, 'LocalBridgeMethod::Ping,', 'LocalBridgeMethod::Close,');
    const removeBoot = () => mutate(boot, 'generated_desktop_local::DESKTOP_BOOT_GLOBAL,', '"anotherGlobal",');
    removePing();
    expect(inspectRust()).toEqual([expect.stringContaining('missing consumer local.ping')]);
    writeFileSync(join(root, ping), readFileSync(ping));
    removeBoot();
    expect(inspectRust()).toEqual([expect.stringContaining('missing provider __CREWDEN_DESKTOP__')]);
    removePing();
    expect(inspectRust()).toEqual(expect.arrayContaining([expect.stringContaining('missing consumer local.ping'),expect.stringContaining('missing provider __CREWDEN_DESKTOP__')]));
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
},30_000);
