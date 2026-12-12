import { QueryClient } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { i18n } from "../../../i18n";
import { applyAgentStatusEvent } from "../../settings/agents/agent-status-ws-consumer";
import type { Conversation, Message } from "../chat-types";
import { formatSystemNotice } from "../system-notice";
import type { AgentRowProps } from "../../settings/agents/agent-row";
import type { NewGroupModalProps } from "./new-group-modal";
import { AgentHealthBanner, AgentProcessingFailedNotice, type BannerAgentHealth } from "./agent-health-ui";
import { Avatar, ConversationAvatar, agentPresenceStatus } from "./avatar";

describe("feat-926 Web/Desktop agent health & failure notice UI", () => {
  it("requires complete presence inputs even when transport fields are optional", () => {
    type Row = AgentRowProps["agent"];
    type GroupEntry = NewGroupModalProps["agents"][number];
    expectTypeOf<Parameters<typeof agentPresenceStatus>["length"]>().toEqualTypeOf<2>();
    expectTypeOf<Row>().toMatchTypeOf<{ node_status: string | null; health: { state: string } | null }>();
    expectTypeOf<BannerAgentHealth>().toMatchTypeOf<{ health: { state: string } | null }>();
    expectTypeOf<{ kind: "agent"; agent_id: string; display_name: string }>().not.toMatchTypeOf<GroupEntry>();
  });

  it("resolves 3-state presence dot with offline > degraded > online precedence and keeps PairAvatar dot-free", () => {
    expect(agentPresenceStatus("offline", { state: "degraded" })).toBe("offline");
    expect(agentPresenceStatus("online", { state: "degraded" })).toBe("degraded");
    expect(agentPresenceStatus("online", { state: "healthy" })).toBe("online");
    expect(agentPresenceStatus("online", null)).toBe("online");

    const { container } = render(
      <div>
        <Avatar id="agent:pa" size={36} status="degraded" />
      </div>,
    );
    expect(container.querySelector(".chat-avatar-status--degraded")).not.toBeNull();

    const aiCollab: Conversation = {
      id: "c_collab",
      title: "Personal Agent ↔ 家庭健康助手",
      type: "direct",
      direct_kind: "agent-agent",
      is_observer: true,
      owner_id: "u_owner",
      creator_id: "u_pa",
      participants: [
        { type: "agent", id: "pa", user_id: "u_pa", display_name: "Personal Agent" },
        { type: "agent", id: "health", user_id: "u_health", display_name: "家庭健康助手" },
      ],
      participant_ids: ["u_pa", "u_health"],
      unread_count: 0,
      is_pinned: false,
      is_muted: false,
      last_message_at: null,
      last_message_preview: null,
      created_at: "2026-12-10T08:00:00.000Z",
    };
    const pairView = render(
      <ConversationAvatar chat={aiCollab} selfUserId="u_owner" size={36} status="degraded" groupLabel="群聊" />,
    );
    expect(pairView.container.querySelector(".chat-pair-avatar")).not.toBeNull();
    expect(pairView.container.querySelector(".chat-avatar-status")).toBeNull();
  });

  it("renders AgentHealthBanner with owner diagnostics & links vs strictly desensitized peer view", () => {
    const ownerRender = render(
      <MemoryRouter>
        <AgentHealthBanner
          agents={[
            {
              agent_id: "pa",
              display_name: "Personal Agent",
              status: "online",
              isOwner: true,
              health: {
                state: "degraded",
                failure_category: "model_unavailable",
                failed_model: "claude-opus-5-5",
                consecutive_failures: 3,
              },
            },
            {
              agent_id: "offline-agent",
              display_name: "Offline Agent",
              status: "offline",
              isOwner: true,
              health: { state: "degraded", failure_category: "auth_failed" },
            },
          ]}
        />
      </MemoryRouter>,
    );

    const banner = ownerRender.getByTestId("agent-health-banner-pa");
    expect(banner).toHaveTextContent("Personal Agent");
    expect(banner).toHaveTextContent("claude-opus-5-5");
    expect(banner).toHaveTextContent("3");
    expect(within(banner).getByRole("link", { name: i18n.t("chat.messagePane.agentHealth.switchModel") })).toHaveAttribute(
      "href",
      "/settings/agents/pa",
    );
    expect(within(banner).getByRole("link", { name: i18n.t("chat.messagePane.agentHealth.openWork") })).toHaveAttribute(
      "href",
      "/settings/agents/pa?view=work",
    );
    // Offline agent must not display degraded banner
    expect(ownerRender.queryByTestId("agent-health-banner-offline-agent")).toBeNull();
    ownerRender.unmount();

    const peerRender = render(
      <MemoryRouter>
        <AgentHealthBanner
          agents={[
            {
              agent_id: "pa",
              display_name: "Personal Agent",
              status: "online",
              isOwner: false,
              health: {
                state: "degraded",
                failure_category: "model_unavailable",
              },
            },
          ]}
        />
      </MemoryRouter>,
    );
    const peerBanner = peerRender.getByTestId("agent-health-banner-pa");
    expect(peerBanner).toHaveTextContent("Personal Agent");
    expect(peerBanner).not.toHaveTextContent("claude-opus-5-5");
    expect(within(peerBanner).queryByRole("link")).toBeNull();
  });

  it("renders AgentProcessingFailedNotice for owner retry & details, recovered state, and desensitized peer view", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const baseMsg: Message = {
      id: "m_notice_1",
      conversation_id: "c_dm",
      sender: { type: "system", id: "system", display_name: "System" },
      sender_user_id: "u_pa",
      sender_type: "system",
      content: "Personal Agent 未能完成处理：模型服务暂时不可用",
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-12-10T08:33:49.340Z",
      tool_calls: [],
      permission_requests: [],
      token_usage: null,
      system_notice: {
        kind: "agent_processing_failed",
        agent_id: "pa",
        agent_display_name: "Personal Agent",
        source_message_id: "m_src_1",
        failure_category: "model_unavailable",
        failed_model: "claude-opus-5-5",
        turn_id: "2793",
        detail: "503 No available accounts",
        failed_at: "2026-12-10T08:33:49.340Z",
        retry_state: "failed",
        retry_count: 0,
        can_retry: true,
      },
    };

    const { rerender } = render(
      <MemoryRouter>
        <AgentProcessingFailedNotice message={baseMsg} onRetryProcessing={onRetry} />
      </MemoryRouter>,
    );

    const card = screen.getByTestId("agent-failure-notice-m_notice_1");
    expect(card).toHaveTextContent("Personal Agent");
    expect(card).toHaveTextContent("claude-opus-5-5");
    expect(card).toHaveTextContent("2793");
    const retryBtn = within(card).getByRole("button", { name: i18n.t("chat.messagePane.failureNotice.retry") });
    await user.click(retryBtn);
    expect(onRetry).toHaveBeenCalledWith("m_notice_1");

    // Recovered state omits retry button and Switch model while keeping View work link
    rerender(
      <MemoryRouter>
        <AgentProcessingFailedNotice
          message={{
            ...baseMsg,
            system_notice: { ...baseMsg.system_notice!, retry_state: "recovered" },
          }}
          onRetryProcessing={onRetry}
        />
      </MemoryRouter>,
    );
    const recoveredCard = screen.getByTestId("agent-failure-notice-m_notice_1");
    expect(recoveredCard).toHaveAttribute("data-retry-state", "recovered");
    expect(within(recoveredCard).queryByRole("button")).toBeNull();
    expect(within(recoveredCard).queryByRole("link", { name: i18n.t("chat.messagePane.agentHealth.switchModel") })).toBeNull();
    expect(within(recoveredCard).getByRole("link", { name: i18n.t("chat.messagePane.agentHealth.openWork") })).toHaveAttribute(
      "href",
      "/settings/agents/pa?view=work",
    );

    // Non-owner view (server-stripped) shows no tech details, no retry button, no links
    rerender(
      <MemoryRouter>
        <AgentProcessingFailedNotice
          message={{
            ...baseMsg,
            system_notice: {
              kind: "agent_processing_failed",
              agent_id: "pa",
              agent_display_name: "Personal Agent",
              source_message_id: "m_src_1",
              failure_category: "model_unavailable",
              failed_at: "2026-12-10T08:33:49.340Z",
              retry_state: "failed",
              can_retry: false,
            },
          }}
          onRetryProcessing={onRetry}
        />
      </MemoryRouter>,
    );
    const peerCard = screen.getByTestId("agent-failure-notice-m_notice_1");
    expect(peerCard).not.toHaveTextContent("claude-opus-5-5");
    expect(within(peerCard).queryByRole("button")).toBeNull();
    expect(within(peerCard).queryByRole("link")).toBeNull();
  });

  it("patches health in place on agent.status_changed without resetting settings detail-state when node_status is unchanged", () => {
    const qc = new QueryClient();
    qc.setQueryData(["settings", "agents"], [
      { agent_id: "pa", display_name: "Personal Agent", node_status: "online", health: null },
    ]);
    qc.setQueryData(["settings", "agents", "pa", "detail-state"], {
      ready: true,
      liveCapabilities: true,
      capabilities: { models: [] },
      owningNode: { node_id: "n1" },
      config: { agent_id: "pa", node_status: "online", health: null },
    });

    applyAgentStatusEvent(qc, {
      eventType: "agent.status_changed",
      payload: {
        agent_id: "pa",
        status: "online",
        health: { state: "degraded", failure_category: "model_unavailable", failed_model: "claude-opus-5-5" },
      },
    });

    const detail = qc.getQueryData<{ ready: boolean; liveCapabilities: boolean; config: { health?: { state: string } } }>([
      "settings",
      "agents",
      "pa",
      "detail-state",
    ]);
    expect(detail?.ready).toBe(true);
    expect(detail?.liveCapabilities).toBe(true);
    expect(detail?.config.health?.state).toBe("degraded");

    // Flipping node_status to offline MUST still reset ready/liveCapabilities
    applyAgentStatusEvent(qc, {
      eventType: "agent.status_changed",
      payload: { agent_id: "pa", status: "offline" },
    });
    const offlineDetail = qc.getQueryData<{ ready: boolean; liveCapabilities: boolean; config: { node_status: string } }>([
      "settings",
      "agents",
      "pa",
      "detail-state",
    ]);
    expect(offlineDetail?.ready).toBe(false);
    expect(offlineDetail?.liveCapabilities).toBe(false);
    expect(offlineDetail?.config.node_status).toBe("offline");
    expect(offlineDetail?.config).toMatchObject({ health: { state: "degraded" } });
    applyAgentStatusEvent(qc, {
      eventType: "agent.status_changed",
      payload: { agent_id: "pa", status: "online", health: null },
    });
    expect(qc.getQueryData(["settings", "agents", "pa", "detail-state"])).toMatchObject({
      config: { node_status: "online", health: null },
    });
  });

  it("formats agent_processing_failed sidebar preview without leaking model details", () => {
    const text = formatSystemNotice(
      i18n.t.bind(i18n),
      {
        kind: "agent_processing_failed",
        agent_id: "pa",
        agent_display_name: "Personal Agent",
        failure_category: "model_unavailable",
        failed_model: "claude-opus-5-5",
      },
      true,
    );
    expect(text).toContain("Personal Agent");
    expect(text).not.toContain("claude-opus-5-5");
  });
});
