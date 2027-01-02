import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import { testConversation } from "../../test/chat-records";
import {
  clearComposerConversationDraft,
  composerStoreFor,
  editComposerDraft,
  forgetComposerConversation,
  restoreComposerMembership,
  threadDraftKey,
} from "./components/composer-draft-store";
import { DirectConversationMenu } from "./components/direct-conversation-menu";
import { hasSidebarContextActions, SidebarRowContextMenu } from "./components/sidebar-context-menu";
import { DesktopHistorySession } from "./desktop-history-session";
import { useChatSidebar } from "./use-chat-sidebar";
import type { Conversation } from "./chat-types";

const hideConversationMock = vi.fn<(id: string) => Promise<void>>();
const desktopHistoryWriteMock = vi.fn();
const desktopHistoryStateMock = vi.fn();
const authFetchMock = vi.fn();

vi.mock("./chat-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat-api")>();
  return {
    ...actual,
    hideConversation: (id: string) => hideConversationMock(id),
  };
});

vi.mock("../../desktop/desktop-api", () => ({
  desktopHistoryApi: {
    state: () => desktopHistoryStateMock(),
    write: (change: unknown) => desktopHistoryWriteMock(change),
    read: vi.fn(),
  },
  actOnDesktopSidebarBrowser: vi.fn(),
  closeDesktopSidebarTerminal: vi.fn(),
}));

vi.mock("../auth/auth-fetch", () => ({
  authFetch: (...args: unknown[]) => authFetchMock(...args),
  authFetchJson: vi.fn(),
}));

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return testConversation(overrides.id ?? "c-dm", overrides.title ?? "Alice", "o1", {
    type: "direct",
    direct_kind: "user-user",
    is_pinned: false,
    is_muted: false,
    unread_count: 2,
    is_member: true,
    is_observer: false,
    is_hidden: false,
    can_write: true,
    ...overrides,
  });
}

describe("feat-1217 Web/Desktop one-click remove from list", () => {
  beforeEach(() => {
    hideConversationMock.mockReset();
    desktopHistoryWriteMock.mockReset();
    desktopHistoryStateMock.mockReset();
    authFetchMock.mockReset();
    useAuthStore.setState({
      user: { id: "u-self", username: "me", display_name: "Me", owner_id: "o1" } as any,
      accessToken: "tok",
      sessionMode: "online",
    });
  });

  it("gates SidebarRowContextMenu for observer/PA/hidden/offline and triggers one-click hide without modal", () => {
    const observer = makeConversation({ id: "c-obs", is_observer: true, is_member: false });
    expect(hasSidebarContextActions(observer, { allowHide: true, hasHide: true, hasPin: true, hasMute: true })).toBe(true);
    expect(hasSidebarContextActions(makeConversation({ id: "c-pa" }), { allowPin: false, allowHide: false, hasHide: true })).toBe(false);
    expect(hasSidebarContextActions(makeConversation({ id: "c-hid", is_hidden: true }), { allowHide: true, hasHide: true })).toBe(false);

    const onHide = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <SidebarRowContextMenu
        conversation={observer}
        anchor={{ x: 40, y: 40 }}
        allowPin={true}
        allowHide={true}
        onTogglePin={vi.fn()}
        onToggleMute={vi.fn()}
        onMarkRead={vi.fn()}
        onHide={onHide}
        onClose={onClose}
      />,
    );
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/移出列表|Remove from list/);
    fireEvent.click(items[0]!);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onHide).toHaveBeenCalledWith(observer);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Offline disables remove-from-list and shows offline badge without invoking onHide.
    onHide.mockClear();
    rerender(
      <SidebarRowContextMenu
        conversation={makeConversation()}
        anchor={{ x: 40, y: 40 }}
        allowPin={true}
        allowHide={true}
        hideDisabled={true}
        onHide={onHide}
        onClose={onClose}
      />,
    );
    const offlineBtn = screen.getByRole("menuitem", { name: /移出列表|Remove from list/ });
    expect(offlineBtn).toBeDisabled();
    expect(offlineBtn).toHaveTextContent(/离线|Offline/);
    fireEvent.click(offlineBtn);
    expect(onHide).not.toHaveBeenCalled();
  });

  it("renders DirectConversationMenu for observer/readonly, hides pin when hidden, and supports one-click hide", () => {
    const onHide = vi.fn();
    const { rerender } = render(
      <DirectConversationMenu title="Agent Network" onHide={onHide} />,
    );
    fireEvent.click(screen.getByRole("button"));
    const removeItem = screen.getByRole("menuitem", { name: /移出列表|Remove from list/ });
    fireEvent.click(removeItem);
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Hidden conversation hides Pin and omits Remove from list.
    rerender(
      <DirectConversationMenu
        title="Hidden DM"
        allowPin={false}
        isPinned={false}
        isMuted={false}
        onPreferenceChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByRole("menuitemcheckbox", { name: /置顶|Pin/ })).toBeNull();
    expect(screen.getByRole("menuitemcheckbox", { name: /静音|Mute/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /移出列表|Remove from list/ })).toBeNull();
  });

  it("converges list cache, drafts, DesktopHistorySession forget, drawer close, and toast on hide success and keeps row on failure", async () => {
    const queryClient = new QueryClient();
    const chat = makeConversation({ id: "c-active", is_pinned: true, unread_count: 3 });
    queryClient.setQueryData<Conversation[]>(["chat", "conversations"], [chat]);
    queryClient.setQueryData<Conversation>(["chat", "conversation-detail", "c-active", "u-self"], chat);

    const store = composerStoreFor("u-self");
    editComposerDraft(store, "c-active", { draft: "main draft" });
    editComposerDraft(store, threadDraftKey("c-active", "root-1"), { draft: "thread draft" }, "c-active");

    const invalidatedIds: string[] = [];
    const onInv = (e: Event) => invalidatedIds.push((e as CustomEvent<string>).detail);
    window.addEventListener("im:conversation-invalidated", onInv);

    const desktopHistory = { invalidate: vi.fn().mockResolvedValue(undefined) } as unknown as DesktopHistorySession;
    const setUnreadThreads = vi.fn();
    const setShowGroupSettings = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/c-active"]}>{children}</MemoryRouter>
      </QueryClientProvider>
    );

    hideConversationMock.mockResolvedValueOnce(undefined);
    const { result } = renderHook(
      () =>
        useChatSidebar({
          setUnreadThreads,
          setShowGroupSettings,
          selfUserId: "u-self",
          isOnlineAuth: true,
          personalBinding: null,
          listCacheCheckedFor: "u-self",
          conversationsQuery: { data: [chat] } as any,
          localConversations: [chat],
          desktopHistory,
          historyDirectory: null,
          conversationIdRef: { current: "c-active" },
          syncConversationDetailCache: vi.fn(),
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.handleHideConversation(chat);
      await Promise.resolve();
    });

    expect(hideConversationMock).toHaveBeenCalledWith("c-active");
    expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])).toEqual([]);
    expect(queryClient.getQueryData<Conversation>(["chat", "conversation-detail", "c-active", "u-self"])).toMatchObject({
      is_hidden: true,
      is_pinned: false,
      unread_count: 0,
    });
    expect(desktopHistory.invalidate).toHaveBeenCalledWith({ action: "forget", conversation_id: "c-active" });
    expect(setShowGroupSettings).toHaveBeenCalledWith(false);
    expect(invalidatedIds).toContain("c-active");
    expect(store.has("c-active")).toBe(false);
    expect(store.has(threadDraftKey("c-active", "root-1"))).toBe(false);
    // Editing after hide still works (not added to revokedConversations).
    editComposerDraft(store, "c-active", { draft: "new draft after reopen" });
    expect(store.get("c-active")?.draft).toBe("new draft after reopen");
    expect(result.current.hideToast?.kind).toBe("success");

    // Reopening a previously revoked writable conversation restores composer membership.
    forgetComposerConversation(store, "c-reopen");
    editComposerDraft(store, "c-reopen", { draft: "blocked while revoked" });
    expect(store.has("c-reopen")).toBe(false);
    restoreComposerMembership(store, ["c-reopen"]);
    editComposerDraft(store, "c-reopen", { draft: "unlocked after restore" });
    expect(store.get("c-reopen")?.draft).toBe("unlocked after restore");
    clearComposerConversationDraft(store, "c-reopen");
    expect(store.has("c-reopen")).toBe(false);

    // Failure keeps the conversation in the list and sets error toast.
    const kept = makeConversation({ id: "c-fail" });
    queryClient.setQueryData<Conversation[]>(["chat", "conversations"], [kept]);
    hideConversationMock.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      result.current.handleHideConversation(kept);
      await Promise.resolve();
    });
    expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.map((c) => c.id)).toEqual(["c-fail"]);
    expect(result.current.hideToast?.kind).toBe("error");

    window.removeEventListener("im:conversation-invalidated", onInv);
  });

  it("forgets hidden conversation in DesktopHistorySession on conversation.hidden and reconcile is_hidden", async () => {
    desktopHistoryStateMock.mockResolvedValue({
      generation: "g1",
      user_id: "u-self",
      im_origin: "http://im.test",
      conversations: [
        { conversation_id: "c-saved", title: "Saved", role: "member", revision: 0, message_ids: ["m1"], topics: [] },
      ],
    });
    desktopHistoryWriteMock.mockResolvedValue(undefined);
    const session = new DesktopHistorySession("u-self", "http://im.test");
    session.start();
    await new Promise((r) => setTimeout(r, 10));

    await session.event({
      eventType: "conversation.hidden",
      eventId: 10,
      payload: { conversation_id: "c-saved" },
    } as any);
    expect(desktopHistoryWriteMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "forget", conversation_id: "c-saved" }),
    );

    desktopHistoryWriteMock.mockClear();
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access: "member",
          dissolved_at: null,
          execution_cleanup_revision: 0,
          is_hidden: true,
          items: [{ id: "m1", message: null }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    await session.seen("c-saved", "Saved", ["m1"], session.visitGeneration("c-saved"));
    expect(desktopHistoryWriteMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "forget", conversation_id: "c-saved" }),
    );
    session.stop();
  });
});
