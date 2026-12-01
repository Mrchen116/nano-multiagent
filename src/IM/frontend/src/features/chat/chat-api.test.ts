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
  listConversations,
  listMessages,
  listUnreadThreads,
  markConversationRead,
  removeParticipant,
  updateConversation
} from "./chat-api";

function seedAuth() {
  useAuthStore.getState().setSession({
    access_token: "access-test",
    user: {
      id: "user-1",
      username: "alex",
      display_name: "Alex",
      owner_id: "user-1",
      locale: "en",
      default_entry_node_id: null,
      membership_status: "active" as const,
      is_company_admin: true,
      owned_node_ids: [],
      created_at: "2026-01-01T00:00:00Z"
    }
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
    f.mockResolvedValueOnce(jsonResponse({ items: [{
      id: "c1", title: "Assistant", participants: [], participant_ids: [], type: "direct", direct_kind: "agent",
      owner_id: "user-1", creator_id: "user-1", is_pinned: false, is_muted: false, unread_count: 0,
      last_message_preview: null, last_message_at: null, created_at: "2026-01-01T00:00:00Z"
    }] }));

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
      { type: "message", message: { id: "m1", conversation_id: "c1", sender: { type: "user", id: "user-1" }, sender_user_id: "user:user-1", sender_type: "user", content: "hi", attachments: [], delivery_status: "completed", created_at: "2026-01-01T00:00:01Z", permission_requests: [] } }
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

  it("finds the committed message when its POST response is lost", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    const message = savedMessage();
    f.mockRejectedValueOnce(new TypeError("connection closed"));
    f.mockResolvedValueOnce(jsonResponse(message));

    expect(await createMessage({ conversationId: "c1", content: "hello", idempotencyKey: "attempt-1" })).toEqual(message);
    expect(f.mock.calls.map(call => call[0])).toEqual([
      "/im/v1/conversations/c1/messages",
      "/im/v1/conversations/c1/message-attempts/attempt-1"
    ]);
  });

  it("reposts the same immutable request after an unknown result and a 404 lookup", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ detail: "unknown" }, 503));
    f.mockResolvedValueOnce(jsonResponse({ detail: "not found" }, 404));
    f.mockResolvedValueOnce(jsonResponse(savedMessage(), 201));
    await createMessage({ conversationId: "c1", content: "hello", idempotencyKey: "attempt-1" });

    const posts = f.mock.calls.filter(call => (call[1] as RequestInit)?.method === "POST");
    expect(posts).toHaveLength(2);
    expect((posts[1]![1] as RequestInit).body).toBe((posts[0]![1] as RequestInit).body);
    expect(new Headers((posts[1]![1] as RequestInit).headers).get("Idempotency-Key")).toBe("attempt-1");
  });

  it("reports an oversized background as recoverable without retrying the rejected send", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({ detail: { code: "interaction_background_too_large", message: "raw-server-detail" } }, 422));
    await expect(createMessage({ conversationId: "c1", content: "keep my draft", idempotencyKey: "oversized" }))
      .rejects.toMatchObject({ status: 422, message: expect.stringContaining("not sent") });
    expect(f.mock.calls).toHaveLength(1);
  });

  it("bounds automatic recovery to one lookup and one same-key resend", async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockResolvedValueOnce(jsonResponse({}, 503));
    f.mockResolvedValueOnce(jsonResponse({}, 404));
    f.mockResolvedValueOnce(jsonResponse({}, 503));
    await expect(createMessage({ conversationId: "c1", content: "hello", idempotencyKey: "attempt-1" })).rejects.toThrow("503");
    expect(f.mock.calls.map(call => (call[1] as RequestInit)?.method ?? "GET")).toEqual(["POST", "GET", "POST"]);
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
    f.mockResolvedValueOnce(jsonResponse({
      id: "g1", title: "Sprint", participants: [
        { type: "user", id: "user-1" }, { type: "agent", id: "agent-a" }, { type: "agent", id: "agent-b" }
      ], participant_ids: ["user:user-1", "agent:agent-a", "agent:agent-b"], type: "group", direct_kind: null,
      owner_id: "user-1", creator_id: "user-1", is_pinned: false, is_muted: false, unread_count: 0,
      last_message_preview: null, last_message_at: null, created_at: "2026-01-01T00:00:03Z"
    }, 201));

    const conv = await createConversation({ title: "Sprint", type: "group", participants: [{ type: "agent", id: "agent-a" }, { type: "agent", id: "agent-b" }] });
    expect(conv.id).toBe("g1");
    const body = JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.title).toBe("Sprint");
    expect(body.participants).toEqual([
      { type: "user", id: "user-1" },
      { type: "agent", id: "agent-a" },
      { type: "agent", id: "agent-b" }
    ]);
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
      conversation: {
        id: "d1", title: "Generate skill", participants: [], participant_ids: [], type: "direct", direct_kind: "agent",
        owner_id: "user-1", creator_id: "user-1", is_pinned: false, is_muted: false, unread_count: 0,
        last_message_preview: null, last_message_at: null, created_at: "2026-01-01T00:00:03Z"
      },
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
    return {
      id: "g1", title: "Renamed", participants: [
        { type: "user", id: "user-1", user_id: "user-1" },
        { type: "agent", id: "agent-a", user_id: "uuid-a" }
      ], participant_ids: ["user:user-1", "agent:agent-a"], type: "group", direct_kind: null,
      owner_id: "user-1", creator_id: "user-1", is_pinned: false, is_muted: false, unread_count: 0,
      last_message_preview: null, last_message_at: null, created_at: "2026-01-01T00:00:03Z"
    };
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
    f.mockResolvedValueOnce(jsonResponse({
      id: "c-new", title: "Assistant", participants: [], participant_ids: [],
      type: "direct", direct_kind: "agent", owner_id: "user-1", creator_id: "user-1",
      is_pinned: false, is_muted: false, unread_count: 0,
      last_message_preview: null, last_message_at: null, created_at: "2026-01-02T00:00:00Z"
    }, 201));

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
    f.mockResolvedValueOnce(new Response(JSON.stringify({ detail: "temporarily unavailable" }), {
      status: 503, headers: { "Content-Type": "application/json" },
    }));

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
});
