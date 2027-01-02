import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyWsEvent, emptyConversationState } from "../../chat/chat-stream-reducer";
import { EventSourceProposalCard } from "../../chat/components/event-source-proposal-card";
import { EventSourceServiceCard } from "../../chat/components/event-source-service-card";
import { AgentEventSourcesPanel } from "./agent-event-sources-panel";
import { applyAgentStatusEvent } from "./agent-status-ws-consumer";
import * as api from "./event-sources-api";

vi.mock("./event-sources-api", async () => {
  const actual = await vi.importActual<typeof import("./event-sources-api")>("./event-sources-api");
  return {
    ...actual,
    listAgentEventSources: vi.fn(),
    createAgentEventSource: vi.fn(),
    updateAgentEventSource: vi.fn(),
    deleteAgentEventSource: vi.fn(),
    listEventSourceRecent: vi.fn(),
    confirmEventSourceProposal: vi.fn(),
    cancelEventSourceProposal: vi.fn(),
  };
});

function renderWithProviders(ui: React.ReactElement, initialUrl = "/settings/agents/pa-1?view=events") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialUrl]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("AgentEventSourcesPanel & EventSourceProposalCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("disables all write actions including chat assist when node is offline", async () => {
    vi.mocked(api.listAgentEventSources).mockResolvedValue({
      agent_id: "pa-1",
      node_id: "node-1",
      node_online: false,
      capabilities: { gmail_oauth_configured: false },
      sources: [],
    });

    renderWithProviders(<AgentEventSourcesPanel agentId="pa-1" nodeStatus="offline" />);
    await waitFor(() => expect(screen.getByTestId("event-sources-offline-banner")).toBeInTheDocument());
    expect(screen.getByTestId("event-sources-add-btn")).toBeDisabled();
    expect(screen.getByTestId("event-sources-chat-assist-btn")).toBeDisabled();
  });

  it("creates a Webhook source inside an outer AgentDetailPage <form> without triggering outer form submit and reveals one-time token", async () => {
    const outerSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    vi.mocked(api.listAgentEventSources).mockResolvedValue({
      agent_id: "pa-1",
      node_id: "node-1",
      node_online: true,
      capabilities: { gmail_oauth_configured: true },
      sources: [],
    });
    vi.mocked(api.createAgentEventSource).mockResolvedValue({
      source: {
        source_id: "es-wh-1",
        agent_id: "pa-1",
        node_id: "node-1",
        source_type: "webhook",
        display_name: "Shortcuts Webhook",
        enabled: true,
        config: { default_delivery: "silent_inbox" },
        secret_configured: true,
        webhook_endpoint: "https://im.example.com/hooks/events/es-wh-1",
        webhook_token_preview: "evt_live_abc…1234",
        source_revision: 1,
        secret_revision: 0,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
        observed: { runtime_state: "running", observed_revision: 1, rejected_count: 0 },
      },
      webhook_token: "evt_live_one_time_secret_token",
    });

    renderWithProviders(
      <form data-testid="outer-agent-detail-form" onSubmit={outerSubmit}>
        <AgentEventSourcesPanel agentId="pa-1" nodeStatus="online" />
      </form>,
    );
    await waitFor(() => expect(screen.getByTestId("event-sources-empty")).toBeInTheDocument());

    expect(screen.getAllByRole("button")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("event-sources-add-btn"));
    fireEvent.click(screen.getByTestId("event-source-type-webhook"));
    fireEvent.click(screen.getByTestId("event-source-modal-submit"));

    await waitFor(() => expect(screen.getByTestId("webhook-token-modal")).toBeInTheDocument());
    expect(outerSubmit).not.toHaveBeenCalled();
    expect(api.createAgentEventSource).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("webhook-modal-token")).toHaveTextContent("evt_live_one_time_secret_token");
    expect(screen.getByTestId("webhook-modal-endpoint")).toHaveTextContent("https://im.example.com/hooks/events/es-wh-1");
  });

  it("requires explicit confirmation dialog before deleting an event source", async () => {
    vi.mocked(api.listAgentEventSources).mockResolvedValue({
      agent_id: "pa-1",
      node_id: "node-1",
      node_online: true,
      capabilities: { gmail_oauth_configured: false },
      sources: [
        {
          source_id: "es-del-1",
          agent_id: "pa-1",
          node_id: "node-1",
          source_type: "webhook",
          display_name: "Temp Hook",
          enabled: true,
          config: { default_delivery: "silent_inbox" },
          secret_configured: true,
          webhook_endpoint: "https://im.example.com/hooks/events/es-del-1",
          source_revision: 1,
          secret_revision: 0,
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          observed: { runtime_state: "running", observed_revision: 1, rejected_count: 0 },
        },
      ],
    });
    vi.mocked(api.deleteAgentEventSource).mockResolvedValue({ deleted: true, source_id: "es-del-1" });

    renderWithProviders(<AgentEventSourcesPanel agentId="pa-1" nodeStatus="online" />);
    await waitFor(() => expect(screen.getByTestId("event-source-more-es-del-1")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("event-source-more-es-del-1"));
    fireEvent.click(screen.getByTestId("event-source-delete-es-del-1"));
    expect(api.deleteAgentEventSource).not.toHaveBeenCalled();
    expect(screen.getByTestId("event-source-delete-confirm")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("event-source-delete-confirm-btn"));
    await waitFor(() => expect(api.deleteAgentEventSource).toHaveBeenCalledWith("pa-1", "es-del-1"));
  });

  it("hides inline retry during reconnecting and shows inline retry + gap on paused_error", async () => {
    vi.mocked(api.listAgentEventSources).mockResolvedValue({
      agent_id: "pa-1",
      node_id: "node-1",
      node_online: true,
      capabilities: { gmail_oauth_configured: true },
      sources: [
        {
          source_id: "es-reconn",
          agent_id: "pa-1",
          node_id: "node-1",
          source_type: "local_plugin",
          display_name: "GitHub Watcher",
          enabled: true,
          config: { poll_interval_seconds: 60 },
          secret_configured: false,
          source_revision: 1,
          secret_revision: 0,
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          observed: { runtime_state: "error", health_phase: "reconnecting", observed_revision: 1, rejected_count: 0 },
        },
        {
          source_id: "es-paused",
          agent_id: "pa-1",
          node_id: "node-1",
          source_type: "local_plugin",
          display_name: "Jira Watcher",
          enabled: true,
          config: { poll_interval_seconds: 60 },
          secret_configured: false,
          source_revision: 1,
          secret_revision: 0,
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          observed: {
            runtime_state: "error",
            health_phase: "paused_error",
            observed_revision: 1,
            rejected_count: 0,
            coverage_gap: { from: "2026-12-01T01:00:00Z", to: "2026-12-01T01:30:00Z", reason: "paused_error" },
          },
        },
      ],
    });

    renderWithProviders(<AgentEventSourcesPanel agentId="pa-1" nodeStatus="online" />);
    await waitFor(() => expect(screen.getByTestId("event-source-item-es-reconn")).toBeInTheDocument());
    expect(screen.queryByTestId("event-source-retry-es-reconn")).not.toBeInTheDocument();
    expect(screen.getByTestId("event-source-retry-es-paused")).toBeInTheDocument();
    expect(screen.getByTestId("event-source-gap-es-paused")).toBeInTheDocument();
  });

  it("edits a managed poll local_plugin without requiring command and preserves managed artifact fields", async () => {
    const managedSource = {
      source_id: "es-managed-1",
      agent_id: "pa-1",
      node_id: "node-1",
      source_type: "local_plugin" as const,
      display_name: "Feed Watcher",
      enabled: true,
      config: {
        runtime: "node",
        entry_filename: "poll.mjs",
        artifact_ref: "stage:stg_1",
        artifact_digest: "a".repeat(64),
        poll_interval_seconds: 15,
        summary_note: "每 15 秒检查",
      },
      secret_configured: false,
      source_revision: 1,
      secret_revision: 0,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      observed: { runtime_state: "running" as const, health_phase: "healthy" as const, observed_revision: 1, rejected_count: 0 },
    };
    vi.mocked(api.listAgentEventSources).mockResolvedValue({
      agent_id: "pa-1", node_id: "node-1", node_online: true, capabilities: { gmail_oauth_configured: false },
      sources: [managedSource],
    });
    vi.mocked(api.updateAgentEventSource).mockResolvedValue({ source: managedSource });

    renderWithProviders(<AgentEventSourcesPanel agentId="pa-1" nodeStatus="online" />);
    await waitFor(() => expect(screen.getByTestId("event-source-more-es-managed-1")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("event-source-more-es-managed-1"));
    fireEvent.click(screen.getByRole("menuitem", { name: /edit|编辑/i }));
    fireEvent.click(screen.getByTestId("event-source-modal-submit"));

    await waitFor(() => expect(api.updateAgentEventSource).toHaveBeenCalledWith(
      "pa-1",
      "es-managed-1",
      expect.objectContaining({
        config: expect.objectContaining({
          runtime: "node",
          entry_filename: "poll.mjs",
          artifact_digest: "a".repeat(64),
          poll_interval_seconds: 15,
        }),
      }),
      managedSource,
    ));
  });

  it("preserves summary_note in top 3 items while filtering duplicate Name on ordinary proposal card", () => {
    renderWithProviders(
      <EventSourceProposalCard
        proposal={{
          proposal_id: "esp-ord-1",
          agent_id: "pa-1",
          action: "create",
          source_type: "local_plugin",
          display_name: "Feed Watcher",
          summary_items: [
            { label: "类型", value: "节点本地监听 (Local Plugin)" },
            { label: "名称", value: "Feed Watcher" },
            { label: "检查频率", value: "每 15 秒" },
            { label: "启动命令", value: "node poll.mjs" },
            { label: "说明", value: "发现新条目立即私聊提醒" },
          ],
          status: "pending",
          expires_at: "2026-12-02T00:00:00Z",
        }}
      />,
    );
    expect(screen.getByTestId("event-source-proposal-card-esp-ord-1")).toHaveTextContent("发现新条目立即私聊提醒");
  });

  it("renders fault_repair proposal card details and muted fallback service card updates", () => {
    renderWithProviders(
      <div>
        <EventSourceProposalCard
          proposal={{
            proposal_id: "esp-fix-1",
            agent_id: "pa-1",
            action: "update",
            origin: "fault_repair",
            source_type: "local_plugin",
            display_name: "GitHub Watcher",
            diagnosis_summary: "API 响应格式变更导致解析异常",
            change_summary: "兼容新版 JSON 字段并保留原有游标",
            diff_preview: "- data.items\n+ data.results ?? data.items",
            artifact_digest: "abc123def4567890",
            summary_items: [],
            status: "pending",
            expires_at: "2026-12-02T00:00:00Z",
          }}
        />
        <EventSourceServiceCard
          card={{
            card_id: "esc-1",
            card_key: "agent:pa-1:source:es-1:incident:inc-1",
            agent_id: "pa-1",
            source_id: "es-1",
            display_name: "GitHub Watcher",
            source_type: "local_plugin",
            incident_id: "inc-1",
            reason_code: "llm_unavailable",
            health_phase: "paused_error",
            settings_path: "/settings/agents/pa-1?view=events",
            updated_at: "2026-12-01T02:00:00Z",
          }}
        />
      </div>,
    );

    const cardEl = screen.getByTestId("event-source-proposal-card-esp-fix-1");
    expect(cardEl).toHaveAttribute("data-proposal-origin", "fault_repair");
    expect(screen.getByTestId("proposal-fault-repair-banner")).toBeInTheDocument();
    expect(cardEl).toHaveTextContent("API 响应格式变更导致解析异常");
    expect(cardEl).toHaveTextContent("兼容新版 JSON 字段并保留原有游标");
    expect(cardEl).toHaveTextContent("- data.items");
    expect(screen.getByTestId("event-source-service-card-esc-1")).toHaveTextContent("GitHub Watcher");

    const updatedState = applyWsEvent(
      {
        ...emptyConversationState,
        conversation_id: "dm-1",
        messages: [{
          id: "m-card", conversation_id: "dm-1",
          sender: { type: "agent" as const, id: "pa-1", display_name: "PA" },
          sender_user_id: "agent-user", sender_type: "agent", content: "服务卡片",
          attachments: [], delivery_status: "completed" as const,
          created_at: "2026-12-01T02:00:00Z", permission_requests: [],
          event_source_service_card: {
            card_id: "esc-1", card_key: "k1", agent_id: "pa-1", source_id: "es-1",
            display_name: "GitHub Watcher", source_type: "local_plugin", incident_id: "inc-1",
            reason_code: "llm_unavailable", health_phase: "paused_error",
            settings_path: "/settings/agents/pa-1?view=events",
            updated_at: "2026-12-01T02:00:00Z",
          },
        }],
      },
      {
        type: "event_source.service_card.updated",
        conversation_id: "dm-1",
        message_id: "m-card",
        service_card: {
          card_id: "esc-1", card_key: "k1", agent_id: "pa-1", source_id: "es-1",
          display_name: "GitHub Watcher", source_type: "local_plugin", incident_id: "inc-1",
          reason_code: "recovered", health_phase: "healthy",
          settings_path: "/settings/agents/pa-1?view=events",
          updated_at: "2026-12-01T02:10:00Z",
        },
      },
    );
    expect(updatedState.messages[0]?.event_source_service_card?.health_phase).toBe("healthy");
  });

  it("confirms a chat Webhook proposal, shows security boundary, and opens shared one-time token modal", async () => {
    vi.mocked(api.confirmEventSourceProposal).mockResolvedValue({
      proposal: {
        proposal_id: "esp-1",
        agent_id: "pa-1",
        action: "create",
        source_type: "webhook",
        display_name: "Lock Webhook",
        summary_items: [{ label: "Type", value: "Webhook" }],
        status: "confirmed",
        expires_at: "2026-12-02T00:00:00Z",
      },
      source: {
        source_id: "es-wh-2",
        agent_id: "pa-1",
        node_id: "node-1",
        source_type: "webhook",
        display_name: "Lock Webhook",
        enabled: true,
        config: { default_delivery: "immediate_wake" },
        secret_configured: true,
        webhook_endpoint: "https://im.example.com/hooks/events/es-wh-2",
        source_revision: 1,
        secret_revision: 0,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
        observed: { runtime_state: "running", observed_revision: 1, rejected_count: 0 },
      },
      webhook_token: "evt_live_chat_confirm_token",
    });

    renderWithProviders(
      <EventSourceProposalCard
        proposal={{
          proposal_id: "esp-1",
          agent_id: "pa-1",
          action: "create",
          source_type: "webhook",
          display_name: "Lock Webhook",
          summary_items: [{ label: "Type", value: "Webhook" }],
          status: "pending",
          expires_at: "2026-12-02T00:00:00Z",
        }}
      />,
    );

    expect(screen.getByTestId("proposal-security-boundary")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("proposal-confirm-esp-1"));
    await waitFor(() => expect(screen.getByTestId("webhook-token-modal")).toBeInTheDocument());
    expect(screen.getByTestId("webhook-modal-token")).toHaveTextContent("evt_live_chat_confirm_token");
  });

  it("merges event_source_proposals in applyWsEvent and invalidates event-sources on WS status event", () => {
    const initial = {
      ...emptyConversationState,
      conversation_id: "dm-1",
      messages: [
        {
          id: "m-1",
          conversation_id: "dm-1",
          sender: { type: "agent" as const, id: "pa-1", display_name: "PA" },
          sender_user_id: "agent-user",
          sender_type: "agent",
          content: "Please confirm",
          attachments: [],
          delivery_status: "completed" as const,
          created_at: "2026-12-01T00:00:00Z",
          permission_requests: [],
          event_source_proposals: [
            {
              proposal_id: "esp-9",
              agent_id: "pa-1",
              action: "create" as const,
              source_type: "local_plugin" as const,
              display_name: "Lock",
              summary_items: [],
              status: "pending" as const,
              expires_at: "2026-12-02T00:00:00Z",
            },
          ],
        },
      ],
    };

    const next = applyWsEvent(initial, {
      type: "event_source.proposal.resolved",
      conversation_id: "dm-1",
      message_id: "m-1",
      proposal: {
        proposal_id: "esp-9",
        agent_id: "pa-1",
        action: "create",
        source_type: "local_plugin",
        display_name: "Lock",
        summary_items: [],
        status: "confirmed",
        expires_at: "2026-12-02T00:00:00Z",
      },
    });
    expect(next.messages[0]?.event_source_proposals?.[0]?.status).toBe("confirmed");

    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    applyAgentStatusEvent(client, {
      eventId: 1,
      eventType: "agent.event_source.status_changed",
      payload: { agent_id: "pa-1", source_id: "es-1" },
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["settings", "agents", "pa-1", "event-sources"] });
  });
});
