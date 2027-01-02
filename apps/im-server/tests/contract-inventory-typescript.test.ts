import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { discoverTypeScript } from '../../../scripts/contract-inventory/typescript.js';
import { findFetchBypasses } from '../../../scripts/contract-inventory/http-boundary.js';

it('follows bound imports, re-exports, local aliases and forwarding wrappers, and keeps unknown targets visible', () => {
  const root = mkdtempSync(join(tmpdir(), 'nano-ts-inventory-'));
  try {
    const sources = {
      'transport.ts': 'const send = globalThis.fetch; export function transport(path: string, init?: RequestInit) { return send(path, init); }',
      'barrel.ts': 'export {transport as wire} from "./transport.js";',
      'scripts/run.mjs': [
        'import {wire as imported} from "../barrel.js";',
        'const execute = imported;',
        'const write = (path, init) => execute(path, { ...init, method: "POST" });',
        'write("/im/v1/company/join");',
        'execute(getRuntimeUrl(), configureRequest());',
        'function local(fetch) { fetch("/im/v1/ordinary-function"); }',
        'const unrelated = "/im/v1/unused";',
        'function defaultTransport({ send = imported } = {}) { return send("/im/v1/default"); }',
      ].join('\n'),
      'client.ts': [
        'import * as api from "./barrel.js";',
        'export function choose(id: string, action: "approve" | "suspend") {',
        '  return api.wire(`/im/v1/members/${id}/${action}`, {method: "PUT"});',
        '}',
      ].join('\n'),
      'apps/node/src/fresh.ts': [
        'const send = globalThis.fetch;',
        'send("/im/v1/company/join", { method: "POST" });',
        'send("/im/v1/agents/a/channels/c/actions/reconnect", { method: "POST" });',
      ].join('\n'),
    };
    for (const [name, code] of Object.entries(sources)) {
      mkdirSync(dirname(join(root, name)), {recursive:true});
      writeFileSync(join(root, name), code);
    }
    const all = discoverTypeScript(root, Object.keys(sources));
    expect(all.filter(row => row.boundary === 'missing-json-body' && row.file.endsWith('/fresh.ts')).map(row => row.operation))
      .toEqual(['POST /im/v1/company/join', 'POST /im/v1/agents/:agent_id/channels/:channel_id/actions/reconnect']);
    expect(findFetchBypasses(all).filter(row => row.file.endsWith('/fresh.ts')).map(row => row.line)).toEqual([2, 3]);
    const script = all.filter(row => row.file === 'scripts/run.mjs');
    expect(script).toContainEqual({file:'scripts/run.mjs',line:4,boundary:'im-http',role:'consumer',operation:'POST /im/v1/company/join',symbol:'write'});
    expect(script.find(row => row.line === 5)?.operation).toBe('<dynamic: configureRequest()> <dynamic: getRuntimeUrl()>');
    expect(script.some(row => [6,7].includes(row.line))).toBe(false);
    expect(script.find(row => row.line === 8)?.operation).toBe('GET /im/v1/default');
    expect(all.filter(row => row.file === 'client.ts').map(row => row.operation).sort()).toEqual([
      'PUT /im/v1/members/<dynamic: id>/approve', 'PUT /im/v1/members/<dynamic: id>/suspend',
    ]);
  } finally {
    rmSync(root, {recursive:true, force:true});
  }
});

it('finds both ends of actual HTML/iOS bridges, socket registration, local IPC and runtime dispatch calls', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const files = [
    'apps/im-server/src/server.ts', 'src/IM/frontend/src/features/auth/page-bootstrap.ts',
    'src/IM/frontend/src/features/home/public-download-section.tsx',
    'src/IM/frontend/src/ios-interactive/bridge.ts', 'src/IM/frontend/src/ios-interactive/main.tsx',
    'src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/html-view.tsx',
    'packages/dsh-integration/src/trajectory.ts', 'apps/node/src/trajectory.ts', 'apps/im-server/src/gateway.ts',
    'apps/node/src/local-bridge.ts', 'apps/node/src/local-admin-bridge.ts',
  ];
  const all = discoverTypeScript(root, files);
  const contains = (file: string, role: string, boundary: string, operation: string) =>
    expect(all).toContainEqual(expect.objectContaining({file,role,boundary,operation}));
  for (const [id, reader] of [['nano-page-bootstrap',files[1]], ['nano-public-install',files[2]]]) {
    contains(files[0],'provider','host-bridge',id);
    contains(reader,'consumer','host-bridge',id);
  }
  contains(files[4],'consumer','window-protocol','wk ready');
  contains(files[4],'provider','window-protocol','nanoSetStatus');
  contains(files[5],'consumer','window-protocol','iui-html-view-height');
  contains(files[6],'provider','runtime-rpc','trajectory.prepare');
  contains(files[7],'consumer','runtime-rpc','trajectory.prepare');
  contains(files[8],'provider','websocket','/im/ws/gateway');
  contains(files[8],'provider','websocket','/im/ws/user');
  contains(files[9],'provider','desktop-local-ipc','local.ping');
  contains(files[10],'consumer','desktop-local-ipc','local.ping');
  contains(files[10],'consumer','desktop-local-ipc','local.workers.snapshot');
}, 120_000); // Resolves real producer and consumer symbols through their installed dependency trees.

it('checks imports against the published module declarations and the built JavaScript', async () => {
  const {unresolvedPublicImports} = await import('../../../scripts/contract-inventory/package-exports.js');
  const root = mkdtempSync(join(tmpdir(),'nano-exports-'));
  try {
    const file = 'apps/node/src/using.ts';
    const files = {
      'packages/transport/package.json':JSON.stringify({name:'@nano/transport',exports:{'.':{types:'./lib/index.d.ts',default:'./lib/index.js'}}}),
      'packages/transport/lib/index.d.ts':'export declare function connect():void; export type Ticket = string;',
      'packages/transport/lib/index.js':'export const other = true;',
      [file]:"import {connect, type Ticket, missing as renamed} from '@nano/transport'; connect();",
    };
    for (const [name,source] of Object.entries(files)) {
      mkdirSync(dirname(join(root,name)),{recursive:true});
      writeFileSync(join(root,name),source);
    }
    const errors = unresolvedPublicImports(discoverTypeScript(root,[file]));
    expect(errors.map(error=>error.operation).sort()).toEqual(['@nano/transport#connect missing from built JS','@nano/transport#missing']);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('rejects an untested Fastify 409 with a renamed error field and an unowned HTTP transport', () => {
  const root = mkdtempSync(join(tmpdir(), 'nano-http-errors-'));
  try {
    const files = {
      'packages/product-contracts/src/im-http-error.ts': 'export type ImHttpErrorEnvelope = {detail:string}',
      'apps/im-server/src/example.ts': [
        'declare const reply: any;',
        'reply.code(409).send({detail:"busy"});',
        'reply.code(409).send({renamed_error_key:"busy"});',
        'new XMLHttpRequest();',
      ].join('\n'),
    };
    for (const [name,source] of Object.entries(files)) {
      mkdirSync(dirname(join(root,name)),{recursive:true});
      writeFileSync(join(root,name),source);
    }
    const rows = discoverTypeScript(root,Object.keys(files));
    expect(rows.filter(r=>r.boundary==='http-error-envelope').map(r=>r.line)).toEqual([3]);
    expect(findFetchBypasses(rows).map(r=>r.line)).toContain(4);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});
