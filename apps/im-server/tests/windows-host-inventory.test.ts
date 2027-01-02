import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {expect, it} from 'vitest';
import {discoverTypeScript} from '../../../scripts/contract-inventory/typescript.js';
import {compareWindowsHostSources} from '../../../scripts/contract-inventory/windows-host.js';
import {windowsHostArgv, windowsHostResult} from '../../node/src/windows-host-contract.js';

it('requires both executables and their real callers to implement the Windows command table', () => {
  const native = ['packaging/windows-host/GatewayHost.cs','packaging/desktop/windows/DesktopGatewayHost.cs','packaging/desktop/windows/CrewdenDesktop.iss'];
  const node = ['lifecycle','process-identity','local-admin','node-updater','platform-io','cli','windows-platform'].map(name => `apps/node/src/${name}.ts`);
  const findings = discoverTypeScript(process.cwd(), node).filter(f => f.boundary === 'windows-host');
  expect(compareWindowsHostSources(process.cwd(), native, findings)).toEqual([]);
  const root = mkdtempSync(join(tmpdir(),'nano-windows-contract-'));
  try {
    for (const file of native) {
      mkdirSync(dirname(join(root,file)),{recursive:true});
      let source = readFileSync(file,'utf8');
      if (file === native[0]) source = source.replace('case WindowsHostCall.Stop:', 'case "stopped":');
      writeFileSync(join(root,file), source);
    }
    const errors = compareWindowsHostSources(root, native, findings.filter(f => f.operation !== 'birth'));
    expect(errors).toContain(native[0]+' missing handler stop');
    expect(errors).toContain('missing Windows host caller birth');
  } finally { rmSync(root,{recursive:true,force:true}); }
}, 60_000);

it('encodes Windows positional arguments from names and checks actual stdout', () => {
  expect(windowsHostArgv('stop',{birth:'123',config:'node.yaml',pid:'456'})).toEqual(['stop','node.yaml','456','123']);
  // @ts-expect-error Missing birth prevents this caller compiling in normal code.
  expect(() => windowsHostArgv('stop',{config:'node.yaml',pid:'456'})).toThrow(/birth/);
  expect(() => windowsHostArgv('start',{config:'c',graceMs:'100',autostart:'false',origin:'https://im.test'})).toThrow(/preceding/);
  expect(windowsHostResult('autostart-on','enabled\r\n')).toBe('enabled');
  expect(() => windowsHostResult('autostart-on','ok')).toThrow(/Invalid/);
});
