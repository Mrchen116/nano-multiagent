import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopWindowEvents } from '@nano/product-contracts/window-bridge';
import { createTestQueryClient, withDataRouter } from '../test/query-providers';
import { TEST_AUTH_USER } from '../test/render-router';
import { AuthRecoveryScreen } from '../features/auth/auth-recovery-screen';
import { useAuthStore } from '../features/auth/auth-store';
import { setLanguage } from '../i18n';
import { UserMenu } from '../app/shell/user-menu';
import { UserStreamConnectionNotice } from '../realtime/user-stream/connection-notice';
import { setDesktopBootContextForTest } from './desktop-context';
import { DesktopServerBar } from './desktop-server-bar';
import { DesktopNetworkProxyHost, openDesktopNetworkProxyDialog } from './desktop-network-proxy-dialog';
import type { DesktopNetworkProxySnapshot } from './desktop-api';

function makeSnapshot(overrides: Partial<DesktopNetworkProxySnapshot> = {}): DesktopNetworkProxySnapshot {
  return {
    revision: 1,
    mode: 'system',
    manual: {
      url: '',
      no_proxy: 'localhost,127.0.0.1,::1',
      has_password: false,
    },
    system_observed: {
      enabled: true,
      http_url: 'http://127.0.0.1:7890',
      https_url: 'http://127.0.0.1:7890',
      socks_url: 'socks5://127.0.0.1:7891',
      bypass_list: '127.0.0.1,localhost,*.local',
      pac_detected: false,
      active_origin: 'http://127.0.0.1:7890',
      has_saved_password: false,
    },
    effective: {
      route: 'system_proxy',
      display_url: 'http://127.0.0.1:7890',
      protocol: 'http',
    },
    auth_required: null,
    ...overrides,
  };
}

describe('Desktop unified network proxy multi-entry UI & 407 recovery', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage('zh');
    useAuthStore.setState({ user: null, accessToken: null, hydrated: true });
    setDesktopBootContextForTest({
      platform: 'darwin-arm64',
      imOrigin: 'https://im.example.com',
      contextEpoch: 1,
      workspaceMode: 'remote',
      soloAvailable: true,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setDesktopBootContextForTest(undefined);
  });

  it('keeps proxy hidden on healthy collapsed DesktopServerBar, exposes it inside expanded Switch Server and AuthRecoveryScreen, and displays PAC warning and leaving-manual clear notice', async () => {
    let snapshot = makeSnapshot({
      mode: 'manual',
      manual: {
        url: 'socks5://127.0.0.1:7891',
        no_proxy: 'localhost,127.0.0.1,::1',
        username: 'alice',
        has_password: true,
      },
      system_observed: {
        enabled: true,
        http_url: 'http://127.0.0.1:7890',
        https_url: 'http://127.0.0.1:7890',
        socks_url: null,
        bypass_list: 'localhost',
        pac_detected: true,
        active_origin: 'http://127.0.0.1:7890',
        has_saved_password: false,
      },
      effective: {
        route: 'manual_proxy',
        display_url: 'socks5://127.0.0.1:7891',
        protocol: 'socks5',
      },
    });
    const putBodies: unknown[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/desktop/v1/context') {
        return Response.json({
          im_origin: 'https://im.example.com',
          context_epoch: 1,
          platform: 'darwin-arm64',
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: '/tmp/host.log',
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: 'remote',
          storage_key: 'https://im.example.com',
          solo_available: true,
          solo_startup_state: 'ready',
          solo_startup_error: null,
          last_remote_im_origin: 'https://im.example.com',
          network_proxy_effective: {
            mode: snapshot.mode,
            route: snapshot.effective.route,
            display_url: snapshot.effective.display_url,
          },
          network_proxy_auth_required: null,
        });
      }
      if (url === '/desktop/v1/network-proxy') {
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body ?? '{}'));
          putBodies.push(body);
          snapshot = makeSnapshot({
            revision: snapshot.revision + 1,
            mode: body.mode,
            manual: { ...snapshot.manual, has_password: body.mode === 'manual' ? snapshot.manual.has_password : false },
            system_observed: snapshot.system_observed,
            effective:
              body.mode === 'system'
                ? { route: 'system_proxy', display_url: 'http://127.0.0.1:7890', protocol: 'http' }
                : { route: 'direct', display_url: null, protocol: null },
          });
          return Response.json(snapshot);
        }
        return Response.json(snapshot);
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    const router = createMemoryRouter([
      {
        path: '/login',
        element: (
          <>
            <DesktopNetworkProxyHost />
            <DesktopServerBar />
          </>
        ),
      },
    ], { initialEntries: ['/login'] });

    const user = userEvent.setup();
    const firstView = render(withDataRouter(createTestQueryClient(), router));

    // 1. Healthy collapsed DesktopServerBar does NOT clutter login with a standalone proxy button.
    expect(screen.queryByTestId('desktop-server-bar-proxy-btn')).toBeNull();

    // Expanding「切换服务」exposes the subtle「网络代理」button while signed out.
    await user.click(screen.getByRole('button', { name: '切换服务' }));
    await user.click(screen.getByTestId('desktop-server-bar-proxy-btn'));
    expect(await screen.findByTestId('desktop-network-proxy-dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('desktop-network-proxy-status')).toHaveTextContent('socks5://127.0.0.1:7891');

    // Switching from Manual (with saved password) to System displays leaving-manual clear notice and PAC warning.
    await user.click(screen.getByTestId('desktop-proxy-mode-system'));
    expect(screen.getByTestId('desktop-proxy-leave-manual-note')).toHaveTextContent('清除');
    expect(screen.getByTestId('desktop-proxy-pac-warning')).toHaveTextContent('PAC');

    await user.click(screen.getByTestId('desktop-network-proxy-save-btn'));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toEqual({ expected_revision: 1, mode: 'system' });
    expect(screen.getByTestId('desktop-network-proxy-status')).toHaveTextContent('http://127.0.0.1:7890');

    // Close dialog; AuthRecoveryScreen exposes the proxy shortcut immediately on connection failure.
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('desktop-network-proxy-dialog')).toBeNull());
    firstView.unmount();

    const recoveryRouter = createMemoryRouter([
      {
        path: '/login',
        element: (
          <>
            <DesktopNetworkProxyHost />
            <AuthRecoveryScreen onRetry={() => undefined} />
          </>
        ),
      },
    ], { initialEntries: ['/login'] });
    render(withDataRouter(createTestQueryClient(), recoveryRouter));
    await user.click(screen.getByTestId('desktop-server-bar-proxy-btn'));
    expect(await screen.findByTestId('desktop-network-proxy-dialog')).toBeInTheDocument();
  });

  it('shows non-blocking 407 auth banner on context update and clears after submitting system_auth credentials', async () => {
    let authRequired: { source: 'system'; proxy_url: string; realm: string | null } | null = null;
    let snapshot = makeSnapshot();
    const putBodies: unknown[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/desktop/v1/context') {
        return Response.json({
          im_origin: 'https://im.example.com',
          context_epoch: 1,
          platform: 'darwin-arm64',
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: '/tmp/host.log',
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: 'remote',
          storage_key: 'https://im.example.com',
          solo_available: true,
          solo_startup_state: 'ready',
          solo_startup_error: null,
          last_remote_im_origin: 'https://im.example.com',
          network_proxy_effective: {
            mode: 'system',
            route: 'system_proxy',
            display_url: 'http://127.0.0.1:7890',
          },
          network_proxy_auth_required: authRequired,
        });
      }
      if (url === '/desktop/v1/network-proxy') {
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body ?? '{}'));
          putBodies.push(body);
          authRequired = null;
          snapshot = makeSnapshot({
            revision: snapshot.revision + 1,
            system_observed: {
              ...snapshot.system_observed,
              saved_username: body.system_auth?.username,
              has_saved_password: Boolean(body.system_auth?.password),
            },
            auth_required: null,
          });
          return Response.json(snapshot);
        }
        return Response.json(snapshot);
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    const router = createMemoryRouter([{ path: '/', element: <DesktopNetworkProxyHost /> }]);
    const user = userEvent.setup();
    const firstView = render(withDataRouter(createTestQueryClient(), router));

    expect(screen.queryByTestId('desktop-proxy-auth-banner')).toBeNull();

    // Host detects upstream 407 and pushes crewden:context event.
    authRequired = { source: 'system', proxy_url: 'http://127.0.0.1:7890', realm: 'CorpProxy' };
    snapshot = makeSnapshot({
      auth_required: {
        source: 'system',
        proxy_url: 'http://127.0.0.1:7890',
        realm: 'CorpProxy',
        detected_at_ms: 1700000000000,
      },
    });
    act(() => {
      window.dispatchEvent(new CustomEvent(desktopWindowEvents.context));
    });

    const banner = await screen.findByTestId('desktop-proxy-auth-banner');
    expect(banner).toHaveTextContent('http://127.0.0.1:7890');

    await user.click(screen.getByTestId('desktop-proxy-auth-banner-btn'));
    expect(await screen.findByTestId('desktop-network-proxy-auth-alert')).toHaveTextContent('CorpProxy');
    await user.type(screen.getByLabelText('代理账号'), 'corp_user');
    await user.type(screen.getByLabelText('代理密码'), 's3cr3t!');
    await user.click(screen.getByTestId('desktop-network-proxy-save-btn'));

    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toEqual({
      expected_revision: 1,
      mode: 'system',
      system_auth: {
        proxy_url: 'http://127.0.0.1:7890',
        username: 'corp_user',
        password: 's3cr3t!',
      },
    });
    await waitFor(() => expect(screen.queryByTestId('desktop-network-proxy-dialog')).toBeNull());
    expect(screen.queryByTestId('desktop-proxy-auth-banner')).toBeNull();
  });

  it('keeps Network proxy out of UserMenu on Desktop and exposes it on UserStreamConnectionNotice only on Desktop, never on Web', async () => {
    useAuthStore.setState({
      user: TEST_AUTH_USER,
      accessToken: 'tok',
      hydrated: true,
      sessionMode: 'offline_cached',
      offlineRecovering: true,
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/desktop/v1/network-proxy') return Response.json(makeSnapshot());
      if (url === '/desktop/v1/context') {
        return Response.json({
          im_origin: 'https://im.example.com',
          context_epoch: 1,
          platform: 'darwin-arm64',
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: '/tmp/host.log',
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: 'remote',
          storage_key: 'https://im.example.com',
          solo_available: true,
          solo_startup_state: 'ready',
          solo_startup_error: null,
          last_remote_im_origin: 'https://im.example.com',
        });
      }
      if (url === '/desktop/v1/lan/status') {
        return Response.json({
          role: 'none', version: 0, previous_origin: null, current_origin: null, pending: false, error: null, node_running: false,
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const router = createMemoryRouter([
      {
        path: '/',
        element: (
          <>
            <DesktopNetworkProxyHost />
            <UserStreamConnectionNotice />
            <UserMenu />
          </>
        ),
      },
    ]);
    const user = userEvent.setup();
    const view = render(withDataRouter(createTestQueryClient(), router));

    expect(screen.getByTestId('connection-notice-proxy-btn')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: TEST_AUTH_USER.display_name || TEST_AUTH_USER.username }));
    expect(screen.queryByTestId('user-menu-network-proxy')).toBeNull();
    await user.click(screen.getByTestId('connection-notice-proxy-btn'));
    expect(await screen.findByTestId('desktop-network-proxy-dialog')).toBeInTheDocument();
    view.unmount();

    // On Web (non-Desktop), neither UserMenu nor ConnectionNotice renders the Desktop network proxy button.
    setDesktopBootContextForTest(null);
    const webRouter = createMemoryRouter([
      {
        path: '/',
        element: (
          <>
            <DesktopNetworkProxyHost />
            <UserStreamConnectionNotice />
            <UserMenu />
          </>
        ),
      },
    ]);
    render(withDataRouter(createTestQueryClient(), webRouter));
    expect(screen.queryByTestId('connection-notice-proxy-btn')).toBeNull();
    await user.click(screen.getByRole('button', { name: TEST_AUTH_USER.display_name || TEST_AUTH_USER.username }));
    expect(screen.queryByTestId('user-menu-network-proxy')).toBeNull();
  });

  it('re-hydrates untouched form cleanly when stale cache is replaced by fresher refetch, and handles 409 proxy_conflict with working reload button', async () => {
    const staleSnap = makeSnapshot({ revision: 1, mode: 'system' });
    const freshSnap = makeSnapshot({
      revision: 2,
      mode: 'direct',
      effective: { route: 'direct', display_url: null, protocol: null },
    });
    const conflictFreshSnap = makeSnapshot({
      revision: 3,
      mode: 'manual',
      manual: { url: 'http://127.0.0.1:8888', no_proxy: 'localhost,127.0.0.1,::1', has_password: false },
      effective: { route: 'manual_proxy', display_url: 'http://127.0.0.1:8888', protocol: 'http' },
    });

    let getCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/desktop/v1/context') {
        return Response.json({
          im_origin: 'https://im.example.com',
          context_epoch: 1,
          platform: 'darwin-arm64',
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: '/tmp/host.log',
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: 'remote',
          storage_key: 'https://im.example.com',
          solo_available: true,
          solo_startup_state: 'ready',
          solo_startup_error: null,
          last_remote_im_origin: 'https://im.example.com',
        });
      }
      if (url === '/desktop/v1/network-proxy') {
        if (init?.method === 'PUT') {
          return Response.json(
            {
              code: 'proxy_conflict',
              error_code: 'proxy_conflict',
              detail: 'Network proxy settings changed in another window. Reload and retry.',
            },
            { status: 409 },
          );
        }
        getCount += 1;
        return Response.json(getCount === 1 ? freshSnap : conflictFreshSnap);
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    const qc = createTestQueryClient();
    // Pre-populate stale cached snapshot (rev 1, mode=system) before opening dialog!
    qc.setQueryData(['desktop', 'network-proxy'], staleSnap);

    const router = createMemoryRouter([{ path: '/', element: <DesktopNetworkProxyHost /> }]);
    const user = userEvent.setup();
    render(withDataRouter(qc, router));

    act(() => {
      openDesktopNetworkProxyDialog();
    });
    expect(await screen.findByTestId('desktop-network-proxy-dialog')).toBeInTheDocument();

    // Fresh refetch (rev 2, mode=direct) MUST re-hydrate the untouched form to direct with Save disabled!
    await waitFor(() => {
      expect(screen.getByTestId('desktop-proxy-mode-direct')).toHaveAttribute('aria-checked', 'true');
    });
    expect(screen.getByTestId('desktop-network-proxy-save-btn')).toBeDisabled();

    // Now switch to system and hit 409 proxy_conflict -> shows localized Chinese alert AND Reload latest button!
    await user.click(screen.getByTestId('desktop-proxy-mode-system'));
    await user.click(screen.getByTestId('desktop-network-proxy-save-btn'));
    expect(await screen.findByTestId('desktop-network-proxy-save-error')).toHaveTextContent('刚刚在其他位置更新');
    const reloadBtn = screen.getByRole('button', { name: '加载最新配置' });
    await user.click(reloadBtn);

    // Reloading pulls rev 3 (manual http://127.0.0.1:8888) and clears conflict error!
    await waitFor(() => {
      expect(screen.getByTestId('desktop-proxy-mode-manual')).toHaveAttribute('aria-checked', 'true');
    });
    expect(screen.getByLabelText('代理地址')).toHaveValue('http://127.0.0.1:8888');
    expect(screen.queryByTestId('desktop-network-proxy-save-error')).toBeNull();
  });
});
