import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";

const listConversations = vi.fn();
let chatRenderError: Error | undefined;
let tasksRenderError: Error | undefined;

vi.mock("../features/chat/chat-workspace-page", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/chat/chat-workspace-page")>();
  return {
    ...actual,
    ChatWorkspacePage: function ChatWorkspacePage() {
      if (chatRenderError) throw chatRenderError;
      return <actual.ChatWorkspacePage />;
    }
  };
});

vi.mock("../features/tasks/task-graphs-page", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/tasks/task-graphs-page")>();
  return {
    ...actual,
    TaskGraphsPage: function TaskGraphsPage() {
      if (tasksRenderError) throw tasksRenderError;
      return <actual.TaskGraphsPage />;
    }
  };
});

vi.mock("../realtime/user-stream", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../realtime/user-stream")>();
  return { ...actual, subscribeUserStream: vi.fn(() => () => undefined) };
});

vi.mock("../features/chat/chat-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/chat/chat-api")>();
  return {
    ...actual,
    listConversations: () => listConversations()
  };
});

import { appRoutes } from "./router";
import { setLanguage } from "../i18n";
import { renderRouter, TEST_AUTH_USER } from "../test/render-router";

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}

function simulateBrowserWithoutLookbehind() {
  vi.stubGlobal("RegExp", new Proxy(RegExp, {
    construct(target, args, newTarget) {
      if (typeof args[0] === "string" && args[0].includes("(?<=")) {
        throw new SyntaxError("Invalid regular expression: invalid group specifier name");
      }
      return Reflect.construct(target, args, newTarget);
    }
  }));
}

describe("app routes", () => {
  beforeEach(() => {
    setLanguage("en");
    setViewportWidth(1280);
    const nodes = ["node-1", "node-2"].map(node_id => ({
      node_id, owner_id: "user-1", node_name: node_id === "node-2" ? "Route Mini" : "Default Laptop",
      status: "online", last_heartbeat_at: "2026-10-28T00:00:00Z", agent_count: 1, version: "test", relay_enabled:true, reporting_enabled:true, alias:null, last_error:null
    }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = String(input);
      if (url.includes("/im/v1/contacts?")) return Response.json({items: [{
        user_id: "agent-user", kind: "agent", agent_id: "route-agent", owner_id: "user-1",
        display_name: "Route Planner", node_name: "Route Mini", status: "online", work_mode: "single_thread"
      }], next_cursor: null});
      if (url.split("?")[0].endsWith("/im/v1/nodes")) return Response.json(nodes);
      if (url.endsWith("/im/v1/me")) return Response.json({
        ...TEST_AUTH_USER,
        user_id: TEST_AUTH_USER.id,
        avatar_version: null
      });
      if (url.endsWith("/im/v1/policies")) return Response.json({
        default_model: "fixture-model",
        max_turn_per_run: 12,
        max_attachment_size_mb: 15,
        retention_days: 30,
        audit_level: "basic",
        rate_limit_per_min: 45
      });
      if (url.includes("/im/v1/attachments/capacity")) return Response.json({
        service: { used_bytes: 0, reserved_bytes: 0, limit_bytes: 1024, full: false },
        owners: []
      });
      if (url.endsWith("/im/v1/onboarding")) return Response.json({
        nodes: [],
        agents: [],
        install: { available: false, origin: "", command: "", script_url: "" }
      });
      if (url.includes("/im/v1/company/members")) return Response.json({ members: [], next_cursor: null });
      if (url.endsWith("/im/v1/nodes/node-2/capabilities")) return Response.json({
        node_id: "node-2", node_name: "Route Mini", node_status: "online", skills: [], tools: [], features: [],
        models: [{name: "fixture-model", provider: "fixture"}], fixed_tools:[], inherited_approval_rules:null, platform_default_model: "fixture-model"
      });
      if (url.includes("/im/v1/nodes/node-2/approval?")) return Response.json({inherited_approval_rules: "codex"});
      if (url.endsWith("/im/v1/me/personal-agent")) return Response.json({binding: null, creation: null});
      return new Response(null, {status: 404});
    });
    listConversations.mockResolvedValue([
      {
        id: "conv-1",
        title: "You & Teammate",
        participants: [
          { type: "user", id: "user-1", display_name: "You" },
          { type: "user", id: "user-2", display_name: "Teammate" }
        ],
        participant_ids: ["user-1", "user-2"],
        type: "direct",
        direct_kind: "user-user",
        owner_id: "user-1",
        creator_id: "user-1",
        is_pinned: false,
        is_muted: false,
        last_message_preview: "",
        last_message_at: null,
        unread_count: 0,
        created_at: "2026-01-01T00:00:00Z"
      }
    ]);
  });

  afterEach(() => {
    chatRenderError = undefined;
    tasksRenderError = undefined;
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens the chat workspace from the authenticated root entry", async () => {
    renderRouter({ routes: appRoutes, initialEntries: ["/"] });

    expect((await screen.findAllByText("You & Teammate", {}, {timeout:4500})).length).toBeGreaterThan(0);
  });

  it.each(["/chat", "/chat/conv-1"])("explains how to open chat after a legacy Safari regex error at %s", async (initialEntry) => {
    simulateBrowserWithoutLookbehind();
    chatRenderError = new SyntaxError("Invalid regular expression: invalid group specifier name");
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderRouter({ routes: appRoutes, initialEntries: [initialEntry] });

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { name: "Update your browser to open chat" })).toBeVisible();
    expect(alert).toHaveTextContent("Safari 16.4");
    expect(alert).toHaveTextContent("Chrome");
    expect(alert).not.toHaveTextContent("invalid group specifier name");
    expect(screen.getByRole("navigation", { name: "primary" })).toBeVisible();
  });

  it("keeps unrelated chat errors separate from the browser version hint", async () => {
    simulateBrowserWithoutLookbehind();
    chatRenderError = new Error("Unexpected chat failure");
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderRouter({ routes: appRoutes, initialEntries: ["/chat/conv-1"] });

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(within(alert).getByText("Technical details")).toBeVisible();
    expect(within(alert).getByText("Unexpected chat failure", { exact: true })).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Reload page" })).toBeVisible();
    expect(within(alert).getByRole("link", { name: "Back to chats" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "primary" })).toBeVisible();
    expect(screen.queryByText("Update your browser to open chat")).not.toBeInTheDocument();
    expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
  });

  it("renders a localized friendly fallback instead of React Router's developer error screen on chunk load failure", async () => {
    chatRenderError = new TypeError(
      "Failed to fetch dynamically imported module: https://im.nanoim.win/assets/chat-workspace-page-C3E8Ube-.js"
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const enView = renderRouter({ routes: appRoutes, initialEntries: ["/chat"] });
    const enAlert = await screen.findByRole("alert");
    expect(within(enAlert).getByRole("heading", { name: "Failed to load page update" })).toBeVisible();
    expect(within(enAlert).getByRole("button", { name: "Reload page" })).toBeVisible();
    expect(within(enAlert).queryByRole("link", { name: "Back to chats" })).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "primary" })).toBeVisible();
    expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
    enView.unmount();

    setLanguage("zh");
    renderRouter({ routes: appRoutes, initialEntries: ["/chat"] });
    const zhAlert = await screen.findByRole("alert");
    expect(within(zhAlert).getByRole("heading", { name: "页面资源加载失败" })).toBeVisible();
    expect(within(zhAlert).getByRole("button", { name: "刷新页面" })).toBeVisible();
    expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
  });

  it("keeps the app shell visible when an inner route such as /tasks fails and lets mobile /chat/:id return to chats", async () => {
    tasksRenderError = new Error("Tasks render crash");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const tasksView = renderRouter({ routes: appRoutes, initialEntries: ["/tasks"] });
    const tasksAlert = await screen.findByRole("alert");
    expect(within(tasksAlert).getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(within(tasksAlert).getByRole("link", { name: "Back to chats" })).toHaveAttribute("href", "/chat");
    expect(screen.getByRole("navigation", { name: "primary" })).toBeVisible();
    tasksView.unmount();

    setViewportWidth(390);
    chatRenderError = new Error("Mobile chat error");
    renderRouter({ routes: appRoutes, initialEntries: ["/chat/conv-1"] });
    const mobileAlert = await screen.findByRole("alert");
    const backLink = within(mobileAlert).getByRole("link", { name: "Back to chats" });
    expect(backLink).toHaveAttribute("href", "/chat");
    expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
  });

  it("uses reload-only copy at /chat without a back link and offers Back to home when signed out", async () => {
    chatRenderError = new Error("Chat root error");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const chatView = renderRouter({ routes: appRoutes, initialEntries: ["/chat"] });
    const chatAlert = await screen.findByRole("alert");
    expect(chatAlert).toHaveTextContent("Reload the page to try again.");
    expect(chatAlert).not.toHaveTextContent("return to chats");
    expect(within(chatAlert).queryByRole("link")).not.toBeInTheDocument();
    chatView.unmount();

    chatRenderError = undefined;
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/unknown-route-404"],
      auth: null
    });
    const guestAlert = await screen.findByRole("alert");
    expect(within(guestAlert).getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(guestAlert).toHaveTextContent("return to the home page");
    expect(within(guestAlert).getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");
    expect(within(guestAlert).queryByRole("link", { name: "Back to chats" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Hey developer/i)).not.toBeInTheDocument();
  });

  it("refreshes the stale-chunk reload guard timestamp instead of clearing it when Reload page is clicked", async () => {
    chatRenderError = new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reloadSpy = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: reloadSpy }
    });

    renderRouter({ routes: appRoutes, initialEntries: ["/chat"] });
    const reloadBtn = await screen.findByRole("button", { name: "Reload page" });
    await userEvent.click(reloadBtn);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    const guardRaw = sessionStorage.getItem("crewden.chunk-reload.v1");
    expect(guardRaw).not.toBeNull();
    expect(JSON.parse(guardRaw!)).toMatchObject({ at: expect.any(Number) });
  });

  it("returns from the browser version hint on a mobile chat deep link", async () => {
    setViewportWidth(390);
    simulateBrowserWithoutLookbehind();
    chatRenderError = new SyntaxError("Invalid regular expression: invalid group specifier name");
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderRouter({ routes: appRoutes, initialEntries: ["/chat/conv-1"] });

    const back = await screen.findByRole("link", { name: "Back to chats" });
    chatRenderError = undefined;
    await userEvent.click(back);
    expect(await screen.findByRole("navigation", { name: "mobile" })).toBeVisible();
    expect(screen.queryByText("Update your browser to open chat")).not.toBeInTheDocument();
  });

  it("renders the bind confirmation route", async () => {
    renderRouter({ routes: appRoutes, initialEntries: ["/bind/confirm#token=test-token"] });

    expect(await screen.findByRole("heading", { name: "Connect your node" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect this node" })).toBeDisabled();
  });

  it("renders the settings agents entry", async () => {
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    const agent = await screen.findByRole("button", {name: "Route Planner"});
    expect(within(agent).queryByText("Route Mini")).toBeNull();
    expect(screen.getByTestId("agent-directory-toolbar")).toBeVisible();
    expect(screen.getByRole("searchbox")).toBeEnabled();
  });

  it("renders the node-scoped agent creation route", async () => {
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/nodes/node-2/agents/new"]
    });
    const form = within(await screen.findByTestId("agent-create"));
    expect(form.getByRole("heading", {name: "New agent"})).toBeVisible();
    expect(form.getByRole("textbox", {name: /Agent ID/})).toBeEnabled();
    expect(form.getByRole("textbox", {name: /Display name/i})).toBeEnabled();
    await form.findByRole("option", {name: /Route Mini/});
    expect(form.getByRole("combobox", {name: /Owning node/i})).toHaveValue("node-2");
    expect(screen.queryByText("Could not load agents.")).not.toBeInTheDocument();
  });

  it("redirects desktop /me to /settings/account and hides mobile /me back links across desktop settings pages", async () => {
    setViewportWidth(1280);
    const meRender = renderRouter({ routes: appRoutes, initialEntries: ["/me"] });
    expect(await screen.findByLabelText(/display name/i)).toBeInTheDocument();
    expect(screen.queryByTestId("me-page")).not.toBeInTheDocument();
    expect(meRender.container.querySelector('a[href="/me"]')).toBeNull();
    meRender.unmount();

    for (const path of ["/settings/account", "/settings/nodes", "/settings/policies", "/settings/models", "/settings/company"]) {
      const view = renderRouter({ routes: appRoutes, initialEntries: [path] });
      await screen.findByRole("navigation", { name: "primary" });
      await screen.findByRole("heading", { level: 1 });
      expect(view.container.querySelector('a[href="/me"]')).toBeNull();
      view.unmount();
    }
  });

  it("retains /me and renders localized ‹ Me back links on narrow mobile settings subpages", async () => {
    setViewportWidth(390);
    const meView = renderRouter({ routes: appRoutes, initialEntries: ["/me"] });
    expect(await screen.findByTestId("me-page")).toBeInTheDocument();
    meView.unmount();

    for (const [path, testId] of [
      ["/settings/account", "account-page-back"],
      ["/settings/nodes", "nodes-page-back"],
      ["/settings/policies", "policies-page-back"],
      ["/settings/models", "models-page-back"],
      ["/settings/company", "company-page-back"]
    ] as const) {
      const view = renderRouter({ routes: appRoutes, initialEntries: [path] });
      const backLink = await screen.findByTestId(testId);
      expect(backLink).toHaveAttribute("href", "/me");
      expect(backLink).toHaveTextContent(/Me/);
      view.unmount();
    }
  });
});
