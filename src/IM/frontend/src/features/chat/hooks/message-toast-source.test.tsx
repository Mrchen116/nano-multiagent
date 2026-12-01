import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest, type DesktopPlatformId } from "../../../desktop/desktop-context";
import { useAuthStore } from "../../auth/auth-store";
import type { UserStreamEvent } from "../../../realtime/user-stream";
import { InAppToast } from "../components/in-app-toast";
import { useGlobalMessageToast } from "./use-global-message-toast";

const { getConversation, subscribeUserStream } = vi.hoisted(() => ({
  getConversation: vi.fn(), subscribeUserStream: vi.fn()
}));
vi.mock("../chat-api", () => ({ getConversation, listConversations: vi.fn() }));
vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream }));

function ToastSurface() {
  const { toast, dismiss } = useGlobalMessageToast();
  return toast && <InAppToast conversationTitle={toast.conversationTitle} senderName={toast.isGroup ? toast.senderName : undefined}
    preview={toast.preview} conversationId={toast.conversationId} targetRoute={toast.targetRoute} onDismiss={dismiss} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  useAuthStore.getState().setSession({ access_token: "test", user: {
    id: "self", username: "nano", display_name: "Test User", owner_id: "self", locale: "en",
    membership_status: "active", is_company_admin: true, default_entry_node_id: null, owned_node_ids: [], created_at: ""
  } });
});

afterEach(() => setDesktopBootContextForTest(undefined));

it.each([
  { type: "direct", senderType: "agent", title: "周末出行计划", sender: "旅行助手", showSender: false },
  { type: "group", senderType: "agent", title: "产品讨论群", sender: "项目助手", showSender: true },
  { type: "group", senderType: "user", title: "产品讨论群", sender: "小陈", showSender: true }
])("resolves $type / $senderType reminder source with an initially empty chat cache", async ({ type, senderType, title, sender, showSender }) => {
  getConversation.mockResolvedValue({ id: "room", type, title, participants: [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/settings/agents"]}>
    <ToastSurface />
  </MemoryRouter></QueryClientProvider>);
  await waitFor(() => expect(subscribeUserStream).toHaveBeenCalled());
  const { onEvent } = subscribeUserStream.mock.lastCall![0] as { onEvent(event: UserStreamEvent): void };
  act(() => {
    onEvent({ eventType: "message.created", eventId: 1, payload: {
      conversation_id: "room", message_id: "message", sender_type: senderType,
      sender_user_id: "ab3e25b7-c05e-4e8f-9524-88363180ab99",
      sender: { id: "ab3e25b7-c05e-4e8f-9524-88363180ab99", display_name: sender },
      content: senderType === "user" ? "方案已整理完成。" : ""
    } });
    if (senderType === "agent") onEvent({ eventType: "message.completed", eventId: 2, payload: {
      conversation_id: "room", message_id: "message", content: "方案已整理完成。"
    } });
  });
  expect(await screen.findByText(title)).toBeInTheDocument();
  expect(screen.getByText(showSender ? `${sender}: 方案已整理完成。` : "方案已整理完成。")).toBeInTheDocument();
  expect(screen.queryByText("ab3e25b7-c05e-4e8f-9524-88363180ab99")).not.toBeInTheDocument();
  expect(screen.getByRole("link")).toHaveAttribute("href", "/chat/room");
  client.clear();
});

it.each<DesktopPlatformId | null>(["darwin-arm64", "win32-x64", null])(
  "keeps unread and preview updates while only Web renders in-app notification toasts (%s)",
  async (platform) => {
    setDesktopBootContextForTest(platform ? { platform, imOrigin: "https://im.example.test", contextEpoch: 1 } : null);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const listKey = ["chat", "conversations"];
    client.setQueryData(listKey, [{ id: "room", type: "direct", title: "Test room", unread_count: 0 }]);
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/settings/agents"]}>
      <ToastSurface />
    </MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(subscribeUserStream).toHaveBeenCalled());
    const { onEvent } = subscribeUserStream.mock.lastCall![0] as { onEvent(event: UserStreamEvent): void };
    const payload = { conversation_id: "room", sender_type: "user", sender_user_id: "other", content: "New message" };
    const hint = {
      eligible: true, is_muted: false, mentions_viewer: false, conversation_id: "room",
      conversation_type: "direct", sender_name: "Other user", target_route: "/chat/room",
    } as const;

    const messages = [
      ["human_message", "message.created", "New message"],
      ["mention", "message.created", "Mention in chat"],
      ["message_completed", "message.completed", "Agent reply"],
    ] as const;
    for (const [index, [kind, eventType, preview]] of messages.entries()) {
      const id = `m${index + 1}`;
      act(() => onEvent({ eventType, eventId: index + 1,
        payload: { ...payload, message_id: id, sender_type: kind === "message_completed" ? "agent" : "user", content: preview },
        notificationHint: { ...hint, kind, dedupe_key: `message:${id}`, conversation_unread: index + 1 }
      }));
      expect(client.getQueryData(listKey)).toMatchObject([{ unread_count: index + 1, last_message_preview: preview }]);
      if (platform) expect(screen.queryByText(preview)).not.toBeInTheDocument();
      else expect(screen.getByText(preview)).toBeInTheDocument();
    }

    act(() => onEvent({ eventType: "message.created", eventId: 4,
      payload: { ...payload, message_id: "m4", content: "Message without a hint" } }));
    expect(client.getQueryData(listKey)).toMatchObject([{ unread_count: 3, last_message_preview: "Message without a hint" }]);
    if (platform) expect(screen.queryByText("Message without a hint")).not.toBeInTheDocument();
    else expect(screen.getByText("Message without a hint")).toBeInTheDocument();

    act(() => onEvent({ eventType: "permission.request", eventId: 5, payload,
      notificationHint: { ...hint, kind: "chat_permission", dedupe_key: "approval:p1", preview_text: "Approval needed", conversation_unread: 4 }
    }));
    expect(client.getQueryData(listKey)).toMatchObject([{ unread_count: 4, last_message_preview: "Approval needed" }]);
    if (platform) {
      expect(screen.queryByText("Approval needed")).not.toBeInTheDocument();
    } else {
      expect(screen.getByText("Approval needed")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "View message" })).toHaveAttribute("href", "/chat/room");
    }

    act(() => onEvent({ eventType: "permission.request", eventId: 6,
      payload: { conversation_id: "room", permission_request: { request_id: "p2", status: "pending", question: "Legacy approval needed" } }
    }));
    expect(client.getQueryData(listKey)).toMatchObject([{ unread_count: 4, last_message_preview: "Legacy approval needed" }]);
    if (platform) expect(screen.queryByText("Legacy approval needed")).not.toBeInTheDocument();
    else expect(screen.getByText("Legacy approval needed")).toBeInTheDocument();

    act(() => onEvent({ eventType: "agent.work.updated",
      payload: { agent_id: "pa-main" },
      notificationHint: {
        eligible: true, is_muted: false, mentions_viewer: false,
        kind: "work_permission", dedupe_key: "work-perm:pa-main:s1:t1",
        agent_id: "pa-main", sender_name: "PA Main", target_route: "/settings/agents/pa-main?view=work",
      }
    }));
    if (platform) {
      expect(screen.queryByText(/Tool approval needed|等待工具授权/)).not.toBeInTheDocument();
    } else {
      expect(screen.getByText(/Tool approval needed|等待工具授权/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "View message" })).toHaveAttribute("href", "/settings/agents/pa-main?view=work");
    }
    client.clear();
  }
);
