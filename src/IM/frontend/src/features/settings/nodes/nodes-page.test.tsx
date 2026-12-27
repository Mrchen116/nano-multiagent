import userEvent from "@testing-library/user-event";
import { screen, within, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../../app/router";
import { renderRouter } from "../../../test/render-router";
import { settingsNode } from "../../../test/agent-settings-fixtures";

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

afterEach(() => fetchMock.mockReset());

describe("nodes page", () => {
  it("offers an offline Windows computer a native reconnect on its own platform", async () => {
    const node = {node_id:"win",node_name:"Studio",owner_id:"owner-1",status:"offline",agent_count:0,alias:null,relay_enabled:true,reporting_enabled:true,last_error:null,last_heartbeat_at:"",version:"1.2.3",
      update:{installation:"managed",current:{kind:"managed",version:"1.2.3",platform:"win32-x64"},available:false,operation:null,target:null,reason:"offline",install_command:""}};
    const windows = {connect_url:"crewden://connect?origin=https%3A%2F%2Fim.example",download_url:"https://example.test/setup.exe"};
    fetchMock.mockImplementation(async input => {
      if (String(input).split("?")[0] === "/im/v1/nodes") return jsonResponse([node]);
      if (input === "/im/v1/onboarding") return jsonResponse({nodes:[node],agents:[],install:{available:false,origin:"https://im.example",command:"",script_url:"",windows_x64:windows}});
      return jsonResponse({items:[]});
    });
    renderRouter({routes:appRoutes,initialEntries:["/settings/nodes"]});
    await userEvent.click(await screen.findByRole("button",{name:"Reconnect this node"}));
    const drawer = within(screen.getByRole("dialog"));
    expect(await drawer.findByRole("link",{name:"Open Crewden to connect"})).toHaveAttribute("href",windows.connect_url);
    expect(drawer.getByRole("link",{name:"Download again"})).toHaveAttribute("href",windows.download_url);
    expect(drawer.queryByText(/run this command/i)).toBeNull();
  });
  it("offers creation only on online nodes and saves an alias through the node API", async () => {
    const user = userEvent.setup();
    const nodes: import("../im-settings-api").NodeSettingsProfile[] = [
      settingsNode({
        node_id: "node-app-01",
        node_name: "node-app-01",
        agent_count: 4,
        version: "1.8.2",
      }),
      settingsNode({
        node_id: "node-app-02",
        node_name: "node-app-02",
        status: "offline",
        last_heartbeat_at: "2026-03-13T09:00:00Z",
        agent_count: 1,
        version: "1.8.2",
        last_error: "gateway disconnected",
      })
    ];
    const patchedNode = { ...nodes[0], alias: "node-app-01-prod" };
    let patchCall: RequestInit | undefined;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/im/v1/nodes/node-app-01/config" && init?.method === "PATCH") {
        patchCall = init;
        nodes[0] = patchedNode;
        return Promise.resolve(jsonResponse(patchedNode));
      }
      if (url.split("?")[0] === "/im/v1/nodes") return Promise.resolve(jsonResponse(nodes));
      if (url === "/im/v1/agents") return Promise.resolve(jsonResponse({ items: [] }));
      if (url === "/im/v1/sync?view=cursor") return Promise.resolve(jsonResponse({ items: [], max_event_id: 0 }));
      if (url === "/im/v1/conversations") return Promise.resolve(jsonResponse({ items: [] }));
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });

    await user.click(await screen.findByRole("button", { name: "View node-app-01 details" }));
    expect(await screen.findByRole("link", { name: "Create assistant" })).toHaveAttribute(
      "href",
      "/settings/nodes/node-app-01/agents/new"
    );
    expect(screen.queryByTestId("nodes-card-new-agent-node-app-02")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Rename" }));
    const alias = await screen.findByLabelText("Node name");
    await user.clear(alias);
    await user.type(alias, "node-app-01-prod");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() => expect(screen.getByRole("heading", { name: "node-app-01-prod" })).toBeInTheDocument());
    expect(JSON.parse(String(patchCall?.body))).toEqual({
      alias: "node-app-01-prod",
      relay_enabled: true,
      reporting_enabled: true
    });
  });
});

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

it('keeps an alias draft after rejected saving and changes the list only on success', async () => {
  const user = userEvent.setup();
  let reject = true;
  let node = { node_id: 'rename-pc', owner_id: 'user-1', node_name: 'Study computer', alias: null as string | null,
    status: 'online', last_heartbeat_at: '', version: '1.0.0', agent_count: 0, relay_enabled: true, reporting_enabled: true, last_error: null };
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/im/v1/nodes/rename-pc/capabilities') return Promise.resolve(jsonResponse({
      node_id:node.node_id, skills:[],tools:[],models:[],features:[],fixed_tools:[],inherited_approval_rules:null,platform_default_model:null,
    }));
    if (url === '/im/v1/nodes/rename-pc/config' && init?.method === 'PATCH') {
      if (reject) return Promise.resolve(new Response(JSON.stringify({ detail: 'gateway unreachable' }), { status: 503 }));
      node = { ...node, alias: JSON.parse(String(init.body)).alias }; return Promise.resolve(jsonResponse(node));
    }
    if (url.split("?")[0] === '/im/v1/nodes') return Promise.resolve(jsonResponse([node]));
    if (url === '/im/v1/onboarding') return Promise.resolve(jsonResponse({nodes:[],agents:[],install:{available:false,command:'',origin:'https://my-im.example',script_url:''}}));
    return Promise.resolve(jsonResponse({ items: [], max_event_id: 0 }));
  });
  renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes'] });
  await user.click(await screen.findByRole('button', { name: 'View Study computer details' }));
  await user.click(screen.getByRole('button', { name: 'Rename' }));
  await user.clear(screen.getByLabelText('Node name'));
  await user.click(screen.getByRole('button', { name: 'Save name' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/Enter a node name/);
  await user.type(screen.getByLabelText('Node name'), 'Work computer');
  await user.click(screen.getByRole('button', { name: 'Save name' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Your name is kept/);
  expect(screen.getByLabelText('Node name')).toHaveValue('Work computer');
  expect(screen.getByRole('heading', { name: 'Study computer' })).toBeInTheDocument();
  reject = false;
  await user.click(screen.getByRole('button', { name: 'Save name' }));
  expect(await screen.findByRole('heading', { name: 'Work computer' })).toBeInTheDocument();
  await user.click(screen.getByTestId('node-detail-back'));
  expect(await screen.findByRole('heading', { name: 'Work computer' })).toBeVisible();
});

it('copies this service installation command and exposes manual copy when clipboard fails', async () => {
  const user = userEvent.setup();
  const command = 'curl -fsSL https://my-im.example/install.sh | sh';
  fetchMock.mockImplementation(input => {
    if (String(input).split("?")[0] === '/im/v1/nodes') return Promise.resolve(jsonResponse([]));
    if (String(input) === '/im/v1/onboarding') return Promise.resolve(jsonResponse({nodes:[],agents:[],install:{available:true,command,origin:'https://my-im.example',script_url:'https://my-im.example/install.sh'}}));
    return Promise.resolve(jsonResponse({ items: [], max_event_id: 0 }));
  });
  renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes'] });
  await user.click((await screen.findAllByRole('button', { name: 'Connect node' }))[0]);
  await user.click(await screen.findByRole('button', { name: 'Install manually' }));
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  await user.click(screen.getByRole('button', { name: 'Copy command' }));
  expect(copy).toHaveBeenCalledWith(command);
  expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
  copy.mockRejectedValue(new Error('Permission denied'));
  await user.click(screen.getByRole('button', { name: 'Ask a local agent' }));
  await user.click(screen.getByRole('button', { name: 'Copy instructions' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/copy it manually/);
  expect(screen.getByText(/https:\/\/my-im.example/, { selector: 'code' })).toBeVisible();
});

it('explains exact missing architecture when recovery drawer opens for an unpublished same-OS headless arch', async () => {
  const user = userEvent.setup();
  const armNode = {
    node_id: 'linux-arm-1',
    owner_id: 'user-1',
    node_name: 'ARM Server',
    alias: null as string | null,
    status: 'offline',
    last_heartbeat_at: '',
    version: '0.2.0',
    agent_count: 0,
    relay_enabled: true,
    reporting_enabled: true,
    last_error: null,
    update: {
      installation: 'managed',
      current: { kind: 'managed', version: '0.2.0', platform: 'headless-linux-arm64' },
      target: null,
      available: false,
      reason: 'recovery_required',
      install_command: '',
      operation: {
        id: 'op-1',
        request_id: 'req-1',
        node_id: 'linux-arm-1',
        owner_id: 'user-1',
        node_epoch: 1,
        target: {
          version: '0.2.1',
          sha256: 'a'.repeat(64),
          size: 512,
          node_major: 24,
          pnpm_version: '11.7.0',
          updater_protocol: 1,
          data_epoch: 1,
          platform: 'headless-linux-arm64',
          package: 'headless-linux-arm64.json',
          download_url: 'http://10.0.0.5:8011/downloads/v0.2.1/headless-linux-arm64.json',
        },
        state: 'recovery_required',
        cancel_requested: false,
        relay_gated: true,
        updated_at: '2026-12-26T00:00:00Z',
      },
    },
  };
  fetchMock.mockImplementation(input => {
    const url = String(input);
    if (url.split('?')[0] === '/im/v1/nodes') return Promise.resolve(jsonResponse([armNode]));
    if (url === '/im/v1/onboarding') {
      return Promise.resolve(jsonResponse({
        nodes: [armNode],
        agents: [],
        install: {
          available: true,
          command: 'curl -fsSL http://10.0.0.5:8011/install.sh | bash',
          origin: 'http://10.0.0.5:8011',
          script_url: 'http://10.0.0.5:8011/install.sh',
          origin_status: 'allowed',
          release_source: 'private',
          headless_unix: { mode: 'offline', platforms: ['headless-linux-x64'] },
          desktop_darwin_arm64: null,
          desktop_win32_x64: null,
        },
      }));
    }
    return Promise.resolve(jsonResponse({ items: [], max_event_id: 0 }));
  });
  renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes'] });
  const recoveryBtn = await screen.findByRole('button', { name: /Recovery instructions|查看恢复步骤|View recovery/i });
  await user.click(recoveryBtn);
  expect(await screen.findByText(/Linux arm64.*Linux x64/i)).toBeVisible();
});

it('redirects /settings/nodes?node=<id> to full-width detail page, links assistants, suppresses routine update noise on list, and handles unknown nodeId gracefully', async () => {
  const onlineNode = {
    ...settingsNode({ node_id: 'n-clean', node_name: 'Mac Studio', agent_count: 1, version: '2.14.0' }),
    update: {
      installation: 'source' as const,
      current: { kind: 'source' as const, version: '2.14.0', platform: 'headless-darwin-arm64' },
      target: null,
      available: false,
      operation: null,
      reason: 'source' as const,
      install_command: '',
    },
  };
  fetchMock.mockImplementation((input) => {
    const url = String(input);
    if (url.split('?')[0] === '/im/v1/nodes') return Promise.resolve(jsonResponse([onlineNode]));
    if (url === '/im/v1/onboarding') {
      return Promise.resolve(jsonResponse({
        nodes: [{ node_id: 'n-clean', node_name: 'Mac Studio', alias: null, status: 'online' }],
        agents: [{ agent_id: 'ag-1', node_id: 'n-clean', display_name: 'Alpha Assistant', default_model: null, workspace_root: null, work_mode: 'global' }],
        install: { available: false, command: '', origin: '', script_url: '' },
      }));
    }
    if (url === '/im/v1/nodes/n-clean/capabilities') {
      return Promise.resolve(jsonResponse({
        node_id: 'n-clean', skills: [], tools: [], models: [], features: [], fixed_tools: [], inherited_approval_rules: null, platform_default_model: null,
      }));
    }
    return Promise.resolve(jsonResponse({ items: [], max_event_id: 0 }));
  });

  // 1. Routine source-mode update band is suppressed on directory list.
  const listView = renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes'] });
  expect(await screen.findByRole('heading', { name: 'Mac Studio' })).toBeInTheDocument();
  expect(screen.queryByTestId('node-update-n-clean')).toBeNull();
  listView.unmount();

  // 2. ?node=n-clean redirects to full-width detail subpage with clickable assistant link.
  const detailView = renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes?node=n-clean'] });
  expect(await screen.findByTestId('node-detail-page')).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: /Alpha Assistant/ })).toHaveAttribute('href', '/settings/agents/ag-1');
  detailView.unmount();

  // 3. ?pair_browser=<offlineId> stays on the directory list without opening detail.
  const offlinePairNode = settingsNode({ node_id: 'n-off', node_name: 'Offline Node', status: 'offline' });
  fetchMock.mockImplementation((input) => {
    const url = String(input);
    if (url.split('?')[0] === '/im/v1/nodes') return Promise.resolve(jsonResponse([onlineNode, offlinePairNode]));
    return Promise.resolve(jsonResponse({ items: [], max_event_id: 0 }));
  });
  const offlinePairView = renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes?pair_browser=n-off'] });
  expect(await screen.findByTestId('nodes-directory-card')).toBeInTheDocument();
  expect(screen.queryByTestId('node-detail-page')).toBeNull();
  offlinePairView.unmount();

  // 4. Unknown nodeId renders clean not-found card with back link.
  renderRouter({ routes: appRoutes, initialEntries: ['/settings/nodes/does-not-exist'] });
  expect(await screen.findByTestId('node-not-found')).toBeInTheDocument();
  expect(screen.getByTestId('node-detail-back')).toHaveAttribute('href', '/settings/nodes');
});
