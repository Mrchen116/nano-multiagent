import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';
import {windowsHostCommands, type WindowsHostCommand} from '../../apps/node/src/windows-host-contract.js';
import type {SourceFinding} from './source.js';

type RecordSource = (node:ts.Node,boundary:string,role:SourceFinding['role'],operation:string,symbol:string) => void;

/** Resolve Node call names, including narrowed lifecycle actions and injected platform operations. */
export function recordWindowsHostCall(node:ts.Node, checker:ts.TypeChecker, add:RecordSource) {
  const file = node.getSourceFile().fileName;
  if (ts.isStringLiteralLike(node) && /(?:^|[\\/])(?:Desktop)?GatewayHost\.exe$/i.test(node.text)
      && !file.endsWith('/apps/node/src/windows-platform.ts')) {
    add(node,'windows-host','consumer','<raw helper executable>', 'Windows host path');
    return;
  }
  if (!file.includes('/apps/node/src/')) return;
  if (!ts.isCallExpression(node) || !node.arguments[0]) return;
  const declaration = checker.getResolvedSignature(node)?.declaration;
  if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.name?.text !== 'windowsHost'
      || !declaration.getSourceFile().fileName.endsWith('/apps/node/src/windows-platform.ts')) return;
  const type = checker.getTypeAtLocation(node.arguments[0]);
  for (const item of type.isUnion() ? type.types : [type])
    add(node,'windows-host','consumer',item.isStringLiteral() ? item.value : '<dynamic>', 'windowsHost');
}

const standalone = 'packaging/windows-host/GatewayHost.cs';
const desktop = 'packaging/desktop/windows/DesktopGatewayHost.cs';
const installer = 'packaging/desktop/windows/CrewdenDesktop.iss';
const names = Object.keys(windowsHostCommands) as WindowsHostCommand[];
const spelling = new Map(names.map(name => [name.split('-').map(k => k[0]!.toUpperCase()+k.slice(1)).join(''),name]));

/** Compare actual executable dispatch, scheduler self-launches, installer and Node callers with each supported command. */
export function compareWindowsHostSources(root:string, files:readonly string[], findings:readonly SourceFinding[]): string[] {
  const errors:string[] = [];
  const callers = new Set(findings.filter(r=>r.boundary==='windows-host' && r.role==='consumer').map(r=>r.operation));
  for (const file of [standalone,desktop]) {
    if (!files.includes(file)) {errors.push(file+' helper missing from production inventory');continue;}
    const code=readFileSync(join(root,file),'utf8');
    const providers = new Set<string>();
    const main = code.slice(code.indexOf('static int Main('), code.indexOf('} catch (Exception ex)'));
    for (const m of main.matchAll(/(?:\bcase\s+|\bif\s*\(\s*call\.Name\s*==\s*)(?:WindowsHostCall\.(\w+)|"([^"]+)")/g)) {
      const name = spelling.get(m[1]!) ?? '<unbound '+(m[2] ?? m[1])+'>';
      if (!names.includes(name as WindowsHostCommand)) errors.push(file+' undeclared handler '+name);
      providers.add(name);
    }
    if (/\bargs\s*\[|\bConsole\.Write\s*\(/.test(main)) errors.push(file+' bypasses the command argument or result contract');
    const applicable=names.filter(k=>file===desktop || !windowsHostCommands[k].desktopOnly);
    for (const k of applicable) if (!providers.has(k)) errors.push(file+' missing handler '+k);
    for (const k of providers) if (!(applicable as string[]).includes(k)) errors.push(file+' unexpected handler '+k);

    const scheduled=new Set<string>();
    for (const m of code.matchAll(/\bRegister\([^;\n]*?,\s*(?:WindowsHostCall\.(\w+)Arguments\(|"(\w+) )/g)) {
      scheduled.add(spelling.get(m[1]!) ?? '<unbound '+m[2]+'>');
    }
    for (const k of ['serve','worker']) if (!scheduled.has(k)) errors.push(file+' missing scheduled invocation '+k);
    for (const k of scheduled) callers.add(k);
  }

  if (!files.includes(installer)) errors.push(installer+' missing from production inventory');
  else {
    const code=readFileSync(join(root,installer),'utf8');
    for (const m of code.matchAll(/\bExec\(ExpandConstant\('[^']*DesktopGatewayHost\.exe'\),\s*(?:(\w+)HostArgs\s*\(|'([^ '"]+)\s)/gi)) callers.add(spelling.get(m[1]!) ?? '<unbound '+m[2]+'>');
  }
  for (const name of callers) if (!Object.hasOwn(windowsHostCommands,name)) errors.push('undeclared Windows host caller '+name);
  for (const name of names) if (!callers.has(name)) errors.push('missing Windows host caller '+name);
  return errors;
}
