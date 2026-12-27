import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { domains } from './contract-inventory/im-domains.js';
import { build } from 'esbuild';
import { renderWindowsHostContract, renderWindowsInstallerArguments } from './render-windows-host-contract.js';
import { getImQueryFields, imHttpQueries, imHttpRoutes, imHttpRequestBody, imHttpMaxParamLength } from '../packages/product-contracts/src/im-http-routes.ts';
import ts from 'typescript';
import {
  CLIENT_CONTRACT_ENUM_SPECS,
  USER_STREAM_CLOSE_CODES,
  type ClientContractEnumSpec,
} from '../packages/product-contracts/src/client-parity.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SWIFT_OUT = resolve(ROOT, 'src/IM/ios/NanoIM/Client/GeneratedContracts.swift');
const RUST_OUT = resolve(ROOT, 'apps/desktop/src/generated_contracts.rs');

// The host decoders intentionally accept strings beyond the typed Web conversation types
// and a nullable Boolean for the Web's replay-only true literal.
const hintSourcePath = resolve(ROOT, 'packages/product-contracts/src/client-parity.ts');
const hintSource = ts.createSourceFile(hintSourcePath, await readFile(hintSourcePath, 'utf8'), ts.ScriptTarget.Latest);
const hints = hintSource.statements.filter(ts.isInterfaceDeclaration).filter(node => node.name.text === 'UserStreamNotificationHint');
const [hint] = hints;
if (hints.length !== 1 || !hint || hint.heritageClauses?.length) {
  throw new Error('Expected one directly declared UserStreamNotificationHint');
}

function nativeHintTypes(name: string, type: ts.TypeNode): [string, string] {
  if (type.kind === ts.SyntaxKind.StringKeyword ||
      name === 'conversation_type' && ts.isUnionTypeNode(type) && type.types.every(item => ts.isLiteralTypeNode(item) && ts.isStringLiteral(item.literal))) {
    return ['String', 'String'];
  }
  if (type.kind === ts.SyntaxKind.BooleanKeyword ||
      name === 'replayed' && ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.TrueKeyword) return ['Bool', 'bool'];
  if (name === 'conversation_unread' && type.kind === ts.SyntaxKind.NumberKeyword) return ['Int', 'u64'];
  if (type.getText(hintSource) === 'UserNotificationKind') {
    return ['WireEnum<UserNotificationKindContract>', 'WireEnum<UserNotificationKindContract>'];
  }
  throw new Error('Unsupported notification field type: ' + type.getText(hintSource));
}

const hintFields = hint.members.map(member => {
  if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name) || !member.type) {
    throw new Error('Unsupported notification field declaration');
  }
  const [swift, rust] = nativeHintTypes(member.name.text, member.type);
  return {name: member.name.text, swift, rust, optional: Boolean(member.questionToken)};
});

function toCamelCase(raw: string): string {
  const parts = raw.split(/[-_]+/).filter(Boolean);
  if (parts.length === 0) return 'unknownValue';
  return (
    parts[0]!.toLowerCase() +
    parts
      .slice(1)
      .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join('')
  );
}

function toPascalCase(raw: string): string {
  return raw
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('');
}

function renderSwiftEnum(spec: ClientContractEnumSpec): string {
  const cases = spec.values
    .map(val => {
      const ident = toCamelCase(val);
      return ident === val ? `    case ${ident}` : `    case ${ident} = "${val}"`;
    })
    .join('\n');
  return `/// ${spec.doc}
enum ${spec.name}: String, Codable, CaseIterable, Sendable, Hashable {
${cases}
}`;
}

const swiftDirectory = resolve(ROOT, 'src/IM/ios/NanoIM');
const nativeSource = globSync('**/*.swift', {cwd:swiftDirectory})
  .filter(file => resolve(swiftDirectory,file) !== SWIFT_OUT)
  .map(file => readFileSync(resolve(swiftDirectory,file),'utf8')).join('\n');

function renderSwiftHttpOperations(): string {
  const declarations: string[] = [];
  const used = new Set([...nativeSource.matchAll(/\.([A-Za-z]\w*)/g)].map(match => match[1]));
  for (const [domain, group] of Object.entries(domains)) {
    for (const [name, operation] of Object.entries(group)) {
      const route = 'route' in operation ? operation.route : operation;
      if (!route.url.startsWith('/im/v1/')) continue;
      const key = domain + name.split(/[-_]/).map(part => part[0].toUpperCase() + part.slice(1)).join('');
      if (!used.has(key)) continue;
      // The section selector is an actual path parameter with a different response for each value.
      const section = domain === 'sections' ? ', section: "' + name + '"' : '';
      declarations.push(`    static let ${key} = Self("${domain}.${name}", "${route.method}", "${route.url}"${section})`);
    }
  }
  return 'extension IMNativeOperation {\n' + declarations.join('\n') + '\n}';
}

function renderSwiftHttpRoutes(): string {
  const rows = Object.entries(imHttpRoutes).filter(([path, route]) => path.startsWith('/im/') && !('websocket' in route));
  // Fastify gives literal path segments priority over parameters at the same depth.
  const precedence = (path: string) => path.split('/').map(segment => segment === '*' ? '2' : segment.startsWith(':') ? '1' : '0').join('');
  rows.sort(([a], [b]) => precedence(a).localeCompare(precedence(b)));
  const entries = rows.map(([path, route]) => {
    const methods = route.methods.map(method => {
      const mode = imHttpRequestBody(method, path as keyof typeof imHttpRoutes);
      return `"${method}": .${mode}`;
    });
    return `        .init("${path}", [${methods.join(', ')}]),`;
  });
  const queries = Object.entries(imHttpQueries).filter(([operation]) => operation.includes(' /im/')).map(([operation, rule]) => {
    const list = (values: readonly string[]) => '[' + values.map(value => JSON.stringify(value)).join(', ') + ']';
    return `        "${operation}": .init(required: ${list(rule.required)}, optional: ${list(rule.optional)}),`;
  });
  const builders: string[] = [];
  for (const [domain, group] of Object.entries(domains)) {
    for (const [name, operation] of Object.entries(group)) {
      const route = 'route' in operation ? operation.route : operation;
      const key = domain + name[0].toUpperCase() + name.slice(1);
      if (!nativeSource.includes('IMQuery.' + key + '(')) continue;
      const fields = getImQueryFields(route.method,route.url);
      const all = [...fields.required,...fields.optional];
      const args = all.map(key => key + (fields.required.includes(key) ? ': String' : ': String? = nil'));
      const pairs = all.map(key => '("' + key + '", ' + key + ')');
      builders.push(`    static func ${key}(${args.join(', ')}) -> Self {
        Self([${pairs.join(', ')}])
    }`);
    }
  }
  return `extension IMHTTPRoute {
    static let queries: [String: QueryFields] = [
${queries.join('\n')}
    ]
    static let maxParamLength = ${imHttpMaxParamLength}
    static let generated: [IMHTTPRoute] = [
${entries.join('\n')}
    ]
}

struct IMQuery: Sendable {
    let items: [URLQueryItem]
    static let empty = Self([])

    private init(_ pairs: [(String, String?)]) {
        items = pairs.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }
    }

${builders.join('\n')}
}`;
}

function renderSwift(): string {
  const enums = CLIENT_CONTRACT_ENUM_SPECS.map(renderSwiftEnum).join('\n\n');
  return `// Generated by scripts/generate-client-contracts.ts from @nano/product-contracts. DO NOT EDIT MANUALLY.

import Foundation

/// Forward-compatible wire wrapper isolating unknown server enum values at the decoding boundary
/// so UI switch statements over \`Known\` remain exhaustive without \`default:\` fallbacks.
enum WireEnum<Known: RawRepresentable & CaseIterable & Sendable & Hashable>: Codable, Sendable, Hashable where Known.RawValue == String {
    case known(Known)
    case unknown(String)

    init(rawValue: String) {
        if let matched = Known(rawValue: rawValue) {
            self = .known(matched)
        } else {
            self = .unknown(rawValue)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self.init(rawValue: raw)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    var rawValue: String {
        switch self {
        case .known(let value): return value.rawValue
        case .unknown(let raw): return raw
        }
    }

    var knownValue: Known? {
        switch self {
        case .known(let value): return value
        case .unknown: return nil
        }
    }
}

${enums}

enum UserStreamCloseCode: Int, CaseIterable {
${Object.entries(USER_STREAM_CLOSE_CODES).map(([name, code]) => `    case ${name} = ${code}`).join('\n')}
}

${renderSwiftHttpRoutes()}

${renderSwiftHttpOperations()}

/// Server-projected per-recipient notification directive on \`/im/ws/user\`.
struct UserStreamNotificationHint: Codable, Sendable, Equatable {
${hintFields.map(({name, swift, optional}) => `    var ${name}: ${swift}${optional ? '?' : ''}`).join('\n')}
}
`;
}

function renderRustEnum(spec: ClientContractEnumSpec): string {
  const variants = spec.values
    .map(val => `    #[serde(rename = "${val}")]\n    ${toPascalCase(val)},`)
    .join('\n');
  const toStrArms = spec.values
    .map(val => `            Self::${toPascalCase(val)} => "${val}",`)
    .join('\n');
  const fromStrArms = spec.values
    .map(val => `            "${val}" => Some(Self::${toPascalCase(val)}),`)
    .join('\n');

  return `/// ${spec.doc}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ${spec.name} {
${variants}
}

impl ${spec.name} {
    pub const fn as_str(self) -> &'static str {
        match self {
${toStrArms}
        }
    }

    pub fn from_wire_str(raw: &str) -> Option<Self> {
        match raw {
${fromStrArms}
            _ => None,
        }
    }
}`;
}

function renderRust(): string {
  const enums = CLIENT_CONTRACT_ENUM_SPECS.map(renderRustEnum).join('\n\n');
  return `// Generated by scripts/generate-client-contracts.ts from @nano/product-contracts. DO NOT EDIT MANUALLY.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

/// Forward-compatible wire wrapper isolating unknown server enum values at the decoding boundary
/// so \`match\` blocks over \`Known\` remain exhaustive without \`_ =>\` catch-alls.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WireEnum<T> {
    Known(T),
    Unknown(String),
}

impl<T: Copy> WireEnum<T> {
    pub fn known(&self) -> Option<T> {
        match self {
            Self::Known(val) => Some(*val),
            Self::Unknown(_) => None,
        }
    }
}

${enums}

/// Server-projected per-recipient notification directive on \`/im/ws/user\`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserStreamNotificationHint {
${hintFields.map(({name, rust, optional}) => optional
  ? `    #[serde(default)]\n    pub ${name}: Option<${rust}>,`
  : `    pub ${name}: ${rust},`).join('\n')}
}
`;
}

// JavaScriptCore evaluates only this bundled function; no network APIs or application code are loaded.
const nativeValidator = await build({
  absWorkingDir: ROOT, entryPoints: ['packages/product-contracts/src/native-http-validation.ts'],
  bundle: true, write: false, platform: 'browser', target: 'safari17', format: 'iife',
  globalName: 'IMWire', minify: true, legalComments: 'eof',
});

const outputs: ReadonlyArray<readonly [string, string]> = [
  [resolve(ROOT, 'packaging/desktop/windows/WindowsHostArgs.generated.iss'), renderWindowsInstallerArguments()],
  [resolve(ROOT, 'packaging/windows-host/WindowsHostContract.generated.cs'), renderWindowsHostContract()],
  [resolve(ROOT,'src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js'), nativeValidator.outputFiles[0]!.text],
  [SWIFT_OUT, renderSwift()],
  [RUST_OUT, renderRust()],
];

const normalizeEol = (text: string): string => text.replace(/\r\n/g, '\n');

const checkOnly = process.argv.includes('--check');
for (const [targetPath, rawExpected] of outputs) {
  const expected = normalizeEol(rawExpected);
  if (checkOnly) {
    let actual = '';
    try {
      actual = normalizeEol(await readFile(targetPath, 'utf8'));
    } catch {
      throw new Error(
        `Missing generated client contract ${targetPath}. Run pnpm exec tsx scripts/generate-client-contracts.ts`,
      );
    }
    if (actual !== expected) {
      throw new Error(
        `Stale generated client contract ${targetPath}. Run pnpm exec tsx scripts/generate-client-contracts.ts`,
      );
    }
  } else {
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, expected, 'utf8');
  }
}
