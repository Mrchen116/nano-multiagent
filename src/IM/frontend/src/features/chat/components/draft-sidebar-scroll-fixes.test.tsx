import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../../i18n";
import { compareConversationsPinnedFirst } from "../chat-list-cache";
import type { Conversation, Message } from "../chat-types";
import {
  clearComposerConversationDraft,
  composerStoreFor,
  EMPTY_COMPOSER_SNAPSHOT,
  resetComposerStores,
  threadDraftKey,
  useComposerDraft,
  useComposerDraftPreviews,
  writeComposerSnapshot,
} from "./composer-draft-store";
import { formatConversationDate } from "./conversation-preview";
import { ConversationSidebar } from "./conversation-sidebar";
import { MessagePane } from "./message-pane";
import { ThreadUnreadJumpPill } from "./thread-unread-jump-pill";

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: overrides.id ?? "c1",
    type: overrides.type ?? "group",
    direct_kind: overrides.direct_kind ?? null,
    title: overrides.title ?? "Group Chat",
    participants: overrides.participants ?? [
      { type: "user", id: "u_me", display_name: "Me" },
      { type: "user", id: "u_other", display_name: "Alice" },
    ],
    participant_ids: overrides.participant_ids ?? ["u_me", "u_other"],
    owner_id: overrides.owner_id ?? "u_me",
    creator_id: overrides.creator_id ?? "u_me",
    created_at: overrides.created_at ?? "2026-12-15T10:00:00Z",
    last_message_at: overrides.last_message_at ?? "2026-12-16T10:00:00Z",
    last_message_preview: overrides.last_message_preview ?? "hello",
    unread_count: overrides.unread_count ?? 0,
    is_pinned: overrides.is_pinned ?? false,
    is_muted: overrides.is_muted ?? false,
    can_write: overrides.can_write ?? true,
    ...overrides,
  };
}

describe("bugfix-992 draft store, sidebar, date & jump pill fixes", () => {
  beforeEach(() => {
    resetComposerStores();
  });

  afterEach(() => {
    resetComposerStores();
  });

  it("merges localStorage incrementally across tabs and syncs storage events while preserving in-memory uploads", () => {
    const store = composerStoreFor("u_tab");
    const storageKey = `crewden:composer-drafts::${window.location.origin}::u_tab`;

    // Simulate Tab B already having written conversation B's draft into localStorage.
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        conv_b: { draft: "tab B draft", draftMentions: [], pending: [], slashDismissed: false },
      }),
    );

    // Tab A writes conversation A's draft -> must NOT overwrite conv_b in localStorage.
    writeComposerSnapshot(store, "conv_a", {
      ...EMPTY_COMPOSER_SNAPSHOT,
      draft: "tab A draft",
    });

    const persisted = JSON.parse(window.localStorage.getItem(storageKey) ?? "{}");
    expect(persisted.conv_a?.draft).toBe("tab A draft");
    expect(persisted.conv_b?.draft).toBe("tab B draft");

    // Put an in-flight upload on conv_a, then receive a cross-tab storage event updating conv_a & conv_b.
    const uploadItem = {
      id: "up-1",
      file: new File(["x"], "a.txt", { type: "text/plain" }),
      status: "uploading" as const,
    };
    writeComposerSnapshot(store, "conv_a", {
      ...EMPTY_COMPOSER_SNAPSHOT,
      draft: "tab A draft",
      uploads: [uploadItem],
    });

    function Viewer() {
      const { snapshot } = useComposerDraft(store, "conv_a");
      const previews = useComposerDraftPreviews(store);
      return (
        <div>
          <span data-testid="draft-a">{snapshot.draft}</span>
          <span data-testid="uploads-a">{snapshot.uploads?.length ?? 0}</span>
          <span data-testid="preview-b">{previews.get("conv_b") ?? "none"}</span>
        </div>
      );
    }

    render(<Viewer />);
    const nextStorage = JSON.stringify({
      conv_a: { draft: "updated from tab B", draftMentions: [], pending: [], slashDismissed: false },
      conv_b: { draft: "tab B draft", draftMentions: [], pending: [], slashDismissed: false },
    });
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: storageKey,
          newValue: nextStorage,
        }),
      );
    });

    expect(screen.getByTestId("draft-a")).toHaveTextContent("updated from tab B");
    expect(screen.getByTestId("uploads-a")).toHaveTextContent("1");
    expect(screen.getByTestId("preview-b")).toHaveTextContent("tab B draft");
  });

  it("clears read-only main and thread drafts without revoking future edits", () => {
    const store = composerStoreFor("u_ro");
    const tKey = threadDraftKey("c_ro", "root_1");
    writeComposerSnapshot(store, "c_ro", { ...EMPTY_COMPOSER_SNAPSHOT, draft: "main draft" });
    writeComposerSnapshot(store, tKey, { ...EMPTY_COMPOSER_SNAPSHOT, draft: "thread draft" });
    writeComposerSnapshot(store, "c_other", { ...EMPTY_COMPOSER_SNAPSHOT, draft: "other draft" });

    clearComposerConversationDraft(store, "c_ro");

    expect(store.get("c_ro")).toBeUndefined();
    expect(store.get(tKey)).toBeUndefined();
    expect(store.get("c_other")?.draft).toBe("other draft");

    // Regaining write access still allows editing (not revoked).
    writeComposerSnapshot(store, "c_ro", { ...EMPTY_COMPOSER_SNAPSHOT, draft: "writable again" });
    expect(store.get("c_ro")?.draft).toBe("writable again");
  });

  it("orders pinned conversations above newer unpinned conversations", () => {
    const pinnedOld = makeConversation({
      id: "c_pin",
      is_pinned: true,
      last_message_at: "2026-12-15T08:00:00Z",
    });
    const unpinnedNew = makeConversation({
      id: "c_new",
      is_pinned: false,
      last_message_at: "2026-12-16T12:00:00Z",
    });
    const sorted = [unpinnedNew, pinnedOld].sort(compareConversationsPinnedFirst);
    expect(sorted.map((c) => c.id)).toEqual(["c_pin", "c_new"]);
  });

  it("shows pin icon, restricts pin only on authoritative personalConversationId, and keeps search focus", () => {
    const pinnedChat = makeConversation({ id: "c_pinned", title: "Pinned Team", is_pinned: true });
    const ownPA = makeConversation({ id: "c_own_pa", type: "direct", title: "My PA" });
    const colleaguePA = makeConversation({
      id: "c_colleague_pa",
      type: "direct",
      title: "Bob PA",
      participants: [
        { type: "user", id: "u_me", display_name: "Me" },
        { type: "agent", id: "ag_bob", display_name: "Bob PA", role: "personal" },
      ],
    });
    const onTogglePin = vi.fn();

    render(
      <ConversationSidebar
        conversations={[pinnedChat, colleaguePA]}
        searchConversations={[ownPA, pinnedChat, colleaguePA]}
        personalConversationId="c_own_pa"
        selfUserId="u_me"
        activeConversationId={null}
        onSelect={vi.fn()}
        onNewGroup={vi.fn()}
        searchMessages={vi.fn().mockResolvedValue({ messages: [], next_cursor: null })}
        onTogglePin={onTogglePin}
      />,
    );

    // Pin icon renders on pinned ordinary conversation.
    expect(screen.getByTestId("conv-pin-c_pinned")).toBeInTheDocument();

    // Right-click colleague public PA -> Pin IS allowed.
    fireEvent.contextMenu(screen.getByText("Bob PA").closest("button")!);
    expect(screen.getByRole("menuitem", { name: /置顶|Pin/ })).toBeInTheDocument();

    // Search for My PA -> right-click own PA -> Pin is NOT shown and no empty menu opens.
    const searchInput = screen.getByRole("searchbox");
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "My PA" } });
    fireEvent.contextMenu(screen.getByText("My PA").closest("button")!);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /置顶|Pin/ })).not.toBeInTheDocument();

    // Clicking clear `×` restores focus to searchInput.
    const clearBtn = screen.getByRole("button", { name: /清除|Clear/i });
    fireEvent.click(clearBtn);
    expect(document.activeElement).toBe(searchInput);
  });

  it("localizes Yesterday according to i18n language", async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const iso = yesterday.toISOString();

    const prevLang = i18n.language;
    try {
      await i18n.changeLanguage("zh-CN");
      expect(formatConversationDate(iso)).toBe("昨天");
      await i18n.changeLanguage("en");
      expect(formatConversationDate(iso)).toBe("Yesterday");
    } finally {
      await i18n.changeLanguage(prevLang);
    }
  });

  it("tracks dismissed unread thread jump pill by root_message_id set", () => {
    const scrollRef = { current: document.createElement("div") };
    const { rerender } = render(
      <ThreadUnreadJumpPill
        conversationId="c1"
        unreadThreads={[{ root_message_id: "root_a", unread_count: 1, root_created_at: "2026-12-16T01:00:00Z", latest_reply_at: "2026-12-16T01:01:00Z" }]}
        loadedRootIds={[]}
        scrollContainerRef={scrollRef}
        onJumpToRoot={vi.fn().mockResolvedValue("located")}
        onOpenThreadFallback={vi.fn()}
      />,
    );

    expect(screen.getByTestId("thread-unread-jump-pill")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("thread-unread-jump-dismiss"));
    expect(screen.queryByTestId("thread-unread-jump-pill")).not.toBeInTheDocument();

    // Even if unread thread count stays 1, a DIFFERENT root_message_id (root_b) must re-open the pill!
    rerender(
      <ThreadUnreadJumpPill
        conversationId="c1"
        unreadThreads={[{ root_message_id: "root_b", unread_count: 1, root_created_at: "2026-12-16T01:02:00Z", latest_reply_at: "2026-12-16T01:03:00Z" }]}
        loadedRootIds={[]}
        scrollContainerRef={scrollRef}
        onJumpToRoot={vi.fn().mockResolvedValue("located")}
        onOpenThreadFallback={vi.fn()}
      />,
    );
    expect(screen.getByTestId("thread-unread-jump-pill")).toBeInTheDocument();
  });

  it("shows scroll-to-bottom pill in onExitContext mode and renders ContextMenu outside .chat-pane-main", () => {
    const conv = makeConversation({ id: "c_pane" });
    const msg: Message = {
      id: "m1",
      conversation_id: "c_pane",
      sender_user_id: "u_other",
      sender_type: "user",
      delivery_status: "completed",
      permission_requests: [],
      sender: { type: "user", id: "u_other", display_name: "Alice" },
      content: "Historical context message",
      attachments: [],
      created_at: "2026-12-16T01:00:00Z",
    };
    const onExitContext = vi.fn();
    const { container } = render(
      <MessagePane
        conversation={conv}
        messages={[msg]}
        mentionCandidates={[]}
        selfUserId="u_me"
        isSending={false}
        onSend={vi.fn().mockResolvedValue(undefined)}
        onExitContext={onExitContext}
      />,
    );

    // Even when at bottom of a historical context slice, the pill + stage modifier appear so user can exit context.
    const pill = screen.getByTestId("chat-scroll-to-bottom-pill");
    expect(pill).toBeInTheDocument();
    expect(container.querySelector(".chat-pane-messages-stage--has-scroll-bottom")).toBeTruthy();

    // Open message menu (Shift+F10) -> ContextMenu mounts as a direct descendant of `.chat-pane`, NOT inside `.chat-pane-main`.
    fireEvent.keyDown(screen.getByTestId("message-bubble-m1"), { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu");
    expect(menu.closest(".chat-pane")).toBeTruthy();
    expect(menu.closest(".chat-pane-main")).toBeNull();

    // Clicking the scroll-to-bottom pill exits historical context.
    fireEvent.click(pill);
    expect(onExitContext).toHaveBeenCalledTimes(1);
  });

  it("cancels smooth scroll-to-bottom tracking when interrupted by upward scroll and settles on scrollend", () => {
    const conv = makeConversation({ id: "c_scroll" });
    const msg: Message = {
      id: "m_scroll",
      conversation_id: "c_scroll",
      sender_user_id: "u_other",
      sender_type: "user",
      delivery_status: "completed",
      permission_requests: [],
      sender: { type: "user", id: "u_other", display_name: "Alice" },
      content: "Scroll target",
      attachments: [],
      created_at: "2026-12-16T01:00:00Z",
    };
    const msg2: Message = {
      ...msg,
      id: "m_scroll_2",
      content: "Newer incoming message",
      created_at: "2026-12-16T01:05:00Z",
    };
    const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      const onReadMessage = vi.fn();
      const { container, rerender } = render(
        <MessagePane
          conversation={conv}
          messages={[msg]}
          mentionCandidates={[]}
          selfUserId="u_me"
          isSending={false}
          onSend={vi.fn().mockResolvedValue(undefined)}
          onReadMessage={onReadMessage}
        />,
      );

      const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
      // Distance from bottom is 600 <= 1.5 * 500 (750), exercising the short-distance smooth-scroll path.
      let scrollTop = 900;
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 2000 });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 500 });
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get: () => scrollTop,
        set: (v: number) => {
          scrollTop = v;
        },
      });
      // Simulate async browser smooth scroll (does not jump synchronously to bottom).
      scroller.scrollTo = vi.fn();

      fireEvent.scroll(scroller);
      // Arrive a new message while user is scrolled up (so `lastReadRef` is still on `m_scroll`).
      rerender(
        <MessagePane
          conversation={conv}
          messages={[msg, msg2]}
          mentionCandidates={[]}
          selfUserId="u_me"
          isSending={false}
          onSend={vi.fn().mockResolvedValue(undefined)}
          onReadMessage={onReadMessage}
        />,
      );
      const pill = screen.getByTestId("chat-scroll-to-bottom-pill");
      onReadMessage.mockClear();

      // Click pill: hides pill immediately, does NOT report read before actually reaching bottom.
      fireEvent.click(pill);
      expect(screen.queryByTestId("chat-scroll-to-bottom-pill")).not.toBeInTheDocument();
      expect(onReadMessage).not.toHaveBeenCalled();

      // A bare scrollTop dip without a user gesture (e.g. DOM height jitter) must NOT cancel jumping.
      scrollTop = 850;
      fireEvent.scroll(scroller);
      expect(screen.queryByTestId("chat-scroll-to-bottom-pill")).not.toBeInTheDocument();

      // A real upward wheel gesture interrupts smooth scroll -> re-shows pill immediately.
      fireEvent.wheel(scroller, { deltaY: -100 });
      scrollTop = 800;
      fireEvent.scroll(scroller);
      expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toBeInTheDocument();

      // Click again, receive a newer message mid-smooth-scroll, then reach bottom -> scrollend settles with latest boundary `m_scroll_3`.
      const msg3: Message = {
        ...msg2,
        id: "m_scroll_3",
        content: "Arrived mid-smooth-scroll",
        created_at: "2026-12-16T01:06:00Z",
      };
      fireEvent.click(screen.getByTestId("chat-scroll-to-bottom-pill"));
      rerender(
        <MessagePane
          conversation={conv}
          messages={[msg, msg2, msg3]}
          mentionCandidates={[]}
          selfUserId="u_me"
          isSending={false}
          onSend={vi.fn().mockResolvedValue(undefined)}
          onReadMessage={onReadMessage}
        />,
      );
      scrollTop = 1500;
      fireEvent(scroller, new Event("scrollend"));
      expect(onReadMessage).toHaveBeenCalledWith("m_scroll_3");
    } finally {
      focusSpy.mockRestore();
    }
  });
});
