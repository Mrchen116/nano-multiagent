import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import type { Conversation, Message } from "../chat-types";
import { InAppToast } from "./in-app-toast";
import { ThreadEntry } from "./message-bubble";
import { ThreadColumn } from "./thread-column";
import { AgentCompletionNotifier } from "../../notifications/agent-completion-notifier";

const { authFetchJsonMock, showAgentNotificationMock } = vi.hoisted(() => ({
  authFetchJsonMock: vi.fn(),
  showAgentNotificationMock: vi.fn(),
}));

vi.mock("../../auth/auth-fetch", () => ({
  authFetchJson: authFetchJsonMock,
}));

vi.mock("../../notifications/notification-api", () => ({
  ensureNotificationPermission: vi.fn().mockResolvedValue("granted"),
  isNotificationSupported: () => true,
  showAgentNotification: showAgentNotificationMock,
}));

vi.mock("../../notifications/document-visibility", () => ({
  isDocumentHidden: () => true,
  subscribeDocumentVisibility: () => () => {},
}));

vi.mock("../../notifications/notification-preference", () => ({
  useNotificationPreference: () => [true, vi.fn()],
}));

const baseConversation = {
  id: "conv-1",
  type: "group",
  title: "项目群",
  created_at: "2026-12-27T00:00:00.000Z",
  unread_count: 0,
  is_muted: false,
  is_pinned: false,
  can_write: true,
  participants: [
    { type: "user", id: "u-alice", user_id: "u-alice", display_name: "Alice", is_stale: false },
    { type: "agent", id: "coder", user_id: "u-coder", display_name: "Coder", is_stale: false },
  ],
} as unknown as Conversation;

const rootMessage: Message = {
  id: "m-root",
  conversation_id: "conv-1",
  sender_user_id: "u-alice",
  sender_type: "user",
  sender: { type: "user", id: "u-alice", user_id: "u-alice", display_name: "Alice", is_stale: false },
  content: '<mention type="user" target_id="u-coder" /> ## **排查** 502 超时\n第二行详情',
  attachments: [],
  delivery_status: "completed",
  created_at: "2026-12-27T00:00:00.000Z",
  permission_requests: [],
  thread: { reply_count: 1, unread_count: 0 },
};

describe("feat-1182 thread title UX & notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage("zh");
    useAuthStore.setState({
      user: { id: "u-alice", username: "alice", display_name: "Alice", owner_id: "u-alice" } as never,
    });
  });

  it("renders 0ms root fallback title, scrolls to top on click, guards Escape from window focus exit, and saves manual rename", async () => {
    authFetchJsonMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "PATCH" && path.endsWith("/title")) {
        const body = JSON.parse(String(init.body ?? "{}")) as { title: string };
        return { root_message_id: "m-root", title: body.title, title_source: "manual" };
      }
      return {
        root: rootMessage,
        following: true,
        next_before: null,
        title: "排查 502 超时",
        title_source: "fallback",
        items: [],
      };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const windowEscapeDefaultPrevented: boolean[] = [];
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscapeDefaultPrevented.push(e.defaultPrevented);
    };
    window.addEventListener("keydown", onWindowKeyDown);

    try {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ThreadColumn
              conversation={baseConversation}
              rootId="m-root"
              selfUserId="u-alice"
              mentionCandidates={[]}
              isMobile={false}
              onSent={() => {}}
              onClose={() => {}}
              renderAvatar={() => <span />}
              renderBody={(m) => <div>{m.content}</div>}
              renderQuote={() => <span />}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const titleBtn = await screen.findByTestId("thread-header-title");
      await waitFor(() => expect(titleBtn.textContent).toContain("排查 502 超时"));

      // Clicking header title smoothly scrolls back to start.
      const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
      const scrollToSpy = vi.fn();
      scroller.scrollTo = scrollToSpy;
      fireEvent.click(titleBtn);
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

      // Open inline rename via separate edit button.
      fireEvent.click(screen.getByTestId("thread-title-edit-btn"));
      const input = screen.getByTestId("thread-title-input") as HTMLInputElement;
      expect(input.value).toBe("排查 502 超时");

      // Pressing Escape cancels editing AND calls preventDefault() so native window focus listener does not exit.
      const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      act(() => {
        input.dispatchEvent(escEvent);
      });
      expect(screen.queryByTestId("thread-title-input")).toBeNull();
      expect(escEvent.defaultPrevented).toBe(true);
      expect(windowEscapeDefaultPrevented.every(Boolean)).toBe(true);

      // Re-open, reject blank save (inline error right beneath header), then clear error on edit and save valid manual title.
      fireEvent.click(screen.getByTestId("thread-title-edit-btn"));
      const input2 = screen.getByTestId("thread-title-input") as HTMLInputElement;
      fireEvent.change(input2, { target: { value: "   " } });
      fireEvent.click(screen.getByTestId("thread-title-save-btn"));
      expect(screen.getByTestId("thread-title-error").textContent).toContain("1 至 60");

      fireEvent.change(input2, { target: { value: "网关 502 终极排查" } });
      expect(screen.queryByTestId("thread-title-error")).toBeNull();
      fireEvent.keyDown(input2, { key: "Enter" });
      await waitFor(() => expect(screen.getByTestId("thread-header-title").textContent).toContain("网关 502 终极排查"));
    } finally {
      window.removeEventListener("keydown", onWindowKeyDown);
    }
  });

  it("renders initialRootMessage fallback or known title at 0ms while thread HTTP request is still pending (no generic Thread flash)", () => {
    authFetchJsonMock.mockImplementation(() => new Promise(() => {}));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ThreadColumn
            conversation={baseConversation}
            rootId="m-root"
            initialRootMessage={rootMessage}
            selfUserId="u-alice"
            mentionCandidates={[]}
            isMobile={false}
            onSent={() => {}}
            onClose={() => {}}
            renderAvatar={() => <span />}
            renderBody={(m) => <div>{m.content}</div>}
            renderQuote={() => <span />}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("thread-header-title").textContent).toContain("排查 502 超时");

    const titledRoot: Message = {
      ...rootMessage,
      thread: { reply_count: 2, unread_count: 0, title: "晚高峰 502 排查清单", title_source: "manual" },
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ThreadColumn
            conversation={baseConversation}
            rootId="m-root"
            initialRootMessage={titledRoot}
            selfUserId="u-alice"
            mentionCandidates={[]}
            isMobile={false}
            onSent={() => {}}
            onClose={() => {}}
            renderAvatar={() => <span />}
            renderBody={(m) => <div>{m.content}</div>}
            renderQuote={() => <span />}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("thread-header-title").textContent).toContain("晚高峰 502 排查清单");
  });

  it("shows manual/auto title on ThreadEntry and reuses thread title in InAppToast and per-thread browser Notification", () => {
    const { rerender } = render(
      <MemoryRouter>
        <ThreadEntry
          rootId="m-root"
          thread={{ reply_count: 2, title: "网关 502 根因", title_source: "auto" }}
          expanded={false}
          onOpen={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("thread-entry-title-m-root").textContent).toBe("网关 502 根因");

    rerender(
      <MemoryRouter>
        <ThreadEntry
          rootId="m-root"
          thread={{ reply_count: 2, title: "原始兜底", title_source: "fallback" }}
          expanded={false}
          onOpen={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("thread-entry-title-m-root")).toBeNull();

    render(
      <MemoryRouter>
        <InAppToast
          conversationTitle="项目群"
          threadTitle="网关 502 根因"
          senderName="Coder"
          preview="已定位问题"
          conversationId="conv-1"
          threadRootId="m-root"
          onDismiss={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("项目群 · 网关 502 根因")).toBeInTheDocument();

    const queryClient = new QueryClient();
    Object.defineProperty(globalThis, "Notification", {
      configurable: true,
      value: { permission: "granted" },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AgentCompletionNotifier
            candidate={{
              conversationId: "conv-1",
              senderUserId: "agent:coder",
              senderName: "Coder",
              messageKey: "message:m-reply",
              messageId: "m-reply",
              preview: "补丁已完成",
              threadRootId: "m-root",
              threadTitle: "网关 502 根因",
              targetRoute: "/chat/conv-1?thread=m-root",
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(showAgentNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Coder · 网关 502 根因",
        tag: "im-thread-conv-1-m-root",
      }),
    );
  });
});
