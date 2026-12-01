import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyWsEvent, emptyConversationState } from "../../chat/chat-stream-reducer";
import { EventSourceProposalCard } from "../../chat/components/event-source-proposal-card";
import { AgentEventSourcesPanel } from "./agent-event-sources-panel";
import { applyAgentStatusEvent } from "./agent-status-ws-consumer";
import * as api from "./event-sources-api";

vi.mock("./event-sources-api", async () => {
  const actual = await vi.importActual<typeof import("./event-sources-api")>("./event-sources-api");
  return {
    ...actual,
    listAgentEventSources: vi.fn(),
    createAgentEventSource: vi.fn(),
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
      sources: [],
    });

    renderWithProviders(<AgentEventSourcesPanel agentId="pa-1" nodeStatus="offline" />);
    await waitFor(() => expect(screen.getByTestId("event-sources-offline-banner")).toBeInTheDocument());
    expect(screen.getByTestId("event-sources-add-btn")).toBeDisabled();
    expect(screen.getByTestId("event-sources-chat-assist-btn")).toBeDisabled();
  });

  it("creates a Webhook source and reveals the one-time Bearer token modal", async () => {
    vi.mocked(api.listAgentEventSources).mockResolvedValue({
      agent_id: "pa-1",
      node_id: "node-1",
      node_online: true,
      sources: [],
    });
    vi.mocked(api.createAgentEventSource).mockResolvedValue({
      source: {
        source_id: "es-wh-1",
        agent_id: "pa-1",
        node_id: "node-1",
        source_type: "webhook",
        display_name: "快捷指令推送",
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

    renderWithProviders(<AgentEventSourcesPanel agentId="pa-1" nodeStatus="online" />);
    await waitFor(() => expect(screen.getByTestId("event-sources-empty")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("event-sources-add-btn"));
    fireEvent.click(screen.getByTestId("event-source-type-webhook"));
    fireEvent.click(screen.getByTestId("event-source-modal-submit"));

    await waitFor(() => expect(screen.getByTestId("webhook-token-modal")).toBeInTheDocument());
    expect(screen.getByTestId("webhook-modal-token")).toHaveTextContent("evt_live_one_time_secret_token");
    expect(screen.getByTestId("webhook-modal-endpoint")).toHaveTextContent("https://im.example.com/hooks/events/es-wh-1");
  });

  it("confirms a chat Webhook proposal and opens the shared one-time token modal", async () => {
    vi.mocked(api.confirmEventSourceProposal).mockResolvedValue({
      proposal: {
        proposal_id: "esp-1",
        agent_id: "pa-1",
        action: "create",
        source_type: "webhook",
        display_name: "门锁 Webhook",
        summary_items: [{ label: "类型", value: "通用外部推送 (Webhook)" }],
        status: "confirmed",
        expires_at: "2026-12-02T00:00:00Z",
      },
      source: {
        source_id: "es-wh-2",
        agent_id: "pa-1",
        node_id: "node-1",
        source_type: "webhook",
        display_name: "门锁 Webhook",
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
          display_name: "门锁 Webhook",
          summary_items: [{ label: "类型", value: "通用外部推送 (Webhook)" }],
          status: "pending",
          expires_at: "2026-12-02T00:00:00Z",
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("proposal-confirm-esp-1"));
    await waitFor(() => expect(screen.getByTestId("webhook-token-modal")).toBeInTheDocument());
    expect(screen.getByTestId("webhook-modal-token")).toHaveTextContent("evt_live_chat_confirm_token");
  });

  it("merges event_source_proposals in chatStreamReducer and invalidates event-sources on WS status event", () => {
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
          content: "请确认",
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
