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
import { AgentProcessingFailedNotice } from "./agent-health-ui";
import { Avatar, ConversationAvatar, agentPresenceStatus } from "./avatar";

describe("feat-926 Web/Desktop agent health & failure notice UI", () => {
  it("requires complete presence inputs even when transport fields are optional", () => {
    type Row = AgentRowProps["agent"];
    type GroupEntry = NewGroupModalProps["agents"][number];
    expectTypeOf<Parameters<typeof agentPresenceStatus>["length"]>().toEqualTypeOf<2>();
    expectTypeOf<Row>().toMatchTypeOf<{ node_status: string | null; health: { state: string } | null }>();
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

  it("renders AgentProcessingFailedNotice for owner retry & details, recovered state, and desensitized peer view", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const raw = "503 No available accounts\n  " + "x".repeat(300) + "\n  actual cause";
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
        detail: raw,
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
    expect(card).not.toHaveTextContent("claude-opus-5-5");
    expect(screen.queryByRole("link")).toBeNull();
    const more = screen.getByRole("button", {name: i18n.t("chat.messagePane.failureNotice.more")});
    await user.click(more);
    expect(screen.getByRole("link", {name: i18n.t("chat.messagePane.agentHealth.openWork")})).toHaveAttribute("href", "/settings/agents/pa?view=work");
    await user.keyboard("{Escape}");
    expect(more).toHaveFocus();
    const details = within(card).getByRole("button", { name: i18n.t("chat.messagePane.failureNotice.detailsToggle") });
    await user.click(details);
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("pre")?.textContent).toBe(raw);
    expect(screen.getByText(/claude-opus-5-5/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: i18n.t("chat.messagePane.failureNotice.copy") }));
    expect(await navigator.clipboard.readText()).toBe(raw);
    await user.keyboard("{Escape}");
    expect(details).toHaveFocus();
    expect(screen.queryByText(/claude-opus-5-5/)).toBeNull();
    const retryBtn = within(card).getByRole("button", { name: i18n.t("chat.messagePane.failureNotice.retry") });
    await user.click(retryBtn);
    expect(onRetry).toHaveBeenCalledWith("m_notice_1");

    rerender(<MemoryRouter>
      <AgentProcessingFailedNotice isDirectChat message={{...baseMsg,system_notice:{...baseMsg.system_notice!,retry_state:"retrying"}}} onRetryProcessing={onRetry}/>
    </MemoryRouter>);
    expect(card).toHaveTextContent(i18n.t("chat.messagePane.failureNotice.retrying"));
    expect(card).not.toHaveTextContent("Personal Agent");
    expect(within(card).queryByRole("button", {name:i18n.t("chat.messagePane.failureNotice.retry")})).toBeNull();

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
    expect(recoveredCard).toHaveTextContent(i18n.t("chat.messagePane.failureNotice.retryDone"));
    expect(within(recoveredCard).queryByRole("button", {name:i18n.t("chat.messagePane.failureNotice.retry")})).toBeNull();

    rerender(<MemoryRouter>
      <AgentProcessingFailedNotice message={{...baseMsg,system_notice:{...baseMsg.system_notice!,retry_state:"failed",retry_interrupted:true}}} onRetryProcessing={onRetry}/>
    </MemoryRouter>);
    expect(recoveredCard).toHaveTextContent(i18n.t("chat.messagePane.failureNotice.interrupted"));
    expect(within(recoveredCard).getByRole("button", {name:i18n.t("chat.messagePane.failureNotice.retry")})).toBeEnabled();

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

  it("explains when no error text was returned", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter>
      <AgentProcessingFailedNotice message={{id:"empty",system_notice:{
        kind:"agent_processing_failed",agent_id:"pa",failure_category:"execution_failed",can_retry:true,
      }} as Message} />
    </MemoryRouter>);
    await user.click(screen.getByRole("button", {name:i18n.t("chat.messagePane.failureNotice.detailsToggle")}));
    expect(screen.getByText(i18n.t("chat.messagePane.failureNotice.noDetails"))).toBeVisible();
    expect(screen.queryByRole("button", {name:i18n.t("chat.messagePane.failureNotice.copy")})).toBeNull();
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
    expect(text).not.toContain("Personal Agent");
    expect(text).toBe(i18n.t("chat.messagePane.agentHealth.category.model_unavailable"));
    expect(formatSystemNotice(i18n.t.bind(i18n), {
      kind: "agent_processing_failed", agent_display_name:"Personal Agent", retry_state:"recovered",
    }, false)).toBe("Personal Agent · " + i18n.t("chat.messagePane.failureNotice.retryDone"));
    expect(text).not.toContain("claude-opus-5-5");
  });
});
