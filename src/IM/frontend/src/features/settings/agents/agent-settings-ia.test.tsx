import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoutes } from "../../../app/router";
import { i18n, setLanguage } from "../../../i18n";
import { savedAgentConfig } from "../../../test/agent-settings-fixtures";
import { lifecycleFixture } from "../../../test/lifecycle-fixture";
import { renderRouter } from "../../../test/render-router";
import { normalizeReturnView, returnViewLabel } from "./agent-detail-navigation";
import { AgentLifecycleChatNotice } from "./agent-lifecycle";
import { createTestQueryClient, withMemoryDataRouter } from "../../../test/query-providers";
import { render } from "@testing-library/react";

vi.mock("../../../realtime/user-stream", () => ({
  subscribeUserStream: () => () => undefined,
}));

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeZenConfig(overrides: Record<string, unknown> = {}) {
  return {
    ...savedAgentConfig({
      agent_id: "daily-zen",
      owner_id: "user-1",
      display_name: "禅",
      work_mode: "global",
      node_id: "node-1",
      node_name: "MacBook-Air",
      node_status: "online",
      default_model: "codex_oauth:gpt-5.5",
      workspace_root: "/workspace/daily-zen",
      profile_version: 4,
    }),
    skills: [],
    skills_selection_mode: "explicit_denylist",
    tool_allowlist: [],
    collaboration_scope: "team",
    model_fallbacks: [],
    reasoning_effort: "high",
    ...overrides,
  };
}

function mockZenBackend(options: {
  config?: ReturnType<typeof makeZenConfig>;
  lifecycle?: ReturnType<typeof lifecycleFixture>;
  contacts?: Array<Record<string, unknown>>;
  personalBinding?: Record<string, unknown> | null;
} = {}) {
  let config = options.config ?? makeZenConfig();
  const lifecycle = options.lifecycle ?? lifecycleFixture(config.agent_id);
  const liveCapabilities = {
    node_id: "node-1",
    node_name: "MacBook-Air",
    skills: [],
    tools: [{ name: "read_file", description: "Read file" }],
    inherited_approval_rules: "codex",
    features: [],
    fixed_tools: [],
    models: [
      { name: "codex_oauth:gpt-5.5", provider: "openai_compat", reasoning: { kind: "selectable" as const, default: "high", levels: ["low", "high", "max"] } },
      { name: "codex_oauth:gpt-6.3", provider: "openai_compat", reasoning: { kind: "selectable" as const, default: "high", levels: ["low", "high", "max"] } },
    ],
    platform_default_model: "codex_oauth:gpt-5.5",
  };
  const contacts = options.contacts ?? [
    {
      user_id: "u-zen",
      kind: "agent",
      agent_id: config.agent_id,
      owner_id: "user-1",
      owner_user_id: "user-1",
      display_name: config.display_name,
      signature: "帮你发现产品问题",
      node_name: "MacBook-Air",
      status: "online",
      work_mode: config.work_mode,
    },
  ];
  const patches: Array<Record<string, unknown>> = [];

  fetchMock.mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const path = new URL(url, "http://im.test").pathname;
    if (path === "/im/v1/contacts") {
      return json({ items: contacts, next_cursor: null });
    }
    if (path === "/im/v1/personal-agent") {
      return json({ policy: null, binding: options.personalBinding ?? null, creation: null });
    }
    if (path === "/im/v1/nodes") {
      return json([{ node_id: "node-1", node_name: "MacBook-Air", status: "online", agent_count: contacts.length, version: "1.0.0" }]);
    }
    if (path === `/im/v1/agents/${config.agent_id}/config`) {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        patches.push(body);
        config = {
          ...config,
          ...body,
          profile_version: config.profile_version + 1,
        };
        return json(config);
      }
      return json(config);
    }
    if (path === `/im/v1/agents/${config.agent_id}/settings`) {
      return json({
        config,
        node: { node_id: "node-1", state: "online" },
        ready: true,
        pending_operation: null,
        live_capabilities: liveCapabilities,
        display: { source: "current", captured_at: "2026-07-02T10:00:00Z", data: null, error: null },
      });
    }
    if (path === `/im/v1/agents/${config.agent_id}/role`) {
      return json({ content: "", version: null });
    }
    if (path === `/im/v1/agents/${config.agent_id}/lifecycle`) {
      return json(lifecycle);
    }
    if (path === `/im/v1/agents/${config.agent_id}/deletion`) {
      return json({ agent_id: config.agent_id, eligible: true, requires_stop: lifecycle.desired === "enabled", revision: lifecycle.revision, profile_version: config.profile_version });
    }
    if (path === `/im/v1/agents/${config.agent_id}/channels`) {
      return json([]);
    }
    if (path === `/im/v1/agents/${config.agent_id}/work`) {
      return json({
        root_agent_id: config.agent_id,
        main_session_id: null,
        revision: 1,
        node_connection_state: "online",
        main_execution: "idle",
        latest_main_usage: null,
        other_executions: [],
        turns: [],
        next_cursor: null,
      });
    }
    if (path.endsWith("/runtime/verify")) {
      return json({ status: "verified", ticket: "ok" });
    }
    return json({ items: [] });
  });
  return { patches };
}

beforeEach(() => {
  fetchMock.mockReset();
  setLanguage("zh");
});

afterEach(() => {
  setLanguage("en");
  vi.unstubAllGlobals();
});

describe("feat-1275: focused assistant settings IA and directory UX", () => {
  it("maps return views safely including sub-sections and non-global fallback", () => {
    expect(normalizeReturnView("work", true)).toBe("work");
    expect(normalizeReturnView("work", false)).toBe("overview");
    expect(normalizeReturnView("skills", true)).toBe("abilities");
    expect(normalizeReturnView("plugins", true)).toBe("abilities");
    expect(normalizeReturnView("events", true)).toBe("automation");
    expect(normalizeReturnView("sessions", false)).toBe("sessions");
    expect(normalizeReturnView(undefined, true)).toBe("overview");
    expect(returnViewLabel("work", true)).toBe("返回工作");
    expect(returnViewLabel("overview", true)).toBe("概览");
    expect(returnViewLabel("abilities", false)).toBe("Back to Capabilities");
  });

  it("flows from AgentProfilePage(?view=work) into focused settings, guards unsaved drafts, switches channels & groups, and returns to work", async () => {
    const user = userEvent.setup();
    const { patches } = mockZenBackend();

    const view = renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/agents/daily-zen?view=work"],
    });

    // Wait for AgentProfilePage Work view
    await screen.findByRole("button", { name: "设置" });
    expect(screen.getByRole("button", { name: "工作" })).toHaveAttribute("aria-pressed", "true");

    // Enter focused Settings from Work
    await user.click(screen.getByRole("button", { name: "设置" }));
    const focusedHeader = await screen.findByTestId("agent-focused-settings-header");
    expect(within(focusedHeader).getByRole("button", { name: "返回工作" })).toBeVisible();
    // No unrelated home tabs or native jump <select> in focused settings
    expect(screen.queryByRole("button", { name: "工作" })).toBeNull();
    expect(screen.queryByRole("button", { name: "能力" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /跳转到|Jump to/i })).toBeNull();

    // Single-layer settings nav contains config groups + Channels
    const nav = screen.getByTestId("agent-settings-nav");
    expect(within(nav).getByRole("button", { name: "基本资料" })).toBeVisible();
    expect(within(nav).getByRole("button", { name: "模型与推理" })).toBeVisible();
    expect(within(nav).getByRole("button", { name: "外部连接" })).toBeVisible();

    // Edit display name -> verify dirty guard on both Return and Channels switch
    const nameInput = await screen.findByLabelText("名字");
    fireEvent.change(nameInput, { target: { value: "禅 · 新版" } });

    await user.click(within(focusedHeader).getByRole("button", { name: "返回工作" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(/未保存/);
    await user.keyboard("{Escape}");
    expect(nameInput).toHaveValue("禅 · 新版");

    await user.click(within(nav).getByRole("button", { name: "外部连接" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(/未保存/);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "继续编辑" }));
    expect(nameInput).toHaveValue("禅 · 新版");

    // Save -> switch to Channels -> jump back to model group -> returnView stays "返回工作"
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(patches).toHaveLength(1));

    await user.click(within(screen.getByTestId("agent-settings-nav")).getByRole("button", { name: "外部连接" }));
    expect(await screen.findByRole("heading", { name: "外部连接" })).toBeVisible();
    expect(screen.getByRole("button", { name: "返回工作" })).toBeVisible();

    await user.click(within(screen.getByTestId("agent-settings-nav")).getByRole("button", { name: "模型与推理" }));
    await waitFor(() => {
      const modelGroup = view.container.querySelector<HTMLElement>('[data-group="model"]');
      expect(modelGroup).not.toBeNull();
      expect(document.activeElement).toBe(modelGroup);
    });
    expect(screen.getByRole("button", { name: "返回工作" })).toBeVisible();

    // Return straight back to Work
    await user.click(screen.getByRole("button", { name: "返回工作" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "工作" })).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("renders compact 390px focused settings header in both enabled and disabled dual-action states without select dropdown", async () => {
    vi.stubGlobal("innerWidth", 390);
    mockZenBackend({
      lifecycle: lifecycleFixture("daily-zen", { desired: "disabled", observed: "disabled", revision: 2, applied_revision: 2 }),
    });

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/agents/daily-zen?view=config"],
    });

    const header = await screen.findByTestId("agent-focused-settings-header");
    expect(within(header).getByRole("button", { name: "助手" })).toBeVisible();
    expect(within(header).getByRole("button", { name: "概览" })).toBeVisible();
    expect(within(header).getByRole("button", { name: "发消息" })).toBeVisible();
    expect(await within(header).findByRole("button", { name: /启用助手 禅/ })).toBeVisible();
    expect(within(header).getByRole("button", { name: "删除助手" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: /跳转到/ })).toBeNull();
  });

  it("aligns directory toolbar, hides single-device labels, preserves disambiguation during search, and keeps agent_id searchable", async () => {
    const user = userEvent.setup();
    // Case 1: Single device, unique names (including PA) -> hide repeated device name, agent_id search still works
    mockZenBackend({
      personalBinding: {
        binding_id: "b-1",
        owner_id: "user-1",
        owner_user_id: "user-1",
        node_id: "node-1",
        node_epoch: 1,
        conversation_id: "chat-pa",
        agent_id: "my-pa",
        display_name: "Personal Agent",
        status: "active",
      },
      contacts: [
        { user_id: "u-pa", kind: "agent", agent_id: "my-pa", owner_id: "user-1", owner_user_id: "user-1", display_name: "Personal Agent", role: "personal", node_name: "MacBook-Air", status: "online" },
        { user_id: "u-colleague-pa", kind: "agent", agent_id: "colleague-pa", owner_id: "user-2", owner_user_id: "user-2", display_name: "Personal Agent", role: "personal", node_name: "Colleague-Mac", status: "online" },
        { user_id: "u-zen", kind: "agent", agent_id: "daily-zen", owner_id: "user-1", owner_user_id: "user-1", display_name: "禅", signature: "发现产品问题", node_name: "MacBook-Air", status: "online" },
        { user_id: "u-growth", kind: "agent", agent_id: "daily-growth", owner_id: "user-1", owner_user_id: "user-1", display_name: "Nano Growth", signature: "读懂用户反馈", node_name: "MacBook-Air", status: "online" },
      ],
    });

    const first = renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    const toolbar = await screen.findByTestId("agent-directory-toolbar");
    expect(within(toolbar).getByRole("searchbox")).toBeVisible();
    expect(within(toolbar).getByRole("link", { name: "创建助手" })).toBeVisible();

    const zenRow = await screen.findByRole("button", { name: "禅" });
    expect(zenRow).not.toHaveTextContent("MacBook-Air");
    expect(screen.getByRole("button", { name: "Personal Agent" })).not.toHaveTextContent("MacBook-Air");

    // Searching by hidden agent_id still works
    await user.type(within(toolbar).getByRole("searchbox"), "daily-zen");
    expect(screen.getByRole("button", { name: "禅" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Nano Growth" })).toBeNull();
    first.unmount();

    // Case 2: Duplicate display name across PA and managed agent on same device -> shows device name and never flickers when searching
    mockZenBackend({
      personalBinding: {
        binding_id: "b-1",
        owner_id: "user-1",
        owner_user_id: "user-1",
        node_id: "node-1",
        node_epoch: 1,
        conversation_id: "chat-pa",
        agent_id: "my-pa",
        display_name: "小助手",
        status: "active",
      },
      contacts: [
        { user_id: "u-pa", kind: "agent", agent_id: "my-pa", owner_id: "user-1", owner_user_id: "user-1", display_name: "小助手", role: "personal", node_name: "MacBook-Air", status: "online" },
        { user_id: "u-a2", kind: "agent", agent_id: "helper-2", owner_id: "user-1", owner_user_id: "user-1", display_name: "小助手", signature: "工程助手", node_name: "MacBook-Air", status: "online" },
      ],
    });

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    const searchBox = await screen.findByRole("searchbox");
    const helperRow = await screen.findByText("工程助手");
    expect(helperRow.closest("button")).toHaveTextContent("MacBook-Air");

    // Narrow search to single row -> device label remains stable (computed before filtering)
    await user.type(searchBox, "helper-2");
    expect(screen.getByText("工程助手").closest("button")).toHaveTextContent("MacBook-Air");
  });

  it("unifies Chinese user-facing terminology to 助手 across shell, rail, and lifecycle notices", async () => {
    expect(i18n.t("shell.tabs.agents")).toBe("助手");
    expect(i18n.t("shell.userMenu.newAgent")).toBe("创建助手");
    expect(i18n.t("agents.managedGroup")).toBe("我管理的助手");

    mockZenBackend();
    const { unmount } = renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/agents/daily-zen?view=overview"],
    });
    const rail = await screen.findByTestId("agents-rail-desktop");
    expect(within(rail).getByText("助手")).toBeVisible();
    expect(within(rail).queryByText("智能体")).toBeNull();
    unmount();

    const client = createTestQueryClient();
    const notice = render(withMemoryDataRouter(client, <AgentLifecycleChatNotice agentId="daily-zen" name="禅" deleted />));
    expect(notice.container).toHaveTextContent("禅 · 助手已删除");
  });
});
