import { QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../i18n";
import type { UserStreamEvent, UserStreamSync } from "../../realtime/user-stream";
import { conversationFixture } from "../../test/conversation";
import { httpFixture } from "../../test/http-fixture";
import { withMemoryRouter } from "../../test/query-providers";
import { TEST_AUTH_USER } from "../../test/render-router";
import { useAuthStore } from "../auth/auth-store";
import type { Conversation, Message } from "./chat-types";
import { ChatWorkspacePage } from "./chat-workspace-page";
import { readComposerSnapshot } from "./components/composer-test-helpers";

const streamSubscribers = new Set<{
  onEvent: (event: UserStreamEvent) => void;
  onRecovery?: (snapshot?: UserStreamSync) => void | Promise<void>;
  onReadContinuity?: (account: string | null) => void;
}>();

vi.mock("../../realtime/user-stream", () => ({
  subscribeUserStream: (subscriber: {
    onEvent: (event: UserStreamEvent) => void;
    onRecovery?: (snapshot?: UserStreamSync) => void | Promise<void>;
    onReadContinuity?: (account: string | null) => void;
  }) => {
    streamSubscribers.add(subscriber);
    subscriber.onReadContinuity?.(useAuthStore.getState().user?.id ?? null);
    return () => {
      streamSubscribers.delete(subscriber);
    };
  },
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeMessage(id: string, conversationId: string, content: string): Message {
  return {
    id,
    conversation_id: conversationId,
    sender_user_id: "user-other",
    sender_type: "agent",
    sender: { type: "agent", id: "agent-zen", display_name: "Zen" },
    content,
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: "2026-12-04T01:00:00Z",
  };
}

const ZEN_CHAT: Conversation = conversationFixture("c-zen", "Zen", {
  type: "direct",
  participants: [
    { type: "user", id: TEST_AUTH_USER.id, user_id: TEST_AUTH_USER.id, display_name: TEST_AUTH_USER.display_name },
    { type: "agent", id: "agent-zen", display_name: "Zen" },
  ],
  participant_ids: [TEST_AUTH_USER.id, "agent-zen"],
  can_write: true,
});

const OTHER_CHAT: Conversation = conversationFixture("c-other", "Other Chat", {
  type: "group",
  participants: [
    { type: "user", id: TEST_AUTH_USER.id, user_id: TEST_AUTH_USER.id, display_name: TEST_AUTH_USER.display_name },
  ],
  participant_ids: [TEST_AUTH_USER.id],
  can_write: true,
});

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}

describe("ChatWorkspacePage background, offline, and recovery resilience", () => {
  beforeEach(async () => {
    await act(async () => {
      setLanguage("en");
    });
    streamSubscribers.clear();
    localStorage.clear();
    sessionStorage.clear();
    setOnline(true);
    useAuthStore.getState().setSession({
      access_token: "live-token",
      user: { ...TEST_AUTH_USER, membership_status: "active" },
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    setOnline(true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderWorkspace(initialEntry = "/chat/c-zen", client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    return render(
      withMemoryRouter(
        client,
        <Routes>
          <Route path="/chat" element={<ChatWorkspacePage />} />
          <Route path="/chat/:conversationId" element={<ChatWorkspacePage />} />
        </Routes>,
        { initialEntries: [initialEntry] },
      ),
    );
  }

  it("retains prepended rows on ordinary refresh but drops them after a missed discard and reauthorization", async () => {
    let revision = 0;
    let denyOnce = false;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal("fetch", httpFixture(async (url) => {
      if (url.endsWith("/im/v1/conversations")) return jsonResponse({ items: [ZEN_CHAT] });
      if (url.endsWith("/im/v1/conversations/c-zen")) {
        if (denyOnce) {
          denyOnce = false;
          return jsonResponse({ detail: "temporary" }, 503);
        }
        return jsonResponse(ZEN_CHAT);
      }
      if (url.includes("/im/v1/conversations/c-zen/messages")) {
        const older = url.includes("before_message_id=current");
        const row = older ? makeMessage("old", "c-zen", "Old text")
          : makeMessage("current", "c-zen", "Latest " + ++revision);
        return jsonResponse({ items: [{ type: "message", message: row }], next_before_message_id: older ? null : "current" });
      }
      return jsonResponse({ items: [] });
    }));
    renderWorkspace("/chat/c-zen", client);
    await screen.findByText("Latest 1");
    const scroller = document.querySelector<HTMLElement>(".chat-pane-messages")!;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 1200 },
      clientHeight: { value: 300 },
      scrollTop: { value: 200, writable: true },
    });
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    await screen.findByText("Old text");
    await act(() => client.invalidateQueries({ queryKey: ["chat", "messages", "c-zen"] }));
    await screen.findByText("Latest 2");
    expect(screen.getByText("Old text")).toBeVisible();

    const recover = async () => {
      for (const subscriber of streamSubscribers) await subscriber.onRecovery?.();
    };
    denyOnce = true;
    await act(recover);
    expect(screen.getByText("Old text")).toBeVisible();
    expect(screen.getByText("Latest 2")).toBeVisible();
    await act(recover);
    await screen.findByText("Latest 3");
    expect(screen.queryByText("Old text")).not.toBeInTheDocument();
  });

  it("does not refetch or unmount the active chat on window focus when the server returns 503", async () => {
    let failDetail = false;
    let detailCalls = 0;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.endsWith("/im/v1/conversations")) return jsonResponse({ items: [ZEN_CHAT, OTHER_CHAT] });
        if (url.endsWith("/im/v1/conversations/c-zen")) {
          detailCalls += 1;
          if (failDetail) return jsonResponse({ detail: "upstream timeout" }, 503);
          return jsonResponse(ZEN_CHAT);
        }
        if (url.includes("/im/v1/conversations/c-zen/messages")) {
          return jsonResponse({
            items: [{ type: "message", message: makeMessage("m1", "c-zen", "Visible Zen message") }],
            next_before_message_id: null,
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWorkspace("/chat/c-zen", client);

    expect(await screen.findByText("Visible Zen message")).toBeVisible();
    await userEvent.type(screen.getByRole("textbox"), "Draft stays intact");
    const callsBeforeFocus = detailCalls;

    failDetail = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(detailCalls).toBe(callsBeforeFocus);

    await act(async () => {
      await client.invalidateQueries({ queryKey: ["chat", "conversation-detail", "c-zen"] });
    });

    expect(detailCalls).toBeGreaterThan(callsBeforeFocus);
    expect(screen.getByText("Visible Zen message")).toBeVisible();
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("Draft stays intact");
    expect(screen.queryByText("Conversation unavailable")).not.toBeInTheDocument();
  });

  it("preserves previously visited chat while offline, shows honest offline copy for uncached chat, and auto-loads on online", async () => {
    let offlineNetwork = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (offlineNetwork) throw new TypeError("Failed to fetch");
        if (url.endsWith("/im/v1/conversations")) return jsonResponse({ items: [ZEN_CHAT, OTHER_CHAT] });
        if (url.endsWith("/im/v1/conversations/c-zen")) return jsonResponse(ZEN_CHAT);
        if (url.endsWith("/im/v1/conversations/c-other")) return jsonResponse(OTHER_CHAT);
        if (url.includes("/im/v1/conversations/c-zen/messages")) {
          return jsonResponse({
            items: [{ type: "message", message: makeMessage("m1", "c-zen", "Cached Zen history") }],
            next_before_message_id: null,
          });
        }
        if (url.includes("/im/v1/conversations/c-other/messages")) {
          return jsonResponse({
            items: [{ type: "message", message: makeMessage("m2", "c-other", "Loaded after online") }],
            next_before_message_id: null,
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    renderWorkspace("/chat/c-zen");
    expect(await screen.findByText("Cached Zen history")).toBeVisible();

    // Go offline: switching to never-visited c-other shows honest offline status (not "Conversation unavailable").
    offlineNetwork = true;
    setOnline(false);
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });

    await userEvent.click(screen.getByRole("button", { name: /Other Chat/ }));
    expect(await screen.findByTestId("offline-history-status")).toBeVisible();
    expect(screen.queryByText("Conversation unavailable")).not.toBeInTheDocument();

    // Switching back to previously loaded c-zen shows its cached messages immediately even while offline.
    await userEvent.click(screen.getByRole("button", { name: /Zen/ }));
    expect(await screen.findByText("Cached Zen history")).toBeVisible();

    // Returning to uncached c-other and going back online auto-loads messages without clicking Retry.
    await userEvent.click(screen.getByRole("button", { name: /Other Chat/ }));
    expect(await screen.findByTestId("offline-history-status")).toBeVisible();

    offlineNetwork = false;
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText("Loaded after online")).toBeVisible();
  });

  it("does not evict an open chat when a 401 token expiry hits a transient network error during refresh", async () => {
    let expireToken = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.includes("/im/v1/auth/refresh")) throw new TypeError("Network down");
        if (url.endsWith("/im/v1/conversations")) return jsonResponse({ items: [ZEN_CHAT] });
        if (url.endsWith("/im/v1/conversations/c-zen")) {
          if (expireToken) return jsonResponse({ detail: "expired" }, 401);
          return jsonResponse(ZEN_CHAT);
        }
        if (url.includes("/im/v1/conversations/c-zen/messages")) {
          return jsonResponse({
            items: [{ type: "message", message: makeMessage("m1", "c-zen", "Still here after 401 refresh blip") }],
            next_before_message_id: null,
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    renderWorkspace("/chat/c-zen");
    expect(await screen.findByText("Still here after 401 refresh blip")).toBeVisible();
    await userEvent.type(screen.getByRole("textbox"), "Unsent message");

    expireToken = true;
    await act(async () => {
      for (const sub of streamSubscribers) await sub.onRecovery?.();
    });

    expect(screen.getByText("Still here after 401 refresh blip")).toBeVisible();
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("Unsent message");
    expect(screen.queryByText("This conversation is no longer accessible.")).not.toBeInTheDocument();
  });

  it("clears membership gating after a transient error on conversation.membership_changed so retry recovers", async () => {
    let failDetail = false;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.endsWith("/im/v1/conversations")) return jsonResponse({ items: [ZEN_CHAT] });
        if (url.endsWith("/im/v1/conversations/c-zen")) {
          if (failDetail) return jsonResponse({ detail: "temporary failure" }, 503);
          return jsonResponse(ZEN_CHAT);
        }
        if (url.includes("/im/v1/conversations/c-zen/messages")) {
          return jsonResponse({
            items: [{ type: "message", message: makeMessage("m1", "c-zen", "Recovered after membership check") }],
            next_before_message_id: null,
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    renderWorkspace("/chat/c-zen");
    expect(await screen.findByText("Recovered after membership check")).toBeVisible();

    failDetail = true;
    await act(async () => {
      for (const sub of streamSubscribers) {
        sub.onEvent({ eventType: "conversation.membership_changed", payload: { conversation_id: "c-zen" } });
      }
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not load this conversation/i);

    failDetail = false;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(screen.getByText("Recovered after membership check")).toBeVisible());
  });

  it("releases membership gating when a non-gated online recheck supersedes an in-flight gated membership check", async () => {
    let releaseFirst!: (response: Response) => void;
    let detailCall = 0;
    vi.stubGlobal(
      "fetch",
      httpFixture(async (url) => {
        if (url.endsWith("/im/v1/conversations")) return jsonResponse({ items: [ZEN_CHAT] });
        if (url.endsWith("/im/v1/conversations/c-zen")) {
          detailCall += 1;
          if (detailCall === 2) {
            return new Promise<Response>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return jsonResponse(ZEN_CHAT);
        }
        if (url.includes("/im/v1/conversations/c-zen/messages")) {
          return jsonResponse({
            items: [{ type: "message", message: makeMessage("m1", "c-zen", "Unwedged after superseding recheck") }],
            next_before_message_id: null,
          });
        }
        return jsonResponse({ items: [] });
      }),
    );

    renderWorkspace("/chat/c-zen");
    expect(await screen.findByText("Unwedged after superseding recheck")).toBeVisible();

    // Start gated check #1 (membership_changed) and supersede it mid-flight with non-gated check #2 (online).
    await act(async () => {
      for (const sub of streamSubscribers) {
        sub.onEvent({ eventType: "conversation.membership_changed", payload: { conversation_id: "c-zen" } });
      }
    });
    await waitFor(() => expect(detailCall).toBe(2));

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await act(async () => {
      releaseFirst(jsonResponse(ZEN_CHAT));
    });

    await waitFor(() => expect(screen.getByText("Unwedged after superseding recheck")).toBeVisible());
  });
});
