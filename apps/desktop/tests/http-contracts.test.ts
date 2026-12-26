import {cpSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, it} from 'vitest';
import {desktopHttp, desktopRequest} from '../../../packages/product-contracts/src/desktop-http.js';
import {discoverNative} from '../../../scripts/contract-inventory/native.js';
import {compareDesktopHttpRoutes} from '../../../scripts/contract-inventory/desktop-http.js';
import {
  compareDesktopShellProtocol,
  computeDesktopShellContractFingerprint,
  loadDesktopShellProtocolSpec,
} from '../../../scripts/contract-inventory/desktop-shell-protocol.js';

it('encodes the loopback operations on their declared wire', () => {
  expect(desktopRequest('usageEvent', {context_epoch:1, kind:'entered'})).toMatchObject({
    path:'/desktop/v1/usage/event', init:{method:'POST', body:'{"context_epoch":1,"kind":"entered"}'},
  });
  expect(desktopRequest('internalReload')).toEqual({path:'/desktop/internal/reload-assets', init:{method:'POST'}});
  expect(desktopRequest('updaterCheck')).toMatchObject({path:'/desktop/v1/updater/check', init:{method:'POST'}});
  expect(desktopRequest('workspaceOpen', {agent_id:'a',path:'.',action:'reveal'})).toMatchObject({
    path:'/desktop/v1/workspace/open', init:{method:'POST', headers:{'content-type':'application/json'}, body:'{"agent_id":"a","path":".","action":"reveal"}'},
  });
  expect(desktopRequest('workspaceFileMeta', {agent_id:'a',path:'report.md'})).toMatchObject({
    path:'/desktop/v1/workspace/file-meta', init:{method:'POST', headers:{'content-type':'application/json'}, body:'{"agent_id":"a","path":"report.md"}'},
  });
  expect(desktopRequest('workspaceFileRead', {agent_id:'a',path:'report.md',max_bytes:1024})).toMatchObject({
    path:'/desktop/v1/workspace/file-read', init:{method:'POST', headers:{'content-type':'application/json'}, body:'{"agent_id":"a","path":"report.md","max_bytes":1024}'},
  });
});

it('binds every v1 response decoder to its real operation, including reused local-admin shapes', () => {
  const v1 = Object.values(desktopHttp).filter(route => route.path.startsWith('/desktop/v1/') && !('raw' in route && route.raw));
  for (const route of v1) {
    if (!('response' in route)) throw Error('Missing decoder for ' + route.path);
    expect(route.response.safeParse({unknown:true}).success, route.path).toBe(false);
  }
  expect(desktopHttp.localInspect.response.safeParse({ownership:'managed_online', node_name:'PC', workers:[{runtime:'unregistered'}]}).success).toBe(false);
  expect(desktopHttp.localConnect.response.safeParse({ok:true,node_id:'n',node_name:'PC',ready:true,autostart:true}).success).toBe(false);
  expect(desktopHttp.trajectoryPrepare.response.safeParse({mode:'local',ticket:12}).success).toBe(false);
  expect(desktopHttp.workspaceOpen.response.safeParse({ok:true,resolved_path:'ok',is_directory:false}).success).toBe(true);
  expect(desktopHttp.workspaceFileMeta.response.safeParse({
    ok:true, file_name:'a.md', relative_path:'a.md', resolved_path:'/ws/a.md',
    is_directory:false, byte_size:12, mtime_ms:100, mime_type:'text/markdown', blocked_external_open:false,
  }).success).toBe(true);
});

it('detects missing, extra and wrong-method registrations from actual Rust source', () => {
  const file = 'apps/desktop/src/generated_desktop_http.rs';
  const host = 'apps/desktop/src/host_server.rs';
  const source = readFileSync(file, 'utf8');
  const temp = mkdtempSync(join(tmpdir(), 'nano-desktop-registrations-'));
  try {
    mkdirSync(join(temp, 'apps/desktop/src'), {recursive:true});
    writeFileSync(join(temp, file), source);
    writeFileSync(join(temp, host), readFileSync(host));
    const inspect = () => compareDesktopHttpRoutes(discoverNative(temp, [file, host]));
    expect(inspect()).toEqual({missingFromHost:[], unexpectedInHost:[]});
    const call = source.split('\n').find(line => line.trimStart().startsWith('.route("/desktop/v1/context"'))!;
    writeFileSync(join(temp, file), source.replace(call, ''));
    expect(inspect().missingFromHost).toEqual(['GET /desktop/v1/context']);
    writeFileSync(join(temp, file), source.replace(call, call.replace('get(', 'put(')));
    expect(inspect()).toMatchObject({missingFromHost:['GET /desktop/v1/context'], unexpectedInHost:[expect.stringContaining('PUT /desktop/v1/context')]});
    writeFileSync(join(temp, file), source);
    writeFileSync(join(temp, host), readFileSync(host, 'utf8').replace('desktop_http::routes()', 'desktop_http::routes().route("/desktop/extra", post(extra))'));
    expect(inspect().unexpectedInHost).toEqual([expect.stringMatching(/host_server\.rs:\d+ POST \/desktop\/extra/)]);
    writeFileSync(join(temp, host), 'fn probe(client: reqwest::Client, port: u16, url: &str) { client.post(format!("http://127.0.0.1:{port}/desktop/internal/shutdown")); client.get(url); }');
    expect(inspect().unexpectedInHost).toEqual([expect.stringContaining('unbound Rust request POST /desktop/internal/shutdown')]);
  } finally {
    rmSync(temp, {recursive:true, force:true});
  }
});

it('checks preview bytes without consuming the body or treating JSON as a file', async () => {
  const { response } = desktopRequest('attachmentPreview', {
    context_epoch: 1, download_id: 'receipt', path: '/im/v1/conversations/c/attachments/a', kind: 'text',
  });
  const headers = {'content-type':'application/octet-stream', 'x-crewden-file-size':'4'};
  const local = new Response('data', {headers});
  expect(response.parse(local)).toBe(local);
  expect(local.bodyUsed).toBe(false);
  expect(await local.text()).toBe('data');
  expect(response.safeParse(Response.json({ok:true})).success).toBe(false);
  expect(response.safeParse(new Response('data', {headers:{...headers,'x-crewden-file-size':'NaN'}})).success).toBe(false);
  expect(response.safeParse(new Response('data', {headers, status:206})).success).toBe(false);
});

it('limits proxy clients and rejects unbounded production clients in desktop inventory', () => {
  const temp = mkdtempSync(join(tmpdir(), 'nano-desktop-timeouts-'));
  const host = 'apps/desktop/src/host_server.rs';
  const proxy = 'apps/desktop/src/host_server/im_proxy.rs';
  const transfer = 'apps/desktop/src/system_actions.rs';
  try {
    mkdirSync(join(temp, 'apps/desktop/src'), {recursive:true});
    mkdirSync(join(temp, 'apps/desktop/src/host_server'), {recursive:true});
    const inspect = (file:string, raw:string) => {
      writeFileSync(join(temp, file), raw);
      return compareDesktopHttpRoutes(discoverNative(temp, [file])).unexpectedInHost;
    };
    const call = 'im_proxy_request(&state.im_proxy_client(key), origin, method, uri)';
    const handler = `fn handle_im_http_proxy() { ${call}; }`;
    expect(inspect(proxy, handler)).toEqual([]);
    expect(inspect(host, handler)).toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect('apps/desktop/src/host_server/other.rs', handler)).toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect(proxy, `fn poll() { ${call}; }`)).toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect(proxy, handler.replace('im_proxy_client', 'im_api_client'))).toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect(transfer, `fn transfer() { ${call}; }`)).toEqual([]);
    expect(inspect(transfer, `fn transfer() { ${call.replace('im_proxy_client','im_api_client')}; }`))
      .toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect(host, `fn poll() { ${call}; }`)).toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect(transfer, `fn transfer() { ${call}; } fn poll() { state.im_proxy_client(key); }`))
      .toEqual([expect.stringContaining('im_proxy_client')]);
    expect(inspect(host, `
      // reqwest::Client::new()
      #[cfg(test)] mod tests { fn test_only() { reqwest::Client::new(); } }
      fn bounded() {
        let _ = "state.im_proxy_client(key)";
        reqwest::Client::builder().read_timeout(idle).build();
        reqwest::Client::builder().timeout(total).build();
      }
    `)).toEqual([]);
    for (const bad of [
      'reqwest::Client::new()', 'Client::default()', 'ClientBuilder::new().build()',
      'reqwest::Client::builder().connect_timeout(connect).build()',
      'Client::builder().build().unwrap().get(url).timeout(short)',
      'reqwest::Client::builder().build(); other.timeout(short)',
      'Alias::builder().build()', 'Client::new().get(url).timeout(short)', 'reqwest::get(url)',
      'Client::builder().redirect(policy.timeout(short)).build()',
    ]) {
      expect(inspect(host, `use reqwest::Client as Alias;\nfn poll() { ${bad}; }`), bad)
        .toEqual([expect.stringMatching(/host_server\.rs:2 .*timeout/)]);
    }
  } finally {
    rmSync(temp, {recursive:true, force:true});
  }
});

it('enforces desktop shell_protocol SSOT, optional_capabilities invariants, and Bodies AST contract fingerprint', () => {
  const root = resolve('.');
  expect(compareDesktopShellProtocol(root)).toEqual([]);

  const spec = loadDesktopShellProtocolSpec(root);
  const { fingerprint: baseFingerprint } = computeDesktopShellContractFingerprint(root);
  expect(spec.contract_fingerprint).toBe(baseFingerprint);

  // Stale fingerprint fails with actionable guidance.
  expect(
    compareDesktopShellProtocol(root, {
      specOverride: { ...spec, contract_fingerprint: '0'.repeat(64) },
    }),
  ).toEqual([expect.stringContaining('Desktop shell contract fingerprint mismatch')]);

  // Drifted Rust constant fails.
  expect(
    compareDesktopShellProtocol(root, {
      generatedLocalSource: 'pub const CURRENT_DESKTOP_SHELL_PROTOCOL: u64 = if cfg!(target_os = "windows") { 7 } else { 6 };',
    }),
  ).toEqual([expect.stringContaining('generated_desktop_local.rs is out of sync')]);

  // Hardcoded Python shell_protocol fails.
  expect(
    compareDesktopShellProtocol(root, {
      buildArchivesSource: 'PLATFORM_CONFIG = {"desktop-darwin-arm64": {"shell_protocol": 7}}',
    }),
  ).toEqual(expect.arrayContaining([
    expect.stringContaining('must read shell_protocol from'),
    expect.stringContaining('must not hardcode numeric shell_protocol literals'),
  ]));

  // Invalid optional_capabilities invariants fail.
  expect(
    compareDesktopShellProtocol(root, {
      specOverride: {
        ...spec,
        optional_capabilities: {
          broken: {
            operations: ['nonExistentOp'],
            min_shell_protocol: { 'desktop-darwin-arm64': 99, 'desktop-win32-x64': 8 },
            fallback: '   ',
          },
        },
      },
    }),
  ).toEqual(expect.arrayContaining([
    expect.stringContaining('unknown desktopHttp operation "nonExistentOp"'),
    expect.stringContaining('fallback must be a non-empty description'),
    expect.stringContaining('exceeds platforms.desktop-darwin-arm64.shell_protocol'),
  ]));

  // Drifted Node DESKTOP_SHELL_PROTOCOL fails.
  expect(
    compareDesktopShellProtocol(root, {
      nodeUpdateProtocolsOverride: { 'desktop-darwin-arm64': 6, 'desktop-win32-x64': 7 },
    }),
  ).toEqual(expect.arrayContaining([
    expect.stringContaining('node-update.ts DESKTOP_SHELL_PROTOCOL["desktop-darwin-arm64"] (6)'),
    expect.stringContaining('node-update.ts DESKTOP_SHELL_PROTOCOL["desktop-win32-x64"] (7)'),
  ]));

  // Mutating an interface Bodies request field (inline, re-exported, or Zod-backed) alters the fingerprint and fails the gate.
  const temp = mkdtempSync(join(tmpdir(), 'nano-shell-proto-bodies-'));
  try {
    mkdirSync(join(temp, 'packages/product-contracts'), { recursive: true });
    mkdirSync(join(temp, 'apps/desktop/src'), { recursive: true });
    mkdirSync(join(temp, 'scripts'), { recursive: true });
    cpSync(join(root, 'packages/product-contracts/src'), join(temp, 'packages/product-contracts/src'), { recursive: true });
    cpSync(join(root, 'apps/desktop/src/generated_desktop_local.rs'), join(temp, 'apps/desktop/src/generated_desktop_local.rs'));
    cpSync(join(root, 'scripts/build-desktop-archives.py'), join(temp, 'scripts/build-desktop-archives.py'));
    expect(compareDesktopShellProtocol(temp)).toEqual([]);

    const httpPath = join(temp, 'packages/product-contracts/src/desktop-http.ts');
    const httpSrc = readFileSync(httpPath, 'utf8');
    // Adding a comment alone must NOT change the fingerprint.
    writeFileSync(httpPath, httpSrc.replace('interface Bodies {', '// benign comment\ninterface Bodies {'));
    expect(computeDesktopShellContractFingerprint(temp).fingerprint).toBe(baseFingerprint);

    // Modifying an inline request Body field MUST change the fingerprint and fail compareDesktopShellProtocol.
    const mutatedHttp = httpSrc.replace(
      'lanCommit: {storage_key: string; ticket: string; force?: boolean};',
      'lanCommit: {storage_key: string; ticket: string; force?: boolean; extra_field?: string};',
    );
    expect(mutatedHttp).not.toBe(httpSrc);
    writeFileSync(httpPath, mutatedHttp);
    expect(computeDesktopShellContractFingerprint(temp).fingerprint).not.toBe(baseFingerprint);
    expect(compareDesktopShellProtocol(temp)).toEqual([expect.stringContaining('Desktop shell contract fingerprint mismatch')]);
    writeFileSync(httpPath, httpSrc);

    // Modifying a re-exported Zod-backed request body (`config` in desktop-local-wire.ts) MUST alter fingerprint.
    const wirePath = join(temp, 'packages/product-contracts/src/desktop-local-wire.ts');
    const wireSrc = readFileSync(wirePath, 'utf8');
    writeFileSync(wirePath, wireSrc.replace('confirm_restart:bool.optional(),', 'confirm_restart:bool.optional(), extra_flag:bool.optional(),'));
    expect(computeDesktopShellContractFingerprint(temp).fingerprint).not.toBe(baseFingerprint);
    expect(compareDesktopShellProtocol(temp)).toEqual([expect.stringContaining('Desktop shell contract fingerprint mismatch')]);
    writeFileSync(wirePath, wireSrc);

    // Modifying a transitively imported Zod schema (`customAcpWorkerUpsertInputSchema` in worker-runtimes.ts) MUST alter fingerprint.
    const workerPath = join(temp, 'packages/product-contracts/src/worker-runtimes.ts');
    const workerSrc = readFileSync(workerPath, 'utf8');
    writeFileSync(workerPath, workerSrc.replace('export const customAcpWorkerUpsertInputSchema = z.object({', 'export const customAcpWorkerUpsertInputSchema = z.object({\n  extra_required: z.string(),'));
    expect(computeDesktopShellContractFingerprint(temp).fingerprint).not.toBe(baseFingerprint);
    expect(compareDesktopShellProtocol(temp)).toEqual([expect.stringContaining('Desktop shell contract fingerprint mismatch')]);
    writeFileSync(workerPath, workerSrc);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
