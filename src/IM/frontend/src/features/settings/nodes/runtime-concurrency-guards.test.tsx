import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { DesktopLocalComputerCard } from "../../../desktop/desktop-local-computer-card";
import { setLanguage } from "../../../i18n";
import { TEST_AUTH_USER } from "../../../test/render-router";
import { useAuthStore } from "../../auth/auth-store";
import * as agentApi from "../agents/im-agent-config-api";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";

type Capabilities = Awaited<ReturnType<typeof agentApi.getNodeCapabilities>>;
type InspectSnapshot = Awaited<ReturnType<typeof desktopApi.inspectDesktopLocalNode>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCapabilities(enabled: string[], approval: string | null): Capabilities {
  return {
    node_id: "node-1",
    node_name: "Studio Mac",
    node_status: "online",
    fixed_tools: [],
    inherited_approval_rules: null,
    models: [
      { name: "codexOAuth:gpt-6-luna", display_name: "gpt-6-luna", provider: "anthropic" },
      { name: "deepseek:deepseek-v4-flash", display_name: "deepseek-v4-flash", provider: "anthropic" },
    ],
    platform_default_model: "codexOAuth:gpt-6-luna",
    tool_approval_model: approval,
    skills: [],
    tools: [],
    features: [],
    worker_runtimes: (["dsh", "codex", "antigravity"] as const).map((rt) => ({
      runtime: rt,
      enabled: enabled.includes(rt),
      available: true,
      resolved_path: rt === "dsh" ? null : `/opt/homebrew/bin/${rt}`,
      detail: "Ready",
      model_probe_status: "ready" as const,
      default_model: rt === "dsh" ? "codexOAuth:gpt-6-luna" : "gpt-6.3-astra",
      models: [{ id: rt === "dsh" ? "codexOAuth:gpt-6-luna" : "gpt-6.3-astra", is_default: true }],
      checked_at: "2026-12-30T00:00:00Z",
    })),
  };
}

function makeDesktopInspect(enabled: ("dsh" | "codex")[], approval: string | null): InspectSnapshot {
  return {
    ownership: "managed_online",
    node_name: "My Mac",
    node_id: "node-1",
    owner_id: "owner-1",
    desktop_managed: true,
    running: true,
    ready: true,
    connected: true,
    active_tasks: 0,
    version: "source",
    autostart: true,
    worker_runtime: enabled[0] ?? "dsh",
    worker_runtimes: enabled,
    workers: [
      {
        runtime: "dsh",
        available: true,
        resolved_path: "/usr/local/bin/node",
        detail: "Ready",
        model_probe_status: "ready",
        default_model: "deepseek:chat",
        models: [{ id: "deepseek:chat", is_default: true }],
        checked_at: null,
      },
      {
        runtime: "codex",
        available: true,
        resolved_path: "/usr/local/bin/codex",
        detail: "Ready",
        model_probe_status: "ready",
        default_model: "gpt-5.4",
        models: [{ id: "gpt-5.4", is_default: true }],
        checked_at: null,
      },
    ],
    proxy: { enabled: false, url: "", no_proxy: "localhost,127.0.0.1,::1" },
    tool_approval_model: approval,
    registered_models: [{ name: "deepseek:chat", display_name: "DeepSeek Chat" }],
    environment: [{ key: "EXISTING_KEY", value: "keep" }],
    agents: [],
    logs: [],
  };
}

const proxySnapshot: desktopApi.DesktopNetworkProxySnapshot = {
  revision: 1,
  mode: "system",
  manual: { url: "", no_proxy: "localhost,127.0.0.1,::1", has_password: false },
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
};

function renderWebRuntime() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <NodeRuntimeSettingsSection nodeId="node-1" canManage={true} offline={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderDesktopCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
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
}

describe("Concurrency & uncertain-receipt regression guards (A & C)", () => {
  beforeEach(() => {
    setLanguage("zh");
    useAuthStore.getState().setSession({
      access_token: "tok",
      user: { ...TEST_AUTH_USER, is_company_admin: true, membership_status: "active" },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setDesktopBootContextForTest(undefined);
  });

  it("A1: stale auto-refetch resolving after a newer Codex toggle never reverts Codex or drops it when enabling Antigravity", async () => {
    const user = userEvent.setup();
    let serverRuntimes = ["dsh"];
    let serverApproval: string | null = "codexOAuth:gpt-6-luna";
    const heldStaleRefetch = deferred<Capabilities>();

    vi.spyOn(agentApi, "getNodeCapabilities")
      .mockResolvedValueOnce(makeCapabilities(serverRuntimes, serverApproval))
      .mockImplementationOnce(() => heldStaleRefetch.promise);

    const updateSpy = vi
      .spyOn(agentApi, "updateNodeRuntimeSettings")
      // 1. Guardrail PATCH commits on server, then client drops receipt -> starts held auto-refetch.
      .mockImplementationOnce(async (_id, payload) => {
        if ("tool_approval_model" in payload) serverApproval = payload.tool_approval_model ?? null;
        throw new TypeError("Failed to fetch");
      })
      // 2. User enables Codex BEFORE held auto-refetch resolves -> server returns fresh state.
      .mockImplementationOnce(async (_id, payload) => {
        expect(payload).toEqual({ worker_runtimes: ["dsh", "codex"] });
        serverRuntimes = ["dsh", "codex"];
        return {
          node_id: "node-1",
          tool_approval_model: serverApproval,
          worker_runtimes: makeCapabilities(serverRuntimes, serverApproval).worker_runtimes!,
        };
      })
      // 3. After stale refetch resolves late, user enables Antigravity -> MUST include Codex.
      .mockImplementationOnce(async (_id, payload) => {
        expect(payload).toEqual({ worker_runtimes: ["dsh", "codex", "antigravity"] });
        serverRuntimes = ["dsh", "codex", "antigravity"];
        return {
          node_id: "node-1",
          tool_approval_model: serverApproval,
          worker_runtimes: makeCapabilities(serverRuntimes, serverApproval).worker_runtimes!,
        };
      });

    renderWebRuntime();
    const guardrailCard = await screen.findByTestId("node-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    await user.selectOptions(select, "deepseek:deepseek-v4-flash");
    await within(guardrailCard).findByTestId("guardrail-save-error");

    const codexSwitch = screen.getByRole("switch", { name: "Codex" });
    await user.click(codexSwitch);
    await waitFor(() => expect(codexSwitch).toHaveAttribute("aria-checked", "true"));

    // Release stale pre-Codex snapshot ([dsh] only). Query cancellation + epoch guard must discard it.
    heldStaleRefetch.resolve(makeCapabilities(["dsh"], "deepseek:deepseek-v4-flash"));
    await Promise.resolve();
    await Promise.resolve();

    expect(codexSwitch).toHaveAttribute("aria-checked", "true");
    expect(select).toHaveValue("deepseek:deepseek-v4-flash");

    const antigravitySwitch = screen.getByRole("switch", { name: "Antigravity" });
    await user.click(antigravitySwitch);
    await waitFor(() => expect(antigravitySwitch).toHaveAttribute("aria-checked", "true"));

    expect(updateSpy).toHaveBeenCalledTimes(3);
    expect(codexSwitch).toHaveAttribute("aria-checked", "true");
    expect(serverRuntimes).toEqual(["dsh", "codex", "antigravity"]);
    expect(serverApproval).toBe("deepseek:deepseek-v4-flash");
  });

  it("A2: reverse direction — stale refetch after engine receipt drop never overwrites a newer guardrail change", async () => {
    const user = userEvent.setup();
    let serverRuntimes = ["dsh"];
    let serverApproval: string | null = "codexOAuth:gpt-6-luna";
    const heldStaleRefetch = deferred<Capabilities>();

    vi.spyOn(agentApi, "getNodeCapabilities")
      .mockResolvedValueOnce(makeCapabilities(serverRuntimes, serverApproval))
      .mockImplementationOnce(() => heldStaleRefetch.promise);

    vi.spyOn(agentApi, "updateNodeRuntimeSettings")
      .mockImplementationOnce(async () => {
        serverRuntimes = ["dsh", "codex"];
        throw new TypeError("Failed to fetch");
      })
      .mockImplementationOnce(async (_id, payload) => {
        expect(payload).toEqual({ tool_approval_model: "deepseek:deepseek-v4-flash" });
        serverApproval = "deepseek:deepseek-v4-flash";
        return {
          node_id: "node-1",
          tool_approval_model: serverApproval,
          worker_runtimes: makeCapabilities(serverRuntimes, serverApproval).worker_runtimes!,
        };
      });

    renderWebRuntime();
    const codexSwitch = await screen.findByRole("switch", { name: "Codex" });
    await user.click(codexSwitch);
    await screen.findByTestId("engine-save-error");

    const guardrailCard = screen.getByTestId("node-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    await user.selectOptions(select, "deepseek:deepseek-v4-flash");
    await waitFor(() => expect(select).toHaveValue("deepseek:deepseek-v4-flash"));

    // Release stale snapshot carrying old guardrail model; must be discarded.
    heldStaleRefetch.resolve(makeCapabilities(["dsh"], "codexOAuth:gpt-6-luna"));
    await Promise.resolve();
    await Promise.resolve();

    expect(select).toHaveValue("deepseek:deepseek-v4-flash");
    expect(codexSwitch).toHaveAttribute("aria-checked", "true");
  });

  it("C1: Desktop new shell sends field-scoped partial PATCHes, treats 503 receipt_lost as uncertain without cross-locking Codex, and preserves unsaved env edits", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      shellProtocol: 17,
      workspaceMode: "remote",
    });

    let serverApproval: string | null = null;
    let serverRuntimes: ("dsh" | "codex")[] = ["dsh"];
    const heldInspect = deferred<InspectSnapshot>();

    vi.spyOn(desktopApi, "getDesktopNetworkProxy").mockResolvedValue(proxySnapshot);
    vi.spyOn(desktopApi, "inspectDesktopLocalNode")
      .mockResolvedValueOnce(makeDesktopInspect(serverRuntimes, serverApproval))
      .mockImplementationOnce(() => heldInspect.promise);

    const saveSpy = vi
      .spyOn(desktopApi, "saveDesktopLocalNodeConfig")
      // 1. Guardrail change commits on host, then returns 503 runtime_settings_bridge_receipt_lost.
      .mockImplementationOnce(async (payload) => {
        expect(payload).toEqual({ tool_approval_model: "deepseek:chat" });
        expect("worker_runtimes" in payload).toBe(false);
        expect("environment" in payload).toBe(false);
        serverApproval = payload.tool_approval_model ?? null;
        throw new desktopApi.DesktopApiError(503, "Bridge receipt lost", "runtime_settings_bridge_receipt_lost");
      })
      // 2. Concurrent Codex toggle sends ONLY worker_runtimes partial PATCH (never overwrites guardrail or env).
      .mockImplementationOnce(async (payload) => {
        expect(payload).toEqual({ worker_runtimes: ["dsh", "codex"], worker_runtime: "dsh" });
        expect("tool_approval_model" in payload).toBe(false);
        expect("environment" in payload).toBe(false);
        serverRuntimes = ["dsh", "codex"];
        return { ...makeDesktopInspect(serverRuntimes, serverApproval), restarted: false };
      });

    renderDesktopCard();
    const guardrailCard = await screen.findByTestId("desktop-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    await user.selectOptions(select, "deepseek:chat");

    // 503 receipt_lost puts guardrail into uncertain state while leaving orthogonal Codex switch enabled on new shell.
    await waitFor(() =>
      expect(within(guardrailCard).getByTestId("guardrail-save-error")).toHaveTextContent(/结果待确认/),
    );
    expect(select).toBeDisabled();
    const codexSwitch = screen.getByRole("switch", { name: "Codex" });
    expect(codexSwitch).toBeEnabled();

    // User toggles Codex BEFORE held auto-recheck resolves -> partial PATCH succeeds and reconciles both fields.
    await user.click(codexSwitch);
    await waitFor(() => expect(codexSwitch).toHaveAttribute("aria-checked", "true"));
    expect(select).toBeEnabled();
    expect(select).toHaveValue("deepseek:chat");

    // Stale pre-Codex inspect arriving late must NOT revert Codex.
    heldInspect.resolve(makeDesktopInspect(["dsh"], "deepseek:chat"));
    await Promise.resolve();
    await Promise.resolve();
    expect(codexSwitch).toHaveAttribute("aria-checked", "true");
    expect(select).toHaveValue("deepseek:chat");

    // Adding unsaved env var in Advanced still stays intact.
    await user.click(screen.getByRole("button", { name: /高级与诊断/ }));
    await user.click(await screen.findByRole("button", { name: /\+ 添加变量/ }));
    await user.type(screen.getAllByLabelText("环境变量名")[1]!, "CUSTOM_FLAG");
    await user.type(screen.getAllByLabelText("环境变量值")[1]!, "1");
    expect(screen.getAllByLabelText("环境变量名")[1]).toHaveValue("CUSTOM_FLAG");
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(serverApproval).toBe("deepseek:chat");
    expect(serverRuntimes).toEqual(["dsh", "codex"]);
  });

  it("C2: Desktop guardrail stays locked when auto-recheck fails and unlocks after manual Recheck; legacy shellProtocol=16 falls back to full payload & cross-lock", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      shellProtocol: 16,
      workspaceMode: "remote",
    });

    vi.spyOn(desktopApi, "getDesktopNetworkProxy").mockResolvedValue(proxySnapshot);
    vi.spyOn(desktopApi, "inspectDesktopLocalNode")
      .mockResolvedValueOnce(makeDesktopInspect(["dsh"], null))
      .mockRejectedValueOnce(new TypeError("Bridge unreachable"))
      .mockResolvedValueOnce(makeDesktopInspect(["dsh"], "deepseek:chat"));

    const saveSpy = vi
      .spyOn(desktopApi, "saveDesktopLocalNodeConfig")
      .mockImplementationOnce(async (payload) => {
        // Legacy shell (< 17) must send full payload including worker_runtimes, tool_approval_model, and environment.
        expect(payload.worker_runtimes).toEqual(["dsh"]);
        expect(payload.tool_approval_model).toBe("deepseek:chat");
        expect(payload.environment).toEqual([{ key: "EXISTING_KEY", value: "keep" }]);
        throw new TypeError("Failed to fetch");
      })
      .mockImplementationOnce(async (payload) => {
        expect(payload.worker_runtimes).toEqual(["dsh", "codex"]);
        expect(payload.tool_approval_model).toBe("deepseek:chat");
        expect(payload.environment).toEqual([{ key: "EXISTING_KEY", value: "keep" }]);
        return { ...makeDesktopInspect(["dsh", "codex"], "deepseek:chat"), restarted: false };
      });

    renderDesktopCard();
    const guardrailCard = await screen.findByTestId("desktop-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    await user.selectOptions(select, "deepseek:chat");

    const recheckBtn = await within(guardrailCard).findByTestId("guardrail-recheck-btn");
    await waitFor(() => expect(recheckBtn).toBeEnabled());
    const codexSwitch = screen.getByRole("switch", { name: "Codex" });
    // Legacy shell retains cross-field lock until Recheck succeeds.
    expect(codexSwitch).toBeDisabled();

    await user.click(recheckBtn);
    await waitFor(() => expect(codexSwitch).toBeEnabled());
    expect(select).toHaveValue("deepseek:chat");

    await user.click(codexSwitch);
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2));
    expect(codexSwitch).toHaveAttribute("aria-checked", "true");
  });
});
