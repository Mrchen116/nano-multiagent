import { seedDatabaseFile } from './helpers/database-file.js';
import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from '../src/server.js';

const version = '0.2.0';
const manifest = { version, source_commit: 'a'.repeat(40), sha256: 'b'.repeat(64), package: 'nano-node.tgz', node_major: 24, pnpm_version: '11.7.0', download_url: `https://github.com/Mrchen116/nano-multiagent/releases/download/v${version}/nano-node.tgz` };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
async function fixture(published = true) {
  const dir = mkdtempSync(join(tmpdir(), 'nano-onboarding-'));
  if (published) {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  }
  const app = await createServer({ dbPath: seedDatabaseFile(join(dir, 'im.sqlite3')), publicUrl: 'https://nano.example', nodeReleaseDir: dir });
  closers.push(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const pair = await registerActiveUser(app.im.identity, 'alice', 'password1', 'Alice');
  app.im.identity.initializeCompany(pair.user.id);
  const headers = { authorization: 'Bearer ' + pair.access_token };
  return { app, headers, dir, owner: pair.user.owner_id };
}
it('offers only the current account resources and server-origin installation materials', async () => {
  const { app, headers, owner } = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'My laptop','online','',0,''),('other','other','Secret computer','online','',0,'')").run(owner);
  const response = await app.inject({ url: '/im/v1/onboarding', headers: { ...headers, host: 'attacker.example' } });
  expect(response.statusCode).toBe(200);
  expect(response.json().nodes.map((n: any) => n.node_id)).toEqual(['mine']);
  expect(response.json().install.command).toContain('https://nano.example/install.sh');
  expect(response.body).not.toContain('attacker');
  expect(response.body).not.toContain('Secret computer');
  const script = await app.inject({ url: '/install.sh', headers: { host: 'attacker.example' } });
  expect(script.statusCode).toBe(200);
  expect(script.body).toContain("NANO_ORIGIN='https://nano.example'");
  expect(script.body).not.toContain('attacker');
});
it('refuses setup on another owner node and rechecks transfer after an in-flight response', async () => {
  const { app, headers, owner } = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'Laptop','online','',0,''),('other','other','Other','online','',0,'')").run(owner);
  const rpc = vi.spyOn(app.im.gateway, 'request').mockResolvedValue({ revision:'r1', models: [], api_key: 'never-return', operation: { id:'save-1', state: 'testing', api_key: 'never-return' } });
  expect((await app.inject({ method: 'POST', url: '/im/v1/nodes/other/setup', headers, payload: { action: 'status' } })).statusCode).toBe(404);
  expect(rpc).not.toHaveBeenCalled();
  const response = await app.inject({ method: 'POST', url: '/im/v1/nodes/mine/setup', headers, payload: { action: 'status' } });
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toContain('never-return');
  rpc.mockImplementationOnce(async () => {
    app.im.db.prepare("UPDATE nodes SET owner_id='other' WHERE node_id='mine'").run();
    return { models: [{ provider: 'secret', model: 'secret' }] };
  });
  const moved = await app.inject({ method: 'POST', url: '/im/v1/nodes/mine/setup', headers, payload: { action: 'status' } });
  expect(moved.statusCode).toBe(404);
  expect(moved.body).not.toContain('secret');
});
it('does not present an unpublished installer as downloadable', async () => {
  const { app, headers } = await fixture(false);
  expect((await app.inject({ url: '/im/v1/onboarding', headers })).json().install.available).toBe(false);
  expect((await app.inject('/install.sh')).statusCode).toBe(503);
});

it('serves independently verified Windows materials for the configured origin and rejects a misplaced manifest', async () => {
  const { app, headers, dir } = await fixture(false);
  const base = manifest.download_url.slice(0, manifest.download_url.lastIndexOf('/') + 1);
  const windows = { ...manifest, platform: 'win32-x64', package: 'windows-x64.json', download_url: base + 'windows-x64.json',
    size: 8192, updater_protocol: 1, data_epoch: 1, installer: { download_url: base + 'Crewden-Setup-x64.exe', size: 4096, sha256: 'c'.repeat(64) } };
  const windowsPath = join(dir, 'manifest.win32-x64.json');
  const route = '/install/manifest.win32-x64.json';
  expect((await app.inject(route)).statusCode).toBe(503);
  writeFileSync(windowsPath, JSON.stringify(windows));
  const state = await app.inject({ url: '/im/v1/onboarding', headers: {...headers, host: 'other.example'} });
  expect(state.json().install).toMatchObject({ available: false, windows_x64: {
    download_url: windows.installer.download_url, connect_url: 'crewden://connect?origin=https%3A%2F%2Fnano.example',
  } });
  const result = await app.inject(route);
  expect(result.json()).toEqual(windows);
  expect(result.headers['cache-control']).toBe('no-store');
  writeFileSync(windowsPath, JSON.stringify(manifest));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(windows));
  expect((await app.inject(route)).statusCode).toBe(503);
  expect((await app.inject('/install/nano-node.tgz')).statusCode).toBe(503);
  expect((await app.inject({ url: '/im/v1/onboarding', headers })).json().install.windows_x64).toBeNull();
});

it('serves Desktop macOS arm64 and Windows x64 materials side-by-side with lightweight installers', async () => {
  const { app, headers, dir } = await fixture(true);
  const base = manifest.download_url.slice(0, manifest.download_url.lastIndexOf('/') + 1);
  const macDesktop = {
    ...manifest,
    platform: 'desktop-darwin-arm64',
    package: 'desktop-darwin-arm64.json',
    download_url: base + 'desktop-darwin-arm64.json',
    size: 1024,
    updater_protocol: 1,
    data_epoch: 1,
    shell_protocol: 1,
    installer: { download_url: base + 'Crewden-Desktop-arm64.dmg', size: 16384, sha256: 'd'.repeat(64) },
  };
  const winDesktop = {
    ...manifest,
    platform: 'desktop-win32-x64',
    package: 'desktop-win32-x64.json',
    download_url: base + 'desktop-win32-x64.json',
    size: 1024,
    updater_protocol: 1,
    data_epoch: 1,
    shell_protocol: 1,
    installer: { download_url: base + 'Crewden-Desktop-Setup-x64.exe', size: 24576, sha256: 'e'.repeat(64) },
  };
  expect((await app.inject('/install/manifest.desktop-darwin-arm64.json')).statusCode).toBe(503);
  expect((await app.inject('/install/manifest.desktop-win32-x64.json')).statusCode).toBe(503);

  writeFileSync(join(dir, 'manifest.desktop-darwin-arm64.json'), JSON.stringify(macDesktop));
  writeFileSync(join(dir, 'manifest.desktop-win32-x64.json'), JSON.stringify(winDesktop));

  const state = await app.inject({ url: '/im/v1/onboarding', headers: { ...headers, host: 'attacker.example' } });
  expect(state.json().install).toMatchObject({
    available: true,
    desktop_darwin_arm64: {
      download_url: macDesktop.installer.download_url,
      connect_url: 'crewden-desktop://connect?origin=https%3A%2F%2Fnano.example',
      version: macDesktop.version,
    },
    desktop_win32_x64: {
      download_url: winDesktop.installer.download_url,
      connect_url: 'crewden-desktop://connect?origin=https%3A%2F%2Fnano.example',
      version: winDesktop.version,
    },
  });
  expect((await app.inject('/install/manifest.desktop-darwin-arm64.json')).json()).toEqual(macDesktop);
  expect((await app.inject('/install/manifest.desktop-win32-x64.json')).json()).toEqual(winDesktop);

  const publicInstall = await app.inject({ url: '/im/v1/public/install', headers: { host: 'attacker.example' } });
  expect(publicInstall.statusCode).toBe(200);
  expect(publicInstall.headers['cache-control']).toBe('no-store');
  expect(publicInstall.body).not.toContain('attacker');
  expect(publicInstall.json()).toMatchObject({
    available: true,
    origin: 'https://nano.example',
    desktop_darwin_arm64: { download_url: macDesktop.installer.download_url, version: macDesktop.version },
    desktop_win32_x64: { download_url: winDesktop.installer.download_url, version: winDesktop.version },
    ios: null,
  });

  expect(publicInstall.json().desktop_darwin_arm64.macos_distribution).toBe('unnotarized');
  for (const mode of ['unnotarized', 'developer-id-notarized', 'unsigned-test']) {
    writeFileSync(join(dir, 'manifest.desktop-darwin-arm64.json'), JSON.stringify({...macDesktop, macos_distribution: mode}));
    expect((await app.inject('/im/v1/public/install')).json().desktop_darwin_arm64.macos_distribution).toBe(mode);
  }

  const iosApp = await createServer({
    dbPath: ':memory:', uploadDir: join(dir, 'uploads'),
    publicUrl: 'https://nano.example',
    nodeReleaseDir: dir,
    iosDownloadUrl: 'https://testflight.apple.com/join/crewden',
  });
  closers.push(async () => { await iosApp.close(); });
  expect((await iosApp.inject('/im/v1/public/install')).json().ios).toEqual({
    download_url: 'https://testflight.apple.com/join/crewden',
  });

  const insecureIosApp = await createServer({
    dbPath: ':memory:', uploadDir: join(dir, 'uploads'),
    publicUrl: 'https://nano.example',
    nodeReleaseDir: dir,
    iosDownloadUrl: 'http://insecure.example/app',
  });
  closers.push(async () => { await insecureIosApp.close(); });
  expect((await insecureIosApp.inject('/im/v1/public/install')).json().ios).toBeNull();
});

it('serves a pinned manifest without the package and redirects old scripts without a body', async () => {
  const { app, dir } = await fixture();
  const response = await app.inject('/install/manifest.json');
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual(manifest);
  expect(response.headers['cache-control']).toBe('no-store');
  const redirect = await app.inject('/install/nano-node.tgz');
  expect(redirect.statusCode).toBe(302);
  expect(redirect.headers.location).toBe(manifest.download_url);
  expect(redirect.headers['cache-control']).toBe('no-store');
  expect(redirect.body).toBe('');
  const previous = { ...manifest, version: 'c'.repeat(40), download_url: manifest.download_url.replace(`v${version}`, 'node-' + 'c'.repeat(40)) };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(previous));
  expect((await app.inject('/install/manifest.json')).json()).toEqual(previous);
  expect((await app.inject('/install/nano-node.tgz')).headers.location).toBe(previous.download_url);
});
it.each([
  '{broken', JSON.stringify({ sha256: 'b'.repeat(64) }),
  JSON.stringify({ ...manifest, source_commit: 'not-a-commit' }),
  JSON.stringify({ ...manifest, source_commit: undefined }),
  JSON.stringify({ ...manifest, version: '01.2.3', download_url: manifest.download_url.replace('v0.2.0', 'v01.2.3') }),
  JSON.stringify({ ...manifest, download_url: 'https://github.com/Mrchen116/nano-multiagent/releases/latest/download/nano-node.tgz' }),
  JSON.stringify({ ...manifest, download_url: manifest.download_url.replace('Mrchen116', 'attacker') }),
  JSON.stringify({ ...manifest, version: 'd'.repeat(40) }),
])('does not publish invalid or mismatched release metadata: %s', async (content) => {
  const { app, headers, dir } = await fixture();
  writeFileSync(join(dir, 'manifest.json'), content);
  expect((await app.inject({ url: '/im/v1/onboarding', headers })).json().install.available).toBe(false);
  for (const url of ['/install.sh', '/install/manifest.json', '/install/nano-node.tgz']) {
    expect((await app.inject(url)).statusCode).toBe(503);
  }
});


it('projects nested model metadata and dependency errors without returning credentials, and relays only editable fields', async () => {
  const {app, headers, owner} = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'Laptop','online','',0,'')").run(owner);
  const rpc = vi.spyOn(app.im.gateway, 'request').mockResolvedValue({revision: 'new', services: [{provider: 'p', display_name: 'API', api_key: 'never-return', models: [{name: 'p/m', id: 'm', api_key: 'never-return'}]}], catalog: [{provider: 'builtin', models: [{id: 'm', key: 'never-return'}]}], error: {code: 'in_use', message: 'Change helper first', credential: 'never-return', dependencies: [{agent_id: 'a', display_name: 'Helper', api_key: 'never-return'}]}});
  const response = await app.inject({method: 'POST', url: '/im/v1/nodes/mine/setup', headers, payload: {action: 'save', revision: 'old', source: 'custom', api_key: 'write-only', arbitrary_patch: {}, models: [{id: 'm', display_name: 'Model', context_window: 1000, input: ['text'], api_key: 'discard-nested-key'}]}});
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toContain('never-return');
  expect(response.json().services[0].models).toEqual([{name: 'p/m', id: 'm'}]);
  expect(response.json().error.dependencies).toEqual([{agent_id: 'a', display_name: 'Helper'}]);
  expect(rpc.mock.calls[0]?.[2]).toEqual({action: 'save', revision: 'old', source: 'custom', api_key: 'write-only', models: [{id: 'm', display_name: 'Model', context_window: 1000, input: ['text']}]});
  expect((await app.inject({method: 'POST', url: '/im/v1/nodes/mine/setup', headers, payload: {action: 'save', models: [{id: 'm', context_window: -1}]}})).statusCode).toBe(422);
});

it('projects public reasoning from services and catalog without accepting it as editable metadata', async () => {
  const { app, headers, owner } = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'Laptop','online','',0,'')").run(owner);
  const reasoning = { kind: 'selectable' as const, levels: ['off', 'low', 'high', 'max'], default: 'high' };
  const models = [
    { id: 'pro', legacy_capabilities:true, reasoning: { ...reasoning, api_key: 'never-return' } },
    { id: 'auto', reasoning: { kind: 'fixed' as const, credential: 'never-return' } },
    { id: 'legacy' },
  ];
  const rpc = vi.spyOn(app.im.gateway, 'request').mockResolvedValue({
    revision: 'r2',
    services: [{ provider: 'deepseek', source: 'deepseek-official', native: true, models }],
    catalog: [{ provider: 'deepseek-official', models }],
  });
  const response = await app.inject({ method: 'POST', url: '/im/v1/nodes/mine/setup', headers,
    payload: { action: 'save', revision: 'r1', models: [{ id: 'pro', legacy_capabilities:true, reasoning }] } });
  expect(response.statusCode).toBe(200);
  const expected = [{ id: 'pro', reasoning }, { id: 'auto', reasoning: { kind: 'fixed' } }, { id: 'legacy' }];
  expect(response.json().services[0]).toMatchObject({ provider: 'deepseek', source: 'deepseek-official', models: expected });
  expect(response.json().services[0].models[0].legacy_capabilities).toBe(true);
  expect(response.json().catalog[0].models).toEqual(expected);
  expect(response.body).not.toContain('never-return');
  expect(rpc.mock.calls[0]?.[2]).toEqual({ action: 'save', revision: 'r1', models: [{ id: 'pro' }] });
});

it('relays reply limit edits unchanged through both setup paths and keeps legacy reasoning read-only', async () => {
  const {app, headers, owner} = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('mine',?,'Laptop','online')").run(owner);
  const url = '/im/v1/nodes/mine/setup';
  const models = [{id:'one'}, {id:'two',reply_limit:null}, {id:'three',reply_limit:1024}];
  const input = {action:'verify_save',revision:'r1',operation_id:'test',provider:'deepseek',models};
  const submission = {key_id:'key',node_epoch:1,connection_id:'node',challenge:'nonce',operation_id:'test',envelope:{
    version:2, algorithm:'X25519-HKDF-SHA256-AES-256-GCM', ephemeral_public_key:'A'.repeat(44),
    salt:'A'.repeat(44),nonce:'A'.repeat(16),ciphertext:'A'.repeat(24),
  }};
  const saved = [{id:'three',reply_limit:1024,legacy_reasoning:true}];
  const rpc = vi.spyOn(app.im.gateway,'request').mockResolvedValue({revision:'r2',supports_reply_limit:true,
    services:[{provider:'deepseek',native:true,source:'deepseek-official',models:saved}]});
  const post = (payload:object,sealed = false) => app.inject({method:'POST',url:sealed ? url+'/sealed' : url,headers,payload});
  const response = await post({...input,models:models.map(model => ({...model,legacy_reasoning:true}))});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({supports_reply_limit:true,services:[{models:saved}]});
  expect(rpc).toHaveBeenCalledWith('mine','node.setup.request',input);
  expect((await post({input,submission},true)).statusCode).toBe(200);
  expect(rpc).toHaveBeenCalledWith('mine','node.setup.sealed',{input,submission});
  for (const reply_limit of [0,-1,1.5,'100']) {
    const invalid = {...input,models:[{id:'one',reply_limit}]};
    expect((await post(invalid)).statusCode).toBe(422);
    expect((await post({input:invalid,submission},true)).statusCode).toBe(422);
  }
  expect((await post({input:{...input,models:saved},submission},true)).statusCode).toBe(422);
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('relays discover, validates and projects reasoning_efforts, discovered_models and redacted error diagnostics without leaking credentials', async () => {
  const { app, headers, owner } = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'Laptop','online','',0,'')").run(owner);
  const rpc = vi.spyOn(app.im.gateway, 'request').mockResolvedValue({
    revision: 'r2',
    services: [{
      provider: 'custom-1',
      display_name: 'Claude Proxy',
      protocol: 'anthropic-messages',
      base_url: 'https://claude.example',
      credential_stored: true,
      models: [{
        name: 'custom-1/claude-opus',
        id: 'claude-opus',
        reasoning_efforts: { off: null, low: 'low', high: 'max', api_key: 'never-leak-nested' },
      }],
    }],
    models: [{ provider: 'custom-1', model: 'custom-1/claude-opus' }],
    catalog: [],
    discovered_models: [{ id: 'claude-opus', name: 'Claude Opus', context_window: 200000, secret: 'never-leak-discover' }],
    default_model: 'custom-1/claude-opus',
    workspace_base: '/w',
    error: { code: 'model_not_found', message: 'Missing', http_status: 404, failed_model: 'ghost', raw: 'never-leak-raw' },
  });

  // Discover action passes through and returns full SetupStatus + discovered_models.
  const discoverRes = await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/mine/setup',
    headers,
    payload: { action: 'discover', protocol: 'anthropic-messages', base_url: 'https://claude.example', api_key: 'write-only' },
  });
  expect(discoverRes.statusCode).toBe(200);
  expect(discoverRes.body).not.toContain('never-leak');
  expect(discoverRes.json().discovered_models).toEqual([{ id: 'claude-opus', name: 'Claude Opus', context_window: 200000 }]);
  expect(discoverRes.json().services[0].models[0].reasoning_efforts).toEqual({ off: null, low: 'low', high: 'max' });
  expect(discoverRes.json().error).toEqual({ code: 'model_not_found', message: 'Missing', http_status: 404, failed_model: 'ghost' });
  expect(rpc).toHaveBeenCalledWith('mine', 'node.setup.request', {
    action: 'discover',
    protocol: 'anthropic-messages',
    base_url: 'https://claude.example',
    api_key: 'write-only',
  });

  // Save accepts valid reasoning_efforts (both object and null) and rejects invalid level/value with 422.
  const saveOk = await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/mine/setup',
    headers,
    payload: {
      action: 'save',
      revision: 'r2',
      source: 'custom',
      protocol: 'google-generative-ai',
      base_url: 'https://generativelanguage.googleapis.com/v1beta',
      api_key: 'gm-key',
      models: [
        { id: 'gemini-2.5-pro', reasoning_efforts: { minimal: 'minimal', high: 'high' } },
        { id: 'gemini-2.5-flash', reasoning_efforts: null },
      ],
    },
  });
  expect(saveOk.statusCode).toBe(200);
  expect(rpc.mock.calls.at(-1)?.[2]).toMatchObject({
    action: 'save',
    protocol: 'google-generative-ai',
    models: [
      { id: 'gemini-2.5-pro', reasoning_efforts: { minimal: 'minimal', high: 'high' } },
      { id: 'gemini-2.5-flash', reasoning_efforts: null },
    ],
  });

  expect((await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/mine/setup',
    headers,
    payload: { action: 'save', revision: 'r2', models: [{ id: 'm', reasoning_efforts: { bogus: 'x' } }] },
  })).statusCode).toBe(422);

  expect((await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/mine/setup',
    headers,
    payload: { action: 'save', revision: 'r2', models: [{ id: 'm', reasoning_efforts: { low: '' } }] },
  })).statusCode).toBe(422);
});

it('enforces strict HTTPS by default and enables self-contained Desktop materials only under IM_ALLOW_PRIVATE_HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nano-private-install-'));
  const privateBase = 'http://10.24.8.15:9000/releases/v0.2.0/';
  const selfHostedWinDesktop = {
    ...manifest,
    release_base_url: privateBase,
    platform: 'desktop-win32-x64',
    package: 'desktop-win32-x64.json',
    download_url: privateBase + 'desktop-win32-x64.json',
    size: 1024,
    updater_protocol: 1,
    data_epoch: 1,
    shell_protocol: 1,
    installer: { download_url: privateBase + 'Crewden-Desktop-Setup-x64.exe', size: 24576, sha256: 'e'.repeat(64) },
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'manifest.desktop-win32-x64.json'), JSON.stringify(selfHostedWinDesktop));

  // 1) Default (allowPrivateHttp=false): private HTTP IM hides desktop_* and unix script with explicit origin_status.
  const closedApp = await createServer({
    dbPath: seedDatabaseFile(join(dir, 'closed.sqlite3')),
    publicUrl: 'http://10.24.8.15:8011',
    nodeReleaseDir: dir,
    allowPrivateHttp: false,
  });
  closers.push(async () => { await closedApp.close(); rmSync(dir, { recursive: true, force: true }); });
  const closedInstall = (await closedApp.inject('/im/v1/public/install')).json();
  expect(closedInstall.available).toBe(false);
  expect(closedInstall.origin_status).toBe('private_http_disabled');
  expect(closedInstall.headless_unix).toBeNull();
  expect(closedInstall.desktop_win32_x64).toBeNull();
  expect((await closedApp.inject('/install.sh')).statusCode).toBe(503);

  // 2) Private HTTP enabled + official source (no releaseBaseUrl): enables Unix /install.sh alongside Desktop!
  const privateOfficialApp = await createServer({
    dbPath: ':memory:', uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://10.24.8.15:8011',
    nodeReleaseDir: dir,
    allowPrivateHttp: true,
  });
  closers.push(async () => { await privateOfficialApp.close(); });
  const privateOfficial = (await privateOfficialApp.inject('/im/v1/public/install')).json();
  expect(privateOfficial.available).toBe(true);
  expect(privateOfficial.origin_status).toBe('allowed');
  expect(privateOfficial.release_source).toBe('official');
  expect(privateOfficial.headless_unix).toEqual({
    mode: 'online',
    platforms: ['headless-linux-x64', 'headless-linux-arm64', 'headless-darwin-arm64', 'headless-darwin-x64'],
  });
  expect(privateOfficial.windows_x64).toBeNull();
  const officialScript = await privateOfficialApp.inject('/install.sh');
  expect(officialScript.statusCode).toBe(200);
  expect(officialScript.body).toContain("NANO_ORIGIN='http://10.24.8.15:8011'");
  expect(officialScript.body).toContain("NANO_RELEASE_MODE='official'");
  expect(officialScript.body).toContain("NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD='1'");

  // 3) Private HTTP enabled + trusted self-hosted release base WITHOUT headless manifests:
  //    lights up desktop_win32_x64, does NOT fall back to official GitHub manifest.json!
  const privateApp = await createServer({
    dbPath: ':memory:', uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://10.24.8.15:8011',
    nodeReleaseDir: dir,
    allowPrivateHttp: true,
    releaseBaseUrl: 'http://10.24.8.15:9000/releases',
  });
  closers.push(async () => { await privateApp.close(); });
  const privateInstall = (await privateApp.inject('/im/v1/public/install')).json();
  expect(privateInstall.available).toBe(false);
  expect(privateInstall.origin_status).toBe('allowed');
  expect(privateInstall.release_source).toBe('private');
  expect(privateInstall.headless_unix).toBeNull();
  expect(privateInstall.windows_x64).toBeNull();
  expect(privateInstall.desktop_win32_x64).toEqual({
    download_url: selfHostedWinDesktop.installer.download_url,
    connect_url: 'crewden-desktop://connect?origin=http%3A%2F%2F10.24.8.15%3A8011',
    version,
  });
  expect((await privateApp.inject('/install.sh')).statusCode).toBe(503);

  // 4) Publishing ONLY headless-linux-x64 on private source enables offline Linux x64 without macOS,
  //    while rejecting omitted release_base_url manifests on other platforms.
  const linuxHeadless = {
    version,
    source_commit: 'a'.repeat(40),
    sha256: 'c'.repeat(64),
    size: 512,
    node_major: 24,
    pnpm_version: '11.7.0',
    updater_protocol: 1,
    data_epoch: 1,
    platform: 'headless-linux-x64',
    package: 'headless-linux-x64.json',
    release_base_url: privateBase,
    download_url: privateBase + 'headless-linux-x64.json',
  };
  const leakedOfficialMac = {
    ...linuxHeadless,
    platform: 'headless-darwin-arm64',
    package: 'headless-darwin-arm64.json',
    release_base_url: undefined,
    download_url: `https://github.com/Mrchen116/nano-multiagent/releases/download/v${version}/headless-darwin-arm64.json`,
  };
  writeFileSync(join(dir, 'manifest.headless-linux-x64.json'), JSON.stringify(linuxHeadless));
  writeFileSync(join(dir, 'manifest.headless-darwin-arm64.json'), JSON.stringify(leakedOfficialMac));

  const partialInstall = (await privateApp.inject('/im/v1/public/install')).json();
  expect(partialInstall.available).toBe(true);
  expect(partialInstall.origin_status).toBe('allowed');
  expect(partialInstall.release_source).toBe('private');
  expect(partialInstall.headless_unix).toEqual({
    mode: 'offline',
    platforms: ['headless-linux-x64'],
  });
  expect((await privateApp.inject('/install/manifest.headless-linux-x64.json')).json()).toEqual(linuxHeadless);
  expect((await privateApp.inject('/install/manifest.headless-darwin-arm64.json')).statusCode).toBe(503);
  const offlineScript = await privateApp.inject('/install.sh');
  expect(offlineScript.statusCode).toBe(200);
  expect(offlineScript.body).toContain("NANO_RELEASE_MODE='private'");
  expect(offlineScript.body).toContain("NANO_OFFLINE_PLATFORMS='headless-linux-x64'");
  expect(offlineScript.body).toContain("NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD='1'");

  // 5) Public/official cleartext HTTP is ALWAYS blocked even if allowPrivateHttp=true!
  const publicHttpApp = await createServer({
    dbPath: ':memory:', uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://im.crewden.work',
    nodeReleaseDir: dir,
    allowPrivateHttp: true,
    releaseBaseUrl: 'http://10.24.8.15:9000/releases',
  });
  closers.push(async () => { await publicHttpApp.close(); });
  const publicHttpInstall = (await publicHttpApp.inject('/im/v1/public/install')).json();
  expect(publicHttpInstall.origin_status).toBe('public_http_rejected');
  expect(publicHttpInstall.available).toBe(false);
  expect(publicHttpInstall.headless_unix).toBeNull();
  expect(publicHttpInstall.desktop_win32_x64).toBeNull();
  expect((await publicHttpApp.inject('/install.sh')).statusCode).toBe(503);

  // Official GitHub split headless manifest (no release_base_url, no IM_RELEASE_BASE_URL)
  // must advertise release_source='official' and NANO_RELEASE_MODE='official' so Stage 2 does not demand release_base_url.
  const officialHeadlessDir = mkdtempSync(join(tmpdir(), 'nano-official-headless-'));
  writeFileSync(join(officialHeadlessDir, 'manifest.headless-linux-x64.json'), JSON.stringify({
    version: '0.2.0',
    source_commit: 'c'.repeat(40),
    sha256: 'd'.repeat(64),
    size: 512,
    node_major: 24,
    pnpm_version: '11.7.0',
    updater_protocol: 1,
    data_epoch: 1,
    platform: 'headless-linux-x64',
    package: 'headless-linux-x64.json',
    download_url: 'https://github.com/Mrchen116/nano-multiagent/releases/download/v0.2.0/headless-linux-x64.json',
  }));
  const officialHeadlessApp = await createServer({
    dbPath: ':memory:',
    uploadDir: join(officialHeadlessDir, 'uploads'),
    publicUrl: 'https://crewden.example.com',
    nodeReleaseDir: officialHeadlessDir,
  });
  closers.push(async () => { await officialHeadlessApp.close(); rmSync(officialHeadlessDir, { recursive: true, force: true }); });
  const officialHeadlessInstall = (await officialHeadlessApp.inject('/im/v1/public/install')).json();
  expect(officialHeadlessInstall.release_source).toBe('official');
  expect(officialHeadlessInstall.headless_unix).toEqual({
    mode: 'offline',
    platforms: ['headless-linux-x64'],
  });
  const officialHeadlessSh = await officialHeadlessApp.inject('/install.sh');
  expect(officialHeadlessSh.statusCode).toBe(200);
  expect(officialHeadlessSh.body).toContain("NANO_RELEASE_MODE='official'");
  expect(officialHeadlessSh.body).toContain("NANO_OFFLINE_PLATFORMS='headless-linux-x64'");
});

it('transiently bridges Web Daily Chrome pairing only to owned nodes with Cache-Control no-store and strips unexpected fields', async () => {
  const { app, headers, owner } = await fixture();
  app.im.db
    .prepare(
      "INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'Mac-Studio','online','',0,''),('other','other','Foreign','online','',0,'')",
    )
    .run(owner);
  const rpc = vi.spyOn(app.im.gateway, 'request').mockResolvedValue({
    browser: {
      supported: true,
      state: 'paired',
      chrome_installed: true,
      chrome_running: true,
      chrome_version_ok: true,
      paired_profile: 'Default',
      selected_profile: 'Default',
      extension_installed: true,
      token: 'never-leak-token',
      profiles: [{ profile: 'Default', extension_installed: true, token: 'never-leak-token' }],
    },
    opened: 'token',
  } as any);

  expect(
    (await app.inject({ method: 'POST', url: '/im/v1/nodes/other/browser', headers, payload: { action: 'status' } }))
      .statusCode,
  ).toBe(404);
  expect(rpc).not.toHaveBeenCalled();

  const paired = await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/mine/browser',
    headers,
    payload: {
      action: 'pair',
      profile: 'Default',
      token: 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=pw_secret_1234567890abcdef',
      unexpected: 'dropped',
    },
  });
  expect(paired.statusCode).toBe(200);
  expect(paired.headers['cache-control']).toBe('no-store');
  expect(paired.body).not.toContain('never-leak-token');
  expect(paired.body).not.toContain('pw_secret_1234567890abcdef');
  expect(rpc).toHaveBeenCalledWith('mine', 'node.browser.request', {
    action: 'pair',
    profile: 'Default',
    token: 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=pw_secret_1234567890abcdef',
  });

  rpc.mockResolvedValueOnce({
    error: { code: 'browser_extension_missing', message: 'Install Playwright Extension first' },
  } as any);
  const missingExt = await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/mine/browser',
    headers,
    payload: { action: 'pair', profile: 'Default', token: 'pw_secret_1234567890abcdef' },
  });
  expect(missingExt.statusCode).toBe(422);
  expect(missingExt.json()).toEqual({
    detail: { code: 'browser_extension_missing', message: 'Install Playwright Extension first' },
  });
});

it('relays only model reference fields and refreshes the owner mirror after an asynchronous replacement',async()=>{
  const {app,headers,owner} = await fixture(false);
  const db = app.im.db;
  db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('mine',?,'Laptop','online','',1,'')").run(owner);
  db.prepare("INSERT INTO agent_profiles(agent_id,node_id,owner_id,display_name,default_model,profile_version,created_at,updated_at) VALUES('a','mine',?,'Agent','old',3,'','')").run(owner);
  const rpc = vi.spyOn(app.im.gateway,'request');
  const usage={agent_id:'a',display_name:'Agent',role:'main'};
  rpc.mockResolvedValueOnce({revision:'r1',usage_revision:'u1',services:[{provider:'p',models:[{id:'wire',name:'old',usage:[{...usage,secret:'omit'}]}]}]});
  const setup = (payload:Record<string,unknown>)=>app.inject({method:'POST',url:'/im/v1/nodes/mine/setup',headers,payload});
  const response = await setup({action:'save',provider:'p',revision:'r1',usage_revision:'u1',models:[{id:'wire',original_name:'old'}],replacements:[{from:'x',to:'old',secret:'omit'}]});
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toContain('omit');
  expect(response.json()).toMatchObject({usage_revision:'u1',services:[{models:[{usage:[usage]}]}]});
  expect(rpc.mock.calls[0]![2]).toMatchObject({usage_revision:'u1',models:[{original_name:'old'}],replacements:[{from:'x',to:'old'}]});
  expect(JSON.stringify(rpc.mock.calls[0])).not.toContain('omit');
  const receipt={revision:'r2',operation:{id:'op',state:'succeeded' as const,changed_agents:['a']}};
  rpc.mockResolvedValueOnce(receipt).mockRejectedValueOnce(new Error('offline'));
  expect((await setup({action:'status'})).json()).toMatchObject({mirror_pending:true,operation:{state:'succeeded'}});
  rpc.mockResolvedValueOnce({...receipt,operation:{...receipt.operation,id:'later',state:'testing'}}).mockResolvedValueOnce({agent_id:'a',agent:{agent_id:'a',default_model:'new',display_name:'wrong'}});
  const result=await setup({action:'status'});
  expect(result.body).not.toContain('changed_agents');
  expect(db.prepare("SELECT default_model,display_name,profile_version FROM agent_profiles WHERE agent_id='a'").get()).toEqual({default_model:'new',display_name:'Agent',profile_version:4});
});

it('keeps mixed clients working, then fences plaintext writes without blocking ordinary status', async () => {
  const {app,headers,owner} = await fixture();
  app.im.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('mine',?,'Laptop','online')").run(owner);
  const rpc=vi.spyOn(app.im.gateway,'request').mockResolvedValue({revision:'r',models:[]});
  const post=(payload:object,suffix='')=>app.inject({method:'POST',headers,url:'/im/v1/nodes/mine/setup'+suffix,payload});
  const plain={action:'discover',protocol:'openai-responses',base_url:'https://fixture.invalid',api_key:'fixture-key'};
  try {
    vi.stubEnv('IM_NODE_SECRET_POLICY','compatible');
    expect((await post(plain)).statusCode).toBe(200);
    expect((await app.inject({method:'GET',headers,url:'/im/v1/auth/config'})).json().node_secret_policy).toBe('compatible');
    vi.stubEnv('IM_NODE_SECRET_POLICY','sealed-only');
    rpc.mockClear();
    expect((await post(plain)).statusCode).toBe(409);
    expect((await post({input:plain,submission:{}},'/sealed')).statusCode).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
    expect((await post({action:'status'})).statusCode).toBe(200);
  } finally {vi.unstubAllEnvs();}
});
