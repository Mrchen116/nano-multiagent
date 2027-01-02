import { renderAgentChannels } from "./agent-channels-test-fixture";
import { withQueryClient } from "../../../test/query-providers";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as nodeSecrets from "../../node-secrets";
import { setLanguage } from "../../../i18n";

const apiMocks = vi.hoisted(() => ({
  createAgentChannel: vi.fn(),
  deleteAgentChannel: vi.fn(),
  listAgentChannels: vi.fn(),
  reconnectAgentChannel: vi.fn(),
  retryAgentChannelRemoval: vi.fn(),
  updateAgentChannel: vi.fn(),
}));

vi.mock("./im-agent-config-api", () => apiMocks);

import { AgentChannelsPanel } from "./agent-channels-panel";
import type { AgentChannel, AgentChannelRemoval } from "./im-agent-config-api";

function channel(overrides: Partial<AgentChannel> = {}): AgentChannel {
  return {
    channel_id: "channel-1",
    provider: "feishu",
    enabled: true,
    config: { app_id: "cli_original_1234" },
    secret_configured: true,
    channel_revision: 7,
    sync_state: "applied",
    apply_error: null,
    observed: {
      observed_revision: 7,
      connection_state: "connected",
      status_message: null,
      status_updated_at: "2026-07-15T06:32:00Z",
    },
    updated_at: "2026-07-15T06:31:00Z",
    ...overrides,
  };
}

function removal(overrides: Partial<AgentChannelRemoval> = {}): AgentChannelRemoval {
  return {
    resource_type: "removal",
    channel_id: "channel-1",
    provider: "feishu",
    display_config: { app_id_suffix: "_1234" },
    deletion_manifest_revision: 8,
    apply_state: "pending",
    apply_error: null,
    created_at: "2026-07-15T06:40:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  setLanguage("zh");
  apiMocks.listAgentChannels.mockReset();
  apiMocks.createAgentChannel.mockReset();
  apiMocks.deleteAgentChannel.mockReset();
  apiMocks.reconnectAgentChannel.mockReset();
  apiMocks.retryAgentChannelRemoval.mockReset();
  apiMocks.updateAgentChannel.mockReset();
});

afterEach(() => setLanguage("en"));

describe("AgentChannelsPanel", () => {
  it.each(["sealed", "legacy"] as const)("only warns about a legacy connection when replacing a secret (%s)", async mode => {
    const protection = vi.spyOn(nodeSecrets, "useCredentialProtection").mockReturnValue(mode);
    try {
      const user = userEvent.setup();
      apiMocks.listAgentChannels.mockResolvedValue([channel()]);
      renderAgentChannels();
      await user.click(await screen.findByRole("button", { name: "编辑" }));
      expect(screen.queryByText(/旧版连接/)).toBeNull();
      await user.click(screen.getByRole("radio", { name: /替换密钥/ }));
      expect(screen.getByLabelText("App Secret")).toBeVisible();
      expect(screen.queryByText(/团队服务只转交密文|局域网 HTTP/)).toBeNull();
      expect(Boolean(screen.queryByText("当前使用旧版连接，升级后将自动启用端到端加密。"))).toBe(mode === "legacy");
    } finally {
      cleanup();
      protection.mockRestore();
    }
  });

  it("renders the generic empty state and validates the short Feishu wizard", async () => {
    const user = userEvent.setup();
    apiMocks.listAgentChannels.mockResolvedValue([]);

    renderAgentChannels();

    await screen.findByText("还没有外部连接");
    expect(screen.getByText(/通过飞书应用机器人/)).toBeVisible();
    expect(screen.getByText(/仅限本人 1:1 私聊/)).toBeVisible();
    expect(screen.queryByText(/Web IM/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "添加连接" }));
    const picker = screen.getByRole("dialog", { name: "添加连接" });
    await user.click(within(picker).getByRole("button", { name: /飞书/ }));

    expect(screen.getByText("在飞书开放平台创建应用、开启机器人能力并选择长连接接收事件。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /打开飞书开放平台/ })).toHaveAttribute(
      "href",
      "https://open.feishu.cn/page/launcher?from=backend_oneclick",
    );
    await user.click(screen.getByRole("button", { name: "保存并连接" }));
    expect(screen.getByText("请输入 App ID")).toBeInTheDocument();
    expect(screen.getByText("请输入 App Secret")).toBeInTheDocument();
    expect(screen.getByText("密钥将安全保存，之后不会再次明文显示。")).toBeVisible();
  });

  it("disables an already-added provider and makes App ID changes require secret replacement", async () => {
    const user = userEvent.setup();
    apiMocks.listAgentChannels.mockResolvedValue([channel()]);

    renderAgentChannels();
    await screen.findByText("当前配置已应用");
    await user.click(screen.getByRole("button", { name: "添加连接" }));

    const provider = screen.getByRole("button", { name: /飞书.*已添加/ });
    expect(provider).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await user.click(screen.getByRole("button", { name: "编辑" }));

    expect(screen.getByRole("radio", { name: /保留现有密钥/ })).toBeChecked();
    expect(screen.queryByLabelText("App Secret")).toBeNull();
    await user.clear(screen.getByLabelText("App ID"));
    await user.type(screen.getByLabelText("App ID"), "cli_replacement");
    expect(screen.getByRole("radio", { name: /替换密钥/ })).toBeChecked();
    expect(screen.getByLabelText("App Secret")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "保存并连接" }));
    expect(screen.getByText("请输入 App Secret")).toBeInTheDocument();
    expect(screen.getByText("密钥将安全保存，之后不会再次明文显示。")).toBeVisible();
  });

  it("projects a successful online save immediately as connecting", async () => {
    const user = userEvent.setup();
    apiMocks.listAgentChannels.mockResolvedValue([]);
    apiMocks.createAgentChannel.mockResolvedValue(
      channel({ channel_revision: 1, sync_state: "pending", observed: null }),
    );

    renderAgentChannels();
    await screen.findByText("还没有外部连接");
    await user.click(screen.getByRole("button", { name: "添加连接" }));
    await user.click(screen.getByRole("button", { name: /飞书/ }));
    await user.type(screen.getByLabelText("App ID"), "cli_created");
    await user.type(screen.getByLabelText("App Secret"), "secret-value");
    await user.click(screen.getByRole("button", { name: "保存并连接" }));

    expect(await screen.findByText("正在连接")).toBeInTheDocument();
    expect(screen.getByText("配置与凭据已安全保存")).toBeInTheDocument();
    expect(apiMocks.createAgentChannel).toHaveBeenCalledWith("agent-1", {
      provider: "feishu",
      enabled: true,
      config: { app_id: "cli_created" },
      credentials: { mode: "replace", app_secret: "secret-value" },
    }, "node-1");
  });

  it("shows connected time without internal revision and exposes a concrete failure", async () => {
    apiMocks.listAgentChannels.mockResolvedValue([channel()]);
    const view = renderAgentChannels();

    expect(await screen.findByText("当前配置已应用")).toBeInTheDocument();
    expect(screen.getByText(/状态更新于/)).toBeInTheDocument();
    expect(screen.queryByText(/revision|版本 7|v7/i)).toBeNull();
    apiMocks.listAgentChannels.mockResolvedValue([
      channel({
        sync_state: "failed",
        observed: {
          observed_revision: 7,
          connection_state: "failed",
          status_code: "invalid_credentials",
          status_message: "飞书拒绝了 App ID 或 App Secret",
          status_updated_at: "2026-07-15T06:35:00Z",
        },
      }),
    ]);
    view.rerender(withQueryClient(new QueryClient(), <AgentChannelsPanel nodeId="node-1" agentId="agent-2" />));
    await waitFor(() => expect(screen.getAllByText("连接失败")).toHaveLength(2));
    expect(screen.getByText("飞书拒绝了 App ID 或 App Secret")).toBeInTheDocument();
  });

  it("keeps existing offline desired changes visible and rejects new changes", async () => {
    const user = userEvent.setup();
    apiMocks.listAgentChannels.mockResolvedValue([channel({ sync_state: "pending", observed: null })]);
    renderAgentChannels("offline");

    expect(await screen.findByText("配置已保存")).toBeInTheDocument();
    expect(screen.getByText("节点上线后自动应用")).toBeInTheDocument();
    for (const name of ["添加连接", "编辑", "停用", "删除", "节点离线"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    await user.click(screen.getByRole("button", { name: "停用" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiMocks.updateAgentChannel).not.toHaveBeenCalled();
  });

  it("retains deleting receipts across reload and retries failed removal", async () => {
    const user = userEvent.setup();
    apiMocks.listAgentChannels.mockResolvedValue([
      removal({
        apply_state: "failed",
        apply_error: {
          code: "runtime_stop_failed",
          message: "worker 退出超时",
        },
      }),
    ]);
    apiMocks.retryAgentChannelRemoval.mockResolvedValue(removal());

    renderAgentChannels();

    expect(await screen.findByText("删除未完成")).toBeInTheDocument();
    expect(screen.getByText("worker 退出超时")).toBeInTheDocument();
    expect(screen.queryByText("还没有外部连接")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重新尝试应用" }));
    expect(await screen.findByText("删除待应用")).toBeInTheDocument();
    expect(apiMocks.retryAgentChannelRemoval).toHaveBeenCalledWith(
      "agent-1",
      "channel-1",
    );
  });

  it("confirms deletion and projects manual reconnect without changing credentials", async () => {
    const user = userEvent.setup();
    const connected = channel();
    apiMocks.listAgentChannels.mockResolvedValue([connected]);
    // The live command endpoint returns the pre-command channel snapshot. The
    // UI must not flash back to "connected" before the next observed report.
    apiMocks.reconnectAgentChannel.mockResolvedValue(connected);
    apiMocks.deleteAgentChannel.mockResolvedValue(removal());

    const view = renderAgentChannels();
    await screen.findByText("当前配置已应用");
    await user.click(screen.getByRole("button", { name: "重新连接" }));
    expect(await screen.findByText("正在重新连接")).toBeInTheDocument();
    expect(apiMocks.reconnectAgentChannel).toHaveBeenCalledWith(
      "agent-1",
      "channel-1",
    );
    apiMocks.listAgentChannels.mockResolvedValue([channel({ observed: {
      ...connected.observed!, status_updated_at: new Date(Date.now() + 1000).toISOString(),
    } })]);
    await act(() => view.queryClient.invalidateQueries({ queryKey: ["settings", "agents", "agent-1", "channels"] }));
    await waitFor(() => expect(screen.getByRole("button", { name: "删除" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(await screen.findByText("删除待应用")).toBeInTheDocument();
    expect(apiMocks.deleteAgentChannel).toHaveBeenCalledWith(
      "agent-1",
      "channel-1",
      7,
    );
  });

  it.each([
    ["connected", undefined, "已连接"],
    ["connected", "limited", "连接受限"],
    ["failed", "unknown", "连接失败"],
  ])(
    "labels an offline stale %s snapshot as last-known rather than current",
    async (connectionState, diagnosticsState, expectedLastState) => {
      apiMocks.listAgentChannels.mockResolvedValue([
        channel({
          sync_state: connectionState === "failed" ? "failed" : "applied",
          apply_error: null,
          observed: {
            observed_revision: 7,
            connection_state: connectionState,
            diagnostics_state: diagnosticsState,
            status_message: connectionState === "failed" ? "旧连接已中断" : null,
            status_updated_at: "2026-07-15T06:35:00Z",
            status_stale: connectionState !== "connected",
          },
        }),
      ]);

      renderAgentChannels("offline");

      expect(await screen.findAllByText("节点离线")).not.toHaveLength(0);
      expect(screen.getByText(new RegExp(`最后已知状态.*${expectedLastState}`))).toBeInTheDocument();
      expect(screen.queryByText("当前配置已应用")).toBeNull();
      expect(screen.getByText(/最后状态更新于/)).toBeInTheDocument();
    },
  );

  it("keeps pending desired state above an offline stale connected snapshot", async () => {
    apiMocks.listAgentChannels.mockResolvedValue([
      channel({
        sync_state: "pending",
        observed: {
          observed_revision: 6,
          connection_state: "connected",
          status_message: null,
          status_updated_at: "2026-07-15T06:35:00Z",
          status_stale: true,
        },
      }),
    ]);

    renderAgentChannels("offline");

    expect(await screen.findByText("等待节点应用")).toBeInTheDocument();
    expect(screen.getByText("配置已保存")).toBeInTheDocument();
    expect(screen.queryByText(/最后已知状态/)).toBeNull();
  });

  it("shows the durable apply error instead of a stale connected success", async () => {
    apiMocks.listAgentChannels.mockResolvedValue([
      channel({
        sync_state: "failed",
        apply_error: {
          code: "cache_commit_failed",
          message: "本地通道缓存写入失败，请稍后重试应用",
        },
      }),
    ]);

    renderAgentChannels();

    expect(await screen.findAllByText("连接失败")).not.toHaveLength(0);
    expect(screen.getByText("本地通道缓存写入失败，请稍后重试应用")).toBeInTheDocument();
    expect(screen.queryByText("当前配置已应用")).toBeNull();
  });

  it("disables offline removal retry while retaining the receipt", async () => {
    const user = userEvent.setup();
    apiMocks.listAgentChannels.mockResolvedValue([
      removal({
        apply_state: "failed",
        apply_error: {
          code: "runtime_stop_failed",
          message: "worker 退出超时",
        },
      }),
    ]);
    apiMocks.retryAgentChannelRemoval.mockRejectedValue(
      new Error('POST failed: {"detail":{"code":"channel_node_offline"}}'),
    );

    const view = renderAgentChannels("offline");
    await screen.findByText("删除未完成");
    await user.click(screen.getByRole("button", { name: "重新尝试应用" }));

    expect(apiMocks.retryAgentChannelRemoval).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "重新尝试应用" })).toBeDisabled();
    expect(screen.queryByText(/channel_node_offline/)).toBeNull();

    act(() => {
      view.queryClient.setQueriesData(
        { queryKey: ["settings", "agents", "agent-1", "channels"] },
        [],
      );
    });
    expect(await screen.findByText("还没有外部连接")).toBeInTheDocument();
    expect(screen.queryByText("等待节点上线后继续删除")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
