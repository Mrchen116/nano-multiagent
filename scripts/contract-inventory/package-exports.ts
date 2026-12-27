import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { browserModuleExports } from './browser-module.js';
import type { SourceFinding } from './source.js';

export interface PublicEntry {
  specifier: string;
  manifest: string;
  types: string;
  runtime: string;
  browserModule?: string;
}

/** Published workspace packages declare their individual public modules and build targets. */
export function workspaceExports(root:string): PublicEntry[] {
  const entries: PublicEntry[] = [];
  for (const base of ['apps','packages']) {
    if (!existsSync(join(root,base))) continue;
    for (const dir of readdirSync(join(root,base),{withFileTypes:true})) {
      const manifest = `${base}/${dir.name}/package.json`;
      const manifestAbs = join(root,base,dir.name,'package.json');
      if (!dir.isDirectory() || !existsSync(manifestAbs)) continue;
      const pkg = JSON.parse(readFileSync(manifestAbs,'utf8')) as {
        name:string; dsh?:{client?:unknown}; exports?: Record<string,string | {types?:string; default?:string; import?:string}>;
      };
      for (const [key,target] of Object.entries(pkg.exports ?? {})) {
        const runtime = typeof target === 'string' ? target : target.default ?? target.import;
        if (!runtime) throw new Error(manifest + ' has an unsupported public export ' + key);
        const declaration = runtime.replace(/\.([cm]?)js$/,'.d.$1ts');
        const inferred = existsSync(resolve(root,base,dir.name,declaration)) ? declaration : runtime;
        const types = typeof target !== 'string' && target.types ? target.types : inferred;
        entries.push({specifier:pkg.name + (key === '.' ? '' : key.slice(1)), manifest,
          types:resolve(root,base,dir.name,types),runtime:resolve(root,base,dir.name,runtime),
          browserModule:pkg.dsh?.client && key === './client' ? pkg.name : undefined});
      }
    }
  }
  return entries;
}

/** Use the package's public type declarations to resolve imported names, including renamed re-exports. */
export function publicProviders(program:ts.Program, entries:readonly PublicEntry[]): SourceFinding[] {
  const checker = program.getTypeChecker();
  const findings: SourceFinding[] = [];
  for (const entry of entries) {
    const base = {file:entry.manifest, line:1, role:'provider' as const, symbol:entry.specifier};
    if (entry.runtime.endsWith('.json') && existsSync(entry.runtime)) {
      JSON.parse(readFileSync(entry.runtime,'utf8'));
      for (const operation of [entry.specifier, entry.specifier + '#default']) findings.push({...base,boundary:'package-export',operation});
      continue;
    }
    const source = program.getSourceFile(entry.types);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module || !existsSync(entry.runtime)) {
      findings.push({...base,boundary:'package-export-error',operation:entry.specifier + ' missing public declarations or runtime entry'});
      continue;
    }
    findings.push({...base,boundary:'package-export',operation:entry.specifier});
    const runtimeFile = program.getSourceFile(entry.runtime);
    const runtimeModule = runtimeFile && checker.getSymbolAtLocation(runtimeFile);
    const runtimeNames = entry.browserModule ? browserModuleExports(entry.runtime,entry.browserModule) : new Set(runtimeModule ? checker.getExportsOfModule(runtimeModule).map(symbol => symbol.name) : []);
    for (const name of checker.getExportsOfModule(module)) {
      const value = name.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(name) : name;
      const typeExport = name.declarations?.some(decl => ts.isExportSpecifier(decl) && (decl.isTypeOnly || decl.parent.parent.isTypeOnly));
      if (!typeExport && (value.flags & ts.SymbolFlags.Value) && !runtimeNames.has(name.name)) {
        findings.push({...base,boundary:'package-export-error',operation:entry.specifier + '#' + name.name + ' missing from built JS'});
      }
      findings.push({...base,boundary:'package-export',operation:entry.specifier + '#' + name.name});
    }
  }
  return findings;
}

export function unresolvedPublicImports(findings:readonly SourceFinding[]) {
  const providers = new Set(findings.filter(row => row.boundary === 'package-export' && row.role === 'provider').map(row=>row.operation));
  return findings.filter(row => row.boundary === 'package-export-error' ||
    (row.boundary === 'package-export' && row.role === 'consumer' && !providers.has(row.operation)));
}
