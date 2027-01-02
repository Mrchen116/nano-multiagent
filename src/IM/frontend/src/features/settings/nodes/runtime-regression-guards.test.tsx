import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";
import { DesktopLocalComputerCard } from "../../../desktop/desktop-local-computer-card";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { setLanguage } from "../../../i18n";
import { TEST_AUTH_USER } from "../../../test/render-router";
import { useAuthStore } from "../../auth/auth-store";
import { AgentSignatureField, type SignatureIntent } from "../agents/agent-signature-field";
import * as agentApi from "../agents/im-agent-config-api";
import { NodeRuntimeGuardrailBlock } from "./node-runtime-guardrail-block";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";

const baseCapabilities: Awaited<ReturnType<typeof agentApi.getNodeCapabilities>> = {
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
  tool_approval_model: "codexOAuth:gpt-6-luna",
  skills: [],
  tools: [],
  features: [],
  worker_runtimes: [
    {
      runtime: "dsh",
      enabled: true,
      available: true,
      resolved_path: null,
      detail: "Ready",
      model_probe_status: "ready",
      default_model: "codexOAuth:gpt-6-luna",
      models: [{ id: "codexOAuth:gpt-6-luna", is_default: true }],
      checked_at: "2026-12-30T00:00:00Z",
    },
    {
      runtime: "codex",
      enabled: false,
      available: true,
      resolved_path: "/opt/homebrew/bin/codex",
      detail: "Found",
      model_probe_status: "ready",
      default_model: "gpt-6.3-astra",
      models: [{ id: "gpt-6.3-astra", is_default: true }],
      checked_at: "2026-12-30T00:00:00Z",
    },
  ],
};

function renderRuntimeSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <NodeRuntimeSettingsSection nodeId="node-1" canManage={true} offline={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Regression guards 01, 02, 04, and 05", () => {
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

  it("01a: reconciles committed guardrail model after lost response receipt and never overwrites it when toggling an engine", async () => {
    const user = userEvent.setup();
    let serverApproval = "codexOAuth:gpt-6-luna";
    let serverRuntimes = ["dsh"];

    vi.spyOn(agentApi, "getNodeCapabilities").mockImplementation(async () => ({
      ...baseCapabilities,
      tool_approval_model: serverApproval,
      worker_runtimes: baseCapabilities.worker_runtimes!.map((rt) => ({
        ...rt,
        enabled: serverRuntimes.includes(rt.runtime),
      })),
    }));

    const updateSpy = vi
      .spyOn(agentApi, "updateNodeRuntimeSettings")
      // First PATCH (guardrail) commits on server, then drops receipt in flight (TypeError: Failed to fetch).
      .mockImplementationOnce(async (_nodeId, payload) => {
        if ("tool_approval_model" in payload) serverApproval = payload.tool_approval_model ?? "";
        throw new TypeError("Failed to fetch");
      })
      // Second PATCH (engine toggle) must ONLY include worker_runtimes and keep serverApproval intact.
      .mockImplementationOnce(async (_nodeId, payload) => {
        expect(payload).toEqual({ worker_runtimes: ["dsh", "codex"] });
        expect("tool_approval_model" in payload).toBe(false);
        serverRuntimes = Array.isArray(payload.worker_runtimes)
          ? payload.worker_runtimes.map(String)
          : serverRuntimes;
        return {
          node_id: "node-1",
          tool_approval_model: serverApproval,
          worker_runtimes: baseCapabilities.worker_runtimes!.map((rt) => ({
            ...rt,
            enabled: serverRuntimes.includes(rt.runtime),
          })),
        };
      });

    renderRuntimeSection();
    const guardrailCard = await screen.findByTestId("node-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    await user.selectOptions(select, "deepseek:deepseek-v4-flash");

    // Refetch reconciles real server state (deepseek-v4-flash) instead of falsely claiming it was not switched.
    await waitFor(() => expect(select).toHaveValue("deepseek:deepseek-v4-flash"));
    expect(within(guardrailCard).queryByTestId("guardrail-save-error")).toBeNull();

    // Toggling Codex sends only worker_runtimes and preserves serverApproval === deepseek:deepseek-v4-flash.
    const codexSwitch = screen.getByRole("switch", { name: "Codex" });
    await user.click(codexSwitch);
    await waitFor(() => expect(codexSwitch).toHaveAttribute("aria-checked", "true"));
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(serverApproval).toBe("deepseek:deepseek-v4-flash");
    expect(select).toHaveValue("deepseek:deepseek-v4-flash");
  });

  it("01b: shows pending-confirmation state when receipt drops and refetch also fails, without falsely claiming old model is active", async () => {
    const user = userEvent.setup();
    vi.spyOn(agentApi, "getNodeCapabilities")
      .mockResolvedValueOnce(baseCapabilities)
      .mockRejectedValueOnce(new TypeError("Network offline"));
    vi.spyOn(agentApi, "updateNodeRuntimeSettings").mockRejectedValueOnce(new TypeError("Failed to fetch"));

    renderRuntimeSection();
    const guardrailCard = await screen.findByTestId("node-guardrail-model-section");
    await user.selectOptions(within(guardrailCard).getByLabelText("安全审核模型"), "deepseek:deepseek-v4-flash");

    const alert = await within(guardrailCard).findByTestId("guardrail-save-error");
    await waitFor(() => expect(alert).toHaveTextContent(/结果待确认/));
    expect(alert.textContent).not.toContain("未切换，仍使用");
    expect(within(guardrailCard).getByTestId("guardrail-recheck-btn")).toBeInTheDocument();
  });

  it("02: preserves concurrent unsaved Desktop environment variable edits across both success and failure of in-flight engine toggle", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "remote",
    });

    const baseWorkers = [
      {
        runtime: "dsh" as const,
        available: true,
        resolved_path: "/usr/local/bin/node",
        detail: "Ready",
        model_probe_status: "ready" as const,
        default_model: "deepseek:chat",
        models: [{ id: "deepseek:chat", is_default: true }],
        checked_at: null,
      },
      {
        runtime: "codex" as const,
        available: true,
        resolved_path: "/usr/local/bin/codex",
        detail: "Ready",
        model_probe_status: "ready" as const,
        default_model: "gpt-5.4",
        models: [{ id: "gpt-5.4", is_default: true }],
        checked_at: null,
      },
    ];
    type InspectSnapshot = Awaited<ReturnType<typeof desktopApi.inspectDesktopLocalNode>>;
    type SaveSnapshot = Awaited<ReturnType<typeof desktopApi.saveDesktopLocalNodeConfig>>;
    const initialInspect: InspectSnapshot = {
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
      worker_runtime: "dsh",
      worker_runtimes: ["dsh"],
      workers: baseWorkers,
      proxy: { enabled: false, url: "", no_proxy: "localhost,127.0.0.1,::1" },
      tool_approval_model: null,
      registered_models: [{ name: "deepseek:chat", display_name: "DeepSeek Chat" }],
      environment: [{ key: "EXISTING_KEY", value: "keep" }],
      agents: [],
      logs: [],
    };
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

    const mountDesktopCard = () => {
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
    };

    // Case A: In-flight engine save succeeds while user adds CUSTOM_FLAG=1.
    vi.spyOn(desktopApi, "inspectDesktopLocalNode").mockResolvedValue(initialInspect);
    vi.spyOn(desktopApi, "getDesktopNetworkProxy").mockResolvedValue(proxySnapshot);

    let resolveInstant!: (res: SaveSnapshot) => void;
    const instantSuccess = new Promise<SaveSnapshot>((resolve) => {
      resolveInstant = resolve;
    });
    const saveSpy = vi
      .spyOn(desktopApi, "saveDesktopLocalNodeConfig")
      .mockImplementationOnce(() => instantSuccess)
      .mockImplementationOnce(async (payload) => ({
        ...initialInspect,
        worker_runtimes: payload.worker_runtimes ?? ["dsh", "codex"],
        environment: payload.environment ?? [],
        restarted: true,
      }));

    const first = mountDesktopCard();
    const codexSwitch = await screen.findByRole("switch", { name: "Codex" });
    await user.click(codexSwitch);
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: /高级与诊断/ }));
    await user.click(await screen.findByRole("button", { name: /\+ 添加变量/ }));
    await user.type(screen.getAllByLabelText("环境变量名")[1]!, "CUSTOM_FLAG");
    await user.type(screen.getAllByLabelText("环境变量值")[1]!, "1");
    expect(screen.getByTestId("desktop-local-save-bar")).toBeInTheDocument();

    resolveInstant({ ...initialInspect, worker_runtimes: ["dsh", "codex"], restarted: false });
    await waitFor(() => expect(codexSwitch).toHaveAttribute("aria-checked", "true"));
    expect(screen.getAllByLabelText("环境变量名")[1]).toHaveValue("CUSTOM_FLAG");
    expect(screen.getAllByLabelText("环境变量值")[1]).toHaveValue("1");
    expect(screen.getByTestId("desktop-local-save-bar")).toBeInTheDocument();

    await user.click(within(screen.getByTestId("desktop-local-save-bar")).getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2));
    expect(saveSpy.mock.calls[1]![0]).toMatchObject({
      worker_runtimes: ["dsh", "codex"],
      environment: [
        { key: "EXISTING_KEY", value: "keep" },
        { key: "CUSTOM_FLAG", value: "1" },
      ],
    });
    first.unmount();

    // Case B: In-flight engine save fails while user adds CUSTOM_FLAG=1 -> engine reverts, env draft survives.
    let rejectInstant!: (err: Error) => void;
    const instantFail = new Promise<SaveSnapshot>((_, reject) => {
      rejectInstant = reject;
    });
    saveSpy.mockImplementationOnce(() => instantFail);

    mountDesktopCard();
    const codexSwitch2 = await screen.findByRole("switch", { name: "Codex" });
    await user.click(codexSwitch2);
    await user.click(screen.getByRole("button", { name: /高级与诊断/ }));
    await user.click(await screen.findByRole("button", { name: /\+ 添加变量/ }));
    await user.type(screen.getAllByLabelText("环境变量名")[1]!, "CUSTOM_FLAG");
    await user.type(screen.getAllByLabelText("环境变量值")[1]!, "1");

    rejectInstant(new Error("500 save failed"));
    await waitFor(() => expect(codexSwitch2).toHaveAttribute("aria-checked", "false"));
    expect(screen.getAllByLabelText("环境变量名")[1]).toHaveValue("CUSTOM_FLAG");
    expect(screen.getAllByLabelText("环境变量值")[1]).toHaveValue("1");
    expect(screen.getByTestId("desktop-local-save-bar")).toBeInTheDocument();
  });

  it("04: disambiguates colliding short model names in guardrail select while keeping unique models clean", () => {
    render(
      <MemoryRouter>
        <NodeRuntimeGuardrailBlock
          nodeId="node-1"
          zh={true}
          models={[
            { name: "providerA:demo-chat", provider: "anthropic" },
            { name: "providerB:demo-chat", provider: "anthropic" },
            { name: "codexOAuth:gpt-6-luna", provider: "anthropic" },
          ]}
          platformDefaultModel="codexOAuth:gpt-6-luna"
          approvalModel="providerA:demo-chat"
          disabled={false}
          returnTo="/settings/nodes/node-1"
          onChange={() => {}}
        />
      </MemoryRouter>,
    );

    const select = screen.getByLabelText("安全审核模型") as HTMLSelectElement;
    const labels = Array.from(select.options).map((o) => o.textContent ?? "");
    expect(labels[1]).toContain("providerA:demo-chat");
    expect(labels[2]).toContain("providerB:demo-chat");
    expect(labels[1]).not.toBe(labels[2]);
    expect(labels[3]).toBe("gpt-6-luna");
  });

  it("05: supports full keyboard navigation into portaled #signature-info popover and clears auto-signature via Enter", async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();

    function SignatureHarness() {
      const [intent, setIntent] = useState<SignatureIntent | undefined>(undefined);
      return (
        <AgentSignatureField
          intent={intent}
          canGenerate={true}
          disabled={false}
          onChange={(next) => {
            onChangeSpy(next);
            setIntent(next);
          }}
        />
      );
    }

    render(<SignatureHarness />);
    const trigger = screen.getByRole("button", { name: "关于个性签名" });
    trigger.focus();

    // Enter opens the portaled popover; Tab enters "清空并关闭" instead of jumping to "AI 生成".
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "个性签名说明" })).toBeInTheDocument();

    await user.keyboard("{Tab}");
    const clearBtn = screen.getByRole("button", { name: "清空并关闭" });
    expect(clearBtn).toHaveFocus();

    // Shift+Tab returns to trigger while keeping dialog open.
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("dialog", { name: "个性签名说明" })).toBeInTheDocument();

    // Tab back in and press Enter to execute "清空并关闭", closing dialog and restoring trigger focus.
    await user.keyboard("{Tab}{Enter}");
    expect(onChangeSpy).toHaveBeenCalledWith({ mode: "manual", text: "" });
    expect(screen.queryByRole("dialog", { name: "个性签名说明" })).toBeNull();
    expect(trigger).toHaveFocus();

    // Reopen and verify Escape closes dialog and restores focus to trigger.
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "个性签名说明" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "个性签名说明" })).toBeNull();
    expect(trigger).toHaveFocus();
  });
});
