import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../i18n";
import { createTestQueryClient, withMemoryRouter } from "../test/query-providers";
import { conversationFixture } from "../test/conversation";
import { httpFixture } from "../test/http-fixture";
import { TEST_AUTH_USER } from "../test/render-router";
import { useAuthStore } from "./auth/auth-store";
import { PeopleDirectoryPage } from "./people/people-directory-page";
import { AgentsListPage } from "./settings/agents/agents-list-page";
import { AgentActivityPopover } from "./chat/components/agent-activity-popover";
import { MessageTaskCards } from "./chat/components/message-task-cards";
import { GroupTaskPanel } from "./tasks/group-task-panel";
import { TaskFocusDesk } from "./tasks/task-focus-desk";
import { AttachmentCapacityPanel } from "./settings/policies/attachment-capacity-panel";
import { NodeDetails } from "./settings/nodes/node-details";
import { NodeConnectGuide } from "./settings/nodes/node-connect-guide";
import { PersonalAgentSettings } from "./personal-agent/personal-agent-settings";
import { AgentEventSourcesPanel } from "./settings/agents/agent-event-sources-panel";
import { ChatWorkspacePage } from "./chat/chat-workspace-page";
import { DesktopNodeOnboardingBanner } from "../desktop/desktop-node-onboarding-banner";
import { setDesktopBootContextForTest } from "../desktop/desktop-context";
import * as desktopApi from "../desktop/desktop-api";
import * as eventSourcesApi from "./settings/agents/event-sources-api";

vi.mock("../realtime/user-stream", () => ({
  subscribeUserStream: () => () => {},
}));

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sampleTask = {
  graph_id: "g-1",
  node_id: "n-1",
  root_node_id: "n-1",
  root_title: "Ship release",
  scope_id: "n-1",
  title: "Review checklist",
  description: "Verify release checklist",
  status: "todo" as const,
  mode: "none" as const,
  revision: 1,
  can_edit: true,
  updated_at: "2026-12-01T00:00:00Z",
  updated_by: TEST_AUTH_USER.id,
  relative_url: "/tasks/g-1",
  conversation: {
    id: "c-1",
    title: "Release room",
    visibility: "public" as const,
    dissolved_at: null,
    is_member: true,
    can_write: true,
  },
};

describe("stale-while-error preservation across polled and settings views", () => {
  beforeEach(async () => {
    await act(async () => {
      setLanguage("en");
    });
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.getState().setSession({
      access_token: "test-token",
      user: { ...TEST_AUTH_USER, is_company_admin: true, membership_status: "active" },
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
  });

  it("keeps PeopleDirectoryPage list and search input when background contacts poll fails", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/contacts")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            items: [
              { user_id: TEST_AUTH_USER.id, kind: "human", display_name: "Me", username: "me" },
              { user_id: "u-2", kind: "human", display_name: "Lin Xia", username: "linxia" },
            ],
            next_cursor: null,
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    const client = createTestQueryClient();
    render(withMemoryRouter(client, <PeopleDirectoryPage />, { initialEntries: ["/people"] }));

    expect(await screen.findByText("Lin Xia")).toBeVisible();
    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "Lin");
    expect(search).toHaveValue("Lin");

    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["contacts", TEST_AUTH_USER.id] });
    });

    expect(await screen.findByText(/Could not refresh/i)).toBeVisible();
    expect(screen.getByRole("searchbox")).toHaveValue("Lin");
    expect(screen.getByText("Lin Xia")).toBeVisible();
  });

  it("keeps AgentsListPage rows visible when background public-agents poll fails", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/contacts")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            items: [
              {
                user_id: "u-agent-1",
                kind: "agent",
                agent_id: "agent-1",
                owner_id: TEST_AUTH_USER.id,
                display_name: "Atlas",
                description: "Ops helper",
                status: "online",
                work_mode: "global",
              },
            ],
            next_cursor: null,
          });
        }
        if (url.includes("/personal-agent")) return jsonResponse({ binding: null, creation: null });
        if (url.includes("/nodes")) return jsonResponse({ items: [] });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <Routes>
          <Route path="/settings/agents" element={<AgentsListPage />} />
        </Routes>,
        { initialEntries: ["/settings/agents"] },
      ),
    );

    expect(await screen.findByText("Atlas")).toBeVisible();

    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["public-agents", TEST_AUTH_USER.id] });
    });

    expect(await screen.findByText(/Could not refresh/i)).toBeVisible();
    expect(screen.getByText("Atlas")).toBeVisible();
  });

  it("keeps TaskFocusDesk, GroupTaskPanel, and MessageTaskCards visible when background task polling fails", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/task-graphs/focus")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            counts: { needs_you: 0, stashed: 0, active: 1, goals: 0, completed: 0 },
            completed_count: 0,
            needs_you: [],
            stashed: [],
            active: [sampleTask],
            goals: [],
            completed: [],
            next_cursors: { needs_you: null, stashed: null, active: null, goals: null, completed: null },
          });
        }
        if (url.includes("/task-activity") || url.includes("/task-graphs/nodes")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({ items: [sampleTask] });
        }
        if (url.includes("/conversations")) return jsonResponse({ items: [{ id: "c-1", title: "Release room", type: "group" }] });
        if (url.includes("/contacts")) return jsonResponse({ items: [], next_cursor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <>
          <TaskFocusDesk onSelectCard={() => {}} onOpenEditor={() => {}} />
          <GroupTaskPanel conversationId="c-1" onClose={() => {}} />
          <MessageTaskCards
            refs={[{ graph_id: "g-1", node_id: "n-1" }]}
            conversationId="c-1"
            canWrite={true}
          />
        </>,
        { initialEntries: ["/tasks"] },
      ),
    );

    await waitFor(() => expect(screen.getAllByText("Review checklist").length).toBe(3));

    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["task-graphs"] });
    });

    await waitFor(() => expect(screen.getAllByRole("status").length).toBeGreaterThanOrEqual(2));
    expect(screen.getAllByText("Review checklist").length).toBe(3);
  });

  it("keeps AgentActivityPopover content and links visible when background activity poll fails", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/work/activity")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            revision: 1,
            main_session_id: "main",
            next_cursor: null,
            latest_tool: null,
            main_execution: "idle",
            node_connection_state: "online",
            record_sync_state: "current",
            running_count: 1,
            waiting_permission_count: 0,
            sessions: [{ scope: "worker", runtime: "claude", status: "running", session_id: "w-1", title: "Audit routes", has_work_records: true }],
          });
        }
        return jsonResponse({});
      }),
    );

    const client = createTestQueryClient();
    const anchor = { agentId: "agent-1", name: "Atlas", element: document.createElement("button") };
    render(
      withMemoryRouter(
        client,
        <AgentActivityPopover anchor={anchor} canConfigure={true} onClose={() => {}} />,
        { initialEntries: ["/"] },
      ),
    );

    expect(await screen.findByRole("link", { name: "Audit routes" })).toBeVisible();

    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["chat-work-activity", "agent-1"] });
    });

    expect(await screen.findByRole("status")).toBeVisible();
    expect(screen.getByRole("link", { name: "Audit routes" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Open|Work/i })).toBeVisible();
  });

  it("keeps DesktopNodeOnboardingBanner actions visible when background local inspect poll fails", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    const inspectSpy = vi.spyOn(desktopApi, "inspectDesktopLocalNode").mockResolvedValue({
      ownership: "managed_stopped",
      node_id: "node-local",
      running: false,
      ready: false,
      connected: false,
      logs: ["boot failed: missing binary"],
    } as Awaited<ReturnType<typeof desktopApi.inspectDesktopLocalNode>>);

    const client = createTestQueryClient();
    render(
      withMemoryRouter(client, <DesktopNodeOnboardingBanner inline />, { initialEntries: ["/onboarding"] }),
    );

    expect(await screen.findByRole("button", { name: "Retry connection" })).toBeVisible();

    inspectSpy.mockRejectedValueOnce(new Error("ipc timeout"));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["desktop", "local-node", TEST_AUTH_USER.id] });
    });

    expect(await screen.findByText(/local status could not be refreshed/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry connection" })).toBeVisible();
  });

  it("keeps AttachmentCapacityPanel, NodeDetails, NodeConnectGuide, PersonalAgentSettings, and AgentEventSourcesPanel mounted on refetch failure", async () => {
    let fail = false;
    const listSourcesSpy = vi.spyOn(eventSourcesApi, "listAgentEventSources").mockImplementation(async () => {
      if (fail) throw new Error("event sources down");
      return {
        agent_id: "agent-1",
        node_id: "node-1",
        node_online: true,
        capabilities: { gmail_oauth_configured: false },
        sources: [
          {
            source_id: "src-1",
            agent_id: "agent-1",
            node_id: "node-1",
            source_type: "webhook",
            display_name: "GitHub Hook",
            enabled: true,
            config: { default_delivery: "silent_inbox" },
            secret_configured: true,
            webhook_endpoint: "https://im.test/hooks/events/src-1",
            webhook_token_preview: "evt_live_abc…1234",
            source_revision: 1,
            secret_revision: 0,
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
            observed: { runtime_state: "running", observed_revision: 1, rejected_count: 0 },
          },
        ],
      };
    });

    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/attachments/capacity")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            service: { used_bytes: 2048, reserved_bytes: 1024, limit_bytes: 10240, full: false },
            owners: [],
          });
        }
        if (url.includes("/onboarding")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            nodes: [{ node_id: "node-1", node_name: "Studio", alias: null, status: "online" }],
            agents: [{ agent_id: "agent-1", node_id: "node-1", display_name: "Atlas", default_model: null, workspace_root: null, work_mode: "global" }],
            install: { available: true, origin: "https://im.test", command: "curl -s https://im.test/install.sh | sh", script_url: "" },
          });
        }
        if (url.includes("/personal-agent/blocks")) return jsonResponse({ items: [] });
        if (url.includes("/personal-agent")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            binding: {
              binding_id: "b-1",
              agent_id: "agent-pa",
              conversation_id: "c-pa",
              node_id: "node-1",
              node_epoch: 1,
              owner_id: TEST_AUTH_USER.id,
              owner_user_id: TEST_AUTH_USER.id,
              display_name: "My PA",
              status: "active",
            },
            policy: {
              revision: 1,
              excluded_conversation_ids: [],
            },
            creation: null,
          });
        }
        if (url.includes("/conversations")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            items: [conversationFixture("c-team", "Team room")],
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    const client = createTestQueryClient();
    const node = {
      node_id: "node-1",
      owner_id: TEST_AUTH_USER.id,
      node_name: "Studio",
      alias: null,
      status: "offline",
      version: "1.0.0",
      agent_count: 1,
      relay_enabled: true,
      reporting_enabled: true,
      last_heartbeat_at: "2026-12-01T00:00:00Z",
      last_error: "",
    };

    render(
      withMemoryRouter(
        client,
        <>
          <AttachmentCapacityPanel />
          <NodeDetails node={node} pending={false} error={false} save={async () => {}} resetError={() => {}} />
          <NodeConnectGuide onRefresh={() => {}} />
          <PersonalAgentSettings agentId="agent-pa" />
          <AgentEventSourcesPanel agentId="agent-1" />
        </>,
        { initialEntries: ["/settings"] },
      ),
    );

    expect(await screen.findByText("3 KiB")).toBeVisible();
    expect(await screen.findByText("Atlas")).toBeVisible();
    expect(await screen.findByText(/curl -s https:\/\/im\.test\/install\.sh/)).toBeVisible();
    expect(await screen.findByText("Team room")).toBeInTheDocument();
    expect(await screen.findByText("GitHub Hook")).toBeVisible();

    fail = true;
    await act(async () => {
      await client.invalidateQueries();
    });

    await waitFor(() => expect(screen.getAllByRole("status").length).toBeGreaterThanOrEqual(4));
    expect(screen.getByText("3 KiB")).toBeVisible();
    expect(screen.getByText("Atlas")).toBeVisible();
    expect(screen.getByText(/curl -s https:\/\/im\.test\/install\.sh/)).toBeVisible();
    expect(screen.getByText("Team room")).toBeInTheDocument();
    expect(screen.getByText("GitHub Hook")).toBeVisible();
    listSourcesSpy.mockRestore();
  });

  it("keeps ChatWorkspacePage personal assistant sidebar entry reachable and FirstUseWelcome mounted on poll failure", async () => {
    let failPersonal = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/personal-agent/incidents")) return jsonResponse({ items: [] });
        if (url.includes("/personal-agent")) {
          if (failPersonal) return new Response(null, { status: 503 });
          return jsonResponse({
            binding: {
              binding_id: "b-1",
              agent_id: "agent-pa",
              conversation_id: "c-pa",
              node_id: "node-1",
              node_epoch: 1,
              owner_id: TEST_AUTH_USER.id,
              owner_user_id: TEST_AUTH_USER.id,
              display_name: "Pocket PA",
              status: "active",
            },
            policy: { revision: 1, excluded_conversation_ids: [] },
            creation: null,
          });
        }
        if (url.includes("/conversations")) {
          return jsonResponse({ items: [conversationFixture("c-pa", "Pocket PA", { type: "direct", direct_kind: "user-agent" })] });
        }
        if (url.includes("/contacts")) return jsonResponse({ items: [], next_cursor: null });
        if (url.includes("/nodes")) return jsonResponse({ items: [] });
        if (url.includes("/agents")) return jsonResponse({ items: [] });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createTestQueryClient();
    const view = render(
      withMemoryRouter(
        client,
        <Routes>
          <Route path="/chat" element={<ChatWorkspacePage />} />
          <Route path="/chat/:conversationId" element={<ChatWorkspacePage />} />
        </Routes>,
        { initialEntries: ["/chat"] },
      ),
    );

    expect(await screen.findByRole("button", { name: /Pocket PA/i })).toBeVisible();

    failPersonal = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["personal-agent", TEST_AUTH_USER.id] });
    });

    expect(await screen.findByRole("button", { name: /Retry|重试/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /Pocket PA/i })).toBeVisible();
    view.unmount();

    // Personal-space FirstUseWelcome stays mounted when background personal-agent poll fails
    failPersonal = false;
    useAuthStore.getState().setSession({
      access_token: "test-token",
      user: { ...TEST_AUTH_USER, membership_status: "personal" as unknown as typeof TEST_AUTH_USER.membership_status, owned_node_ids: [] },
    });
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/personal-agent/incidents")) return jsonResponse({ items: [] });
        if (url.includes("/personal-agent")) {
          if (failPersonal) return new Response(null, { status: 503 });
          return jsonResponse({ binding: null, policy: null, creation: null });
        }
        if (url.includes("/onboarding")) {
          return jsonResponse({
            nodes: [],
            agents: [],
            install: { available: true, origin: "https://im.test", command: "curl -s https://im.test/install.sh | sh", script_url: "" },
          });
        }
        if (url.includes("/conversations")) return jsonResponse({ items: [] });
        if (url.includes("/contacts")) return jsonResponse({ items: [], next_cursor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const welcomeClient = createTestQueryClient();
    render(
      withMemoryRouter(
        welcomeClient,
        <Routes>
          <Route path="/chat" element={<ChatWorkspacePage />} />
        </Routes>,
        { initialEntries: ["/chat"] },
      ),
    );

    const welcomeHeading = await screen.findByRole("heading", { level: 1 });
    expect(welcomeHeading).toBeVisible();

    failPersonal = true;
    await act(async () => {
      await welcomeClient.invalidateQueries({ queryKey: ["personal-agent", TEST_AUTH_USER.id] });
    });

    expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
