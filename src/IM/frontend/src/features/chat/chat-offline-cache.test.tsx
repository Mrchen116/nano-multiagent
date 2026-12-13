import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as chatListCache from "./chat-list-cache";
import { ContactAvatarSource } from "../../app/providers";
import { AppShell } from "../../app/shell/app-shell";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testAuthUser } from "../../test/auth-user";
import { useAuthStore } from "../auth/auth-store";
import { useUserTimezone } from "../auth/user-timezone";
import type { PersonalAgentState } from "../personal-agent/personal-agent-api";
import {
  forgetAllOriginChatListCaches,
  forgetChatListCache,
  getChatCacheGeneration,
  loadChatListCache,
  MAX_CACHED_CONVERSATIONS,
  removeConversationFromCache,
  saveConversationsCache,
  savePersonalAgentCache,
} from "./chat-list-cache";
import type { Conversation } from "./chat-types";
import { ChatWorkspacePage } from "./chat-workspace-page";
import {
  clearAvatarBlobStore,
  resetFailedAvatarBlobs,
  useUserAvatarUrl,
} from "./components/avatar-blob-store";

const ALICE = testAuthUser("user-alice", "alice", "Alice");

function makeConversation(index: number, overrides: Partial<Conversation> = {}): Conversation {
  const ts = new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();
  return {
    id: `conv-${index}`,
    title: `Conversation ${index}`,
    type: "group",
    direct_kind: null,
    owner_id: ALICE.id,
    creator_id: ALICE.id,
    participants: [],
    participant_ids: [ALICE.id],
    created_at: ts,
    last_message_at: ts,
    last_message_preview: null,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    can_write: true,
    ...overrides,
  };
}

function makePersonalAgentState(): PersonalAgentState {
  return {
    binding: {
      binding_id: "bind-1",
      agent_id: "pa-1",
      owner_id: ALICE.id,
      owner_user_id: ALICE.id,
      node_id: "node-1",
      node_epoch: 1,
      conversation_id: "conv-pa",
      display_name: "Personal Agent",
      status: "active",
    },
    policy: {
      revision: 1,
      excluded_conversation_ids: [],
    },
    creation: null,
  };
}

function AvatarProbe({ userId, version }: { userId: string; version: string }) {
  const url = useUserAvatarUrl(userId, version);
  return <div data-testid="avatar-url">{url ?? "initials"}</div>;
}

function TimezoneProbe() {
  useUserTimezone();
  return null;
}

describe("IndexedDB v3 chat list cache, avatar recovery, shell gating, and PA blip suppression", () => {
  beforeEach(() => {
    setDesktopBootContextForTest(undefined);
    clearAvatarBlobStore();
    localStorage.clear();
    useAuthStore.getState().clear();
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    clearAvatarBlobStore();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("caps cached conversations at 200 most recently active, supports revoke removal, generation fencing, and origin isolation", async () => {
    const all = Array.from({ length: 230 }, (_, i) => makeConversation(i));
    await saveConversationsCache(ALICE.id, all);
    const loaded = await loadChatListCache(ALICE.id);
    expect(loaded.conversations).toHaveLength(MAX_CACHED_CONVERSATIONS);
    expect(loaded.conversations?.[0]?.id).toBe("conv-229");
    expect(loaded.conversations?.some((c) => c.id === "conv-0")).toBe(false);

    // Revoke removal drops the entry immediately.
    await removeConversationFromCache(ALICE.id, "conv-229");
    const afterRemove = await loadChatListCache(ALICE.id);
    expect(afterRemove.conversations?.some((c) => c.id === "conv-229")).toBe(false);

    // Generation fence blocks stale writes captured before forgetChatListCache().
    const staleGen = getChatCacheGeneration(ALICE.id);
    await forgetChatListCache(ALICE.id);
    await saveConversationsCache(ALICE.id, [makeConversation(999)], staleGen);
    expect((await loadChatListCache(ALICE.id)).conversations).toBeNull();

    // Desktop origin isolation: clearing origin A does not touch origin B.
    setDesktopBootContextForTest({ imOrigin: "https://im-a.test", contextEpoch: 1, platform: "darwin-arm64" });
    await saveConversationsCache(ALICE.id, [makeConversation(1, { title: "Origin A" })]);
    setDesktopBootContextForTest({ imOrigin: "https://im-b.test", contextEpoch: 1, platform: "darwin-arm64" });
    await saveConversationsCache(ALICE.id, [makeConversation(2, { title: "Origin B" })]);

    setDesktopBootContextForTest({ imOrigin: "https://im-a.test", contextEpoch: 1, platform: "darwin-arm64" });
    await forgetAllOriginChatListCaches();
    expect((await loadChatListCache(ALICE.id)).conversations).toBeNull();

    setDesktopBootContextForTest({ imOrigin: "https://im-b.test", contextEpoch: 1, platform: "darwin-arm64" });
    const originB = await loadChatListCache(ALICE.id);
    expect(originB.conversations?.[0]?.title).toBe("Origin B");
  });

  it("gates avatar-blob-store when offline_cached and reloads failed avatars on resetFailedAvatarBlobs()", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:avatar-ok");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response(new Blob(["pngdata"], { type: "image/png" }), { status: 200, headers: { "Content-Type": "image/png" } }));

    // 1. Offline cached -> zero fetch calls, stays initials.
    useAuthStore.setState({ user: ALICE, accessToken: null, hydrated: true, sessionMode: "offline_cached" });
    render(<AvatarProbe userId="u-2" version="v1" />);
    expect(screen.getByTestId("avatar-url")).toHaveTextContent("initials");
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Online -> first fetch returns 503 (recorded in failedKeys).
    act(() => {
      useAuthStore.getState().setSession({ access_token: "at-1", user: ALICE }, true);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("avatar-url")).toHaveTextContent("initials");

    // 3. Stream recovery calls resetFailedAvatarBlobs() -> bumps retryRevision -> automatically reloads!
    act(() => {
      resetFailedAvatarBlobs();
    });
    await waitFor(() => expect(screen.getByTestId("avatar-url")).toHaveTextContent("blob:avatar-ok"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("gates all shell and chat remote callers while offline_cached and displays cached conversations + offline pane copy", async () => {
    const cachedConv = makeConversation(10, { title: "Cached Project Chat", unread_count: 3 });
    const cachedPa = makePersonalAgentState();
    await saveConversationsCache(ALICE.id, [cachedConv]);
    await savePersonalAgentCache(ALICE.id, cachedPa);

    useAuthStore.setState({
      user: ALICE,
      accessToken: null,
      hydrated: true,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: Date.now() + 5_000,
    });
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const router = createMemoryRouter(
      [
        {
          path: "/chat/:conversationId?",
          element: (
            <QueryClientProvider client={queryClient}>
              <TimezoneProbe />
              <AppShell>
                <ContactAvatarSource />
                <ChatWorkspacePage />
              </AppShell>
            </QueryClientProvider>
          ),
        },
      ],
      { initialEntries: ["/chat/conv-10"] },
    );
    render(<RouterProvider router={router} />);

    // Cached conversation title renders in sidebar and unified MessagePane with honest offline copy and active composer.
    expect((await screen.findAllByText("Cached Project Chat")).length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByTestId("offline-history-status")).toBeInTheDocument();
    const offlineComposer = screen.getByRole("textbox");
    expect(offlineComposer).toBeVisible();
    expect(document.querySelector(".chat-pane-pending-composer")).toBeNull();
    // Unread badge from AppShell reads QueryClient cache without issuing any remote fetch.
    expect(screen.getByTestId("shell-chat-unread")).toHaveTextContent("3");
    // ZERO remote network calls fired by AppShell, UserMenu, ContactAvatarSource, useUserTimezone, or ChatWorkspacePage!
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes the first online PA snapshot and changes, skipping identical refreshes", async () => {
    useAuthStore.getState().setSession({ access_token: "live", user: ALICE }, true);
    const pa = makePersonalAgentState();
    const writes = vi.spyOn(chatListCache, "savePersonalAgentCache");
    vi.spyOn(globalThis, "fetch").mockImplementation(async input =>
      Response.json(String(input).includes("/personal-agent") ? pa : {items: [], next_cursor: null}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ["personal-agent", ALICE.id];
    client.setQueryData(key, structuredClone(pa), {updatedAt: 0});
    const router = createMemoryRouter([{path:"/chat", element:<ChatWorkspacePage />}], {initialEntries:["/chat"]});
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    await waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    await act(() => client.refetchQueries({queryKey:key}));
    pa.binding!.status = "unavailable";
    await act(() => client.refetchQueries({queryKey:key}));
    await waitFor(() => expect(writes.mock.calls.map(([, data]) => data.binding?.status)).toEqual(["active","unavailable"]));
  });

  it("suppresses PA sidebar retry notice on a single transient failure when PA data already exists, showing it after >= 2 failures", async () => {
    useAuthStore.getState().setSession({ access_token: "at-live", user: ALICE }, true);
    const cachedPa = makePersonalAgentState();

    let paCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/personal-agent")) {
        paCalls += 1;
        if (paCalls === 1) {
          return new Response(JSON.stringify(cachedPa), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ detail: "blip" }), { status: 503, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/conversations")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        {
          path: "/chat",
          element: (
            <QueryClientProvider client={queryClient}>
              <ChatWorkspacePage />
            </QueryClientProvider>
          ),
        },
      ],
      { initialEntries: ["/chat"] },
    );
    render(<RouterProvider router={router} />);

    // Initial PA fetch succeeds -> PA entry visible, no error banner.
    await waitFor(() => expect(paCalls).toBe(1));
    expect(screen.queryByRole("button", { name: /个人助手暂不可用|retry/i })).not.toBeInTheDocument();

    // 1st transient failure while data already exists -> suppressed!
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["personal-agent", ALICE.id] });
    });
    expect(paCalls).toBe(2);
    expect(screen.queryByRole("button", { name: /个人助手暂不可用/i })).not.toBeInTheDocument();

    // 2nd consecutive failure -> surfaces the retry notice.
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["personal-agent", ALICE.id] });
    });
    expect(paCalls).toBe(3);
    expect(await screen.findByRole("button", { name: /个人助手暂不可用|personal assistant unavailable/i })).toBeInTheDocument();
  });

  it("gates Desktop updater local-node and nodes queries while offline_cached", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im-desktop.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      hasStoredSession: true,
      cachedUser: ALICE,
    });
    useAuthStore.setState({
      user: ALICE,
      accessToken: null,
      hydrated: true,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: Date.now() + 5_000,
    });
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/desktop/updater/status")) {
        return new Response(
          JSON.stringify({
            phase: "idle",
            mode: "none",
            auto_update: true,
            current_ui_version: "1.0.0",
            target_version: null,
            active_tasks: 0,
            last_error: null,
            progress: null,
            dismissed: false,
            just_updated: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        {
          path: "/chat",
          element: (
            <QueryClientProvider client={queryClient}>
              <AppShell>
                <div data-testid="desktop-offline-child">ok</div>
              </AppShell>
            </QueryClientProvider>
          ),
        },
      ],
      { initialEntries: ["/chat"] },
    );
    render(<RouterProvider router={router} />);
    expect(await screen.findByTestId("desktop-offline-child")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 40));

    // Only loopback updater status may poll in Desktop offline_cached; zero IM or local-node authFetch calls.
    expect(requestedUrls.some((url) => url.includes("/im/v1/"))).toBe(false);
    expect(requestedUrls.some((url) => url.includes("/desktop/local-node"))).toBe(false);
  });
});
