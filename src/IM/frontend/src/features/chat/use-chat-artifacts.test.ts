import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UseQueryResult } from "@tanstack/react-query";
import type { Conversation } from "./chat-types";
import type { Contact } from "./contacts-api";
import { useChatArtifacts } from "./use-chat-artifacts";

vi.mock("../../desktop/use-desktop-local-agents", () => ({
  useDesktopLocalAgentMap: () => new Map(),
}));

function makeContactsQuery(data: Contact[]): UseQueryResult<Contact[]> {
  return { data } as unknown as UseQueryResult<Contact[]>;
}

describe("useChatArtifacts Work candidates & strict Owner permissions", () => {
  it("excludes single_thread agents and colleague PAs, keeps private own global agents, and denies non-owner team admins", () => {
    const viewer = {
      id: "u-admin",
      owner_id: "legacy-owner-admin",
      username: "admin",
      display_name: "Team Admin",
      team_role: "admin",
    } as Parameters<typeof useChatArtifacts>[0]["viewer"];

    type AgentContact = Extract<Contact, { kind: "agent" }>;
    const publicAgents: AgentContact[] = [
      {
        kind: "agent",
        user_id: "au-public-global",
        agent_id: "a-public-global",
        display_name: "Colleague Global",
        status: "online",
        work_mode: "global",
        owner_user_id: "u-colleague",
        owner_id: "u-colleague",
      },
      {
        kind: "agent",
        user_id: "au-colleague-pa",
        agent_id: "a-colleague-pa",
        display_name: "Colleague PA",
        status: "online",
        work_mode: "global",
        role: "personal",
        owner_user_id: "u-colleague",
        owner_id: "u-colleague",
      },
      {
        kind: "agent",
        user_id: "au-single",
        agent_id: "a-single",
        display_name: "Legacy Single",
        status: "online",
        work_mode: "single_thread",
        owner_user_id: "u-admin",
        owner_id: "legacy-owner-admin",
      },
      {
        kind: "agent",
        user_id: "au-own-pa",
        agent_id: "a-own-pa",
        display_name: "My PA",
        status: "online",
        work_mode: "global",
        role: "personal",
        // Legacy owner_id match (differs from user.id)
        owner_id: "legacy-owner-admin",
      },
    ];

    const ownedAgents = [
      {
        agent_id: "a-private-own-global",
        display_name: "Private Own Global",
        work_mode: "global" as const,
        owner_id: "legacy-owner-admin",
      },
    ];

    const displayConversation = {
      id: "conv-group",
      type: "group",
      title: "Mixed Team",
      participants: [
        { type: "user", id: "u-admin", user_id: "u-admin", display_name: "Team Admin" },
        { type: "agent", id: "a-public-global", display_name: "Colleague Global" },
        { type: "agent", id: "a-colleague-pa", display_name: "Colleague PA", role: "personal" },
        { type: "agent", id: "a-single", display_name: "Legacy Single" },
        { type: "agent", id: "a-own-pa", display_name: "My PA", role: "personal" },
        { type: "agent", id: "a-private-own-global", display_name: "Private Own Global" },
      ],
    } as unknown as Conversation;

    const { result } = renderHook(() =>
      useChatArtifacts({
        conversationId: "conv-group",
        viewer,
        selfUserId: "u-admin",
        displayConversation,
        contactsQuery: makeContactsQuery(publicAgents),
        publicAgents,
        ownedAgents,
        personalAgentId: "a-own-pa",
        displayedTimeline: [],
      }),
    );

    // Zero 404 candidates: single_thread and colleague PA are excluded; private own global agent is included!
    expect(result.current.conversationWorkCandidates).toEqual([
      { agentId: "a-public-global", agentName: "Colleague Global", canManage: false },
      { agentId: "a-own-pa", agentName: "My PA", canManage: true },
      { agentId: "a-private-own-global", agentName: "Private Own Global", canManage: true },
    ]);

    // Team admin must NOT get canManage for colleague's global agent
    expect(result.current.manageableWorkAgentIds).toEqual(
      expect.arrayContaining(["a-own-pa", "a-private-own-global"]),
    );
    expect(result.current.manageableWorkAgentIds).not.toContain("a-public-global");
    expect(result.current.globalAgentIds).not.toContain("a-colleague-pa");
    expect(result.current.globalAgentIds).not.toContain("a-single");
  });
});
