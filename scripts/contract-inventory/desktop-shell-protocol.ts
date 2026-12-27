import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

export interface DesktopShellContractSurface {
  desktopHttp: Record<string, unknown>;
  desktopHttpBodies: {
    bodies: Record<string, string>;
    referencedTypes: Record<string, string>;
  };
  desktopQueries: Record<string, unknown>;
  desktopHistorySocket: Record<string, unknown>;
  desktopBoot: Record<string, unknown>;
  desktopWindowBridge: Record<string, unknown>;
}

/** Normalize a declaration path inside `contractsSrcDir` to an OS-independent POSIX contract key. */
export function toContractRelativeKey(contractsSrcDir: string, declFile: string, declName: string): string {
  const normRoot = contractsSrcDir.replaceAll('\\', '/').replace(/\/+$/, '');
  const normFile = declFile.replaceAll('\\', '/');
  const prefix = `${normRoot}/`;
  const rel = normFile.startsWith(prefix)
    ? normFile.slice(prefix.length)
    : relative(contractsSrcDir, declFile).replaceAll('\\', '/');
  return `${rel}#${declName}`;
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
export function extractDesktopHttpBodiesContract(root: string): {
  bodies: Record<string, string>;
  referencedTypes: Record<string, string>;
} {
  const contractsSrcDir = resolve(root, 'packages/product-contracts/src');
  const entryPath = resolve(contractsSrcDir, 'desktop-http.ts');
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  const parsedFiles = new Map<string, ts.SourceFile>();

  const loadFile = (absPath: string): ts.SourceFile | null => {
    const rel = relative(contractsSrcDir, absPath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(absPath)) return null;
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
    const key = toContractRelativeKey(contractsSrcDir, decl.file, decl.name);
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

  return canonicalizeJson({ bodies, referencedTypes }) as {
    bodies: Record<string, string>;
    referencedTypes: Record<string, string>;
  };
}

interface DesktopContractModules {
  desktopHttp: Record<string, unknown>;
  desktopQueries: Record<string, { required: readonly string[]; optional: readonly string[] }>;
  desktopHistorySocketRequest: z.ZodType;
  desktopHistorySocketReply: z.ZodType;
  desktopBootGlobal: unknown;
  desktopBootPayload: z.ZodType;
  desktopShellReady: unknown;
  desktopWindowEvents: unknown;
  desktopNavigation: z.ZodType;
}

/** Build the canonical Desktop Shell ↔ UI contract surface and SHA-256 fingerprint from contract modules. */
export function buildDesktopShellContractSurface(
  modules: DesktopContractModules,
  bodiesContract: { bodies: Record<string, string>; referencedTypes: Record<string, string> },
): { fingerprint: string; surface: DesktopShellContractSurface } {
  const httpRoutes: Record<string, unknown> = {};
  for (const [op, route] of Object.entries(modules.desktopHttp)) {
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
  for (const [op, q] of Object.entries(modules.desktopQueries)) {
    queries[op] = {
      required: [...q.required].sort(),
      optional: [...q.optional].sort(),
    };
  }

  const surface = canonicalizeJson({
    desktopHttp: httpRoutes,
    desktopHttpBodies: bodiesContract,
    desktopQueries: queries,
    desktopHistorySocket: {
      request: serializeZodSchema(modules.desktopHistorySocketRequest),
      reply: serializeZodSchema(modules.desktopHistorySocketReply),
    },
    desktopBoot: {
      global: modules.desktopBootGlobal,
      payload: serializeZodSchema(modules.desktopBootPayload),
    },
    desktopWindowBridge: {
      shellReady: modules.desktopShellReady,
      events: modules.desktopWindowEvents,
      navigation: serializeZodSchema(modules.desktopNavigation),
    },
  }) as DesktopShellContractSurface;

  const fingerprint = createHash('sha256').update(JSON.stringify(surface)).digest('hex');
  return { fingerprint, surface };
}

/** Compute the canonical Desktop Shell ↔ UI contract surface and its SHA-256 fingerprint. */
export function computeDesktopShellContractFingerprint(root: string): {
  fingerprint: string;
  surface: DesktopShellContractSurface;
} {
  return buildDesktopShellContractSurface(
    {
      desktopHttp,
      desktopQueries,
      desktopHistorySocketRequest,
      desktopHistorySocketReply,
      desktopBootGlobal,
      desktopBootPayload,
      desktopShellReady,
      desktopWindowEvents,
      desktopNavigation,
    },
    extractDesktopHttpBodiesContract(root),
  );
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

/**
 * Enforce backward-compatibility between a base Desktop shell contract and a candidate head.
 *
 * Prevents `--ack-shell-protocol` (or manual fingerprint edits) from silently masking breaking
 * Desktop Shell ↔ UI changes without incrementing `platforms.<platform>.shell_protocol`.
 */
export function compareDesktopShellProtocolTransition(
  baseSpec: DesktopShellProtocolSpec,
  baseSurface: DesktopShellContractSurface,
  headSpec: DesktopShellProtocolSpec,
  headSurface: DesktopShellContractSurface,
): string[] {
  const errors: string[] = [];
  const unbumpedPlatforms: DesktopShellPlatform[] = [];

  for (const platform of DESKTOP_PLATFORMS) {
    const baseVer = baseSpec.platforms?.[platform]?.shell_protocol;
    const headVer = headSpec.platforms?.[platform]?.shell_protocol;
    if (!isPositiveInt(baseVer)) {
      errors.push(
        `Base ${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol must be a positive integer`,
      );
      continue;
    }
    if (!isPositiveInt(headVer)) {
      errors.push(
        `${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol must be a positive integer`,
      );
      continue;
    }
    if (headVer < baseVer) {
      errors.push(
        `${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol decreased from ${baseVer} to ${headVer}; shell_protocol must be monotonically non-decreasing`,
      );
    } else if (headVer === baseVer) {
      unbumpedPlatforms.push(platform);
    }
  }

  if (unbumpedPlatforms.length === 0) return errors;
  if (JSON.stringify(baseSurface) === JSON.stringify(headSurface)) return errors;

  const optionalOps = new Set<string>();
  for (const cap of Object.values(headSpec.optional_capabilities ?? {})) {
    if (!Array.isArray(cap.operations) || typeof cap.fallback !== 'string' || !cap.fallback.trim()) continue;
    const validMins = DESKTOP_PLATFORMS.every((p) => {
      const minVer = cap.min_shell_protocol?.[p];
      const curVer = headSpec.platforms?.[p]?.shell_protocol;
      return isPositiveInt(minVer) && isPositiveInt(curVer) && minVer <= curVer;
    });
    if (!validMins) continue;
    for (const op of cap.operations) optionalOps.add(op);
  }

  const breakingReasons: string[] = [];

  for (const section of ['desktopHistorySocket', 'desktopBoot', 'desktopWindowBridge'] as const) {
    if (JSON.stringify(baseSurface[section]) !== JSON.stringify(headSurface[section])) {
      breakingReasons.push(`${section} changed`);
    }
  }

  const baseHttp = baseSurface.desktopHttp ?? {};
  const headHttp = headSurface.desktopHttp ?? {};
  for (const [op, baseRoute] of Object.entries(baseHttp)) {
    if (!(op in headHttp)) {
      breakingReasons.push(`removed desktopHttp operation "${op}"`);
    } else if (JSON.stringify(baseRoute) !== JSON.stringify(headHttp[op])) {
      breakingReasons.push(`modified desktopHttp operation "${op}"`);
    }
  }
  const newlyAddedOptionalOps = new Set<string>();
  for (const op of Object.keys(headHttp)) {
    if (op in baseHttp) continue;
    if (optionalOps.has(op)) {
      newlyAddedOptionalOps.add(op);
    } else {
      breakingReasons.push(
        `added non-optional desktopHttp operation "${op}" (register in optional_capabilities with fallback or bump shell_protocol)`,
      );
    }
  }

  const baseQueries = baseSurface.desktopQueries ?? {};
  const headQueries = headSurface.desktopQueries ?? {};
  for (const [op, baseQuery] of Object.entries(baseQueries)) {
    if (!(op in headQueries) || JSON.stringify(baseQuery) !== JSON.stringify(headQueries[op])) {
      breakingReasons.push(`modified or removed desktopQueries for "${op}"`);
    }
  }
  for (const op of Object.keys(headQueries)) {
    if (op in baseQueries) continue;
    if (!newlyAddedOptionalOps.has(op)) {
      breakingReasons.push(`added desktopQueries for existing or non-optional operation "${op}"`);
    }
  }

  const baseBodies = baseSurface.desktopHttpBodies?.bodies ?? {};
  const headBodies = headSurface.desktopHttpBodies?.bodies ?? {};
  for (const [op, baseBody] of Object.entries(baseBodies)) {
    if (!(op in headBodies) || baseBody !== headBodies[op]) {
      breakingReasons.push(`modified or removed desktopHttp request body for "${op}"`);
    }
  }
  for (const op of Object.keys(headBodies)) {
    if (op in baseBodies) continue;
    if (!newlyAddedOptionalOps.has(op)) {
      breakingReasons.push(`added desktopHttp request body for existing or non-optional operation "${op}"`);
    }
  }

  const baseRefs = baseSurface.desktopHttpBodies?.referencedTypes ?? {};
  const headRefs = headSurface.desktopHttpBodies?.referencedTypes ?? {};
  for (const [typeKey, baseDef] of Object.entries(baseRefs)) {
    if (!(typeKey in headRefs) || baseDef !== headRefs[typeKey]) {
      breakingReasons.push(`modified or removed referenced body contract type "${typeKey}"`);
    }
  }

  if (breakingReasons.length > 0) {
    errors.push(
      `Desktop shell contract changed incompatibly without bumping shell_protocol for [${unbumpedPlatforms.join(', ')}]: ${breakingReasons.join('; ')}. ` +
        `Bump platforms.<platform>.shell_protocol in ${DESKTOP_SHELL_PROTOCOL_REL_PATH} (or limit changes to additive optional_capabilities with fallback).`,
    );
  }

  return errors;
}

const SHA40_RE = /^[0-9a-fA-F]{40}$/;

/** Resolve the git base ref for PR/local Desktop shell protocol transition checks. */
export function resolveContractBaseRef(
  root: string,
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
  options?: { defaultToOriginDevelop?: boolean },
): { baseRef: string | null; error?: string } {
  let cliBaseRef: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--base-ref' && argv[i + 1]) {
      cliBaseRef = argv[i + 1]!;
      break;
    }
    if (arg.startsWith('--base-ref=')) {
      cliBaseRef = arg.slice('--base-ref='.length);
      break;
    }
  }
  if (cliBaseRef) {
    return { baseRef: cliBaseRef };
  }

  const manifestPath = (env.CHANGE_MANIFEST || env.NANO_CHANGE_MANIFEST || '').trim();
  if (manifestPath) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        base_sha?: unknown;
        merge_base?: unknown;
      };
      if (typeof parsed.merge_base !== 'string' || !SHA40_RE.test(parsed.merge_base)) {
        return { baseRef: null, error: `Invalid merge_base in change manifest ${manifestPath}` };
      }
      // On synthetic PR merge checkouts (HEAD = merge(base_sha, head_sha)), compare the checked-out
      // working tree against merge-base(base_sha, HEAD) == base_sha so commits already on develop
      // cannot mask an unbumped breaking change in the PR.
      if (typeof parsed.base_sha === 'string' && SHA40_RE.test(parsed.base_sha)) {
        try {
          const checkedOutBase = execFileSync('git', ['merge-base', parsed.base_sha, 'HEAD'], {
            cwd: root,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }).trim();
          if (checkedOutBase) return { baseRef: checkedOutBase };
        } catch {
          // Fall back to manifest merge_base if base_sha is unavailable in a shallow/isolated repo.
        }
      }
      return { baseRef: parsed.merge_base };
    } catch (error) {
      return {
        baseRef: null,
        error: `Failed to read change manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const envBaseRef = (env.NANO_CONTRACT_BASE_REF || '').trim();
  if (envBaseRef) {
    const headRef = (env.NANO_CONTRACT_HEAD_REF || 'HEAD').trim() || 'HEAD';
    try {
      const mergeBase = execFileSync('git', ['merge-base', envBaseRef, headRef], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (mergeBase) return { baseRef: mergeBase };
    } catch {
      // Fall through to direct commit verification below.
    }
    return { baseRef: envBaseRef };
  }

  if (options?.defaultToOriginDevelop) {
    try {
      const mergeBase = execFileSync('git', ['merge-base', 'origin/develop', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (mergeBase) return { baseRef: mergeBase };
    } catch {
      return { baseRef: null };
    }
  }

  return { baseRef: null };
}

function extractGitTreeFiles(root: string, ref: string, paths: readonly string[], destDir: string): void {
  const raw = execFileSync('git', ['ls-tree', '-r', '-z', ref, '--', ...paths], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const meta = entry.slice(0, tab).split(' ');
    const filePath = entry.slice(tab + 1);
    const kind = meta[1];
    const oid = meta[2];
    if (kind !== 'blob' || !oid) continue;
    const blob = execFileSync('git', ['cat-file', 'blob', oid], {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
    });
    const outPath = resolve(destDir, filePath);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, blob);
  }
}

/**
 * Compare the current Desktop shell protocol surface against a base git commit.
 *
 * Fast-paths when the contract fingerprint did not change and no platform decreased
 * `shell_protocol`; otherwise materializes the base `packages/product-contracts/src`
 * into an isolated temporary cache directory and enforces `compareDesktopShellProtocolTransition`.
 */
export async function compareDesktopShellProtocolBaseCompatibility(
  root: string,
  baseRef: string,
  options?: {
    specOverride?: DesktopShellProtocolSpec;
  },
): Promise<string[]> {
  let resolvedCommit: string;
  try {
    resolvedCommit = execFileSync('git', ['rev-parse', '--verify', `${baseRef}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    return [
      `Failed to resolve Desktop shell protocol base ref "${baseRef}": ${error instanceof Error ? error.message : String(error)}`,
    ];
  }

  let baseSpecRaw: string;
  try {
    baseSpecRaw = execFileSync('git', ['show', `${resolvedCommit}:${DESKTOP_SHELL_PROTOCOL_REL_PATH}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    // Base commit predates desktop-shell-protocol.json; no historical contract baseline exists.
    return [];
  }

  let baseSpec: DesktopShellProtocolSpec;
  try {
    baseSpec = JSON.parse(baseSpecRaw) as DesktopShellProtocolSpec;
  } catch (error) {
    return [
      `Failed to parse base ${DESKTOP_SHELL_PROTOCOL_REL_PATH} at ${resolvedCommit}: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }

  const headSpec = options?.specOverride ?? loadDesktopShellProtocolSpec(root);
  const { fingerprint: headFingerprint, surface: headSurface } = computeDesktopShellContractFingerprint(root);

  const versionErrors: string[] = [];
  const unbumped: DesktopShellPlatform[] = [];
  for (const platform of DESKTOP_PLATFORMS) {
    const baseVer = baseSpec.platforms?.[platform]?.shell_protocol;
    const headVer = headSpec.platforms?.[platform]?.shell_protocol;
    if (!isPositiveInt(baseVer)) {
      versionErrors.push(
        `Base ${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol must be a positive integer`,
      );
      continue;
    }
    if (!isPositiveInt(headVer)) {
      versionErrors.push(
        `${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol must be a positive integer`,
      );
      continue;
    }
    if (headVer < baseVer) {
      versionErrors.push(
        `${DESKTOP_SHELL_PROTOCOL_REL_PATH}: platforms.${platform}.shell_protocol decreased from ${baseVer} to ${headVer}; shell_protocol must be monotonically non-decreasing`,
      );
    } else if (headVer === baseVer) {
      unbumped.push(platform);
    }
  }
  if (versionErrors.length > 0) return versionErrors;
  if (unbumped.length === 0) return [];
  if (baseSpec.contract_fingerprint === headFingerprint) return [];

  // Materialize base product-contracts inside a node_modules/.cache directory so ESM resolves workspace deps (zod).
  const repoNodeModules = existsSync(resolve(root, 'node_modules'))
    ? resolve(root, 'node_modules/.cache')
    : resolve(dirname(fileURLToPath(import.meta.url)), '../../node_modules/.cache');
  mkdirSync(repoNodeModules, { recursive: true });
  const tmpDir = mkdtempSync(join(repoNodeModules, 'desktop-shell-base-'));
  try {
    extractGitTreeFiles(
      root,
      resolvedCommit,
      ['packages/product-contracts/src', 'packages/product-contracts/package.json'],
      tmpDir,
    );
    const baseHttpMod = await import(
      pathToFileURL(resolve(tmpDir, 'packages/product-contracts/src/desktop-http.ts')).href
    );
    const baseLocalMod = await import(
      pathToFileURL(resolve(tmpDir, 'packages/product-contracts/src/desktop-local-wire.ts')).href
    );
    const baseBridgeMod = await import(
      pathToFileURL(resolve(tmpDir, 'packages/product-contracts/src/window-bridge.ts')).href
    );
    const { surface: baseSurface } = buildDesktopShellContractSurface(
      {
        desktopHttp: baseHttpMod.desktopHttp,
        desktopQueries: baseHttpMod.desktopQueries,
        desktopHistorySocketRequest: baseHttpMod.desktopHistorySocketRequest,
        desktopHistorySocketReply: baseHttpMod.desktopHistorySocketReply,
        desktopBootGlobal: baseLocalMod.desktopBootGlobal,
        desktopBootPayload: baseLocalMod.desktopBootPayload,
        desktopShellReady: baseBridgeMod.desktopShellReady,
        desktopWindowEvents: baseBridgeMod.desktopWindowEvents,
        desktopNavigation: baseBridgeMod.desktopNavigation,
      },
      extractDesktopHttpBodiesContract(tmpDir),
    );
    return compareDesktopShellProtocolTransition(baseSpec, baseSurface, headSpec, headSurface);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
