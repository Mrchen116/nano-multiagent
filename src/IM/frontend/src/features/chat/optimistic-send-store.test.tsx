import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../auth/auth-store";
import {
  createMessage,
  discardInteractionBackground,
  lookupMessageAttempt,
} from "./chat-api";
import type { Message } from "./chat-types";
import { EMPTY_COMPOSER_SNAPSHOT } from "./components/composer-draft-store";
import { OptimisticStatusSlot } from "./components/optimistic-send-bubble";
import { listSendAttempts } from "./components/send-attempt-store";
import {
  awaitWatermarkWrite,
  discardOnLeave,
  loadWatermarks,
  noteDraftSaved,
  registerDraftHandle,
  resetInteractionBackground,
} from "./interaction-background";
import {
  enqueueOptimisticSend,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  resetOptimisticSendStores,
  retryOptimisticSend,
  visualMessageKey,
} from "./optimistic-send-store";

vi.mock("./chat-api", () => ({
  createMessage: vi.fn(),
  lookupMessageAttempt: vi.fn(),
  getConversation: vi.fn(),
  discardInteractionBackground: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function confirmedMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: overrides.id ?? "msg-1",
    conversation_id: overrides.conversation_id ?? "c1",
    sender: { type: "user", id: "u1", user_id: "u1", display_name: "Alice" },
    sender_user_id: "u1",
    sender_type: "user",
    content: overrides.content ?? "hello",
    attachments: [],
    delivery_status: "completed",
    created_at: overrides.created_at ?? "2026-05-01T00:00:01Z",
    permission_requests: [],
    ...overrides,
  };
}

function apiError(status: number, code?: string, detail?: string): Error {
  return Object.assign(new Error(detail ?? `HTTP ${status}`), {
    status,
    ...(code ? { code } : {}),
    ...(detail ? { detail } : {}),
  });
}

function enqueue(overrides: Partial<Parameters<typeof enqueueOptimisticSend>[0]> = {}) {
  return enqueueOptimisticSend({
    userId: "u1",
    conversationId: "c1",
    isDirectChat: false,
    text: "hello",
    displayDraft: "hello",
    draftMentions: [],
    attachments: [],
    draftSnapshot: { ...EMPTY_COMPOSER_SNAPSHOT, draft: "hello" },
    ...overrides,
  });
}

beforeEach(() => {
  resetOptimisticSendStores();
  resetInteractionBackground();
  vi.mocked(createMessage).mockReset();
  vi.mocked(lookupMessageAttempt).mockReset().mockResolvedValue(null);
  vi.mocked(discardInteractionBackground).mockReset().mockResolvedValue({ discarded_through: "2026-05-01T00:00:01.000Z" });
  useAuthStore.getState().setSession({
    access_token: "tok",
    user: { id: "u1", username: "alice", display_name: "Alice", role: "member", email: null, avatar_url: null } as never,
  });
});

describe("optimistic-send-store", () => {
  it("enqueues at 0ms, delivers FIFO within a scope, skips failed items without blocking later sends, and runs thread concurrently", async () => {
    const first = deferred<Message>();
    const second = deferred<Message>();
    const thread = deferred<Message>();
    const started: string[] = [];

    vi.mocked(createMessage).mockImplementation(async (input) => {
      started.push(`${input.threadRootMessageId ?? "main"}:${input.content}`);
      if (input.content === "m1") return first.promise;
      if (input.content === "m2") return second.promise;
      return thread.promise;
    });

    const i1 = enqueue({ text: "m1", displayDraft: "m1" });
    const i2 = enqueue({ text: "m2", displayDraft: "m2" });
    const it1 = enqueue({ text: "t1", displayDraft: "t1", threadRootMessageId: "root-1" });

    // m1 and thread t1 start immediately (independent scopes); m2 waits behind m1.
    await waitFor(() => expect(started).toEqual(["main:m1", "root-1:t1"]));

    // m1 fails (network + 404 lookup) -> m2 MUST proceed immediately without waiting for m1 retry.
    first.reject(new TypeError("offline"));
    await waitFor(() => expect(started).toEqual(["main:m1", "root-1:t1", "main:m2"]));

    second.resolve(confirmedMessage({ id: "srv-m2", content: "m2", client_idempotency_key: i2.key }));
    thread.resolve(confirmedMessage({ id: "srv-t1", content: "t1", thread_root_message_id: "root-1", client_idempotency_key: it1.key }));

    await waitFor(async () => {
      const remaining = await listSendAttempts("u1", "c1");
      expect(remaining.map(r => r.key)).toEqual([i1.key]);
      expect(remaining[0]?.failureKind).toBe("retryable");
    });
  });

  it("enforces the 300ms quiet window before showing the sending spinner", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      const item = {
        key: "k-quiet",
        userId: "u1",
        conversationId: "c1",
        text: "fast",
        displayDraft: "fast",
        draftMentions: [],
        attachments: [],
        createdAt: new Date(now).toISOString(),
        startedAtMs: now,
        enqueueSeq: 1,
        state: "sending" as const,
        hasPosted: true,
        needsCardFlush: false,
        isDirectChat: false,
      };
      render(<OptimisticStatusSlot item={item} />);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(299); });
      expect(screen.queryByRole("status")).not.toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByRole("status")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs exactly one lookup after timeout/5xx without silent double-POST and converges in-place when lookup finds the committed message", async () => {
    const confirmed: Message[] = [];
    const unsubscribe = registerOptimisticCallbacks("u1", { onConfirmed: m => confirmed.push(m) });
    try {
      vi.mocked(createMessage).mockRejectedValueOnce(Object.assign(new Error("createMessage timed out"), { isTimeout: true }));
      const item = enqueue({ text: "lost ack", displayDraft: "lost ack" });
      const committed = confirmedMessage({ id: "srv-99", content: "lost ack", client_idempotency_key: item.key });
      vi.mocked(lookupMessageAttempt).mockResolvedValueOnce(committed);

      await waitFor(() => expect(confirmed).toEqual([committed]));
      expect(createMessage).toHaveBeenCalledTimes(1);
      expect(lookupMessageAttempt).toHaveBeenCalledTimes(1);
      expect(visualMessageKey("u1", { id: "srv-99" })).toBe(item.key);
    } finally {
      unsubscribe();
    }
  });

  it("reuses the exact immutable key on retry and skips re-POST if lookup finds the message committed", async () => {
    const confirmed: Message[] = [];
    const unsubscribe = registerOptimisticCallbacks("u1", { onConfirmed: m => confirmed.push(m) });
    try {
      vi.mocked(createMessage).mockRejectedValueOnce(new TypeError("network down"));
      vi.mocked(lookupMessageAttempt).mockResolvedValueOnce(null);
      const item = enqueue({ text: "retry me", displayDraft: "retry me" });

      await waitFor(() => expect(lookupMessageAttempt).toHaveBeenCalledTimes(1));
      await waitFor(async () => {
        expect((await listSendAttempts("u1", "c1"))[0]?.failureKind).toBe("retryable");
      });

      const alreadyCommitted = confirmedMessage({ id: "srv-late", content: "retry me", client_idempotency_key: item.key });
      vi.mocked(lookupMessageAttempt).mockResolvedValueOnce(alreadyCommitted);
      retryOptimisticSend("u1", item.key);

      await waitFor(() => expect(confirmed).toEqual([alreadyCommitted]));
      expect(createMessage).toHaveBeenCalledTimes(1);
      expect(lookupMessageAttempt).toHaveBeenCalledTimes(2);
      expect(lookupMessageAttempt).toHaveBeenLastCalledWith("c1", item.key, expect.anything());
    } finally {
      unsubscribe();
    }
  });

  it("preserves HTTP 201 update_wait even when WS message.created echo reconciles first, and never falsely merges identical consecutive messages", async () => {
    const post1 = deferred<Message>();
    const post2 = deferred<Message>();
    vi.mocked(createMessage)
      .mockReturnValueOnce(post1.promise)
      .mockReturnValueOnce(post2.promise);

    const confirmed: Message[] = [];
    const unsubscribe = registerOptimisticCallbacks("u1", { onConfirmed: m => confirmed.push(m) });
    try {
      const a = enqueue({ text: "ok", displayDraft: "ok" });
      const b = enqueue({ text: "ok", displayDraft: "ok" });
      expect(a.key).not.toBe(b.key);

      // Wait for POST #1 to be in flight before its WS echo arrives.
      await waitFor(() => expect(createMessage).toHaveBeenCalledTimes(1));

      // WS echo arrives BEFORE HTTP 201 resolves.
      const wsMsg = confirmedMessage({ id: "m-a", content: "ok", client_idempotency_key: a.key });
      reconcileConfirmedMessages("u1", [wsMsg]);
      expect(visualMessageKey("u1", { id: "m-a" })).toBe(a.key);

      // HTTP 201 arrives later with response-only update_wait -> onConfirmed still receives it!
      const httpMsg = confirmedMessage({ id: "m-a", content: "ok", client_idempotency_key: a.key, update_wait: "updating" });
      post1.resolve(httpMsg);

      await waitFor(() => expect(confirmed.some(m => m.id === "m-a" && m.update_wait === "updating")).toBe(true));

      // Second identical "ok" is NOT merged by the first; it gets its own POST & key.
      await waitFor(() => expect(createMessage).toHaveBeenCalledTimes(2));
      expect(vi.mocked(createMessage).mock.calls[1]?.[0].idempotencyKey).toBe(b.key);
      post2.resolve(confirmedMessage({ id: "m-b", content: "ok", client_idempotency_key: b.key }));
      await waitFor(() => expect(confirmed.some(m => m.id === "m-b")).toBe(true));
    } finally {
      unsubscribe();
    }
  });

  it("protects DM interaction_background across immediate chat switch via send-vs-leave barrier and retries 422 oversized background cleanly", async () => {
    await loadWatermarks("u1");
    noteDraftSaved("dm-1", "2026-05-01T00:00:01.000Z");
    await awaitWatermarkWrite();

    const flushDeferred = deferred<{ updatedAt?: string; reason?: "transient" | "conflict" }>();
    const flushMock = vi.fn(() => flushDeferred.promise);
    registerDraftHandle("dm-1", "card-1", { flush: flushMock });

    vi.mocked(createMessage)
      .mockRejectedValueOnce(apiError(422, "interaction_background_too_large", "Too large"))
      .mockResolvedValueOnce(confirmedMessage({ id: "dm-msg-1", conversation_id: "dm-1", content: "submit" }));

    const item = enqueue({ conversationId: "dm-1", isDirectChat: true, text: "submit", displayDraft: "submit" });

    // User immediately leaves dm-1 right after clicking Send; barrier MUST defer discardOnLeave!
    await discardOnLeave("dm-1");
    expect(discardInteractionBackground).not.toHaveBeenCalled();

    // Card save succeeds -> POST fails with 422 interaction_background_too_large -> retryable bubble & deferred leave fires.
    flushDeferred.resolve({ updatedAt: "2026-05-01T00:00:02.000Z" });
    await waitFor(async () => {
      expect((await listSendAttempts("u1", "dm-1"))[0]?.failureKind).toBe("retryable");
    });
    expect(discardInteractionBackground).toHaveBeenCalledTimes(1);

    // User retries after trimming card -> flushes cards again and succeeds with same key.
    flushMock.mockResolvedValueOnce({ updatedAt: "2026-05-01T00:00:03.000Z" });
    retryOptimisticSend("u1", item.key);
    await waitFor(() => expect(createMessage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(createMessage).mock.calls[1]?.[0].idempotencyKey).toBe(item.key);
  });
});
