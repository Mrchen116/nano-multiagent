import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { discoverNative } from '../../../scripts/contract-inventory/native.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

it('locates both Swift member actions, session modes, the desktop router, IPC, host bridges and the install command', () => {
  const host = 'apps/desktop/src/host_server.rs';
  const hostFiles = [host, ...globSync('apps/desktop/src/host_server/*.rs', {cwd: root}).map(file => file.replaceAll('\\', '/'))];
  const routes = 'apps/desktop/src/generated_desktop_http.rs';
  const tray = 'apps/desktop/src/tray.rs';
  const updater = 'apps/desktop/src/updater/online.rs';
  const installer = 'apps/im-server/assets/install.sh';
  const desktopNode = 'apps/desktop/src/local_node.rs';
  const tunnel = 'scripts/prod_tunnel.py';
  const build = 'scripts/build-desktop-windows.ps1';
  const member = 'src/IM/ios/NanoIM/Features/Me/SettingsModels.swift';
  const auth = 'src/IM/ios/NanoIM/Client/Session.swift';
  const bridge = 'src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift';
  const rows = discoverNative(root, [...hostFiles, routes, tray, updater, desktopNode, installer, member, auth, bridge, tunnel, build]);
  for (const [file, boundary, operation, marker] of [
    [member, 'im-http', 'POST /im/v1/company/members/{param}/approve', 'approve ?'],
    [member, 'im-http', 'POST /im/v1/company/members/{param}/suspend', 'approve ?'],
    [auth, 'im-http', 'POST /im/v1/auth/login', 'authRequest'],
    [auth, 'im-http', 'POST /im/v1/auth/register', 'authRequest'],
    [routes, 'desktop-http', 'PUT /desktop/v1/updater/preferences', '.route('],
    [routes, 'desktop-http', 'ANY /im/*path', '.route('],
    [tray, 'desktop-http', 'GET /desktop/bootstrap', 'desktop_http::BOOTSTRAP.path'],
    [updater, 'im-http', 'POST /im/v1/nodes/:node_id/update', 'desktop_http::NODE_UPDATE'],
    ['apps/desktop/src/host_server/auth_routes.rs', 'im-http', 'POST /im/v1/auth/login', 'desktop_http::AUTH_LOGIN'],
    ['apps/desktop/src/host_server/node_admin.rs', 'desktop-local-cli', 'local-admin browser', 'invoke_local_admin'],
    ['apps/desktop/src/host_server/local_bridge.rs', 'desktop-local-ipc', 'local.ping', 'write_local_bridge'],
    ['apps/desktop/src/host_server/local_bridge.rs', 'desktop-local-ipc', 'local.inspect', 'call_local_bridge_rpc'],
    ['apps/desktop/src/host_server/node_lifecycle.rs', 'desktop-local-cli', 'local-admin inspect supervision', 'run_local_admin_sync'],
    ['apps/desktop/src/host_server/boot_context.rs', 'host-bridge', '__CREWDEN_DESKTOP__', '<script>'],
    [bridge, 'host-bridge', 'intelligentUI', 'addScriptMessageHandler'],
    [installer, 'im-http', 'GET /install/manifest.json', 'fetch'],
    [installer, 'script-http', 'GET <dynamic: "$NANO_DOWNLOAD_URL">', 'fetch_package'],
    [build, 'external-http', 'GET https://go.microsoft.com/fwlink/p/', "Checked 'curl.exe'"],
    [tunnel, 'script-http', 'GET <dynamic: PUBLIC_URL>', 'httpx.get'],
  ]) {
    const row = rows.find(item => item.file === file && item.boundary === boundary && item.operation === operation);
    expect(row, file + ' ' + operation).toBeDefined();
    expect(readFileSync(join(root, file), 'utf8').split('\n')[row!.line - 1]).toContain(marker);
  }
  expect(rows.some(row => hostFiles.includes(row.file) && row.role === 'provider' && row.operation === 'GET /im/v1/auth/me')).toBe(false);
});

it('finds new callers and chained methods while keeping helpers unresolved and test fixtures out', () => {
  const directory = mkdtempSync(join(tmpdir(), 'native-inventory-'));
  try {
    writeFileSync(join(directory, 'routes.rs'), [
      '#[cfg(test)] mod harness { fn f() { app.route("/test", get(fake)); } }',
      '// app.route("/comment", get(fake))',
      'fn router() {',
      '  app.route(',
      '    "/new", get(read).post(write)',
      '  ).route(prefix, dispatch());',
      '}',
    ].join('\n'));
    writeFileSync(join(directory, 'client.swift'), [
      'func fetch(client: IMClient, path: String) async throws {',
      '  try await client.get(path)',
      '  try await client.send(',
      '    "/im/v1/temporary", method: "PUT", body: Empty())',
      '}',
    ].join('\n'));
    writeFileSync(join(directory, 'release.sh'), [
      '# curl --request DELETE "$IM_ORIGIN/im/v1/fake"',
      'curl -fsS --request PUT \\',
      '  "$IM_ORIGIN/im/v1/temporary"',
    ].join('\n'));
    const observations = discoverNative(directory, ['routes.rs', 'client.swift', 'release.sh', 'tests/fixture.rs', 'test_api.py']);
    expect(observations.map(row => [row.file, row.line, row.operation])).toEqual([
      ['routes.rs', 4, 'GET /new'], ['routes.rs', 4, 'POST /new'], ['routes.rs', 6, '<dynamic: dispatch()> <dynamic: prefix>'],
      ['client.swift', 2, 'GET <dynamic: path>'], ['client.swift', 3, 'PUT /im/v1/temporary'],
      ['release.sh', 2, 'PUT /im/v1/temporary'],
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
