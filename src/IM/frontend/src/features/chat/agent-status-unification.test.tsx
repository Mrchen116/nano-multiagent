import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import vectors from "../../../../shared/agent-status-vectors.json";

import { i18n } from "../../i18n";
import {
  agentStatusLabel,
  avatarDotForStatus,
  deviceStatusLabel,
  resolveAgentStatus,
  resolveContactStatus,
  resolvePersonalAgentStatus,
  resolveDeviceStatus,
} from "./agent-presence";
import { AgentRow, statusOf } from "../settings/agents/agent-row";
import { AgentIdentity } from "../settings/agents/agent-detail-navigation";
import { AgentLifecycleChatNotice } from "../settings/agents/agent-lifecycle";
import { applyAgentStatusEvent } from "../settings/agents/agent-status-ws-consumer";
import { directAgentStatus } from "../personal-agent/personal-agent-collaboration";
import { NewGroupModal } from "./components/new-group-modal";
import { GroupSettings } from "./components/group-settings";
import { PersonalAgentEntry } from "./components/personal-agent-entry";
import { ConversationSidebar } from "./components/conversation-sidebar";
import { useAuthStore } from "../auth/auth-store";
import type { Contact } from "./contacts-api";

vi.mock("../settings/agents/agent-work-api", () => ({
  workReads: { activity: (id: string) => ({ path: `/work/activity/${id}`, init: {}, decode: (x: unknown) => x }) },
  workRequest: vi.fn(),
}));

describe("feat-989 Web unified agent status contract & UI surfaces", () => {
  it("matches every cross-platform golden vector in src/IM/shared/agent-status-vectors.json", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(10);
    for (const vector of vectors) {
      const display = resolveAgentStatus({
        node_status: vector.input.node_status,
        health: vector.input.health_state ? { state: vector.input.health_state as "healthy" | "degraded" } : null,
        lifecycle_disabled: vector.input.lifecycle_disabled,
        lifecycle_stopping: vector.input.lifecycle_stopping,
        is_deleted: vector.input.is_deleted,
        runtime_unavailable: vector.input.runtime_unavailable,
      });
      expect(display, vector.name).toBe(vector.expected.display_status);
      expect(avatarDotForStatus(display), vector.name).toBe(vector.expected.avatar_dot);
      expect(resolveDeviceStatus(vector.input.node_status), vector.name).toBe(vector.expected.device_status);
    }
  });

  it("combines the bound PA status with only its own directory entry", () => {
    const binding = { agent_id: "pa", status: "active" } as const;
    const unavailable = { ...binding, status: "unavailable" } as const;
    const pa: Contact = {
      kind: "agent", agent_id: "pa", user_id: "u_pa", display_name: "PA",
      status: "online", node_name: "Mac", lifecycle_disabled: false, lifecycle_stopping: false,
    };
    const other = { ...pa, agent_id: "other", lifecycle_disabled: true };
    expect(resolvePersonalAgentStatus(null, [pa])).toBeNull();
    expect(resolvePersonalAgentStatus(binding, [other])).toBeNull();
    expect(resolvePersonalAgentStatus(unavailable, [])).toBe("offline");
    expect(resolvePersonalAgentStatus(binding, [other, pa])).toBe("online");
    expect(resolvePersonalAgentStatus(unavailable, [pa])).toBe("offline");
    expect(resolvePersonalAgentStatus(binding, [{ ...pa, runtime_unavailable: true }])).toBe("offline");
    expect(resolvePersonalAgentStatus(unavailable, [{ ...pa, lifecycle_disabled: true }])).toBe("disabled");
  });

  it("never renders a green dot on a disabled or stopping agent on an online node across list, sidebar, modals, and identity header", async () => {
    await i18n.changeLanguage("zh-CN");
    const disabledContact: Contact = {
      kind: "agent",
      user_id: "u_agent_1",
      agent_id: "agent_1",
      display_name: "禁用助手",
      status: "online",
      lifecycle_disabled: true,
      lifecycle_stopping: false,
      node_name: "MacBook Pro",
    };
    const stoppingContact: Contact = {
      ...disabledContact,
      user_id: "u_agent_2",
      agent_id: "agent_2",
      display_name: "停用中助手",
      lifecycle_disabled: false,
      lifecycle_stopping: true,
    };

    expect(resolveContactStatus(disabledContact)).toBe("disabled");
    expect(resolveContactStatus(stoppingContact)).toBe("stopping");
    expect(statusOf({
      agent_id: "agent_1",
      display_name: "禁用助手",
      description: "",
      node_status: "online",
      health: null,
      lifecycle_disabled: true,
    }, [])).toBeNull();
    expect(statusOf({
      agent_id: "agent_2",
      display_name: "停用中助手",
      description: "",
      node_status: "online",
      health: null,
      lifecycle_stopping: true,
    }, [])).toBeNull();

    // AgentRow + AgentIdentity
    const { container: rowContainer } = render(
      <div>
        <AgentRow
          agent={{
            agent_id: "agent_1",
            display_name: "禁用助手",
            description: "",
            node_status: "online",
            health: null,
            lifecycle_disabled: true,
          }}
          nodes={[]}
          statusBadge={<span className="im-agent-lifecycle-badge">已停用</span>}
          isActive={false}
          isMobile={false}
          onSelect={() => {}}
        />
        <AgentIdentity
          avatar={<div />}
          name="禁用助手"
          badge={<span className="im-agent-lifecycle-badge">已停用</span>}
          device="MacBook Pro"
          status="online"
          agentStatus="disabled"
          onBack={() => {}}
        >
          <span />
        </AgentIdentity>
      </div>,
    );
    expect(rowContainer.querySelector(".chat-avatar-status--online")).toBeNull();
    expect(rowContainer.textContent).toContain("已停用");
    expect(rowContainer.textContent).toContain("设备在线");

    // NewGroupModal: disabled shows neutral 已停用 pill, no green dot, no 在线 pill
    const { container: groupModalContainer } = render(
      <NewGroupModal
        agents={[
          { agent_id: "agent_1", display_name: "禁用助手", kind: "agent", status: "disabled" },
          { agent_id: "agent_3", display_name: "异常助手", kind: "agent", status: "degraded" },
        ]}
        onClose={() => {}}
        onCreate={() => {}}
      />,
    );
    expect(groupModalContainer.querySelector(".chat-avatar-status--online")).toBeNull();
    expect(groupModalContainer.querySelector(".chat-avatar-status--degraded")).not.toBeNull();
    expect(groupModalContainer.textContent).toContain("已停用");
    expect(groupModalContainer.textContent).toContain("异常");

    // GroupSettings: disabled has no green dot and shows 已停用; degraded shows amber dot and 异常
    const { container: groupSettingsContainer } = render(
      <GroupSettings
        title="测试群"
        isMobile={false}
        members={[
          { id: "agent_1", userId: "u_agent_1", type: "agent", displayName: "禁用助手", isSelf: false, isCreator: false, status: "disabled" },
          { id: "agent_3", userId: "u_agent_3", type: "agent", displayName: "异常助手", isSelf: false, isCreator: false, status: "degraded" },
        ]}
        addableAgents={[]}
        onClose={() => {}}
        onRename={async () => {}}
        onAddParticipants={async () => {}}
        onRemoveParticipant={async () => {}}
        onDissolve={async () => {}}
      />,
    );
    expect(groupSettingsContainer.querySelector(".chat-avatar-status--online")).toBeNull();
    expect(groupSettingsContainer.querySelector(".chat-avatar-status--degraded")).not.toBeNull();
    expect(groupSettingsContainer.textContent).toContain("已停用");
    expect(groupSettingsContainer.textContent).toContain("异常");

    // PersonalAgentEntry & ConversationSidebar
    const { container: sidebarContainer } = render(
      <MemoryRouter>
        <ConversationSidebar
          conversations={[
            {
              id: "conv_1",
              title: "禁用助手",
              type: "direct",
              direct_kind: "user-agent",
              owner_id: "o1",
              creator_id: "u1",
              participant_ids: ["u1", "u_agent_1"],
              participants: [
                { type: "user", id: "u1", user_id: "u1", display_name: "我" },
                { type: "agent", id: "agent_1", user_id: "u_agent_1", display_name: "禁用助手" },
              ],
              is_pinned: false,
              is_muted: false,
              unread_count: 0,
              last_message_preview: null,
              created_at: "2026-12-16T00:00:00Z",
              last_message_at: "2026-12-16T00:00:00Z",
            },
          ]}
          personalAgentEntry={
            <PersonalAgentEntry
              name="我的助手"
              agentId="pa_1"
              status={null}
              disabled
              active={false}
              onSelect={() => {}}
            />
          }
          selfUserId="u1"
          activeConversationId={null}
          onSelect={() => {}}
          onNewGroup={() => {}}
          agents={[{ agent_id: "agent_1", display_name: "禁用助手", status: null, displayStatus: "disabled" }]}
        />
      </MemoryRouter>,
    );
    expect(sidebarContainer.querySelector(".chat-avatar-status--online")).toBeNull();
    expect(sidebarContainer.querySelectorAll(".im-agent-lifecycle-badge").length).toBe(2);
  });

  it("distinguishes stopping vs disabled in AgentLifecycleChatNotice and suppresses waiting notice when unavailable", async () => {
    await i18n.changeLanguage("zh-CN");
    useAuthStore.setState({ user: { id: "u1", owner_id: "o1" } as never });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["agent-lifecycle", "u1", "agent_stop"], {
      agent_id: "agent_stop",
      desired: "disabled",
      observed: "stopping",
      revision: 2,
      applied_revision: 1,
      disabled_through_revision: 2,
      request_id: "r1",
      actor_user_id: "u1",
      requested_at: "2026-12-16T00:00:00Z",
      process_instance_id: null,
      confirmed_at: null,
      error_code: null,
      error_detail: null,
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <AgentLifecycleChatNotice agentId="agent_stop" name="小助手" />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/正在停用/)).toBeTruthy();
    expect(screen.getByText(/暂不处理/)).toBeTruthy();

    client.setQueryData(["agent-lifecycle", "u1", "agent_stop"], {
      agent_id: "agent_stop",
      desired: "disabled",
      observed: "disabled",
      revision: 2,
      applied_revision: 2,
      disabled_through_revision: 2,
      request_id: "r1",
      actor_user_id: "u1",
      requested_at: "2026-12-16T00:00:00Z",
      process_instance_id: null,
      confirmed_at: "2026-12-16T00:01:00Z",
      error_code: null,
      error_detail: null,
    });
    rerender(
      <QueryClientProvider client={client}>
        <AgentLifecycleChatNotice agentId="agent_stop" name="小助手" />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/已停用/)).toBeTruthy();
    expect(screen.getByText(/不会处理/)).toBeTruthy();

    // Sending message while disabled/stopping must not show waiting
    const waitingMsg = [{ id: "m1", sender_type: "user", sender_user_id: "u1", agent_handling: "waiting", delivery_status: "completed" }] as never;
    expect(directAgentStatus(waitingMsg, "u1", false, false)).toBe("waiting");
    expect(directAgentStatus(waitingMsg, "u1", false, true)).toBeUndefined();
  });

  it("patches lifecycle, runtime_unavailable, and degraded status in settings cache without resetting unsaved draft", () => {
    const client = new QueryClient();
    client.setQueryData(["settings", "agents"], [
      { agent_id: "a1", owner_id: "o1", display_name: "A1", node_status: "online", health: null, lifecycle_disabled: false, lifecycle_stopping: false },
    ]);
    client.setQueryData(["settings", "agents", "a1", "detail-state"], {
      ready: true,
      liveCapabilities: true,
      capabilities: {},
      owningNode: null,
      config: { agent_id: "a1", node_status: "online", health: null, lifecycle_disabled: false, lifecycle_stopping: false },
    });

    // Lifecycle stopping -> patches detail-state in-place without flipping ready to false.
    applyAgentStatusEvent(client, {
      eventType: "agent.lifecycle.changed",
      payload: { agent_id: "a1", desired: "disabled", observed: "stopping", revision: 2, applied_revision: 1 },
    });
    const afterStopping = client.getQueryData<any>(["settings", "agents", "a1", "detail-state"]);
    expect(afterStopping.ready).toBe(true);
    expect(afterStopping.config.lifecycle_stopping).toBe(true);
    expect(afterStopping.config.lifecycle_disabled).toBe(false);

    // PA runtime_unavailable on online node -> patches in-place without resetting ready.
    applyAgentStatusEvent(client, {
      eventType: "agent.status_changed",
      payload: { agent_id: "a1", node_id: "n1", status: "online", runtime_unavailable: true },
    });
    const afterPaUnavailable = client.getQueryData<any>(["settings", "agents", "a1", "detail-state"]);
    expect(afterPaUnavailable.ready).toBe(true);
    expect(afterPaUnavailable.config.runtime_unavailable).toBe(true);

    // Node degraded -> recognized (not dropped) and updates node_status.
    applyAgentStatusEvent(client, {
      eventType: "agent.status_changed",
      payload: { agent_id: "a1", node_id: "n1", status: "degraded" },
    });
    expect(client.getQueryData<any>(["settings", "agents"])[0].node_status).toBe("degraded");
    expect(deviceStatusLabel("degraded", true)).toBe("设备异常");
    expect(agentStatusLabel("degraded", true)).toBe("异常");
  });
});
