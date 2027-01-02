import { fileURLToPath } from 'node:url';
import {z} from 'zod';
import {
  desktopBootGlobal, desktopBootPayload, localAdminCommands, localAdminFailure, localAdminSuccess,
  desktopBridgeRequests, desktopBridgeReplies,
} from '../packages/product-contracts/src/desktop-local-wire.js';
import { loadDesktopShellProtocolSpec } from './contract-inventory/desktop-shell-protocol.js';

type Schema = z.core.JSONSchema.BaseSchema;
const quote = (v: string) => JSON.stringify(v);
const pascal = (name: string) => name[0].toUpperCase() + name.slice(1).replace(/-(\w)/g, (_, c:string) => c.toUpperCase());
const snake = (name: string) => name.replaceAll('-', '_').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** Emit checks over a borrowed serde_json::Value, including large frames, without cloning their JSON trees. */
export function validator(name: string, wire: z.ZodType) {
  const root = z.toJSONSchema(wire, {io:'input'});
  function test(s: Schema): string {
    const supported = new Set(['$schema','$defs','$ref','type','properties','required','additionalProperties','items','anyOf','oneOf','const','enum','minLength','maxLength','pattern','minimum','maximum']);
    for (const key of Object.keys(s)) if (!supported.has(key)) throw Error(`Unsupported ${key} in ${name}`);
    if (s.$ref) {
      const target = root.$defs?.[s.$ref.split('/').at(-1)!];
      if (!target || typeof target === 'boolean') throw Error('Unknown local schema reference ' + s.$ref);
      // JSON.parse and serde_json already enforce the full JSON value grammar for opaque native SDK values.
      const types = target.anyOf?.map(s => typeof s === 'object' && s.type).join(',');
      const recursive = target.anyOf?.some(item => typeof item === 'object' && typeof item.items === 'object' && !Array.isArray(item.items) && item.items.$ref === s.$ref);
      if (recursive && types === 'string,number,boolean,null,array,object') return 'true';
      return test(target);
    }
    const branch = s.oneOf ?? s.anyOf;
    if (branch) return branch.map(part).join(' || ');
    if (typeof s.const === 'string') return `v.as_str() == Some(${quote(s.const)})`;
    if (typeof s.const === 'boolean') return `v.as_bool() == Some(${s.const})`;
    if (typeof s.const === 'number') return `v.as_i64() == Some(${s.const})`;
    if (s.enum) return 'matches!(v.as_str(), Some(' + s.enum.map(x => quote(String(x))).join(' | ') + '))';
    if (Array.isArray(s.type)) return s.type.map(type => test({...s,type})).join(' || ');
    switch (s.type) {
      case 'null': return 'v.is_null()';
      case 'boolean': return 'v.is_boolean()';
      case 'string': {
        const checks: string[] = [];
        if (s.minLength === 1) checks.push('!s.is_empty()');
        else if (s.minLength) checks.push(`s.encode_utf16().count() >= ${s.minLength}`);
        if (s.maxLength !== undefined) checks.push(`s.encode_utf16().count() <= ${s.maxLength}`);
        if (s.pattern !== undefined) {
          if (s.pattern === '^acp:[a-z0-9][a-z0-9._-]{0,63}$') {
            checks.push('s.strip_prefix("acp:").is_some_and(|slug| { let b = slug.as_bytes(); !b.is_empty() && b.len() <= 64 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b\'.\' | b\'_\' | b\'-\')) })');
          } else {
            throw Error(`Unsupported string pattern ${s.pattern} in ${name}`);
          }
        }
        return checks.length ? `v.as_str().is_some_and(|s| ${checks.join(' && ')})` : 'v.is_string()';
      }
      case 'integer': {
        const bounds = [s.minimum, s.maximum].map((n,i) => typeof n === 'number' ? 'n ' + (i ? '<= ' : '>= ') + n : null).filter(Boolean);
        return bounds.length ? 'v.as_i64().is_some_and(|n| ' + bounds.join(' && ') + ')' : 'v.is_i64()';
      }
      case 'array': {
        if (s.items === undefined || Array.isArray(s.items)) throw Error('Expected typed array');
        const check = part(s.items);
        return check === 'true' ? 'v.is_array()' : `v.as_array().is_some_and(|a| a.iter().all(|v| ${check}))`;
      }
      case 'object': {
        const fields = Object.entries(s.properties ?? {}).map(([k, field]) => {
          const required = s.required?.includes(k), check = part(field);
          if (check === 'true') return required ? `obj.contains_key(${quote(k)})` : undefined;
          return `obj.get(${quote(k)}).${required ? 'is_some_and' : 'is_none_or'}(|v| ${check})`;
        }).filter(Boolean);
        if (s.additionalProperties === false) {
          const keys = Object.keys(s.properties ?? {});
          fields.push(keys.length ? `obj.keys().all(|k| matches!(k.as_str(), ${keys.map(quote).join(' | ')}))` : 'obj.is_empty()');
        }
        return fields.length ? `v.as_object().is_some_and(|obj|\n        ${fields.join('\n        && ')})` : 'v.is_object()';
      }
      default: throw Error('Unhandled local wire schema in ' + name + ': ' + JSON.stringify(s));
    }
  }
  function part(schema: Schema | boolean): string { return typeof schema === 'boolean' ? String(schema) : test(schema); }
  return `fn ${name}(v: &Value) -> bool {\n    ${test(root)}\n}`;
}

export function renderDesktopLocal(): string {
  const checks = new Map<string,string>();
  const names = new Map<z.ZodType,string>();
  const bind = (name:string, schema:z.ZodType) => {
    const previous = names.get(schema);
    if (previous) return previous + '(v)';
    names.set(schema,name);
    checks.set(name, validator(name,schema));
    return name + '(v)';
  };
  const admin = Object.entries(localAdminCommands), requests = Object.entries(desktopBridgeRequests), replies = Object.entries(desktopBridgeReplies);
  function enumType(name:string, keys:string[], methods:string) {
    return `#[derive(Clone, Copy, Debug, PartialEq, Eq)]\npub enum ${name} { ${keys.map(pascal).join(', ')} }\nimpl ${name} {\n${methods}\n}`;
  }
  function dispatch(heading:string, entries:[string,string][]) {
    return `    pub(crate) fn ${heading} {\n        match self {\n${entries.map(([k,v]) => `            Self::${pascal(k)} => ${v},`).join('\n')}\n        }\n    }`;
  }
  const adminType = enumType('LocalAdminCommand', admin.map(([k]) => k), [
    dispatch("argv(self) -> &'static [&'static str]", admin.map(([k,s]) => [k, '&[' + s.argv.map(quote).join(', ') + ']'])),
    dispatch('valid_input(self, v: &Value) -> bool', admin.map(([k,s]) => [k, bind('admin_' + snake(k) + '_input',s.input)])),
    dispatch('valid_output(self, v: &Value) -> bool', admin.map(([k,s]) => [k, bind('admin_' + snake(k) + '_output',s.output)])),
  ].join('\n'));
  const requestType = enumType('LocalBridgeMethod', requests.map(([k])=>k), [
    dispatch("name(self) -> &'static str",requests.map(([k,s])=>[k,quote(s.shape.method.value)])),
    dispatch('valid(self, v: &Value) -> bool',requests.map(([k,s])=>[k,bind('ipc_'+snake(k),s)])),
  ].join('\n'));
  const replyType = enumType('LocalBridgeReply',replies.map(([k])=>k),dispatch('valid(self, v: &Value) -> bool',replies.map(([k,s])=>[k,bind('reply_'+snake(k),s)])));
  const replyFrames = replies.flatMap(([name, schema]) => 'type' in schema.shape ? [[schema.shape.type.value, pascal(name)]] : []);
  const classifyReply = `// Streaming trajectory/work frame classifier only; request-response RPC callers validate their exact LocalBridgeReply variant directly.
pub(crate) fn valid_local_bridge_reply(v: &Value) -> bool {
    let kind = match v.get("type").and_then(Value::as_str) {
${replyFrames.map(([kind,variant]) => `        Some(${quote(kind)}) => LocalBridgeReply::${variant},`).join('\n')}
        Some(_) => return false,
        None if v["ok"] == false => LocalBridgeReply::Failure,
        None if v.get("sources").is_some() => LocalBridgeReply::Sources,
        None if v.get("result").is_some() => LocalBridgeReply::Ping,
        None => LocalBridgeReply::Closed,
    };
    kind.valid(v)
}`;
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const shellSpec = loadDesktopShellProtocolSpec(repoRoot);
  const macShellProtocol = shellSpec.platforms['desktop-darwin-arm64'].shell_protocol;
  const winShellProtocol = shellSpec.platforms['desktop-win32-x64'].shell_protocol;
  const other = [['valid_admin_failure',localAdminFailure],['valid_admin_success',localAdminSuccess],['valid_desktop_boot',desktopBootPayload]] as const;
  return ['// Generated by scripts/generate-desktop-http.ts. Do not edit.','use serde_json::Value;',
    `pub const CURRENT_DESKTOP_SHELL_PROTOCOL: u64 = if cfg!(target_os = "windows") { ${winShellProtocol} } else { ${macShellProtocol} };`,
    `pub(crate) const DESKTOP_BOOT_GLOBAL: &str = ${quote(desktopBootGlobal)};`,adminType,requestType,replyType,classifyReply,
    ...other.map(([k,s])=>'pub(crate) '+validator(k,s)),...checks.values()].join('\n\n') + '\n';
}
