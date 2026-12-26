import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';
import {
  desktopHistorySocketReply,
  desktopHistorySocketRequest,
  desktopHttp,
  desktopQueries,
} from '../../packages/product-contracts/src/desktop-http.js';
import { desktopBootGlobal, desktopBootPayload } from '../../packages/product-contracts/src/desktop-local-wire.js';
import { DESKTOP_SHELL_PROTOCOL } from '../../packages/product-contracts/src/node-update.js';
import {
  desktopNavigation,
  desktopShellReady,
  desktopWindowEvents,
} from '../../packages/product-contracts/src/window-bridge.js';

export const DESKTOP_SHELL_PROTOCOL_REL_PATH = 'packages/product-contracts/src/desktop-shell-protocol.json';
export const DESKTOP_PLATFORMS = ['desktop-darwin-arm64', 'desktop-win32-x64'] as const;
export type DesktopShellPlatform = (typeof DESKTOP_PLATFORMS)[number];

export interface DesktopOptionalCapabilitySpec {
  operations: string[];
  min_shell_protocol: Record<DesktopShellPlatform, number>;
  fallback: string;
}

export interface DesktopShellProtocolSpec {
  platforms: Record<DesktopShellPlatform, { shell_protocol: number }>;
  optional_capabilities: Record<string, DesktopOptionalCapabilitySpec>;
  contract_fingerprint: string;
}

/** Read the single-source Desktop shell protocol specification via fs (without requiring resolveJsonModule). */
export function loadDesktopShellProtocolSpec(root: string): DesktopShellProtocolSpec {
  const raw = readFileSync(resolve(root, DESKTOP_SHELL_PROTOCOL_REL_PATH), 'utf8');
  return JSON.parse(raw) as DesktopShellProtocolSpec;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b, 'en'));
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) out[k] = canonicalizeJson(v);
    return out;
  }
  return value;
}

function serializeZodSchema(schema: z.ZodType, customMarker?: string): unknown {
  if (customMarker) return { $custom: customMarker };
  try {
    return canonicalizeJson(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }));
  } catch {
    return { $custom: 'unrepresentable-zod-schema' };
  }
}

/**
 * Extract normalized TypeScript definitions for `interface Bodies` in
 * `packages/product-contracts/src/desktop-http.ts` and all transitively referenced
 * types, named/star re-exports, and `typeof <schema>` Zod value declarations inside
 * `packages/product-contracts/src/`. Comments and whitespace are stripped so formatting
 * edits never trigger false positives while any request field addition, removal, rename,
 * or schema change deterministically alters the fingerprint.
 */
export function extractDesktopHttpBodiesContract(root: string): Record<string, unknown> {
  const contractsSrcDir = resolve(root, 'packages/product-contracts/src');
  const entryPath = resolve(contractsSrcDir, 'desktop-http.ts');
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  const parsedFiles = new Map<string, ts.SourceFile>();

  const loadFile = (absPath: string): ts.SourceFile | null => {
    if (!absPath.startsWith(contractsSrcDir) || !existsSync(absPath)) return null;
    const cached = parsedFiles.get(absPath);
    if (cached) return cached;
    const sf = ts.createSourceFile(absPath, readFileSync(absPath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    parsedFiles.set(absPath, sf);
    return sf;
  };

  const entrySf = loadFile(entryPath);
  if (!entrySf) {
    throw new Error(`Missing Desktop HTTP contract source: ${entryPath}`);
  }

  const normalizeText = (node: ts.Node, sf: ts.SourceFile) =>
    printer.printNode(ts.EmitHint.Unspecified, node, sf).replace(/\s+/g, ' ').trim();

  type DeclInfo = { file: string; name: string; node: ts.Node };
  type FileIndex = {
    decls: Map<string, DeclInfo>;
    imports: Map<string, { targetFile: string; importedName: string }>;
    reExports: Map<string, { targetFile: string; exportedName: string }>;
    starExports: string[];
  };
  const fileIndex = new Map<string, FileIndex>();

  const resolveRelTs = (fromFile: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const base = resolve(dirname(fromFile), spec.replace(/\.js$/, '.ts'));
    if (existsSync(base)) return base;
    const idx = resolve(dirname(fromFile), spec, 'index.ts');
    return existsSync(idx) ? idx : base;
  };

  const indexFile = (sf: ts.SourceFile): FileIndex => {
    if (fileIndex.has(sf.fileName)) return fileIndex.get(sf.fileName)!;
    const decls = new Map<string, DeclInfo>();
    const imports = new Map<string, { targetFile: string; importedName: string }>();
    const reExports = new Map<string, { targetFile: string; exportedName: string }>();
    const starExports: string[] = [];

    for (const stmt of sf.statements) {
      if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
        decls.set(stmt.name.text, { file: sf.fileName, name: stmt.name.text, node: stmt });
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            decls.set(decl.name.text, { file: sf.fileName, name: decl.name.text, node: decl });
          }
        }
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        decls.set(stmt.name.text, { file: sf.fileName, name: stmt.name.text, node: stmt });
      } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const targetFile = resolveRelTs(sf.fileName, stmt.moduleSpecifier.text);
        if (!targetFile) continue;
        const clause = stmt.importClause;
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            const localName = el.name.text;
            const importedName = el.propertyName?.text ?? localName;
            imports.set(localName, { targetFile, importedName });
          }
        }
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const targetFile = resolveRelTs(sf.fileName, stmt.moduleSpecifier.text);
        if (!targetFile) continue;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const exportedAs = el.name.text;
            const sourceName = el.propertyName?.text ?? exportedAs;
            reExports.set(exportedAs, { targetFile, exportedName: sourceName });
          }
        } else if (!stmt.exportClause) {
          starExports.push(targetFile);
        }
      }
    }
    const indexed: FileIndex = { decls, imports, reExports, starExports };
    fileIndex.set(sf.fileName, indexed);
    return indexed;
  };

  /** Resolve a symbol name starting in `sf`, following local decls, imports, named re-exports, and `export *`. */
  const resolveSymbol = (
    name: string,
    sf: ts.SourceFile,
    seen = new Set<string>(),
  ): { decl: DeclInfo; sf: ts.SourceFile } | null => {
    const visitKey = `${sf.fileName}#${name}`;
    if (seen.has(visitKey)) return null;
    seen.add(visitKey);
    const indexed = indexFile(sf);
    const localDecl = indexed.decls.get(name);
    if (localDecl) return { decl: localDecl, sf };

    const imp = indexed.imports.get(name);
    if (imp) {
      const targetSf = loadFile(imp.targetFile);
      if (targetSf) return resolveSymbol(imp.importedName, targetSf, seen);
    }

    const reExp = indexed.reExports.get(name);
    if (reExp) {
      const targetSf = loadFile(reExp.targetFile);
      if (targetSf) return resolveSymbol(reExp.exportedName, targetSf, seen);
    }

    for (const starFile of indexed.starExports) {
      const targetSf = loadFile(starFile);
      if (!targetSf) continue;
      const hit = resolveSymbol(name, targetSf, seen);
      if (hit) return hit;
    }
    return null;
  };

  const entryIndexed = indexFile(entrySf);
  const bodiesDecl = entryIndexed.decls.get('Bodies');
  if (!bodiesDecl || !ts.isInterfaceDeclaration(bodiesDecl.node)) {
    throw new Error('Could not find interface Bodies in packages/product-contracts/src/desktop-http.ts');
  }

  const bodies: Record<string, string> = {};
  const referencedTypes: Record<string, string> = {};
  const visited = new Set<string>();

  const recordDecl = (decl: DeclInfo, sf: ts.SourceFile) => {
    const key = `${decl.file.slice(contractsSrcDir.length + 1)}#${decl.name}`;
    if (visited.has(key)) return;
    visited.add(key);
    referencedTypes[key] = normalizeText(decl.node, sf);
    collectRefs(decl.node, sf);
  };

  const tryResolveName = (name: string, sf: ts.SourceFile) => {
    const hit = resolveSymbol(name, sf);
    if (hit) recordDecl(hit.decl, hit.sf);
  };

  const collectRefs = (rootNode: ts.Node, sf: ts.SourceFile) => {
    const visit = (n: ts.Node) => {
      if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName)) {
        tryResolveName(n.typeName.text, sf);
      } else if (ts.isTypeQueryNode(n)) {
        // `typeof someSchema` or `typeof someObj.prop` -> capture root identifier
        let expr: ts.EntityName = n.exprName;
        while (ts.isQualifiedName(expr)) expr = expr.left;
        tryResolveName(expr.text, sf);
      } else if (ts.isIdentifier(n)) {
        // Inside variable/Zod schema declarations, follow value identifier references (skip property/declaration names).
        const parent = n.parent;
        const isPropertyName =
          (ts.isPropertyAssignment(parent) && parent.name === n) ||
          (ts.isPropertySignature(parent) && parent.name === n) ||
          (ts.isPropertyAccessExpression(parent) && parent.name === n) ||
          (ts.isVariableDeclaration(parent) && parent.name === n) ||
          (ts.isParameter(parent) && parent.name === n) ||
          (ts.isTypeAliasDeclaration(parent) && parent.name === n) ||
          (ts.isInterfaceDeclaration(parent) && parent.name === n);
        if (!isPropertyName) {
          tryResolveName(n.text, sf);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(rootNode);
  };

  for (const member of bodiesDecl.node.members) {
    if (ts.isPropertySignature(member) && member.name) {
      const propName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
        ? member.name.text
        : normalizeText(member.name, entrySf);
      const optional = member.questionToken ? '?' : '';
      const typeText = member.type ? normalizeText(member.type, entrySf) : 'unknown';
      bodies[propName] = `${optional}:${typeText}`;
      if (member.type) collectRefs(member.type, entrySf);
    }
  }

  return canonicalizeJson({ bodies, referencedTypes }) as Record<string, unknown>;
}

/** Compute the canonical Desktop Shell ↔ UI contract surface and its SHA-256 fingerprint. */
export function computeDesktopShellContractFingerprint(root: string): {
  fingerprint: string;
  surface: Record<string, unknown>;
} {
  const httpRoutes: Record<string, unknown> = {};
  for (const [op, route] of Object.entries(desktopHttp)) {
    const r = route as {
      method: string;
      path: string;
      body: string;
      raw?: boolean;
      responseType?: string;
      response?: z.ZodType;
    };
    httpRoutes[op] = {
      method: r.method,
      path: r.path,
      body: r.body,
      ...(r.raw ? { raw: true } : {}),
      ...(r.responseType ? { responseType: r.responseType } : {}),
      ...('response' in r && r.response
        ? { response: serializeZodSchema(r.response, r.responseType === 'bytes' ? 'bytes-response' : undefined) }
        : {}),
    };
  }

  const queries: Record<string, unknown> = {};
  for (const [op, q] of Object.entries(desktopQueries)) {
    queries[op] = {
      required: [...q.required].sort(),
      optional: [...q.optional].sort(),
    };
  }

  const surface = canonicalizeJson({
    desktopHttp: httpRoutes,
    desktopHttpBodies: extractDesktopHttpBodiesContract(root),
    desktopQueries: queries,
    desktopHistorySocket: {
      request: serializeZodSchema(desktopHistorySocketRequest),
      reply: serializeZodSchema(desktopHistorySocketReply),
    },
    desktopBoot: {
      global: desktopBootGlobal,
      payload: serializeZodSchema(desktopBootPayload),
    },
    desktopWindowBridge: {
      shellReady: desktopShellReady,
      events: desktopWindowEvents,
      navigation: serializeZodSchema(desktopNavigation),
    },
  }) as Record<string, unknown>;

  const fingerprint = createHash('sha256').update(JSON.stringify(surface)).digest('hex');
  return { fingerprint, surface };
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** Validate `desktop-shell-protocol.json` invariants, fingerprint, and cross-language SSOT wiring. */
export function compareDesktopShellProtocol(
  root: string,
  options?: {
    specOverride?: DesktopShellProtocolSpec;
    generatedLocalSource?: string;
    buildArchivesSource?: string;
    nodeUpdateProtocolsOverride?: Record<DesktopShellPlatform, number>;
  },
): string[] {
  const errors: string[] = [];
  let spec: DesktopShellProtocolSpec;
  try {
    spec = options?.specOverride ?? loadDesktopShellProtocolSpec(root);
  } catch (error) {
    return [`Failed to load ${DESKTOP_SHELL_PROTOCOL_REL_PATH}: ${error instanceof Error ? error.message : String(error)}`];
  }

  for (const platform of DESKTOP_PLATFORMS) {
    const version = spec.platforms?.[platform]?.shell_protocol;
    if (!isPositiveInt(version)) {
      errors.push(`${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol must be a positive integer`);
    }
  }

  const macVersion = spec.platforms?.['desktop-darwin-arm64']?.shell_protocol;
  const winVersion = spec.platforms?.['desktop-win32-x64']?.shell_protocol;

  const nodeUpdateProtocols = options?.nodeUpdateProtocolsOverride ?? DESKTOP_SHELL_PROTOCOL;
  for (const platform of DESKTOP_PLATFORMS) {
    const expected = spec.platforms?.[platform]?.shell_protocol;
    const actual = nodeUpdateProtocols[platform];
    if (isPositiveInt(expected) && actual !== expected) {
      errors.push(
        `packages/product-contracts/src/node-update.ts DESKTOP_SHELL_PROTOCOL["${platform}"] (${actual}) is out of sync with ${DESKTOP_SHELL_PROTOCOL_REL_PATH} (${expected})`,
      );
    }
  }

  const knownOps = new Set(Object.keys(desktopHttp));
  for (const [capName, cap] of Object.entries(spec.optional_capabilities ?? {})) {
    if (!Array.isArray(cap.operations) || cap.operations.length === 0) {
      errors.push(`${DESKTOP_SHELL_PROTOCOL_REL_PATH}: optional_capabilities.${capName}.operations must be non-empty`);
    } else {
      for (const op of cap.operations) {
        if (!knownOps.has(op)) {
          errors.push(`${DESKTOP_SHELL_PROTOCOL_REL_PATH}: optional_capabilities.${capName} references unknown desktopHttp operation "${op}"`);
        }
      }
    }
    if (typeof cap.fallback !== 'string' || !cap.fallback.trim()) {
      errors.push(`${DESKTOP_SHELL_PROTOCOL_REL_PATH}: optional_capabilities.${capName}.fallback must be a non-empty description`);
    }
    for (const platform of DESKTOP_PLATFORMS) {
      const minVer = cap.min_shell_protocol?.[platform];
      const curVer = spec.platforms?.[platform]?.shell_protocol;
      if (!isPositiveInt(minVer)) {
        errors.push(`${DESKTOP_SHELL_PROTOCOL_REL_PATH}: optional_capabilities.${capName}.min_shell_protocol.${platform} must be a positive integer`);
      } else if (isPositiveInt(curVer) && minVer > curVer) {
        errors.push(
          `${DESKTOP_SHELL_PROTOCOL_REL_PATH}: optional_capabilities.${capName}.min_shell_protocol.${platform} (${minVer}) exceeds platforms.${platform}.shell_protocol (${curVer})`,
        );
      }
    }
  }

  const localRsPath = resolve(root, 'apps/desktop/src/generated_desktop_local.rs');
  const localRs = options?.generatedLocalSource ?? (existsSync(localRsPath) ? readFileSync(localRsPath, 'utf8') : '');
  if (isPositiveInt(macVersion) && isPositiveInt(winVersion)) {
    const expectedConst = `pub const CURRENT_DESKTOP_SHELL_PROTOCOL: u64 = if cfg!(target_os = "windows") { ${winVersion} } else { ${macVersion} };`;
    if (!localRs.includes(expectedConst)) {
      errors.push(`apps/desktop/src/generated_desktop_local.rs is out of sync with ${DESKTOP_SHELL_PROTOCOL_REL_PATH} (expected "${expectedConst}")`);
    }
  }

  const buildPyPath = resolve(root, 'scripts/build-desktop-archives.py');
  const buildPy = options?.buildArchivesSource ?? (existsSync(buildPyPath) ? readFileSync(buildPyPath, 'utf8') : '');
  if (!buildPy.includes('desktop-shell-protocol.json')) {
    errors.push(`scripts/build-desktop-archives.py must read shell_protocol from ${DESKTOP_SHELL_PROTOCOL_REL_PATH}`);
  }
  if (/["']shell_protocol["']\s*:\s*\d+/.test(buildPy)) {
    errors.push(`scripts/build-desktop-archives.py must not hardcode numeric shell_protocol literals; read from ${DESKTOP_SHELL_PROTOCOL_REL_PATH}`);
  }

  const { fingerprint } = computeDesktopShellContractFingerprint(root);
  if (spec.contract_fingerprint !== fingerprint) {
    errors.push(
      `Desktop shell contract fingerprint mismatch: baseline=${spec.contract_fingerprint}, computed=${fingerprint}. ` +
        `If you added or changed Desktop host routes, request Bodies, response schemas, boot context, or window bridge contracts, ` +
        `bump shell_protocol (or register a backward-compatible optional_capabilities entry with fallback) in ${DESKTOP_SHELL_PROTOCOL_REL_PATH} ` +
        `and run: pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol`,
    );
  }

  return errors;
}
