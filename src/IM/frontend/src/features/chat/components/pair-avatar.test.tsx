import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { Actor, Conversation } from "../chat-types";
import { AvatarIdentities, ConversationAvatar, pairAvatarIds } from "./avatar";
import { clearAvatarBlobStore } from "./avatar-blob-store";
import { ConversationSidebar } from "./conversation-sidebar";
import { pane } from "./message-pane-test-fixture";
import { PendingConversationPane } from "./pending-conversation-pane";

const SELF: Actor = { type: "user", id: "u-self", user_id: "u-self", display_name: "陈先生" };
const PA: Actor = { type: "agent", id: "pa-main", user_id: "u-pa", display_name: "Personal Agent", role: "personal", avatar_variant: 3 };
const HEALTH: Actor = { type: "agent", id: "agent-health", user_id: "u-health", display_name: "家庭健康助手", avatar_variant: 1 };
const JENNY: Actor = { type: "user", id: "u-jenny", user_id: "u-jenny", display_name: "jennywei" };
const LINXIA: Actor = { type: "user", id: "u-linxia", user_id: "u-linxia", display_name: "林夏", avatar_version: "ver-linxia-1" };

function makeConversation(overrides: Partial<Conversation> & Pick<Conversation, "id" | "title" | "type" | "participants">): Conversation {
  return {
    direct_kind: overrides.type === "direct" ? "agent-agent" : null,
    participant_ids: overrides.participants.map((p) => p.user_id ?? p.id),
    owner_id: SELF.id,
    creator_id: SELF.id,
    is_pinned: false,
    is_muted: false,
    unread_count: 0,
    last_message_preview: null,
    last_message_at: null,
    created_at: "2026-12-09T00:00:00Z",
    ...overrides,
  };
}

describe("pairAvatarIds", () => {
  it("resolves ordered [first, second] IDs for observer and agent-agent direct chats", () => {
    const agentAgent = makeConversation({
      id: "c-aa", title: "Personal Agent ↔ 家庭健康助手", type: "direct",
      direct_kind: "agent-agent", is_observer: true, participants: [PA, HEALTH],
    });
    expect(pairAvatarIds(agentAgent, SELF.id)).toEqual(["u-pa", "u-health"]);

    const legacyAgentAgent = makeConversation({
      id: "c-aa-legacy", title: "Personal Agent ↔ 家庭健康助手", type: "direct",
      direct_kind: "agent-agent", is_observer: false, participants: [PA, HEALTH],
    });
    expect(pairAvatarIds(legacyAgentAgent, SELF.id)).toEqual(["u-pa", "u-health"]);

    const humanPa = makeConversation({
      id: "c-hp", title: "jennywei ↔ Personal Agent", type: "direct",
      direct_kind: "user-agent", is_observer: true, participants: [JENNY, PA],
    });
    expect(pairAvatarIds(humanPa, SELF.id)).toEqual(["u-jenny", "u-pa"]);

    const paHuman = makeConversation({
      id: "c-ph", title: "Personal Agent ↔ 林夏", type: "direct",
      direct_kind: "user-agent", is_observer: true, participants: [PA, LINXIA],
    });
    expect(pairAvatarIds(paHuman, SELF.id)).toEqual(["u-pa", "u-linxia"]);
  });

  it("returns null for normal direct chats, pure-agent groups, and single-participant edge cases", () => {
    const directAgent = makeConversation({
      id: "c-da", title: "Personal Agent", type: "direct",
      direct_kind: "user-agent", is_observer: false, participants: [SELF, PA],
    });
    expect(pairAvatarIds(directAgent, SELF.id)).toBeNull();

    const directUser = makeConversation({
      id: "c-du", title: "jennywei", type: "direct",
      direct_kind: "user-user", is_observer: false, participants: [SELF, JENNY],
    });
    expect(pairAvatarIds(directUser, SELF.id)).toBeNull();

    const agentGroup = makeConversation({
      id: "c-ag", title: "多 Agent 巡检群", type: "group",
      direct_kind: null, is_observer: true, participants: [PA, HEALTH],
    });
    expect(pairAvatarIds(agentGroup, SELF.id)).toBeNull();

    const singleObserver = makeConversation({
      id: "c-single", title: "Personal Agent", type: "direct",
      direct_kind: "agent-agent", is_observer: true, participants: [PA],
    });
    expect(pairAvatarIds(singleObserver, SELF.id)).toBeNull();
  });
});

describe("ConversationAvatar & PairAvatar", () => {
  it("renders diagonal pair with cutout only on foreground, ignores status dot, and updates on directory refresh", async () => {
    clearAvatarBlobStore();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Blob(["png"], { type: "image/png" }), { status: 200, headers: { "content-type": "image/png" } }),
    );
    const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:linxia-avatar");
    const revokeUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    try {
      const paToLinxia = makeConversation({
        id: "c-pa-linxia", title: "Personal Agent ↔ 林夏", type: "direct",
        direct_kind: "user-agent", is_observer: true, participants: [PA, LINXIA],
      });
      const agentToAgent = makeConversation({
        id: "c-aa", title: "Personal Agent ↔ 家庭健康助手", type: "direct",
        direct_kind: "agent-agent", is_observer: true, participants: [PA, HEALTH],
      });

      const { container, rerender } = render(
        <AvatarIdentities actors={[PA, HEALTH, LINXIA]}>
          <div data-testid="aa">
            <ConversationAvatar chat={agentToAgent} selfUserId={SELF.id} size={36} status="online" groupLabel="群聊" />
          </div>
          <div data-testid="pl">
            <ConversationAvatar chat={paToLinxia} selfUserId={SELF.id} size={36} status="online" groupLabel="群聊" />
          </div>
          <div data-testid="missing">
            <ConversationAvatar chat={undefined} selfUserId={SELF.id} size={36} groupLabel="群聊" />
          </div>
        </AvatarIdentities>,
      );

      // Agent ↔ Agent: back has no cutout, front has cutout; no online status dot
      const aa = screen.getByTestId("aa");
      const aaBack = aa.querySelector('[data-pair-slot="back"]')!;
      const aaFront = aa.querySelector('[data-pair-slot="front"]')!;
      expect(aaBack.querySelector("svg")).toHaveAttribute("data-avatar", "personal-3");
      expect(aaBack.querySelector(".assistant-portrait-cutout")).toBeNull();
      expect(aaFront.querySelector("svg")).toHaveAttribute("data-avatar", "agent-1");
      expect(aaFront.querySelector(".assistant-portrait-cutout")).not.toBeNull();
      expect(aa.querySelector(".chat-avatar-status")).toBeNull();

      // PA ↔ 林夏: back is PA, front is human photo once loaded
      const pl = screen.getByTestId("pl");
      const plFront = pl.querySelector('[data-pair-slot="front"]')!;
      expect(plFront).toHaveClass("chat-pair-avatar-item--person");
      await waitFor(() => {
        expect(plFront.querySelector("img")).toHaveAttribute("src", "blob:linxia-avatar");
      });

      // Missing chat falls back safely to neutral placeholder Avatar
      expect(screen.getByTestId("missing").querySelector(".chat-avatar-face")).toHaveTextContent("?");

      // Updating actor variant in AvatarIdentities refreshes PairAvatar in place
      rerender(
        <AvatarIdentities actors={[{ ...PA, avatar_variant: 5 }, HEALTH, LINXIA]}>
          <div data-testid="aa">
            <ConversationAvatar chat={agentToAgent} selfUserId={SELF.id} size={36} groupLabel="群聊" />
          </div>
        </AvatarIdentities>,
      );
      expect(container.querySelector('[data-testid="aa"] [data-pair-slot="back"] svg')).toHaveAttribute("data-avatar", "personal-5");
    } finally {
      fetchSpy.mockRestore();
      createUrlSpy.mockRestore();
      revokeUrlSpy.mockRestore();
      clearAvatarBlobStore();
    }
  });
});

describe("Sidebar, MessagePane, and PendingConversationPane integration", () => {
  it("renders pair avatars in AI collab sidebar rows and search hits, and disables single-agent activity trigger in observer headers", async () => {
    const agentCollab = makeConversation({
      id: "c-collab", title: "Personal Agent ↔ 家庭健康助手", type: "direct",
      direct_kind: "agent-agent", is_observer: true, participants: [PA, HEALTH],
    });
    const humanCollab = makeConversation({
      id: "c-human-pa", title: "jennywei ↔ Personal Agent", type: "direct",
      direct_kind: "user-agent", is_observer: true, participants: [JENNY, PA],
    });
    const normalPa = makeConversation({
      id: "c-my-pa", title: "Personal Agent", type: "direct",
      direct_kind: "user-agent", is_observer: false, participants: [SELF, PA],
    });

    const { container } = render(
      <AvatarIdentities actors={[SELF, PA, HEALTH, JENNY]}>
        <ConversationSidebar
          conversations={[normalPa, agentCollab, humanCollab]}
          selfUserId={SELF.id}
          activeConversationId={agentCollab.id}
          onSelect={() => {}}
          onNewGroup={() => {}}
          initialSearch={{ query: "", filter: "agent-network", pages: 1, scrollTop: 0 }}
        />
        <div data-testid="observer-pane">
          {pane(agentCollab, { selfUserId: SELF.id, globalAgentIds: [PA.id, HEALTH.id] })}
        </div>
        <div data-testid="normal-pane">
          {pane(normalPa, { selfUserId: SELF.id, globalAgentIds: [PA.id] })}
        </div>
        <div data-testid="pending-observer">
          <PendingConversationPane conversation={humanCollab} selfUserId={SELF.id} isMobile={false}>
            <div />
          </PendingConversationPane>
        </div>
        <div data-testid="pending-mobile">
          <PendingConversationPane conversation={humanCollab} selfUserId={SELF.id} isMobile={true}>
            <div />
          </PendingConversationPane>
        </div>
      </AvatarIdentities>,
    );

    // Sidebar rows
    const collabAvatar = screen.getByTestId("conv-avatar-c-collab");
    expect(collabAvatar.querySelector(".chat-pair-avatar")).not.toBeNull();
    expect(collabAvatar.querySelector('[data-pair-slot="back"] svg')).toHaveAttribute("data-avatar", "personal-3");
    expect(collabAvatar.querySelector('[data-pair-slot="front"] svg')).toHaveAttribute("data-avatar", "agent-1");

    const humanPaAvatar = screen.getByTestId("conv-avatar-c-human-pa");
    expect(humanPaAvatar.querySelector('[data-pair-slot="back"] .chat-avatar-face')).toHaveTextContent("JE");
    expect(humanPaAvatar.querySelector('[data-pair-slot="front"] svg')).toHaveAttribute("data-avatar", "personal-3");

    // Observer MessagePane desktop header: pair avatar, NO single-agent activity trigger
    const observerHeader = screen.getByTestId("observer-pane").querySelector(".chat-pane-header")!;
    expect(observerHeader.querySelector(".chat-pair-avatar")).not.toBeNull();
    expect(observerHeader.querySelector(".chat-agent-activity-trigger")).toBeNull();

    // Normal direct-agent MessagePane header: keeps single Avatar + activity trigger
    const normalHeader = screen.getByTestId("normal-pane").querySelector(".chat-pane-header")!;
    expect(normalHeader.querySelector(".chat-pair-avatar")).toBeNull();
    expect(normalHeader.querySelector(".chat-agent-activity-trigger")).not.toBeNull();

    // PendingConversationPane: pair avatar on desktop, hidden on mobile
    expect(screen.getByTestId("pending-observer").querySelector(".chat-pair-avatar")).not.toBeNull();
    expect(screen.getByTestId("pending-mobile").querySelector(".chat-pair-avatar")).toBeNull();
    expect(container).toBeTruthy();
  });
});
