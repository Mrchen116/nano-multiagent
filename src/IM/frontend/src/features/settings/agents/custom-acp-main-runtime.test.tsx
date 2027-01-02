import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { OnboardingPage } from "../../onboarding/onboarding-page";
import * as onboardingApi from "../../onboarding/onboarding-api";
import * as personalApi from "../../personal-agent/personal-agent-api";
import * as agentApi from "./im-agent-config-api";
import { AgentModelField } from "./agent-model-field";
import { AgentTrajectory } from "./agent-trajectory";
import type { WorkerRuntimeCatalogItem } from "./im-agent-config-api";

const READY_CUSTOM_ACP: WorkerRuntimeCatalogItem = {
  runtime: "acp:my-acp",
  display_name: "My Local ACP",
  source: "custom_acp",
  enabled: true,
  available: true,
  auth_status: "authenticated",
  ready_for_main: true,
  unready_reason: null,
  resolved_path: "/usr/local/bin/my-acp",
  detail: "ACP v1 ready",
  model_probe_status: "ready",
  default_model: "acp-pro",
  models: [{ id: "acp-pro", display_name: "ACP Pro", is_default: true }],
  checked_at: "2026-12-11T00:00:00Z",
};

const FAILED_CUSTOM_ACP: WorkerRuntimeCatalogItem = {
  runtime: "acp:broken",
  display_name: "Broken ACP",
  source: "custom_acp",
  enabled: true,
  available: false,
  auth_status: "unknown",
  ready_for_main: false,
  unready_reason: "acp_handshake_failed",
  resolved_path: "/usr/local/bin/broken",
  detail: "handshake failed",
  model_probe_status: "unavailable",
  default_model: null,
  models: [],
  checked_at: "2026-12-11T00:00:00Z",
};

describe("custom ACP v1 main runtime frontend UX", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAuthStore.setState({
      user: {
        id: "user-acp-1",
        username: "alice",
        display_name: "Alice",
        owner_id: "owner-1",
        role: "member",
        membership_status: "active",
        } as never,
      accessToken: "token",
      revision: 1,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders custom ACP engines with display names and acp_handshake_failed status in AgentModelField", () => {
    const onMainRuntimeChange = vi.fn();
    render(
      <AgentModelField
        draft={{ main_runtime: "acp:my-acp", default_model: null, model_fallbacks: [], reasoning_effort: null }}
        models={[]}
        platformDefaultModel={null}
        mainRuntimes={[READY_CUSTOM_ACP, FAILED_CUSTOM_ACP]}
        onMainRuntimeChange={onMainRuntimeChange}
        reasoning={{ idPrefix: "acp-test", applyPending: false, capabilitiesKnown: true, lastKnownValue: null }}
        onChange={vi.fn()}
      />,
    );

    const select = screen.getByTestId("main-runtime-select") as HTMLSelectElement;
    expect(select.value).toBe("acp:my-acp");
    const readyOpt = Array.from(select.options).find((o) => o.value === "acp:my-acp");
    expect(readyOpt?.textContent).toContain("My Local ACP (ACP)");
    expect(readyOpt?.disabled).toBe(false);

    const failedOpt = Array.from(select.options).find((o) => o.value === "acp:broken");
    expect(failedOpt?.textContent).toContain("Broken ACP (ACP)");
    expect(failedOpt?.textContent).toContain("ACP 握手失败");
    expect(failedOpt?.disabled).toBe(true);
  });

  it("renders friendly display name on UnsupportedTrajectoryCard for custom ACP sessions", () => {
    render(
      <AgentTrajectory
        agentId="acp-agent"
        sessionId="sess-1"
        unsupportedRuntime="acp:my-acp"
        unsupportedRuntimeLabel="My Local ACP"
        positions={{}}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByTestId("trajectory-unsupported-state").textContent).toContain("My Local ACP");
  });

  it("lets zero-API Onboarding Step 2 add a custom ACP engine via modal and auto-selects it", async () => {
    localStorage.clear();
    useAuthStore.setState({
      user: {
        id: "user-acp-1",
        username: "alice",
        display_name: "Alice",
        owner_id: "owner-1",
        role: "member",
        membership_status: "active",
        } as never,
      accessToken: "token",
      revision: 1,
    });

    vi.spyOn(personalApi, "getPersonalAgent").mockResolvedValue({ binding: null, creation: null } as never);
    vi.spyOn(onboardingApi, "getOnboarding").mockResolvedValue({
      nodes: [{ node_id: "node-1", node_name: "MacBook", alias: "My Mac", status: "online" }],
      agents: [],
      install: { available: false, origin: "http://localhost", command: "" },
    } as never);

    let savedCustom = false;
    const unreadyCodex: WorkerRuntimeCatalogItem = {
      runtime: "codex",
      enabled: true,
      available: false,
      auth_status: "unknown",
      ready_for_main: false,
      unready_reason: "not_installed",
      resolved_path: null,
      detail: "not installed",
      model_probe_status: "unavailable",
      default_model: null,
      models: [],
      checked_at: null,
    };
    vi.spyOn(onboardingApi, "setupNode").mockImplementation(async () => ({
      default_model: "",
      models: [],
      catalog: [],
      services: [],
      main_runtimes: savedCustom ? [unreadyCodex, READY_CUSTOM_ACP] : [unreadyCodex],
    }) as never);

    vi.spyOn(agentApi, "probeNodeAcpWorker").mockResolvedValue({
      node_id: "node-1",
      probe: {
        outcome: "ready",
        available: true,
        resolved_path: "/usr/local/bin/my-acp",
        detail: "已检测到 · /usr/local/bin/my-acp",
        default_model: "my-acp-pro",
        models: [{ id: "my-acp-pro", is_default: true }],
        available_modes: [],
        default_mode: null,
        checked_at: "2026-12-26T00:00:00Z",
      },
    } as never);
    const upsertSpy = vi.spyOn(agentApi, "upsertNodeAcpWorker").mockImplementation(async () => {
      savedCustom = true;
      return {
        node_id: "node-1",
        worker_runtimes: [READY_CUSTOM_ACP],
        catalog_item: READY_CUSTOM_ACP,
      } as never;
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([{ path: "/onboarding", element: <OnboardingPage /> }], {
      initialEntries: ["/onboarding"],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const addBtn = await screen.findByTestId("onboarding-add-acp-btn");
    fireEvent.click(addBtn);

    await screen.findByTestId("custom-acp-worker-modal");
    fireEvent.click(screen.getByTestId("acp-preset-card-custom"));
    fireEvent.change(document.getElementById("acp-worker-display-name")!, { target: { value: "My Local ACP" } });
    fireEvent.click(screen.getByTestId("acp-toggle-slug-btn"));
    fireEvent.change(document.getElementById("acp-worker-slug")!, { target: { value: "my-acp" } });
    fireEvent.change(document.getElementById("acp-worker-command")!, { target: { value: "/usr/local/bin/my-acp" } });
    fireEvent.click(screen.getByTestId("acp-probe-connect-btn"));
    await screen.findByTestId("acp-probe-receipt");
    fireEvent.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        "node-1",
        "acp:my-acp",
        expect.objectContaining({
          display_name: "My Local ACP",
          command: "/usr/local/bin/my-acp",
        }),
      );
    });

    const option = await screen.findByTestId("onboarding-cli-option-acp:my-acp");
    expect(option.getAttribute("aria-checked")).toBe("true");
    expect(option.textContent).toContain("My Local ACP");
    expect(option.querySelector(".onboarding-cli-name")?.textContent).toBe("My Local ACP");
    expect(option.querySelector(".onboarding-cli-tag")?.textContent).toBe("ACP");
  });

  it.each(['retry', 'edit'])('recovers a failed onboarding ACP engine with %s without bypassing readiness', async (action) => {
    localStorage.clear();
    vi.spyOn(personalApi, 'getPersonalAgent').mockResolvedValue({binding: null, creation: null} as never);
    vi.spyOn(onboardingApi, 'getOnboarding').mockResolvedValue({
      nodes: [{node_id:'node-1', node_name:'Test computer', alias:null, status:'online'}], agents:[],
      install:{available:false, origin:'http://localhost', command:''},
    } as never);
    let ready = false;
    const failed = {...FAILED_CUSTOM_ACP, detail:'ACP v1 探测超时（>30s，等待 session/new）',
      acp:{command:'codeagent', args:['--acp'], mode:null, env_keys:['TOKEN']}};
    const status = () => ({default_model:'', models:[], catalog:[], services:[],
      main_runtimes:[ready ? {...failed, ready_for_main:true, available:true, unready_reason:null, models:[]} : failed]});
    vi.spyOn(onboardingApi, 'setupNode').mockImplementation(async (_node, input) => {
      if (input.action === 'refresh_cli') {
        if (action === 'edit') throw new Error('refresh transport timeout');
        ready = true;
      }
      return status() as never;
    });
    const upsert = vi.spyOn(agentApi, 'upsertNodeAcpWorker').mockImplementation(async () => {
      ready = true;
      return {catalog_item:status().main_runtimes[0], worker_runtimes:status().main_runtimes} as never;
    });
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const router = createMemoryRouter([{path:'/onboarding', element:<OnboardingPage />}], {initialEntries:['/onboarding']});
    render(<QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider>);
    expect(await screen.findByText(failed.detail)).toBeVisible();
    expect(screen.getByRole('button', {name:'继续'})).toBeDisabled();
    expect(screen.getByTestId('onboarding-cli-option-acp:broken')).toBeDisabled();
    if (action === 'edit') {
      fireEvent.click(screen.getByRole('button', {name:'重新检测 Broken ACP'}));
      await screen.findByText('刷新本机 CLI 检测失败，请确认电脑在线后重试。');
      fireEvent.click(screen.getByRole('button', {name:'编辑 Broken ACP'}));
      expect(await screen.findByDisplayValue('codeagent')).toBeVisible();
      expect(screen.getByDisplayValue('--acp')).toBeVisible();
      fireEvent.change(screen.getByDisplayValue('codeagent'), {target:{value:'codeagent-fixed'}});
      fireEvent.click(screen.getByTestId('acp-modal-submit'));
      await waitFor(() => expect(upsert).toHaveBeenCalledWith('node-1', 'acp:broken', expect.objectContaining({command:'codeagent-fixed', args:['--acp']})));
      expect(upsert.mock.calls[0][2]).not.toHaveProperty('env_updates');
    } else {
      fireEvent.click(screen.getByRole('button', {name:'重新检测 Broken ACP'}));
    }
    await waitFor(() => expect(screen.getByRole('button', {name:'继续'})).toBeEnabled());
    expect(screen.queryByText('刷新本机 CLI 检测失败，请确认电脑在线后重试。')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name:'继续'}));
    expect(await screen.findByRole('button', {name:'创建个人助手'})).toBeEnabled();
    client.clear();
  });

  it("prunes DSH built-in tools (bash, edit, subagent, etc.) when switching to an external CLI/ACP runtime", async () => {
    const { patchForMainRuntimeChange } = await import("./agent-draft-fields");
    const patched = patchForMainRuntimeChange(
      {
        features: { task_graph: true, plugin_management: true },
        tool_allowlist: ["task_graph", "schedule_create", "bash", "edit", "apply_patch", "subagent", "web_search", "read", "skill"],
        worker_policy: null,
        approval_mode: "codex",
        model_fallbacks: ["gpt-4o"],
      },
      "codex",
    );
    expect(patched.tool_allowlist).toEqual(["task_graph", "schedule_create", "read", "skill"]);
  });
});
