import { createTestQueryClient, withMemoryRouter, withQueryClient } from "../../../test/query-providers";
import { testAuthUser } from "../../../test/auth-user";
import { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import type { UserStreamNotificationHint } from "@nano/product-contracts/client-parity";
import type { Conversation } from "../chat-types";
import {
  hasLocalUnreadFeedback,
  resetLocalUnreadFeedback
} from "../../notifications/local-unread-feedback";

const { listConversationsMock, getConversationMock } = vi.hoisted(() => ({
  listConversationsMock: vi.fn(), getConversationMock: vi.fn()
}));

vi.mock("../chat-api", () => ({
  listConversations: listConversationsMock, getConversation: getConversationMock
}));

let streamHandler: ((event: { eventType: string; payload: Record<string, unknown>; eventId?: number; notificationHint?: UserStreamNotificationHint }) => void) | null = null;
let recoveryHandler: (() => Promise<void>) | null = null;

vi.mock("../../../realtime/user-stream", () => ({
  subscribeUserStream: vi.fn(
    (input: {
      onEvent: (event: { eventType: string; payload: Record<string, unknown>; eventId?: number; notificationHint?: UserStreamNotificationHint }) => void;
      onRecovery?: () => Promise<void>;
    }) => {
      streamHandler = input.onEvent;
      recoveryHandler = input.onRecovery ?? null;
      return () => {
        streamHandler = null;
        recoveryHandler = null;
      };
    }
  )
}));

import * as userStream from "../../../realtime/user-stream";
import { useGlobalMessageToast } from "./use-global-message-toast";

const subscribeUserStreamMock = vi.mocked(userStream.subscribeUserStream);

function conversation(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: "Chat",
    participants: [],
    participant_ids: [],
    type: "direct",
    direct_kind: "agent",
    owner_id: "self-user",
    creator_id: "self-user",
    is_pinned: false,
    is_muted: false,
    unread_count: 0,
    last_message_preview: null,
    last_message_system_notice: null,
    last_message_at: null,
    created_at: "2026-03-26T00:00:00Z",
    ...overrides
  };
}

function buildWrapper(queryClient: QueryClient, route = "/") {
  return function Wrapper(props: { children: ReactNode }) {
    return withMemoryRouter(queryClient, props.children, { initialEntries: [route] });
  };
}

function buildRefetchingWrapper(
  queryClient: QueryClient,
  queryFn: () => Promise<Conversation[]>,
  route = "/"
) {
  function ConversationObserver() {
    useQuery({ queryKey: ["chat", "conversations"], queryFn });
    return null;
  }
  return function Wrapper(props: { children: ReactNode }) {
    return (
      withQueryClient(
        queryClient,
        <MemoryRouter initialEntries={[route]}>
          <ConversationObserver />
          {props.children}
        </MemoryRouter>,
      )
    );
  };
}

function emit(conversationId: string, event: { eventType: string; payload: Record<string, unknown>; eventId?: number; notificationHint?: UserStreamNotificationHint }) {
  if (!streamHandler) {
    throw new Error("stream handler not attached");
  }
  act(() => {
    streamHandler?.({
      ...event,
      payload: { ...event.payload, conversation_id: conversationId }
    });
  });
}

// External ingress is attributed to the local owner and carries the remote sender separately.
function emitNewExternalMessage(
  eventId: number, messageId: string, senderName: string, content: string, createdAt: string,
) {
  emit("conv-new-external", {
    eventType: "message.created",
    eventId,
    payload: {
      message_id: messageId,
      sender_type: "user",
      sender_user_id: "self-user",
      sender_display_name: senderName,
      content,
      created_at: createdAt,
    },
  });
}

describe("useGlobalMessageToast", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    streamHandler = null;
    recoveryHandler = null;
    vi.clearAllMocks();
    sessionStorage.clear();
    resetLocalUnreadFeedback();
    getConversationMock.mockResolvedValue(undefined);
    listConversationsMock.mockReset();
    listConversationsMock.mockResolvedValue([]);
    useAuthStore.getState().setSession({
      access_token: "token",
      user: testAuthUser("self-user", "self", "Self")
    });
  });

  it("只建立一条用户流订阅", async () => {
    const queryClient = createTestQueryClient();
    renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalledTimes(1));
  });

  it("keeps the timeline preview and only notifies the thread recipients", async () => {
    const client = createTestQueryClient();
    const room = {id: "group", type: "group", title: "Planning", participants: [], last_message_preview: "timeline"};
    client.setQueryData(["chat", "conversations"], [room]);
    const {result} = renderHook(() => useGlobalMessageToast(), {wrapper: buildWrapper(client, "/")});
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());
    const payload = {message_id: "reply", sender_type: "user", sender_user_id: "peer",
      content: "thread reply", thread_root_message_id: "root"};
    emit(room.id, {eventType: "message.created", eventId: 1, payload: {...payload, thread_notify_user_ids: []}});
    expect(result.current.toast).toBeNull();
    emit(room.id, {eventType: "message.created", eventId: 2, payload: {...payload, thread_notify_user_ids: ["self-user"]}});
    expect(result.current.toast).toMatchObject({preview: "thread reply", threadRootId: "root"});
    expect(client.getQueryData(["chat", "conversations"])).toEqual([room]);
  });

  it("coalesces hinted thread cards outside Chat and keeps a newer read over a stale list", async () => {
    const client = createTestQueryClient();
    const room = conversation("room", { unread_count: 3, unread_thread_count: 2 });
    let resolve!: (rows: Conversation[]) => void;
    const pending = new Promise<Conversation[]>(done => { resolve = done; });
    const queryFn = vi.fn().mockResolvedValueOnce([room]).mockReturnValue(pending);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildRefetchingWrapper(client, queryFn, "/") });
    const rows = () => client.getQueryData<Conversation[]>(["chat", "conversations"]);
    await waitFor(() => expect(rows()).toEqual([room]));
    for (let id = 1; id <= 20; id++) {
      emit(room.id, {
        eventType: "message.completed", eventId: id, payload: { message_id: String(id) },
        notificationHint: {
          eligible: true, dedupe_key: String(id), is_muted: false, mentions_viewer: false,
          has_interactive_card: true, thread_root_message_id: "a", target_route: "/chat/room?thread=a",
        },
      });
    }
    expect(result.current.toast).toMatchObject({ id: "20", threadRootId: "a" });
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    emit(room.id, { eventType: "conversation.read", payload: {
      thread_root_message_id: "a", thread_unread_count: 0, unread_count: 1, unread_thread_count: 1,
    } });
    expect(rows()?.[0]?.unread_count).toBe(1);
    await act(async () => resolve([{ ...room, title: "Updated" }]));
    await waitFor(() => expect(rows()?.[0]).toMatchObject({ title: "Updated", unread_count: 1, unread_thread_count: 1 }));
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it("同一会话上重复 eventId 不重复提示", async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "message.sent",
      eventId: 11,
      payload: { message_id: "new-1", sender_type: "user", sender_user_id: "user:peer", content: "fresh" }
    });

    expect(result.current.toast).toMatchObject({ id: "message:new-1", preview: "fresh" });

    act(() => {
      result.current.dismiss();
    });
    expect(result.current.toast).toBeNull();

    emit("conv-1", {
      eventType: "message.sent",
      eventId: 11,
      payload: { message_id: "new-1", sender_type: "user", sender_user_id: "user:peer", content: "fresh" }
    });

    expect(result.current.toast).toBeNull();
  });

  it("ignores retired message_created and accepts canonical message.sent", async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "message_created",
      eventId: 1,
      payload: { message_id: "m-1", sender_type: "user", sender_user_id: "user:peer", content: "hello" }
    });
    expect(result.current.toast).toBeNull();

    emit("conv-1", {
      eventType: "message.sent",
      eventId: 2,
      payload: { message_id: "m-1", sender_type: "user", sender_user_id: "user:peer", content: "hello" }
    });

    expect(result.current.toast?.id).toBe("message:m-1");
  });

  it("uses the external group sender and attachment filename from the canonical created event", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(["chat", "conversations"], [
      conversation("conv-external", {
        title: "Feishu chat",
        type: "group",
        external_source: "feishu",
        external_chat_id: "oc_external"
      })
    ]);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    // This is the actual repository sequence: message.sent is only a receipt;
    // message.created carries the external sender name and visible content.
    emit("conv-external", {
      eventType: "message.sent",
      eventId: 1,
      payload: { message_id: "external-1", semantic: "persisted_to_im" }
    });
    emit("conv-external", {
      eventType: "message.created",
      eventId: 2,
      payload: {
        message_id: "external-1",
        sender_type: "user",
        sender_user_id: "self-user",
        sender: { display_name: "Local account" },
        sender_display_name: "ou-peer",
        content: "",
        attachments: [{ file_name: "budget.pdf" }],
        created_at: "2026-07-13T00:00:00Z"
      }
    });

    expect(result.current.toast).toMatchObject({
      id: "message:external-1",
      senderName: "ou-peer",
      preview: "budget.pdf"
    });
    expect(queryClient.getQueryData(["chat", "conversations"])).toEqual([
      expect.objectContaining({ last_message_sender_name: "ou-peer", last_message_preview: "budget.pdf" })
    ]);
    expect(hasLocalUnreadFeedback("conv-external")).toBe(true);
  });

  it("forces an authoritative lookup for a new external conversation even while the list cache is fresh", async () => {
    const queryClient = createTestQueryClient({ queries: { staleTime: 60_000 } });
    queryClient.setQueryData(["chat", "conversations"], [conversation("conv-existing")]);
    listConversationsMock.mockResolvedValue([
      conversation("conv-new-external", {
        title: "New Feishu chat",
        external_source: "feishu",
        external_chat_id: "oc_new"
      })
    ]);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emitNewExternalMessage(
      1, "external-new-1", "New Feishu Sender",
      "first external message", "2026-07-13T00:00:00Z",
    );

    await waitFor(() => {
      expect(listConversationsMock).toHaveBeenCalledTimes(1);
      expect(result.current.toast).toMatchObject({
        id: "message:external-new-1",
        senderName: "New Feishu Sender",
        preview: "first external message"
      });
      expect(hasLocalUnreadFeedback("conv-new-external")).toBe(true);
    });
  });

  it("does not reuse an older in-flight conversations request for external classification", async () => {
    const queryClient = createTestQueryClient();
    let resolveOldRequest!: (value: Conversation[]) => void;
    const oldRequest = queryClient.fetchQuery({
      queryKey: ["chat", "conversations"],
      queryFn: () => new Promise<Conversation[]>((resolve) => { resolveOldRequest = resolve; })
    }).catch(() => undefined);
    listConversationsMock.mockResolvedValue([
      conversation("conv-new-external", { external_source: "feishu", external_chat_id: "oc_new" })
    ]);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-new-external", {
      eventType: "message.created",
      eventId: 1,
      payload: {
        message_id: "external-inflight-1",
        sender_type: "user",
        sender_user_id: "self-user",
        sender_display_name: "In-flight External Sender",
        content: "classify after candidate arrival"
      }
    });
    await waitFor(() => expect(listConversationsMock).toHaveBeenCalledTimes(1));
    resolveOldRequest([conversation("conv-existing")]);
    await oldRequest;

    await waitFor(() => {
      expect(result.current.toast).toMatchObject({ id: "message:external-inflight-1" });
      expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"]))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({
            id: "conv-new-external",
            external_source: "feishu",
            last_message_preview: "classify after candidate arrival",
            unread_count: 1
          })
        ]));
    });
  });

  it("does not cancel or overwrite a newer conversations refetch when authority returns later", async () => {
    const queryClient = createTestQueryClient();
    let resolveAuthority!: (value: Conversation[]) => void;
    listConversationsMock.mockReturnValue(
      new Promise<Conversation[]>((resolve) => { resolveAuthority = resolve; })
    );
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emitNewExternalMessage(
      1, "external-newer-cache-1", "External Sender",
      "new external content", "2026-07-13T00:00:00Z",
    );
    await waitFor(() => expect(listConversationsMock).toHaveBeenCalledTimes(1));

    const newerConversation = conversation("conv-new-external", {
      title: "Newer refetch title",
      external_source: "feishu",
      external_chat_id: "oc_new",
      last_message_preview: "newer refetch preview",
      last_message_at: "2026-07-13T00:02:00Z"
    });
    await queryClient.fetchQuery({
      queryKey: ["chat", "conversations"],
      queryFn: async () => [newerConversation]
    });
    resolveAuthority([
      conversation("conv-new-external", {
        title: "Older authority title",
        external_source: "feishu",
        external_chat_id: "oc_new",
        last_message_preview: "older authority preview",
        last_message_at: "2026-07-13T00:00:00Z"
      })
    ]);

    await waitFor(() => {
      expect(result.current.toast).toMatchObject({ id: "message:external-newer-cache-1" });
      expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"]))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ id: "conv-new-external", title: "Newer refetch title" })
        ]));
      expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0])
        .toMatchObject({
          last_message_preview: "newer refetch preview",
          last_message_at: "2026-07-13T00:02:00Z"
        });
    });
  });

  it("does not let an older external authority completion replace a newer candidate", async () => {
    const queryClient = createTestQueryClient();
    const resolvers: Array<(value: Conversation[]) => void> = [];
    listConversationsMock.mockImplementation(() =>
      new Promise<Conversation[]>((resolve) => { resolvers.push(resolve); })
    );
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emitNewExternalMessage(
      1, "external-old", "External Sender",
      "older external content", "2026-07-13T00:00:00Z",
    );
    await waitFor(() => expect(resolvers).toHaveLength(1));
    emitNewExternalMessage(
      2, "external-new", "External Sender",
      "newer external content", "2026-07-13T00:01:00Z",
    );
    await waitFor(() => expect(resolvers).toHaveLength(2));
    const authority = [conversation("conv-new-external", {
      external_source: "feishu",
      external_chat_id: "oc_new"
    })];
    resolvers[1]!(authority);
    await waitFor(() => expect(result.current.toast).toMatchObject({
      id: "message:external-new",
      preview: "newer external content"
    }));
    resolvers[0]!(authority);

    await waitFor(() => {
      expect(result.current.toast).toMatchObject({
        id: "message:external-new",
        preview: "newer external content"
      });
      expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0])
        .toMatchObject({
          last_message_preview: "newer external content",
          last_message_at: "2026-07-13T00:01:00Z"
        });
    });
  });

  it("lets a cached external fast-path candidate invalidate an older pending authority", async () => {
    const queryClient = createTestQueryClient();
    let resolveAuthority!: (value: Conversation[]) => void;
    listConversationsMock.mockReturnValue(
      new Promise<Conversation[]>((resolve) => { resolveAuthority = resolve; })
    );
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emitNewExternalMessage(
      1, "external-pending-old", "External Sender",
      "older pending content", "2026-07-13T00:00:00Z",
    );
    await waitFor(() => expect(listConversationsMock).toHaveBeenCalledTimes(1));

    queryClient.setQueryData(["chat", "conversations"], [
      conversation("conv-new-external", {
        external_source: "feishu",
        external_chat_id: "oc_new"
      })
    ]);
    emitNewExternalMessage(
      2, "external-fast-new", "External Sender",
      "newer fast-path content", "2026-07-13T00:00:00Z",
    );
    expect(result.current.toast).toMatchObject({
      id: "message:external-fast-new",
      preview: "newer fast-path content"
    });

    resolveAuthority([conversation("conv-new-external", {
      external_source: "feishu",
      external_chat_id: "oc_new"
    })]);
    await waitFor(() => {
      expect(result.current.toast).toMatchObject({
        id: "message:external-fast-new",
        preview: "newer fast-path content"
      });
      expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0])
        .toMatchObject({ last_message_preview: "newer fast-path content" });
    });
  });

  it("retries an unresolved external classification during stream recovery", async () => {
    const queryClient = createTestQueryClient({ queries: { staleTime: 60_000 } });
    queryClient.setQueryData(["chat", "conversations"], [conversation("conv-existing")]);
    listConversationsMock
      .mockRejectedValueOnce(new Error("temporary conversations failure"))
      .mockResolvedValue([
        conversation("conv-new-external", {
          external_source: "feishu",
          external_chat_id: "oc_new"
        })
      ]);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-new-external", {
      eventType: "message.created",
      eventId: 1,
      payload: {
        message_id: "external-retry-1",
        sender_type: "user",
        sender_user_id: "self-user",
        sender_display_name: "Recovered External Sender",
        content: "recover this notification"
      }
    });

    await waitFor(() => expect(listConversationsMock).toHaveBeenCalledTimes(1));
    expect(result.current.toast).toBeNull();
    await act(async () => {
      await recoveryHandler?.();
    });

    await waitFor(() => {
      expect(listConversationsMock).toHaveBeenCalledTimes(2);
      expect(result.current.toast).toMatchObject({
        id: "message:external-retry-1",
        senderName: "Recovered External Sender",
        preview: "recover this notification"
      });
      expect(hasLocalUnreadFeedback("conv-new-external")).toBe(true);
    });
  });

  it("does not persist an unchanged completion accumulator for streaming deltas", async () => {
    const queryClient = createTestQueryClient();
    const storage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn()
    };
    vi.stubGlobal("sessionStorage", storage);
    renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "message.created",
      eventId: 1,
      payload: {
        message_id: "agent-stream-1",
        sender_type: "agent",
        sender_user_id: "agent:a",
        content: "",
        tool_calls: [],
        token_usage: null,
        delivery_status: "running",
        created_at: "2026-07-13T00:00:00Z"
      }
    });
    storage.setItem.mockClear();
    emit("conv-1", {
      eventType: "message.delta",
      eventId: 2,
      payload: { message_id: "agent-stream-1", delta_text: "token" }
    });

    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("treats relay.report and relay.completed as non-notifying receipts", async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "relay.report",
      eventId: 1,
      payload: { message_id: "m-1", agent_id: "ops-bot", summary: "thinking" }
    });
    expect(result.current.toast).toBeNull();

    emit("conv-1", {
      eventType: "relay.completed",
      eventId: 2,
      payload: {
        message_id: "m-1",
        relay_task_id: "relay-1",
        agent_id: "ops-bot",
        detail: "Done",
        sender_display_name: "Ops Bot"
      }
    });

    expect(result.current.toast).toBeNull();
  });

  it("suppresses NO_REPLY relay completions", async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "relay.completed",
      eventId: 1,
      payload: {
        message_id: "m-1",
        relay_task_id: "relay-1",
        agent_id: "ops-bot",
        detail: "suppressed_by=no_reply_token"
      }
    });

    expect(result.current.toast).toBeNull();
  });

  it("does not toast for the currently open conversation", async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/chat/conv-1") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "message.sent",
      eventId: 1,
      payload: { message_id: "m-1", sender_type: "user", sender_user_id: "user:peer", content: "hello" }
    });

    expect(result.current.toast).toBeNull();
  });

  it("still refreshes the cached sidebar preview for self-authored user messages", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(["chat", "conversations"], [
      conversation("conv-1", {
        type: "group",
        last_message_preview: "",
        last_message_card: { title: "Earlier card" },
        last_message_sender_name: "Earlier sender",
        last_message_at: "2026-03-26T00:00:00Z"
      })
    ]);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "message.sent",
      eventId: 1,
      payload: {
        message_id: "m-1",
        sender_type: "user",
        sender_user_id: "user:self-user",
        sender: { display_name: "Self" },
        content: "my own message",
        created_at: "2026-03-26T00:01:00Z"
      }
    });

    expect(result.current.toast).toBeNull();
    expect(queryClient.getQueryData(["chat", "conversations"])).toEqual([
      conversation("conv-1", {
        type: "group",
        last_message_preview: "my own message",
        last_message_sender_name: "Self",
        last_message_card: null,
        last_message_sticker: null,
        last_message_at: "2026-03-26T00:01:00Z"
      })
    ]);
  });

  it("does not let a relay receipt overwrite canonical conversation preview", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(["chat", "conversations"], [
      conversation("conv-2", {
        title: "Agent chat",
        last_message_preview: "11",
        last_message_at: "2026-03-26T00:00:00Z"
      })
    ]);
    const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(queryClient, "/") });

    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-2", {
      eventType: "relay.completed",
      eventId: 1,
      payload: {
        message_id: "m-1",
        relay_task_id: "relay-1",
        agent_id: "ops-bot",
        sender_display_name: "Ops Bot",
        detail: "A\n\nGot it. What would you like to do?",
        created_at: "2026-03-26T00:02:00Z"
      }
    });

    expect(result.current.toast).toBeNull();
    expect(queryClient.getQueryData(["chat", "conversations"])).toEqual([
      conversation("conv-2", {
        title: "Agent chat",
        last_message_preview: "11",
        last_message_at: "2026-03-26T00:00:00Z"
      })
    ]);
  });

  it("toasts a canonical agent completion and refetches authoritative unread, preview, and order", async () => {
    const queryClient = createTestQueryClient();
    const initial = [
      conversation("conv-current", { title: "Current", last_message_at: "2026-03-26T00:02:00Z" }),
      conversation("conv-agent", { title: "Agent", last_message_preview: "old", unread_count: 0 })
    ];
    const refreshed = [
      conversation("conv-agent", {
        title: "Agent",
        last_message_preview: "Finished in the background",
        last_message_at: "2026-03-26T00:03:00Z",
        // Another same-account browser may already have read the server row.
        // This tab must still retain visible local feedback for the live completion.
        unread_count: 0
      }),
      initial[0]!
    ];
    const queryFn = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(refreshed);
    const { result } = renderHook(() => useGlobalMessageToast(), {
      wrapper: buildRefetchingWrapper(queryClient, queryFn, "/chat/conv-current")
    });
    await waitFor(() => expect(queryClient.getQueryData(["chat", "conversations"])).toEqual(initial));

    emit("conv-agent", {
      eventType: "message.created",
      eventId: 1,
      payload: {
        message_id: "agent-msg-1",
        sender_type: "agent",
        sender_user_id: "agent:planner",
        sender_display_name: "Planner",
        content: "",
        created_at: "2026-03-26T00:03:00Z"
      }
    });
    expect(result.current.toast).toBeNull();

    emit("conv-agent", {
      eventType: "message.completed",
      eventId: 2,
      payload: { message_id: "agent-msg-1", content: "Finished in the background" }
    });

    await waitFor(() => {
      expect(result.current.toast).toMatchObject({
        id: "message:agent-msg-1",
        conversationId: "conv-agent",
        senderName: "Planner",
        preview: "Finished in the background"
      });
      expect(queryFn).toHaveBeenCalledTimes(2);
      expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0]).toMatchObject({
        id: "conv-agent",
        last_message_preview: "Finished in the background",
        unread_count: 1
      });
    });

    // A later sibling consumer may refresh authoritative unread back to zero;
    // the view layer keeps this tab's live unseen overlay until navigation.
    queryClient.setQueryData(["chat", "conversations"], refreshed);
    expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0]?.unread_count).toBe(0);
    expect(hasLocalUnreadFeedback("conv-agent")).toBe(true);
  });

  it.each(["agent", "user"])("notifies once and refreshes the sidebar title for a completed pure card from %s", async senderType => {
    const queryClient = new QueryClient();
    const initial = [conversation("conv-card", { type: "group" })];
    const refreshed = [conversation("conv-card", { type: "group", last_message_preview: "", last_message_card: { title: "Plan" }, last_message_sender_name: "Planner" })];
    const queryFn = vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(refreshed);
    const { result } = renderHook(() => useGlobalMessageToast(), {
      wrapper: buildRefetchingWrapper(queryClient, queryFn, "/chat/other")
    });
    await waitFor(() => expect(queryClient.getQueryData(["chat", "conversations"])).toEqual(initial));
    emit("conv-card", {
      eventType: "message.created", eventId: 1,
      payload: { message_id: "card-1", sender_type: senderType, sender_user_id: "other-sender",
        sender_display_name: "Planner", content: "", interactive: { source: 'root = Title("Plan")' },
        delivery_status: "completed", ...(senderType === "user" ? { pa_agent_id: "planner" } : {}) }
    });
    expect(result.current.toast).toMatchObject({ id: "message:card-1", conversationId: "conv-card", senderName: "Planner" });
    expect(result.current.toast?.preview).toMatch(/互动卡片|Interactive card/);
    expect(queryClient.getQueryData(["chat", "conversations"])).toEqual([
      expect.objectContaining({ last_message_preview: "", last_message_card: { title: null }, last_message_sender_name: "Planner" })
    ]);
    await waitFor(() => expect(queryClient.getQueryData(["chat", "conversations"])).toEqual(refreshed));
    act(() => result.current.dismiss());
    emit("conv-card", { eventType: "message.completed", eventId: 2, payload: { message_id: "card-1", content: "" } });
    expect(result.current.toast).toBeNull();
  });

  it("refreshes the attachment preview when a represented card has no completion event", async () => {
    const queryClient = new QueryClient();
    const initial = [conversation("conv-card")];
    const refreshed = [conversation("conv-card", { last_message_preview: "plan.pdf", last_message_card: null })];
    const queryFn = vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(refreshed);
    renderHook(() => useGlobalMessageToast(), {
      wrapper: buildRefetchingWrapper(queryClient, queryFn, "/chat/other")
    });
    await waitFor(() => expect(queryClient.getQueryData(["chat", "conversations"])).toEqual(initial));
    emit("conv-card", {
      eventType: "message.created", eventId: 1,
      payload: { message_id: "card-1", sender_type: "user", sender_user_id: "other-sender", pa_agent_id: "planner",
        content: "", attachments: [{ file_name: "plan.pdf" }], interactive: { source: 'root = Title("Plan")' },
        delivery_status: "completed" }
    });
    await waitFor(() => expect(queryClient.getQueryData(["chat", "conversations"])).toEqual(refreshed));
  });

  it("restores pending sender identity when reload falls between created and completed", async () => {
    const firstClient = createTestQueryClient();
    const first = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(firstClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());
    emit("conv-agent", {
      eventType: "message.created",
      eventId: 1,
      payload: {
        message_id: "agent-msg-reload",
        sender_type: "agent",
        sender_user_id: "agent:planner",
        sender_display_name: "Planner",
        content: "",
        created_at: "2026-03-26T00:03:00Z"
      }
    });
    first.unmount();

    const secondClient = createTestQueryClient();
    const second = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(secondClient, "/") });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalledTimes(2));
    emit("conv-agent", {
      eventType: "message.completed",
      eventId: 2,
      payload: { message_id: "agent-msg-reload", content: "Survived reload" }
    });

    expect(second.result.current.toast).toMatchObject({
      id: "message:agent-msg-reload",
      senderName: "Planner",
      preview: "Survived reload"
    });
  });

  it("does not toast a canonical agent completion for the currently open conversation", async () => {
    const queryClient = createTestQueryClient();
    const { result } = renderHook(() => useGlobalMessageToast(), {
      wrapper: buildWrapper(queryClient, "/chat/conv-1")
    });
    await waitFor(() => expect(subscribeUserStreamMock).toHaveBeenCalled());

    emit("conv-1", {
      eventType: "message.created",
      eventId: 1,
      payload: {
        message_id: "agent-msg-1",
        sender_type: "agent",
        sender_user_id: "agent:planner",
        sender_display_name: "Planner",
        content: ""
      }
    });
    emit("conv-1", {
      eventType: "message.completed",
      eventId: 2,
      payload: { message_id: "agent-msg-1", content: "Done" }
    });

    expect(result.current.toast).toBeNull();
  });
  it("retains only the latest unresolved candidate per conversation on recovery", async () => {
    const queryClient = createTestQueryClient();
    listConversationsMock.mockRejectedValue(new Error("offline list"));
    const {result}=renderHook(()=>useGlobalMessageToast(),{wrapper:buildWrapper(queryClient,"/")});
    await waitFor(()=>expect(subscribeUserStreamMock).toHaveBeenCalled());
    for(let i=1;i<=100;i++) emit("new-external",{eventType:"message.created",eventId:i,payload:{message_id:"external-"+i,sender_type:"user",sender_user_id:"self-user",sender_display_name:"Sender",content:"text-"+i}});
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,10));});
    expect(listConversationsMock).toHaveBeenCalledTimes(1);
    listConversationsMock.mockClear();
    listConversationsMock.mockResolvedValue([conversation("new-external",{external_source:"feishu",external_chat_id:"chat"})]);
    await act(async()=>{await recoveryHandler?.();await new Promise(resolve=>setTimeout(resolve,10));});
    expect(listConversationsMock).toHaveBeenCalledTimes(1);
    expect(result.current.toast?.id).toBe("message:external-100");
  });
});

it("renders mention names in toast while preserving whole wire tags in the list cache", () => {
  const client = createTestQueryClient();
  const longId = "planner-" + "x".repeat(100);
  client.setQueryData(["chat", "conversations"], [conversation("mentions", {
    participants: [{ type: "agent", id: longId, display_name: "小策" }]
  })]);
  const { result } = renderHook(() => useGlobalMessageToast(), { wrapper: buildWrapper(client) });
  const wire = `<mention type="user" target_id="${longId}"/>`;
  emit("mentions", { eventId: 1, eventType: "message.sent", payload: {
    message_id: "mention-msg", sender_type: "user", sender_user_id: "other", content: wire + " 请准时到"
  } });
  expect(result.current.toast?.preview).toBe("@小策 请准时到");
  expect(client.getQueryData<Conversation[]>(["chat", "conversations"])?.[0].last_message_preview).toBe(wire + " 请准时到");

});

it("keeps observer conversations silent across hint and fallback paths while refreshing previews and cold-cache lists", async () => {
  const client = createTestQueryClient();
  const initial = [
    conversation("obs-pa", {
      title: "Bob ↔ My PA",
      direct_kind: "user-agent",
      is_observer: true,
      can_write: false,
      unread_count: 0,
      last_message_preview: "old"
    })
  ];
  const refreshed = [
    ...initial,
    conversation("obs-new", {
      title: "Carol ↔ My PA",
      direct_kind: "user-agent",
      is_observer: true,
      can_write: false,
      unread_count: 0,
      last_message_preview: "Hello PA"
    })
  ];
  const queryFn = vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(refreshed);
  const { result } = renderHook(() => useGlobalMessageToast(), {
    wrapper: buildRefetchingWrapper(client, queryFn, "/chat/owner-dm")
  });
  await waitFor(() => expect(client.getQueryData(["chat", "conversations"])).toEqual(initial));

  // 1) Existing observer conversation with server hint.eligible=false: no toast/unread, preview updates silently
  emit("obs-pa", {
    eventId: 1,
    eventType: "message.created",
    notificationHint: {
      eligible: false,
      dedupe_key: "message:m-obs-1",
      is_muted: false,
      mentions_viewer: false,
      conversation_id: "obs-pa",
      conversation_unread: 0,
      target_route: "/chat/obs-pa"
    },
    payload: {
      message_id: "m-obs-1",
      sender_type: "user",
      sender_user_id: "bob",
      sender_display_name: "Bob",
      content: "Can we reschedule?",
      created_at: "2026-03-26T00:05:00Z"
    }
  });
  expect(result.current.toast).toBeNull();
  expect(result.current.agentCompletionCandidate).toBeNull();
  expect(hasLocalUnreadFeedback("obs-pa")).toBe(false);
  expect(client.getQueryData<Conversation[]>(["chat", "conversations"])?.find(c => c.id === "obs-pa")).toMatchObject({
    last_message_preview: "Can we reschedule?",
    unread_count: 0
  });

  // 2) Cold-cache newly created observer conversation with hint.eligible=false triggers silent list refresh
  emit("obs-new", {
    eventId: 2,
    eventType: "message.created",
    notificationHint: {
      eligible: false,
      dedupe_key: "message:m-obs-new",
      is_muted: false,
      mentions_viewer: false,
      conversation_id: "obs-new",
      conversation_unread: 0,
      target_route: "/chat/obs-new"
    },
    payload: {
      message_id: "m-obs-new",
      sender_type: "user",
      sender_user_id: "carol",
      sender_display_name: "Carol",
      content: "Hello PA",
      created_at: "2026-03-26T00:06:00Z"
    }
  });
  expect(result.current.toast).toBeNull();
  expect(hasLocalUnreadFeedback("obs-new")).toBe(false);
  await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));

  // 3) Legacy fallback without notification_hint still blocks toast, desktop completion candidate, and unread
  emit("obs-pa", {
    eventId: 3,
    eventType: "message.created",
    payload: {
      message_id: "m-obs-agent",
      sender_type: "agent",
      sender_user_id: "agent:my-pa",
      sender_display_name: "My PA",
      content: "",
      created_at: "2026-03-26T00:07:00Z"
    }
  });
  emit("obs-pa", {
    eventId: 4,
    eventType: "message.completed",
    payload: { message_id: "m-obs-agent", content: "Sure, moved to 3pm." }
  });
  expect(result.current.toast).toBeNull();
  expect(result.current.agentCompletionCandidate).toBeNull();
  expect(hasLocalUnreadFeedback("obs-pa")).toBe(false);
});
