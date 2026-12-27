import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { useAuthStore } from "../auth/auth-store";
import {
  clearLocalUnreadFeedbackIfUnchanged,
  hasLocalUnreadFeedback,
  markLocalUnreadFeedback,
  resetLocalUnreadFeedback,
  snapshotLocalUnreadFeedback,
} from "../notifications/local-unread-feedback";
import { applyWsEvent, type ConversationState } from "./chat-stream-reducer";
import type { Conversation, Message } from "./chat-types";
import { useGlobalMessageToast } from "./hooks/use-global-message-toast";
import { testConversation } from "../../test/chat-records";

type StreamSub = {
  onEvent: (event: {
    eventType: string;
    eventId?: number;
    payload: Record<string, unknown>;
    notificationHint?: Record<string, unknown>;
  }) => void;
  onRecovery?: () => Promise<void> | void;
};

const subscribers = new Set<StreamSub>();
vi.mock("../../realtime/user-stream", () => ({
  subscribeUserStream: (sub: StreamSub) => {
    subscribers.add(sub);
    return () => {
      subscribers.delete(sub);
    };
  },
}));

function runningMessage(id: string, content: string, delivery_status: Message["delivery_status"] = "running"): Message {
  return {
    id,
    conversation_id: "c1",
    sender: { type: "agent", id: "agent-a", display_name: "Agent A" },
    sender_user_id: "agent:agent-a",
    sender_type: "agent",
    content,
    attachments: [],
    delivery_status,
    created_at: "2026-12-16T00:00:00Z",
    permission_requests: [],
  };
}

describe("bugfix-990: Web message.delta idempotency, local unread & cache sync", () => {
  beforeEach(() => {
    subscribers.clear();
    resetLocalUnreadFeedback();
    useAuthStore.setState({
      user: {
        id: "user-1",
        username: "alice",
        display_name: "Alice",
        owner_id: "o1",
        role: "member",
      } as any,
      sessionMode: "online",
    });
  });

  it("merges message.delta idempotently by offset, handles partial overlap/gap, and ignores terminal messages", () => {
    const initial: ConversationState = {
      conversation_id: "c1",
      messages: [runningMessage("m1", "Hello world")],
      timeline: [{ type: "message", message: runningMessage("m1", "Hello world") }],
    };

    // Full overlap (REST snapshot already has "Hello world", replayed delta at offset 5 is a no-op).
    const replayed = applyWsEvent(initial, {
      type: "message.delta",
      conversation_id: "c1",
      message_id: "m1",
      delta_text: " world",
      offset: 5,
    });
    expect(replayed.messages[0]?.content).toBe("Hello world");

    // Partial overlap (snapshot has "Hello world" len 11, delta at offset 6 is "world!" -> appends only "!").
    const partial = applyWsEvent(replayed, {
      type: "message.delta",
      conversation_id: "c1",
      message_id: "m1",
      delta_text: "world!",
      offset: 6,
    });
    expect(partial.messages[0]?.content).toBe("Hello world!");

    // Gap fallback (offset > content.length appends instead of stalling forever).
    const gap = applyWsEvent(partial, {
      type: "message.delta",
      conversation_id: "c1",
      message_id: "m1",
      delta_text: " [tail]",
      offset: 40,
    });
    expect(gap.messages[0]?.content).toBe("Hello world! [tail]");

    // Completed message ignores any late replayed delta (even without offset).
    const doneState: ConversationState = {
      conversation_id: "c1",
      messages: [runningMessage("m1", "Final answer", "completed")],
      timeline: [{ type: "message", message: runningMessage("m1", "Final answer", "completed") }],
    };
    const afterLate = applyWsEvent(doneState, {
      type: "message.delta",
      conversation_id: "c1",
      message_id: "m1",
      delta_text: " duplicate",
    });
    expect(afterLate.messages[0]?.content).toBe("Final answer");
  });

  it("preserves newer local unread marks created while recovery snapshot is in flight", () => {
    markLocalUnreadFeedback("c1");
    markLocalUnreadFeedback("c2");
    const snap = snapshotLocalUnreadFeedback();
    // Simulate a brand-new message arriving on c2 before recovery finishes.
    markLocalUnreadFeedback("c2");
    clearLocalUnreadFeedbackIfUnchanged(snap);

    expect(hasLocalUnreadFeedback("c1")).toBe(false);
    expect(hasLocalUnreadFeedback("c2")).toBe(true);
  });

  it("clears pre-recovery local unread on onRecovery, derives main_unread_count preserving thread unread sum, and syncs 4-tuple detail on conversation.updated/preference_updated", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const room = testConversation("c-room", "Old Title", "user-1", {
      type: "group",
      unread_count: 6,
      main_unread_count: 1,
      unread_thread_count: 1, // 1 unread thread with 5 unread replies -> threadUnreadSum = 5
      is_pinned: false,
      is_muted: false,
      last_message_at: "2026-12-16T01:00:00Z",
    });
    queryClient.setQueryData<Conversation[]>(["chat", "conversations"], [room]);
    queryClient.setQueryData<Conversation>(["chat", "conversation-detail", "c-room", "user-1"], room);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/other"]}>{children}</MemoryRouter>
      </QueryClientProvider>
    );
    renderHook(() => useGlobalMessageToast(), { wrapper });
    const sub = [...subscribers][0]!;

    // 1. permission.request with authoritative conversation_unread=6 must keep main_unread_count=1 (not 2 or 5) and refresh list.
    act(() => {
      sub.onEvent({
        eventType: "permission.request",
        eventId: 10,
        payload: {
          conversation_id: "c-room",
          message_id: "m-agent",
          created_at: "2026-12-16T01:01:00Z",
          permission_request: {
            request_id: "req-1",
            tool_name: "bash",
            tool_input: {},
            question: "Run command?",
            options: ["allow", "deny"],
            status: "pending",
          },
        },
        notificationHint: {
          eligible: true,
          kind: "chat_permission",
          dedupe_key: "perm:req-1",
          is_muted: false,
          mentions_viewer: false,
          conversation_id: "c-room",
          conversation_type: "group",
          conversation_title: "Old Title",
          conversation_unread: 6,
          tool_name: "bash",
          preview_text: "Run command?",
          target_route: "/chat/c-room",
        },
      });
    });

    const afterPerm = queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0];
    expect(afterPerm?.unread_count).toBe(6);
    expect(afterPerm?.main_unread_count).toBe(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["chat", "conversations"] });
    expect(hasLocalUnreadFeedback("c-room")).toBe(true);

    // 2. onRecovery clears stale local unread feedback after authoritative invalidation.
    await act(async () => {
      await sub.onRecovery?.();
    });
    expect(hasLocalUnreadFeedback("c-room")).toBe(false);

    // 3. conversation.updated patches list + 4-tuple conversation-detail and invalidates work-conversation-names.
    act(() => {
      sub.onEvent({
        eventType: "conversation.updated",
        payload: { conversation_id: "c-room", title: "Renamed Room" },
      });
    });
    expect(queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.[0]?.title).toBe("Renamed Room");
    expect(
      queryClient.getQueryData<Conversation>(["chat", "conversation-detail", "c-room", "user-1"])?.title,
    ).toBe("Renamed Room");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["work-conversation-names"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["task-graphs"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["task-write-conversations"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["task-conversation", "c-room"] });
    const previewPredicate = invalidateSpy.mock.calls
      .map(args => args[0] as { predicate?: (q: { queryKey: readonly unknown[] }) => boolean } | undefined)
      .find(arg => typeof arg?.predicate === "function")?.predicate;
    expect(previewPredicate?.({ queryKey: ["message-preview", "user-1", "c-room", "m1"] })).toBe(true);
    expect(previewPredicate?.({ queryKey: ["message-preview", "user-1", "c-other", "m1"] })).toBe(false);

    // 4. conversation.preference_updated patches 4-tuple conversation-detail as well as list.
    act(() => {
      sub.onEvent({
        eventType: "conversation.preference_updated",
        payload: {
          conversation_id: "c-room",
          unread_count: 6,
          main_unread_count: 1,
          unread_thread_count: 1,
          is_pinned: true,
          is_muted: true,
        },
      });
    });
    const detail = queryClient.getQueryData<Conversation>(["chat", "conversation-detail", "c-room", "user-1"]);
    expect(detail?.is_pinned).toBe(true);
    expect(detail?.is_muted).toBe(true);
  });
});
