import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../../i18n";
import type { Conversation, PermissionRequest } from "../../chat/chat-types";
import {
  findOwnerDirectAgentConversationId,
  isStrictDirectAgentConversation,
  WorkPermissionNotice,
} from "./agent-work-controls";

function makePermission(overrides: Partial<PermissionRequest> & { conversation_id?: string | null; message_id?: string | null } = {}) {
  return {
    request_id: "req-1",
    tool_name: "bash",
    tool_input: { command: "rm -rf ./tmp-build && pnpm build" },
    question: "Allow running command?",
    status: "pending",
    options: [
      { id: "allow_once", label: "Allow once", description: "" },
      { id: "deny", label: "Deny", description: "" },
    ],
    ...overrides,
  } as PermissionRequest;
}

const ownerDm = {
  id: "dm-owner-agent",
  type: "direct",
  direct_kind: "user-agent",
  external_source: null,
  dissolved_at: null,
  is_observer: false,
  participants: [
    { type: "user", id: "u-owner", user_id: "u-owner", display_name: "Owner" },
    { type: "agent", id: "agent-1", display_name: "Dev Agent" },
  ],
} as unknown as Conversation;

const externalShadowDm = {
  ...ownerDm,
  id: "dm-external",
  external_source: "wechat",
} as unknown as Conversation;

const dissolvedDm = {
  ...ownerDm,
  id: "dm-dissolved",
  dissolved_at: "2026-01-01T00:00:00Z",
} as unknown as Conversation;

const groupConv = {
  id: "grp-1",
  type: "group",
  direct_kind: null,
  external_source: null,
  dissolved_at: null,
  participants: ownerDm.participants,
} as unknown as Conversation;

describe("agent-work-controls helpers and WorkPermissionNotice", () => {
  beforeEach(() => {
    setLanguage("zh");
  });

  it("matches only strict 1:1 native non-external non-dissolved Owner↔Agent DM", () => {
    expect(isStrictDirectAgentConversation(ownerDm, "u-owner", "agent-1")).toBe(true);
    expect(isStrictDirectAgentConversation(externalShadowDm, "u-owner", "agent-1")).toBe(false);
    expect(isStrictDirectAgentConversation(dissolvedDm, "u-owner", "agent-1")).toBe(false);
    expect(isStrictDirectAgentConversation(groupConv, "u-owner", "agent-1")).toBe(false);
    expect(isStrictDirectAgentConversation(ownerDm, "u-other", "agent-1")).toBe(false);
    expect(isStrictDirectAgentConversation(ownerDm, "u-owner", "agent-2")).toBe(false);

    expect(
      findOwnerDirectAgentConversationId([externalShadowDm, dissolvedDm, groupConv, ownerDm], "u-owner", "agent-1"),
    ).toBe("dm-owner-agent");
  });

  it("renders amber active pending notice with Owner link from request.conversation_id or resolved 1:1 DM, and guidance fallback when absent", () => {
    // 1. Prefers explicit request.conversation_id
    const { rerender } = render(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission({ conversation_id: "conv-explicit", message_id: "msg-9" })}
          agentId="agent-1"
          online
          turnStatus="waiting_permission"
          canManage
          conversations={[ownerDm]}
          selfUserId="u-owner"
        />
      </MemoryRouter>,
    );
    const notice = screen.getByTestId("work-permission-notice");
    expect(notice).toHaveAttribute("data-permission-state", "active-pending");
    expect(notice).toHaveTextContent("等待审批");
    expect(notice).toHaveTextContent("申请执行命令");
    expect(notice).toHaveTextContent("rm -rf ./tmp-build && pnpm build");
    expect(notice.querySelector("input, textarea")).toBeNull();
    expect(screen.queryByRole("button", { name: /允许|拒绝/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("work-permission-go-chat")).toHaveAttribute(
      "href",
      "/chat/conv-explicit?message_id=msg-9",
    );

    // 2. Resolves Owner's 1:1 DM when request omits conversation_id
    rerender(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission()}
          agentId="agent-1"
          online
          turnStatus="running"
          canManage
          conversations={[externalShadowDm, dissolvedDm, ownerDm]}
          selfUserId="u-owner"
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("work-permission-go-chat")).toHaveAttribute("href", "/chat/dm-owner-agent");

    // 3. Falls back to guidance text without dead jump link when no DM exists
    rerender(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission()}
          agentId="agent-1"
          online
          turnStatus="waiting_permission"
          canManage
          conversations={[externalShadowDm, groupConv]}
          selfUserId="u-owner"
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("work-permission-go-chat")).not.toBeInTheDocument();
    expect(screen.getByTestId("work-permission-dm-hint")).toHaveTextContent("请前往与该助手的 1:1 私聊处理");
  });

  it("shows waiting for manager confirmation to non-owner visitors without jump button", () => {
    render(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission({ conversation_id: "conv-1" })}
          agentId="agent-1"
          online
          turnStatus="waiting_permission"
          canManage={false}
          conversations={[ownerDm]}
          selfUserId="u-visitor"
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("work-permission-manager-hint")).toHaveTextContent("等待管理者确认");
    expect(screen.queryByTestId("work-permission-go-chat")).not.toBeInTheDocument();
  });

  it("renders historical residual pending and settled terminal states neutrally without jump links", () => {
    const { rerender } = render(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission({ status: "pending", conversation_id: "conv-1" })}
          agentId="agent-1"
          online
          turnStatus="completed"
          canManage
          conversations={[ownerDm]}
          selfUserId="u-owner"
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("work-permission-notice")).toHaveAttribute("data-permission-state", "historical-pending");
    expect(screen.getByTestId("work-permission-notice")).toHaveTextContent("历史未结算审批记录");
    expect(screen.queryByTestId("work-permission-go-chat")).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission({ status: "resolved", decision: "allow_once" })}
          agentId="agent-1"
          online
          turnStatus="completed"
          canManage
          conversations={[ownerDm]}
          selfUserId="u-owner"
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("work-permission-notice")).toHaveTextContent("已允许");
    expect(screen.queryByTestId("work-permission-go-chat")).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <WorkPermissionNotice
          request={makePermission({ status: "resolved", decision: "deny" })}
          agentId="agent-1"
          online
          turnStatus="completed"
          canManage
          conversations={[ownerDm]}
          selfUserId="u-owner"
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("work-permission-notice")).toHaveTextContent("已拒绝");
    expect(screen.getByTestId("work-permission-notice")).toHaveClass("is-denied");

    for (const [decision, expectedLabel] of [
      ["timed_out", "已超时 · 未执行"],
      ["cancelled", "已取消 · 未执行"],
      ["unavailable", "已失效 · 未执行"],
      ["rejected", "已拒绝 · 未执行"],
    ] as const) {
      rerender(
        <MemoryRouter>
          <WorkPermissionNotice
            request={makePermission({ status: "resolved", decision: decision as PermissionRequest["decision"] })}
            agentId="agent-1"
            online
            turnStatus="completed"
            canManage
            conversations={[ownerDm]}
            selfUserId="u-owner"
          />
        </MemoryRouter>,
      );
      const el = screen.getByTestId("work-permission-notice");
      expect(el).toHaveTextContent(expectedLabel);
      expect(el).not.toHaveTextContent("已允许");
      expect(el).not.toHaveClass("is-settled");
    }
  });
});
