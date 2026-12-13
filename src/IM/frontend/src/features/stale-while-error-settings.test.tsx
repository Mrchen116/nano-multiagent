import { act, render, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../i18n";
import { createTestQueryClient, withMemoryRouter } from "../test/query-providers";
import { conversationFixture } from "../test/conversation";
import { httpFixture } from "../test/http-fixture";
import { TEST_AUTH_USER } from "../test/render-router";
import { useAuthStore } from "./auth/auth-store";
import { AttachmentCapacityPanel } from "./settings/policies/attachment-capacity-panel";
import { NodeDetails } from "./settings/nodes/node-details";
import { NodeConnectGuide } from "./settings/nodes/node-connect-guide";
import { PersonalAgentSettings } from "./personal-agent/personal-agent-settings";
import { AgentEventSourcesPanel } from "./settings/agents/agent-event-sources-panel";
import { AccountSecurityCard } from "./settings/account/account-security-card";
import { ChatWorkspacePage } from "./chat/chat-workspace-page";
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

describe("stale-while-error preservation across secondary settings and chat PA views", () => {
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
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
    // Single transient poll failure keeps the sidebar quiet while preserving Pocket PA.
    expect(screen.queryByRole("button", { name: /Retry|重试/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pocket PA/i })).toBeVisible();

    // A second consecutive poll failure surfaces the retry notice while keeping Pocket PA reachable.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["personal-agent", TEST_AUTH_USER.id] });
    });

    expect(await screen.findByRole("button", { name: /Retry|重试/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /Pocket PA/i })).toBeVisible();
    view.unmount();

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

  it("keeps AccountSecurityCard loaded and shows a non-blocking status notice when background refetch fails", async () => {
    let failSecurity = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/me/security")) {
          if (failSecurity) return new Response(null, { status: 503 });
          return jsonResponse({
            email: "alex@example.com",
            email_verified: true,
            email_enabled: true,
            has_password: true,
            oauth_providers: [],
            available_oauth_providers: [],
          });
        }
        return jsonResponse({});
      }),
    );

    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <Routes>
          <Route path="/settings/account" element={<AccountSecurityCard />} />
        </Routes>,
        { initialEntries: ["/settings/account"] },
      ),
    );

    expect(await screen.findByText(/alex@example\.com/)).toBeVisible();

    failSecurity = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["settings", "account", "security"] });
    });

    expect(await screen.findByRole("status")).toBeVisible();
    expect(screen.getByText(/alex@example\.com/)).toBeVisible();
  });
});
