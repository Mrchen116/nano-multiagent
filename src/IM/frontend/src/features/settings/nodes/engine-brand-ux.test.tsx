import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";
import * as desktopContext from "../../../desktop/desktop-context";
import { DesktopLocalComputerCard } from "../../../desktop/desktop-local-computer-card";
import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { AgentModelField } from "../agents/agent-model-field";
import {
  ProviderBrandTile,
  RuntimeBrandTile,
  resolveProviderBrand,
  resolveRuntimeBrand,
} from "../shared/brand-logo";
import { deriveUniquePresetSlug } from "./acp-brand-presets";
import { CustomAcpWorkerModal } from "./custom-acp-worker-modal";
import { resolveNodeEngineStatusPill } from "./node-runtime-status";

beforeEach(() => {
  vi.restoreAllMocks();
  setLanguage("zh");
});

describe("feat-1207 authentic brand logos, status matrix, preset gallery, and visual runtime cards", () => {
  it("resolves built-in runtimes, known ACP presets, unknown ACP fallback, and LLM providers to authentic SVG brands with unique filter IDs", () => {
    expect(resolveRuntimeBrand("dsh").svgKey).toBe("crewden");
    expect(resolveRuntimeBrand("codex").svgKey).toBe("openai");
    expect(resolveRuntimeBrand("claude").svgKey).toBe("claude");
    expect(resolveRuntimeBrand("antigravity").svgKey).toBe("antigravity");
    expect(resolveRuntimeBrand("acp:opencode", { displayName: "OpenCode", command: "opencode" }).svgKey).toBe("opencode");
    expect(resolveRuntimeBrand("acp:my-cursor", { displayName: "Cursor Agent", command: "cursor-agent" }).svgKey).toBe("cursor");
    expect(resolveRuntimeBrand("acp:gem", { displayName: "Gemini CLI", command: "gemini" }).svgKey).toBe("google");
    expect(resolveRuntimeBrand("acp:kiro-2", { displayName: "Kiro", command: "kiro-cli" }).svgKey).toBe("kiro");
    expect(resolveRuntimeBrand("acp:kimi", { displayName: "Kimi Code", command: "kimi" }).svgKey).toBe("moonshotai");
    expect(resolveRuntimeBrand("acp:qwen", { displayName: "Qwen Code", command: "qwen" }).svgKey).toBe("alibaba");
    expect(resolveRuntimeBrand("acp:gh", { displayName: "GitHub Copilot", command: "copilot" }).svgKey).toBe("github-copilot");
    expect(
      resolveRuntimeBrand("acp:studio-internal", { displayName: "Internal Runner", command: "/opt/bin/runner" }).svgKey,
    ).toBe("acp");

    expect(resolveProviderBrand("deepseek", { displayName: "DeepSeek" })?.svgKey).toBe("deepseek");
    expect(resolveProviderBrand("codexOAuth", { displayName: "ChatGPT" })?.svgKey).toBe("openai");
    expect(resolveProviderBrand("zai", { displayName: "Zai" })?.svgKey).toBe("zhipuai");
    expect(resolveProviderBrand("opencode-go", { displayName: "Opencode Go" })?.svgKey).toBe("opencode");
    expect(
      resolveProviderBrand("custom-gw", {
        displayName: "OpenRouter Proxy",
        baseUrl: "https://openrouter.ai/api/v1",
      })?.svgKey,
    ).toBe("openrouter");
    expect(
      resolveProviderBrand("corp-vllm", {
        displayName: "Corp Internal Gateway",
        baseUrl: "https://llm.corp.internal/v1",
      }),
    ).toBeNull();

    // Multiple Antigravity SVG instances must scope mask/filter IDs uniquely (no DOM ID collision)
    const { container } = render(
      <div>
        <RuntimeBrandTile runtime="antigravity" />
        <RuntimeBrandTile runtime="antigravity" />
        <ProviderBrandTile provider="corp-vllm" displayName="Corp Gateway" />
      </div>,
    );
    const masks = Array.from(container.querySelectorAll("mask"));
    expect(masks.length).toBe(2);
    const maskIds = masks.map((el) => el.id);
    expect(new Set(maskIds).size).toBe(2);
    const filterIds = Array.from(container.querySelectorAll("filter")).map((el) => el.id);
    expect(filterIds.length).toBeGreaterThanOrEqual(10);
    expect(new Set(filterIds).size).toBe(filterIds.length);
    expect(container.querySelector('[data-brand-key="monogram"]')).toHaveTextContent("C");
  });

  it("maps every (checked, available, restartRequired, isCustom) state to non-contradictory status pills", () => {
    expect(
      resolveNodeEngineStatusPill({
        checked: true,
        available: true,
        isCustom: false,
        modelCount: 5,
        probeStatus: "ready",
        zh: true,
      }),
    ).toEqual({ label: "已启用", tone: "online" });

    expect(
      resolveNodeEngineStatusPill({
        checked: false,
        available: true,
        isCustom: false,
        modelCount: 0,
        probeStatus: "unavailable",
        authStatus: "unauthenticated",
        unreadyReason: "not_logged_in",
        zh: true,
      }),
    ).toEqual({ label: "未登录", tone: "warn" });

    expect(
      resolveNodeEngineStatusPill({
        checked: false,
        available: true,
        isCustom: false,
        modelCount: 2,
        probeStatus: "ready",
        zh: true,
      }),
    ).toEqual({ label: "可开启", tone: "offline" });

    expect(
      resolveNodeEngineStatusPill({
        checked: false,
        available: false,
        isCustom: false,
        modelCount: 0,
        probeStatus: "unavailable",
        zh: true,
      }),
    ).toEqual({ label: "未安装", tone: "offline" });

    expect(
      resolveNodeEngineStatusPill({
        checked: true,
        available: false,
        isCustom: false,
        modelCount: 0,
        probeStatus: "unavailable",
        zh: true,
      }),
    ).toEqual({ label: "已开启 · 未安装", tone: "warn" });

    expect(
      resolveNodeEngineStatusPill({
        checked: true,
        available: true,
        restartRequired: true,
        isCustom: false,
        modelCount: 1,
        probeStatus: "ready",
        zh: true,
      }),
    ).toEqual({ label: "已开启 · 需重启节点", tone: "warn" });

    expect(
      resolveNodeEngineStatusPill({
        checked: false,
        available: false,
        isCustom: true,
        modelCount: 0,
        probeStatus: "unavailable",
        zh: true,
      }),
    ).toEqual({ label: "待验证", tone: "warn" });
  });

  it("deduplicates colliding preset slugs (opencode -> opencode-2) and supports progressive disclosure customization", async () => {
    const user = userEvent.setup();
    expect(deriveUniquePresetSlug("opencode", ["acp:opencode"])).toBe("opencode-2");
    expect(deriveUniquePresetSlug("opencode", ["acp:opencode", "acp:opencode-2"])).toBe("opencode-3");

    const onProbe = vi.fn().mockResolvedValue({
      outcome: "ready",
      available: true,
      resolved_path: "/opt/custom/cursor-agent",
      detail: "OK",
      default_model: "claude-sonnet-4",
      models: [{ id: "claude-sonnet-4", is_default: true }],
      available_modes: [],
      default_mode: null,
      checked_at: "2026-12-28T00:00:00Z",
    });

    const onClearError = vi.fn();

    render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={["acp:cursor"]}
        submitting={false}
        errorMessage="上一次连接失败"
        onClearError={onClearError}
        onClose={vi.fn()}
        onProbe={onProbe}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByTestId("acp-brand-preset-gallery")).toBeInTheDocument();
    expect(screen.queryByLabelText("可执行命令")).toBeNull();

    await user.click(screen.getByTestId("acp-preset-card-cursor"));
    expect(onClearError).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("acp-preset-command-summary")).toHaveTextContent("cursor-agent acp");

    await user.click(screen.getByTestId("acp-toggle-advanced-fields-btn"));
    expect(screen.getByTestId("acp-slug-preview")).toHaveTextContent("acp:cursor-2");
    const cmdInput = screen.getByLabelText("可执行命令");
    await user.clear(cmdInput);
    await user.type(cmdInput, "/opt/custom/cursor-agent");
    await user.click(screen.getByTestId("acp-probe-connect-btn"));

    await waitFor(() =>
      expect(onProbe).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "/opt/custom/cursor-agent",
          args: ["acp"],
        }),
        expect.any(AbortSignal),
      ),
    );
  });

  it("hot-saves Desktop runtime switch without popping DesktopLocalSaveBar while preserving Advanced env dirty bar", async () => {
    const user = userEvent.setup();
    vi.spyOn(desktopContext, "isDesktopClient").mockReturnValue(true);
    vi.spyOn(desktopContext, "getDesktopBootContext").mockReturnValue({
      imOrigin: "http://127.0.0.1:8011",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.setState({
      user: { id: "owner-1", username: "owner", display_name: "Owner", role: "admin" } as never,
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

    vi.spyOn(desktopApi, "inspectDesktopLocalNode").mockResolvedValue({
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
      environment: [],
      agents: [],
      logs: [],
    });
    vi.spyOn(desktopApi, "getDesktopNetworkProxy").mockResolvedValue({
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
    });
    const saveSpy = vi.spyOn(desktopApi, "saveDesktopLocalNodeConfig").mockResolvedValue({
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
      worker_runtimes: ["dsh", "codex"],
      workers: baseWorkers,
      proxy: { enabled: false, url: "", no_proxy: "localhost,127.0.0.1,::1" },
      tool_approval_model: null,
      registered_models: [{ name: "deepseek:chat", display_name: "DeepSeek Chat" }],
      environment: [],
      agents: [],
      logs: [],
      restarted: false,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <DesktopLocalComputerCard
            nodes={[]}
            onSaveAlias={async () => {}}
            aliasSaving={false}
            aliasError={false}
            onResetAliasError={() => {}}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const codexSwitch = await screen.findByRole("switch", { name: "Codex" });
    expect(screen.queryByTestId("desktop-local-save-bar")).toBeNull();
    await user.click(codexSwitch);
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ worker_runtimes: ["dsh", "codex"] })),
    );
    expect(screen.queryByTestId("desktop-local-save-bar")).toBeNull();

    // Editing Advanced environment variables still pops DesktopLocalSaveBar
    await user.click(screen.getByRole("button", { name: /高级与诊断/ }));
    await user.click(await screen.findByRole("button", { name: /\+ 添加变量/ }));
    const envInputs = screen.getAllByLabelText("环境变量名");
    await user.type(envInputs[envInputs.length - 1]!, "MY_VAR");
    expect(await screen.findByTestId("desktop-local-save-bar")).toBeInTheDocument();
  });

  it("renders 2x2 visual brand runtime cards in AgentModelField and switches main_runtime cleanly", async () => {
    const user = userEvent.setup();
    const onMainRuntimeChange = vi.fn();
    render(
      <AgentModelField
        draft={{
          main_runtime: "dsh",
          default_model: null,
          model_fallbacks: [],
          reasoning_effort: null,
        }}
        models={[{ name: "deepseek:chat", display_name: "DeepSeek Chat", provider: "deepseek" }]}
        platformDefaultModel="deepseek:chat"
        onMainRuntimeChange={onMainRuntimeChange}
        mainRuntimes={[
          {
            runtime: "codex",
            enabled: true,
            available: true,
            ready_for_main: true,
            resolved_path: "/usr/local/bin/codex",
            detail: "Ready",
            model_probe_status: "ready",
            default_model: "gpt-5.4",
            models: [{ id: "gpt-5.4", is_default: true }],
            checked_at: null,
          },
        ]}
        reasoning={{
          idPrefix: "test-agent",
          applyPending: false,
          capabilitiesKnown: true,
          reasoningProbed: true,
          lastKnownValue: null,
        }}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId("main-runtime-card-grid")).toBeInTheDocument();
    const dshCard = screen.getByTestId("main-runtime-card-dsh");
    const codexCard = screen.getByTestId("main-runtime-card-codex");
    expect(dshCard).toHaveAttribute("aria-checked", "true");
    expect(codexCard).toHaveAttribute("aria-checked", "false");
    expect(codexCard.querySelector('[data-brand-key="openai"]')).not.toBeNull();

    await user.click(codexCard);
    expect(onMainRuntimeChange).toHaveBeenCalledWith("codex");
    expect(screen.getByTestId("main-runtime-select")).not.toHaveClass("im-input");
  });
});
