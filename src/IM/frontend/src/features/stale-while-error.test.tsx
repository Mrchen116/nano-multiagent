import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../i18n";
import { createTestQueryClient, withMemoryRouter } from "../test/query-providers";
import { httpFixture } from "../test/http-fixture";
import { TEST_AUTH_USER } from "../test/render-router";
import { useAuthStore } from "./auth/auth-store";
import { PeopleDirectoryPage } from "./people/people-directory-page";
import { AgentsListPage } from "./settings/agents/agents-list-page";
import { IdentityCardPopover, resolveIdentitySubject } from "./chat/components/identity-card-popover";
import { MessageTaskCards } from "./chat/components/message-task-cards";
import { GroupTaskPanel } from "./tasks/group-task-panel";
import { TaskFocusDesk } from "./tasks/task-focus-desk";
import { DesktopNodeOnboardingBanner } from "../desktop/desktop-node-onboarding-banner";
import { setDesktopBootContextForTest } from "../desktop/desktop-context";
import * as desktopApi from "../desktop/desktop-api";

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
      user: { ...TEST_AUTH_USER, team_role: "admin" as const, is_company_admin: true, membership_status: "active" },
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

  it("keeps PeopleDirectoryPage list and search input when a background directory refresh fails", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.endsWith("/people/" + TEST_AUTH_USER.id)) {
          return jsonResponse({person:{ user_id: TEST_AUTH_USER.id, kind:"human", display_name:"Me",username:"me"},agents:[]});
        }
        if (url.includes("/people")) {
          if (fail) return new Response(null, { status: 503 });
          return jsonResponse({
            items: [
              {person:{ user_id: TEST_AUTH_USER.id, kind: "human", display_name: "Me", username: "me" },agents:[]},
              {person:{ user_id: "u-2", kind: "human", display_name: "Lin Xia", username: "linxia" },agents:[]},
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
    expect(await screen.findByText("Lin Xia")).toBeVisible();

    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["people-directory", TEST_AUTH_USER.id] });
    });

    expect(await screen.findByText(/Could not refresh/i)).toBeVisible();
    expect(screen.getByRole("searchbox")).toHaveValue("Lin");
    expect(screen.getByText("Lin Xia")).toBeVisible();
  });

  it("keeps AgentsListPage rows visible when background contacts refresh fails", async () => {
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
      await client.invalidateQueries({ queryKey: ["contacts", TEST_AUTH_USER.id, "agents"] });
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

  it("keeps IdentityCardPopover work content and links visible when background activity poll fails", async () => {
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
    const actor = { type: "agent" as const, id: "agent-1", display_name: "Atlas" };
    const anchor = { actor, element: document.createElement("button") };
    const subject = resolveIdentitySubject({
      actor,
      globalAgentIds: ["agent-1"],
      manageableWorkAgentIds: ["agent-1"],
    });
    render(
      withMemoryRouter(
        client,
        <IdentityCardPopover anchor={anchor} subject={subject} onClose={() => {}} />,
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
});
