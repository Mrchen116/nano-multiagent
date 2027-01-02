import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../features/auth/auth-store";
import { NodeDetailPage } from "../features/settings/nodes/node-detail-page";
import { NodesPage } from "../features/settings/nodes/nodes-page";
import { setLanguage } from "../i18n";
import { createTestQueryClient } from "../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../test/render-router";
import { setDesktopBootContextForTest } from "./desktop-context";
import { DesktopLocalComputerCard } from "./desktop-local-computer-card";
import { shouldUpgradeStatusSnapshotToDetail } from "./desktop-local-node-helpers";
import {
  LOCAL_NODE_IDLE_POLL_MS,
  LOCAL_NODE_ONLINE_POLL_MS,
  localNodePollIntervalMs,
} from "./use-desktop-local-node";

function makeContextPayload() {
  return {
    im_origin: "https://im.example.com",
    context_epoch: 1,
    platform: "darwin-arm64",
    seed_ready: true,
    seed_error: null,
    seed_error_guidance: null,
    host_log_path: "/tmp/host.log",
    pending_server_switch: null,
    deep_link_error: null,
    workspace_mode: "remote",
    storage_key: "https://im.example.com",
    solo_available: false,
    solo_startup_state: "ready",
    solo_startup_error: null,
    last_remote_im_origin: "https://im.example.com",
    local_node_error: null,
  };
}

function makeInspectPayload(
  params: URLSearchParams,
  ownership: "managed_online" | "managed_stopped" = "managed_online",
  options?: { customAcp?: boolean },
) {
  const includeLogs = params.get("include_logs") !== "false";
  const includeBrowser = params.get("include_browser") !== "false";
  const includeWorkers = params.get("include_workers") !== "false";
  const running = ownership === "managed_online";
  const customAcpWorkers = options?.customAcp
    ? [
        {
          runtime: "acp:codeagent",
          display_name: "CodeAgent",
          source: "custom_acp",
          available: true,
          resolved_path: "/opt/codeagent/codeagentcli",
          detail: "已检测到 · /opt/codeagent/codeagentcli",
          model_probe_status: "cached",
          default_model: "codeagent-default-model",
          models: Array.from({ length: 17 }, (_, index) => ({
            id: `codeagent-model-${index}`,
            display_name: `CodeAgent Model ${index}`,
          })),
          acp: {
            command: "codeagentcli",
            args: [],
            mode: "auto",
            env_keys: [],
            available_modes: [{ id: "auto", name: "Auto" }],
            default_mode: "auto",
          },
        },
      ]
    : [];
  return {
    ownership,
    node_name: "Studio Mac",
    node_id: "node-local-1",
    owner_id: TEST_AUTH_USER.owner_id,
    desktop_managed: true,
    running,
    ready: running,
    connected: running,
    active_tasks: 0,
    version: "1.2.3",
    autostart: true,
    worker_runtime: "dsh",
    worker_runtimes: options?.customAcp ? ["dsh", "acp:codeagent"] : ["dsh"],
    ...(includeWorkers
      ? {
          workers: [
            {
              runtime: "dsh",
              available: true,
              resolved_path: "/usr/bin/node",
              detail: "ready",
              model_probe_status: "ready",
              default_model: "deepseek:deepseek-chat",
              models: [{ id: "deepseek:deepseek-chat", display_name: "DeepSeek Chat", is_default: true }],
            },
            ...customAcpWorkers,
          ],
        }
      : {}),
    ...(includeBrowser
      ? {
          browser: {
            supported: true,
            state: "not_paired",
            chrome_installed: true,
            chrome_running: false,
            chrome_version_ok: true,
            selected_profile: "Default",
            extension_installed: false,
            profiles: [{ profile: "Default", extension_installed: false }],
          },
        }
      : {}),
    environment: [],
    agents: [],
    logs: includeLogs ? ["[gateway] live diagnostic log line"] : [],
  };
}

/** Fetch mock for the local-node Pages route: records inspect URLs and serves a custom ACP detail payload. */
function mockDetailFlowFetch(inspectUrls: URL[]) {
  return vi.fn(async (input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname === "/desktop/v1/context") return Response.json(makeContextPayload());
    if (url.pathname === "/desktop/v1/network-proxy") {
      return Response.json({
        revision: 1,
        mode: "direct",
        manual: { url: "", has_password: false, no_proxy: "" },
        system_observed: {
          enabled: false,
          http_url: null,
          https_url: null,
          socks_url: null,
          bypass_list: "",
          pac_detected: false,
          active_origin: null,
          has_saved_password: false,
        },
        effective: { route: "direct", display_url: null, protocol: null },
        auth_required: null,
      });
    }
    if (url.pathname === "/desktop/v1/local-node/inspect") {
      inspectUrls.push(url);
      return Response.json(makeInspectPayload(url.searchParams, "managed_online", { customAcp: true }));
    }
    if (url.pathname === "/im/v1/nodes") {
      return Response.json([
        {
          node_id: "node-local-1",
          node_name: "Studio Mac",
          status: "online",
          last_heartbeat_at: "2026-12-30T00:00:00Z",
          agent_count: 0,
          version: "1.2.3",
          relay_enabled: true,
          reporting_enabled: true,
        },
      ]);
    }
    if (url.pathname === "/im/v1/onboarding") return Response.json({ nodes: [], agents: [] });
    return Response.json({});
  }) as typeof fetch;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("Desktop local-node scoped inspect and idle poll backoff (perf-1223)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage("zh");
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      storageKey: "https://im.example.com",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.setState({
      user: TEST_AUTH_USER,
      accessToken: TEST_ACCESS_TOKEN,
      sessionMode: "online",
      hydrated: true,
    });
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("computes 10s poll cadence when running/online and 60s idle backoff for stopped/unbound/foreign states", () => {
    expect(localNodePollIntervalMs(undefined)).toBe(LOCAL_NODE_ONLINE_POLL_MS);
    expect(localNodePollIntervalMs({ ownership: "managed_online", node_name: "A", running: true })).toBe(
      LOCAL_NODE_ONLINE_POLL_MS,
    );
    expect(localNodePollIntervalMs({ ownership: "managed_stopped", node_name: "A", running: false })).toBe(
      LOCAL_NODE_IDLE_POLL_MS,
    );
    expect(localNodePollIntervalMs({ ownership: "unbound", node_name: "A" })).toBe(LOCAL_NODE_IDLE_POLL_MS);
    expect(localNodePollIntervalMs({ ownership: "foreign_owner", node_name: "A" })).toBe(LOCAL_NODE_IDLE_POLL_MS);
    expect(localNodePollIntervalMs({ ownership: "takeover_available", node_name: "A", running: false })).toBe(
      LOCAL_NODE_IDLE_POLL_MS,
    );
  });

  it("NodesPage directory requests lightweight status-only inspect (no logs, browser, or workers)", async () => {
    const inspectUrls: URL[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === "/desktop/v1/context") return Response.json(makeContextPayload());
      if (url.pathname === "/desktop/v1/local-node/inspect") {
        inspectUrls.push(url);
        return Response.json(makeInspectPayload(url.searchParams, "managed_online"));
      }
      if (url.pathname === "/im/v1/nodes") {
        return Response.json([
          {
            node_id: "node-local-1",
            node_name: "Studio Mac",
            status: "online",
            last_heartbeat_at: "2026-12-28T00:00:00Z",
            agent_count: 0,
            version: "1.2.3",
            relay_enabled: true,
            reporting_enabled: true,
          },
        ]);
      }
      return Response.json({});
    }) as typeof fetch;

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/settings/nodes"]}>
          <NodesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("nodes-local-row")).toBeInTheDocument();
    expect(inspectUrls.length).toBeGreaterThanOrEqual(1);
    for (const url of inspectUrls) {
      expect(url.searchParams.get("include_logs")).toBe("false");
      expect(url.searchParams.get("include_browser")).toBe("false");
      expect(url.searchParams.get("include_workers")).toBe("false");
    }
    qc.clear();
  });

  it("NodeDetailPage loads detail without logs on mount, keeps polls lightweight without wiping UI, and loads logs only when expanded", async () => {
    const user = userEvent.setup();
    const inspectUrls: URL[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === "/desktop/v1/context") return Response.json(makeContextPayload());
      if (url.pathname === "/desktop/v1/network-proxy") {
        return Response.json({
          revision: 1,
          mode: "direct",
          manual: { url: "", has_password: false, no_proxy: "" },
          system_observed: {
            enabled: false,
            http_url: null,
            https_url: null,
            socks_url: null,
            bypass_list: "",
            pac_detected: false,
            active_origin: null,
            has_saved_password: false,
          },
          effective: { route: "direct", display_url: null, protocol: null },
          auth_required: null,
        });
      }
      if (url.pathname === "/desktop/v1/local-node/inspect") {
        inspectUrls.push(url);
        return Response.json(makeInspectPayload(url.searchParams, "managed_online"));
      }
      if (url.pathname === "/im/v1/nodes") {
        return Response.json([
          {
            node_id: "node-local-1",
            node_name: "Studio Mac",
            status: "online",
            last_heartbeat_at: "2026-12-28T00:00:00Z",
            agent_count: 0,
            version: "1.2.3",
            relay_enabled: true,
            reporting_enabled: true,
          },
        ]);
      }
      if (url.pathname === "/im/v1/onboarding") return Response.json({ nodes: [], agents: [] });
      return Response.json({});
    }) as typeof fetch;

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/settings/nodes/node-local-1"]}>
          <Routes>
            <Route path="/settings/nodes/:nodeId" element={<NodeDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("desktop-local-node-detail")).toBeInTheDocument();
    expect(screen.getByText(/已发现 1 个模型/)).toBeInTheDocument();

    // 1. Initial mount fetches detail (browser + workers) with include_logs=false.
    expect(inspectUrls).toHaveLength(1);
    expect(inspectUrls[0]!.searchParams.get("include_logs")).toBe("false");
    expect(inspectUrls[0]!.searchParams.get("include_browser")).toBe("true");
    expect(inspectUrls[0]!.searchParams.get("probe_chrome")).toBe("true");
    expect(inspectUrls[0]!.searchParams.get("include_workers")).toBe("true");

    // 2. Subsequent background refetch is lightweight status-only and preserves already-loaded workers/browser.
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["desktop", "local-node", TEST_AUTH_USER.id], exact: true });
    });
    expect(inspectUrls).toHaveLength(2);
    expect(inspectUrls[1]!.searchParams.get("include_logs")).toBe("false");
    expect(inspectUrls[1]!.searchParams.get("include_browser")).toBe("false");
    expect(inspectUrls[1]!.searchParams.get("include_workers")).toBe("false");
    expect(inspectUrls[1]!.searchParams.get("probe_chrome")).toBeNull();
    // Workers summary stays rendered without flicker or blanking.
    expect(screen.getByText(/已发现 1 个模型/)).toBeInTheDocument();

    // 3. Expanding Advanced & Diagnostics loads logs on demand without browser/workers.
    const disclosure = screen.getByRole("button", { name: /高级与诊断/ });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await user.click(disclosure);

    const logViewer = await screen.findByTestId("desktop-local-log-viewer");
    await waitFor(() => {
      expect(logViewer).toHaveTextContent("[gateway] live diagnostic log line");
    });
    expect(inspectUrls).toHaveLength(3);
    expect(inspectUrls[2]!.searchParams.get("include_logs")).toBe("true");
    expect(inspectUrls[2]!.searchParams.get("include_browser")).toBe("false");
    expect(inspectUrls[2]!.searchParams.get("include_workers")).toBe("false");

    // 4. Clicking Refresh inside log toolbar refetches logs only.
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(inspectUrls).toHaveLength(4));
    expect(inspectUrls[3]!.searchParams.get("include_logs")).toBe("true");
    expect(inspectUrls[3]!.searchParams.get("include_browser")).toBe("false");
    expect(inspectUrls[3]!.searchParams.get("include_workers")).toBe("false");
    qc.clear();
  });

  it("upgrades a fresh status-only list snapshot to full detail when NodeDetailPage mounts", async () => {
    const user = userEvent.setup();
    const inspectUrls: URL[] = [];
    globalThis.fetch = mockDetailFlowFetch(inspectUrls);

    // Mirror production AppProviders defaults (staleTime: 5s): the navigation reuses the list snapshot.
    const qc = createTestQueryClient({ queries: { staleTime: 5_000 } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/settings/nodes"]}>
          <Routes>
            <Route path="/settings/nodes" element={<NodesPage />} />
            <Route path="/settings/nodes/:nodeId" element={<NodeDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("nodes-local-row")).toBeInTheDocument();
    expect(inspectUrls).toHaveLength(1);
    expect(inspectUrls[0]!.searchParams.get("include_workers")).toBe("false");

    // Enter the detail page while the lightweight status-only snapshot is still fresh.
    const row = screen.getByTestId("nodes-local-row").querySelector<HTMLElement>('[role="button"]');
    await user.click(row!);

    expect(await screen.findByTestId("desktop-local-node-detail")).toBeInTheDocument();
    // Detail is requested immediately on mount instead of waiting for the 10s background poll.
    await waitFor(() => expect(inspectUrls).toHaveLength(2));
    expect(inspectUrls[1]!.searchParams.get("include_workers")).toBe("true");
    expect(inspectUrls[1]!.searchParams.get("include_browser")).toBe("true");
    expect(await screen.findByTestId("desktop-worker-row-acp:codeagent")).toBeInTheDocument();
    expect(screen.getByText(/已发现 17 个模型/)).toBeInTheDocument();

    // Background polls afterwards stay lightweight and keep the custom ACP row rendered.
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["desktop", "local-node", TEST_AUTH_USER.id], exact: true });
    });
    expect(inspectUrls).toHaveLength(3);
    expect(inspectUrls[2]!.searchParams.get("include_workers")).toBe("false");
    expect(screen.getByTestId("desktop-worker-row-acp:codeagent")).toBeInTheDocument();
    qc.clear();
  });

  it("requests the detail upgrade only once under React StrictMode", async () => {
    const user = userEvent.setup();
    const inspectUrls: URL[] = [];
    globalThis.fetch = mockDetailFlowFetch(inspectUrls);
    const qc = createTestQueryClient({ queries: { staleTime: 5_000 } });
    render(
      <StrictMode>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/settings/nodes"]}>
            <Routes>
              <Route path="/settings/nodes" element={<NodesPage />} />
              <Route path="/settings/nodes/:nodeId" element={<NodeDetailPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>,
    );

    expect(await screen.findByTestId("nodes-local-row")).toBeInTheDocument();
    expect(inspectUrls).toHaveLength(1);
    const row = screen.getByTestId("nodes-local-row").querySelector<HTMLElement>('[role="button"]');
    await user.click(row!);

    expect(await screen.findByTestId("desktop-local-node-detail")).toBeInTheDocument();
    expect(await screen.findByTestId("desktop-worker-row-acp:codeagent")).toBeInTheDocument();
    await waitFor(() => expect(inspectUrls).toHaveLength(2));
    expect(inspectUrls[1]!.searchParams.get("include_workers")).toBe("true");
    // Let any duplicate effect-triggered request surface before asserting.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(inspectUrls).toHaveLength(2);
    qc.clear();
  });

  it("recovers detail after a cancelled full inspect resolves late following an explicit 422 save rejection", async () => {
    const user = userEvent.setup();
    const inspectUrls: URL[] = [];
    const heldDetail = deferred<Response>();
    let heldOnce = false;
    let configCalls = 0;
    const baseFetch = mockDetailFlowFetch(inspectUrls);
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === "/desktop/v1/local-node/config" && init?.method === "PUT") {
        configCalls += 1;
        return Response.json({ code: "invalid_worker_runtimes", detail: "Rejected worker runtime change" }, { status: 422 });
      }
      if (
        url.pathname === "/desktop/v1/local-node/inspect" &&
        url.searchParams.get("include_workers") === "true" &&
        !heldOnce
      ) {
        heldOnce = true;
        inspectUrls.push(url);
        return heldDetail.promise;
      }
      return baseFetch(input as never, init as never);
    }) as typeof fetch;

    const qc = createTestQueryClient({ queries: { staleTime: 5_000 } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/settings/nodes"]}>
          <Routes>
            <Route path="/settings/nodes" element={<NodesPage />} />
            <Route path="/settings/nodes/:nodeId" element={<NodeDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("nodes-local-row")).toBeInTheDocument();
    const row = screen.getByTestId("nodes-local-row").querySelector<HTMLElement>('[role="button"]');
    await user.click(row!);
    expect(await screen.findByTestId("desktop-local-node-detail")).toBeInTheDocument();
    await waitFor(() => expect(inspectUrls).toHaveLength(2));
    expect(inspectUrls[1]!.searchParams.get("include_workers")).toBe("true");

    // Toggle an engine while the full detail request is still pending: the instant save cancels
    // the in-flight inspect query and the PUT is explicitly rejected (422).
    const codexSwitch = within(screen.getByTestId("desktop-worker-row-codex")).getByRole("switch");
    await user.click(codexSwitch);
    await waitFor(() => expect(configCalls).toBe(1));

    // The cancelled full-detail response arrives late: it must not advance the fetch mode nor
    // consume the upgrade, and the hook must request full detail once more to recover.
    await act(async () => {
      heldDetail.resolve(
        Response.json(
          makeInspectPayload(new URLSearchParams("include_workers=true&include_browser=true"), "managed_online", {
            customAcp: true,
          }),
        ),
      );
    });

    expect(await screen.findByTestId("desktop-worker-row-acp:codeagent")).toBeInTheDocument();
    await waitFor(() => expect(inspectUrls).toHaveLength(3));
    expect(inspectUrls[2]!.searchParams.get("include_workers")).toBe("true");
    expect(inspectUrls[2]!.searchParams.get("include_browser")).toBe("true");

    // Subsequent refetches stay lightweight status-only and keep the recovered ACP row.
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["desktop", "local-node", TEST_AUTH_USER.id], exact: true });
    });
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["desktop", "local-node", TEST_AUTH_USER.id], exact: true });
    });
    for (const url of inspectUrls.slice(3)) {
      expect(url.searchParams.get("include_workers")).toBe("false");
    }
    expect(screen.getByTestId("desktop-worker-row-acp:codeagent")).toBeInTheDocument();
    qc.clear();
  });

  it("only upgrades managed status-only snapshots that still lack workers/browser payloads", () => {
    expect(shouldUpgradeStatusSnapshotToDetail(undefined)).toBe(false);
    expect(shouldUpgradeStatusSnapshotToDetail({ ownership: "managed_online" })).toBe(false);
    expect(shouldUpgradeStatusSnapshotToDetail({ ownership: "managed_online", inspectRequestHasDetail: true })).toBe(
      false,
    );
    expect(shouldUpgradeStatusSnapshotToDetail({ ownership: "managed_online", inspectRequestHasDetail: false })).toBe(
      true,
    );
    expect(
      shouldUpgradeStatusSnapshotToDetail({ ownership: "managed_stopped", inspectRequestHasDetail: false, workers: [] }),
    ).toBe(true);
    expect(
      shouldUpgradeStatusSnapshotToDetail({
        ownership: "managed_online",
        inspectRequestHasDetail: false,
        workers: [],
        browser: {},
      }),
    ).toBe(false);
    expect(shouldUpgradeStatusSnapshotToDetail({ ownership: "unbound", inspectRequestHasDetail: false })).toBe(false);
    expect(shouldUpgradeStatusSnapshotToDetail({ ownership: "takeover_available", inspectRequestHasDetail: false })).toBe(
      false,
    );
    expect(shouldUpgradeStatusSnapshotToDetail({ ownership: "foreign_owner", inspectRequestHasDetail: false })).toBe(
      false,
    );
  });

  it("refreshes immediately on desktopWindowEvents.context even while stopped in idle backoff", async () => {
    const inspectUrls: URL[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === "/desktop/v1/context") return Response.json(makeContextPayload());
      if (url.pathname === "/desktop/v1/local-node/inspect") {
        inspectUrls.push(url);
        return Response.json(makeInspectPayload(url.searchParams, "managed_stopped"));
      }
      return Response.json({});
    }) as typeof fetch;

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <DesktopLocalComputerCard
            nodes={[]}
            onSaveAlias={async () => {}}
            aliasSaving={false}
            aliasError={false}
            onResetAliasError={() => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("已停止运行")).toBeInTheDocument();
    expect(inspectUrls).toHaveLength(1);

    await act(async () => {
      window.dispatchEvent(new CustomEvent(desktopWindowEvents.context));
    });
    await waitFor(() => expect(inspectUrls).toHaveLength(2));
    expect(inspectUrls[1]!.searchParams.get("include_logs")).toBe("false");
    expect(inspectUrls[1]!.searchParams.get("include_browser")).toBe("true");
    expect(inspectUrls[1]!.searchParams.get("include_workers")).toBe("true");
    qc.clear();
  });
});
