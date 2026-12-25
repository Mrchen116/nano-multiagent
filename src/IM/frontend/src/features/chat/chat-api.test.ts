import { testAuthUser } from "../../test/auth-user";
import { completedMessage, testConversation } from "../../test/chat-records";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthStore } from "../auth/auth-store";
import {
  addParticipants,
  createConversation,
  createDistillPrompt,
  createMessage,
  discardInteractionBackground,
  deleteConversation,
  forkConversation,
  getMessageContext,
  getMessageDetail,
  listConversations,
  listMessages,
  listUnreadThreads,
  markConversationAllRead,
  markConversationRead,
  removeParticipant,
  searchMessages,
  updateConversation
} from "./chat-api";

function seedAuth() {
  useAuthStore.getState().setSession({
    access_token: "access-test",
    user: testAuthUser("user-1", "alex", "Alex", { created_at: "2026-01-01T00:00:00Z" })
  });
}

describe("chat-api", () => {
  beforeEach(() => {
    seedAuth();
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    useAuthStore.getState().clear();
    vi.unstubAllGlobals();
  });

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }

  function savedMessage() {
    return {
      id:"saved-message", conversation_id:"c1", sender:{type:"user",id:"user-1"}, sender_user_id:"user-1",
      sender_type:"user", content:"hello", attachments:[], delivery_status:"sent", created_at:"2026-01-01T00:00:02Z", permission_requests:[],
    };
  }

  it("reads only validated unread threads and forwards cancellation through the authenticated transport", async () => {
    const signal=new AbortController().signal;
    const item={root_message_id:"root",unread_count:2,root_created_at:"creation",latest_reply_at:"reply"};
    const fetcher=vi.mocked(fetch);
    fetcher.mockResolvedValueOnce(jsonResponse({unread_threads:[item]}));
    expect(await listUnreadThreads("room/one",signal)).toEqual({unread_threads:[item]});
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/im/v1/conversations/room%2Fone/unread-threads"),expect.objectContaining({method:"GET",signal}));
    fetcher.mockResolvedValueOnce(jsonResponse({unread_threads:[{...item,unread_count:"2"}]}));
    await expect(listUnreadThreads("room/one")).rejects.toThrow();
  });

  it("listConversations sends Bearer and parses items envelope", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ items: [testConversation("c1", "Assistant", "user-1")] }));

    const out = await listConversations();
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe("c1");
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations$/);
    const headers = new Headers((call[1] as RequestInit).headers);
    expect(headers.get("Authorization")).toBe("Bearer access-test");
  });

  it("history reads do not mutate read state; explicit boundary uses its own endpoint", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ items: [
      { type: "message", message: completedMessage({
        id: "m1",
        conversation_id: "c1",
        sender: { type: "user", id: "user-1" },
        sender_user_id: "user:user-1",
        content: "hi",
        created_at: "2026-01-01T00:00:01Z",
      }) }
    ], next_before_message_id: null }));

    const out = await listMessages("c1");
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toMatchObject({ type: "message", message: { content: "hi" } });
    expect((f.mock.calls[0]![0] as string)).not.toContain("mark_as_read");
    f.mockResolvedValueOnce(jsonResponse({ ...groupBody(), id: "c1", unread_count: 1 }));
    await markConversationRead("c1", "m1");
    expect(f.mock.calls[1]![0]).toBe("/im/v1/conversations/c1/read");
    expect(JSON.parse((f.mock.calls[1]![1] as RequestInit).body as string)).toEqual({ last_read_message_id: "m1" });
  });

  it("listMessages includes pagination limit and before_message_id when loading older history", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ items: [], next_before_message_id: null }));

    await listMessages("c1", {
      limit: 50,
      beforeMessageId: "m-oldest-loaded",
    });

    const url = f.mock.calls[0]![0] as string;
    expect(url).toContain("/im/v1/conversations/c1/messages?");
    expect(url).toContain("limit=50");
    expect(url).toContain("before_message_id=m-oldest-loaded");
    expect(url).not.toContain("mark_as_read=true");
  });

  it("createMessage POSTs actor-first sender payload", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({
      id: "m2", conversation_id: "c1", sender: { type: "user", id: "user-1" }, sender_user_id: "user:user-1",
      sender_type: "user", content: "hello", attachments: [], permission_requests: [], delivery_status: "sent", created_at: "2026-01-01T00:00:02Z"
    }, 201));

    await createMessage({ conversationId: "c1", content: "hello" });
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations\/c1\/messages$/);
    const init = call[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { type: "user", id: "user-1" },
      content: "hello",
      attachments: [],
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
    });
    // The centre derives which card travels with this message, so the client has no field
    // in which to express a choice any more.
    expect(init.body as string).not.toContain("interaction_contexts");
    expect(init.body as string).not.toMatch(/context/i);
  });

  it("omits unavailable attachment metadata when encoding a display attachment for IM", async () => {
    const f = vi.mocked(fetch);
    f.mockResolvedValueOnce(jsonResponse(savedMessage(),201));
    await createMessage({conversationId:'c1',content:'hi',attachments:[{url:'/file',content_type:null,file_name:null}]});
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body)).attachments).toEqual([{url:'/file'}]);
  });

  it("performs a single bounded POST without implicit resend so the outbox owns recovery", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockRejectedValueOnce(new TypeError("connection closed"));

    await expect(createMessage({ conversationId: "c1", content: "hello", idempotencyKey: "attempt-1" }))
      .rejects.toThrow("connection closed");
    expect(f.mock.calls.map(call => call[0])).toEqual(["/im/v1/conversations/c1/messages"]);
  });

  it("preserves HTTP status, error code, and detail without silent resend on 503", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ detail: { code: "conversation_dissolved", message: "Conversation dissolved" } }, 409));
    await expect(createMessage({ conversationId: "c1", content: "hello", idempotencyKey: "attempt-1" }))
      .rejects.toMatchObject({ status: 409, code: "conversation_dissolved" });
    expect(f.mock.calls).toHaveLength(1);
  });

  it("reports an oversized background as recoverable without retrying the rejected send", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ detail: { code: "interaction_background_too_large", message: "raw-server-detail" } }, 422));
    await expect(createMessage({ conversationId: "c1", content: "keep my draft", idempotencyKey: "oversized" }))
      .rejects.toMatchObject({ status: 422, code: "interaction_background_too_large", message: expect.stringContaining("not sent") });
    expect(f.mock.calls).toHaveLength(1);
  });

  it("aborts createMessage when the configured timeout expires", async () => {
    vi.useFakeTimers();
    try {
      const f = fetch as unknown as ReturnType<typeof vi.fn>;
      f.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        });
      }));
      const pending = createMessage({ conversationId: "c1", content: "slow", idempotencyKey: "attempt-timeout", timeoutMs: 50 });
      const assertion = expect(pending).rejects.toMatchObject({ isTimeout: true });
      await vi.advanceTimersByTimeAsync(60);
      await assertion;
      expect(f.mock.calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not recover an old account's send using a replacement session", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockImplementationOnce(async () => {
      useAuthStore.getState().clear();
      seedAuth();
      throw new TypeError("response lost after session changed");
    });
    await expect(createMessage({conversationId:"c1",content:"hello",idempotencyKey:"old-account"})).rejects.toThrow("session changed");
    expect(f.mock.calls).toHaveLength(1);
  });

  it("accepts a token refresh for the same continuously signed-in sender", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockImplementationOnce(async () => { seedAuth(); return jsonResponse(savedMessage()); });
    await expect(createMessage({conversationId:"c1",content:"hello",idempotencyKey:"refresh"})).resolves.toEqual(savedMessage());
  });

  it("createConversation builds participants with agent and user actors", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse(testConversation("g1", "Sprint", "user-1", {
      participants: [
        { type: "user", id: "user-1" }, { type: "agent", id: "agent-a" }, { type: "agent", id: "agent-b" }
      ],
      participant_ids: ["user:user-1", "agent:agent-a", "agent:agent-b"],
      type: "group",
      direct_kind: null,
      created_at: "2026-01-01T00:00:03Z",
    }), 201));

    const conv = await createConversation({ title: "Sprint", type: "group", participants: [{ type: "agent", id: "agent-a" }, { type: "agent", id: "agent-b" }] });
    expect(conv.id).toBe("g1");
    const body = JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.title).toBe("Sprint");
    expect(body).not.toHaveProperty("visibility");
    expect(body.participants).toEqual([
      { type: "user", id: "user-1" },
      { type: "agent", id: "agent-a" },
      { type: "agent", id: "agent-b" }
    ]);
  });

  it("createConversation omits title when creating an unnamed dynamic group", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse(testConversation("g2", "张三、李四、王五", "user-1", {
      type: "group",
      direct_kind: null,
    }), 201));

    const conv = await createConversation({
      type: "group",
      participants: [{ type: "user", id: "u2" }, { type: "user", id: "u3" }],
      visibility: "public",
    });
    expect(conv.title).toBe("张三、李四、王五");
    const body = JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string);
    expect(body).not.toHaveProperty("title");
    expect(body.participants).toEqual([
      { type: "user", id: "user-1" },
      { type: "user", id: "u2" },
      { type: "user", id: "u3" },
    ]);
  });

  it.each(["private", "public"] as const)("preserves an explicit %s group choice", async visibility => {
    const f = vi.mocked(fetch);
    f.mockResolvedValueOnce(jsonResponse(groupBody(), 201));
    await createConversation({ title: "Planning", type: "group", participants: [], visibility });
    expect(JSON.parse(String(f.mock.calls[0]![1]?.body)).visibility).toBe(visibility);
  });

  it("creates a human direct chat with explicit type and stable user actor", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ ...groupBody(), id:"human-dm", type:"direct", direct_kind:"user-user" }));
    await createConversation({ title: "Bo", type: "direct", participants: [{ type: "user", id: "user-bo" }] });
    expect(JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
      title: "Bo", type: "direct", participants: [{ type: "user", id: "user-1" }, { type: "user", id: "user-bo" }]
    });
  });

  it("createDistillPrompt sends only source identities to the Gateway-owned prompt endpoint", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({
      conversation: testConversation("d1", "Generate skill", "user-1", { created_at: "2026-01-01T00:00:03Z" }),
      prompt: "/skill:conversation-skill-distiller"
    }, 201));

    const result = await createDistillPrompt({
      sources: [{ conversationId: "c1", sourceAgentId: "agent-a" }],
      executionAgentId: "agent-b",
      targetScope: "global"
    });

    expect(result.prompt).toBe("/skill:conversation-skill-distiller");
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations\/distill-prompt$/);
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({
      sources: [{ conversation_id: "c1", source_agent_id: "agent-a" }],
      execution_agent_id: "agent-b",
      target_scope: "global"
    });
  });

  function groupBody() {
    return testConversation("g1", "Renamed", "user-1", {
      participants: [
        { type: "user", id: "user-1", user_id: "user-1" },
        { type: "agent", id: "agent-a", user_id: "uuid-a" }
      ],
      participant_ids: ["user:user-1", "agent:agent-a"],
      type: "group",
      direct_kind: null,
      created_at: "2026-01-01T00:00:03Z",
    });
  }

  it("updateConversation PATCHes title and returns the conversation", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse(groupBody()));

    const conv = await updateConversation("g1", { title: "Renamed" });
    expect(conv.title).toBe("Renamed");
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations\/g1$/);
    const init = call[1] as RequestInit;
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ title: "Renamed" });
  });

  it("addParticipants POSTs agent actors to the participants endpoint", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse(groupBody()));

    const conv = await addParticipants("g1", [{ type: "agent", id: "agent-a" }, { type: "agent", id: "agent-b" }]);
    expect(conv.id).toBe("g1");
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations\/g1\/participants$/);
    const init = call[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      participants: [
        { type: "agent", id: "agent-a" },
        { type: "agent", id: "agent-b" }
      ]
    });
  });

  it("removeParticipant DELETEs by user_id (not agent id)", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await removeParticipant("g1", "uuid-a");
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations\/g1\/participants\/uuid-a$/);
    expect((call[1] as RequestInit).method).toBe("DELETE");
  });

  it("deleteConversation DELETEs the conversation", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await deleteConversation("g1");
    const call = f.mock.calls[0]!;
    expect(call[0]).toMatch(/\/im\/v1\/conversations\/g1$/);
    expect((call[1] as RequestInit).method).toBe("DELETE");
  });

  it("removeParticipant throws on a non-ok response", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(new Response("nope", { status: 404 }));
    await expect(removeParticipant("g1", "uuid-a")).rejects.toThrow();
  });

  it("forkConversation POSTs fork_message_id and returns the new conversation", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse(testConversation("c-new", "Assistant", "user-1", { created_at: "2026-01-02T00:00:00Z" }), 201));

    const out = await forkConversation("c-src", "msg-7");
    expect(out.id).toBe("c-new");
    const call = f.mock.calls[0]!;
    expect(call[0]).toBe("/im/v1/conversations/c-src/fork");
    const init = call[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ fork_message_id: "msg-7" });
  });

  it("forkConversation throws on a non-ok response (e.g. offline 409)", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(new Response("agent offline", { status: 409 }));
    await expect(forkConversation("c-src", "msg-7")).rejects.toThrow();
  });

  it("preserves the visible Chat operation label and response body on JSON errors", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(Response.json({ detail: "temporarily unavailable" }, { status: 503 }));

    await expect(listConversations()).rejects.toThrow(
      "listConversations failed: 503 temporarily unavailable"
    );
  });

  describe("interaction background discard", () => {
    it("posts this browser's confirmed watermark to the leave route", async () => {
      const f = fetch as unknown as ReturnType<typeof vi.fn>;
      f.mockResolvedValueOnce(jsonResponse({ discarded_through: "2026-05-01T00:00:01.000Z" }));

      const out = await discardInteractionBackground("c 1", "2026-05-01T00:00:01.000Z");
      const call = f.mock.calls[0]!;
      expect(call[0]).toBe("/im/v1/conversations/c%201/interaction-background/discard");
      const init = call[1] as RequestInit;
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({ through: "2026-05-01T00:00:01.000Z" });
      expect(out).toEqual({ discarded_through: "2026-05-01T00:00:01.000Z" });
    });

    it.each([
      ["an older server's missing route", 404],
      ["an older server's unimplemented method", 501],
      ["a conversation that cannot hold a background", 204]
    ])("ignores %s instead of failing the leave", async (_label, status) => {
      const f = fetch as unknown as ReturnType<typeof vi.fn>;
      f.mockResolvedValueOnce(new Response(null, { status }));
      // Silently ignored: no error surfaces to the user and nothing blocks sending.
      await expect(discardInteractionBackground("c1", "2026-05-01T00:00:01.000Z")).resolves.toBeNull();
    });

    it("surfaces a server failure so the watermark is kept for the next leave", async () => {
      const f = fetch as unknown as ReturnType<typeof vi.fn>;
      f.mockResolvedValueOnce(new Response("boom", { status: 500 }));
      await expect(discardInteractionBackground("c1", "2026-05-01T00:00:01.000Z"))
        .rejects.toMatchObject({ status: 500 });
    });
  });

  it("confirms message delivery in getMessageContext, getMessageDetail, and searchMessages", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    const peerMsg = (id: string) => ({
      ...completedMessage({
        id,
        conversation_id: "c1",
        sender: { type: "user", id: "peer-2" },
        sender_user_id: "peer-2",
        content: `content-${id}`,
      }),
      receipts_requested: true as const,
    });
    f.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/context")) {
        return jsonResponse({
          items: [{ type: "message", message: peerMsg("m-ctx") }],
          previous_cursor: null,
          next_cursor: null,
          execution_cleanup_revision: 0,
        });
      }
      if (url.includes("/messages/m-detail")) {
        return jsonResponse({
          message: peerMsg("m-detail"),
          execution_cleanup_revision: 0,
        });
      }
      if (url.includes("/messages/search")) {
        return jsonResponse({
          messages: [
            {
              message_id: "m-search",
              conversation_id: "c1",
              conversation_name: "Chat",
              sender_name: "Peer",
              sender_user_id: "peer-2",
              receipts_requested: true,
              created_at: "2026-01-01T00:00:00Z",
              snippet: "hit",
            },
          ],
        });
      }
      if (url === "/im/v1/message-receipts") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({});
    });

    const signal = new AbortController().signal;
    await getMessageContext("c1", "m-ctx", "around", signal);
    await getMessageDetail("c1", "m-detail", signal);
    await searchMessages("hit", "all", undefined, signal);

    await vi.waitFor(() => {
      const delivered = f.mock.calls
        .filter(([url]) => String(url) === "/im/v1/message-receipts")
        .flatMap(([, init]) => JSON.parse(String((init as RequestInit)?.body)).message_ids as string[]);
      expect(delivered).toEqual(expect.arrayContaining(["m-ctx", "m-detail"]));
      expect(delivered).not.toContain("m-search");
    });
  });

  it("markConversationAllRead clears unread badges with receipt_message_ids: []", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    const peerMsg = completedMessage({
      id: "m-main",
      conversation_id: "c1",
      sender: { type: "user", id: "peer-2" },
      sender_user_id: "peer-2",
      content: "hello",
    });
    f.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/messages?")) {
        return jsonResponse({ items: [{ type: "message", message: peerMsg }], next_before_message_id: null });
      }
      if (url.endsWith("/read")) {
        return jsonResponse(groupBody());
      }
      return jsonResponse({ ok: true });
    });

    await markConversationAllRead(testConversation("c1", "Chat", "user-1", { unread_count: 3, main_unread_count: 3 }));
    const readCall = f.mock.calls.find(([url]) => String(url).endsWith("/read"));
    expect(readCall).toBeDefined();
    expect(JSON.parse(String((readCall![1] as RequestInit).body))).toEqual({
      last_read_message_id: "m-main",
      receipt_message_ids: [],
    });
  });
});
