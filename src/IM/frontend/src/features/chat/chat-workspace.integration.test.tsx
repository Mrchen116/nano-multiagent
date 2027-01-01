import updateWaitCases from "../../../../shared/message-update-wait.json";
import { testConversation, messageCreatedEvent } from "../../test/chat-records";
import { httpFixture, stubHttpOverride } from "../../test/http-fixture";
import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, type MemoryRouterProps } from "react-router-dom";
import * as distillSelection from "./components/distill-selection";
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import { useMembershipCache } from "./use-membership-cache";
import { ChatWorkspacePage } from "./chat-workspace-page";
// Load the real interactive renderer once so an isolated first card has the same setup as a warm test worker.
import "./interactive/interactive-card";
import { awaitWatermarkWrite, loadWatermarks, noteDraftFailed, noteDraftSaved, registerDraftHandle, resetInteractionBackground } from "./interaction-background";
import type { Conversation, Message } from "./chat-types";
import { composerStoreFor, EMPTY_COMPOSER_SNAPSHOT, forgetComposerUser } from "./components/composer-draft-store";
import { insertComposerText, readComposerSnapshot, setComposerText } from "./components/composer-test-helpers";
import type { UserStreamEvent, UserStreamSync } from "../../realtime/user-stream";
import { settingsNode } from "../../test/agent-settings-fixtures";

// ─── Mock attachUserConversationStream ──────────────────────────────────────
// chat-workspace-page 订阅 user-scoped SSE/WS 流（node.status_changed /
// agent.status_changed / message.*）时会调用此函数。测试通过 capturedStatusHandler
// 直接注入事件，通过 capturedResyncHandler 断言 onResyncRequired 已注册。
let capturedStatusHandler: ((ev: UserStreamEvent) => void) | null = null;
let capturedResyncHandler: ((snapshot?: UserStreamSync) => Promise<void>) | null = null;
const streamSubscribers = new Set<{onEvent:(ev:UserStreamEvent)=>void;onRecovery?:(snapshot?:UserStreamSync)=>Promise<void>;onReadContinuity?(account:string|null):void}>();

vi.mock("../../realtime/user-stream", () => ({
    subscribeUserStream: (input: {
      onEvent: (ev: UserStreamEvent) => void;
      onReadContinuity?(account:string|null):void;
      onRecovery?: (snapshot?: UserStreamSync) => Promise<void>;
    }) => {
      streamSubscribers.add(input);
      input.onReadContinuity?.(useAuthStore.getState().user?.id ?? null);
      capturedStatusHandler = event => { for (const subscriber of streamSubscribers) subscriber.onEvent(event); };
      capturedResyncHandler = async snapshot => { await Promise.all([...streamSubscribers].map(subscriber=>subscriber.onRecovery?.(snapshot))); };
      return () => {
        streamSubscribers.delete(input);
        if (!streamSubscribers.size) { capturedStatusHandler = null; capturedResyncHandler = null; }
      };
    }
}));

function emitSharedChatEvent(event: Record<string, unknown> & { type: string }, eventId = 100) {
  if (!capturedStatusHandler) throw new Error("shared user stream handler not attached");
  const { type, ...payload } = event;
  capturedStatusHandler({ eventType: type, payload, eventId });
}

// ─── Fake WebSocket ─────────────────────────────────────────────────────────
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  close() {
    this.readyState = 3;
  }
  send(_data: string) {}
  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

const FIXTURES = {
  conversations: [
    testConversation("c1", "Planner", "u-self", {
      participants: [
        { type: "user", id: "u-self", display_name: "You" },
        { type: "agent", id: "a-planner", display_name: "Planner" }
      ],
      participant_ids: ["u-self", "a-planner"],
      created_at: "2026-05-01T00:00:00Z",
      run_state: "idle",
      source_agent_id: "a-planner",
      source_node_id: "node-prod"
    }),
    testConversation("c2", "Research Squad", "u-self", {
      participants: [
        { type: "user", id: "u-self", display_name: "You", user_id: "u-self" },
        { type: "agent", id: "a-planner", display_name: "Planner", user_id: "user-uuid-planner" },
        { type: "agent", id: "a-writer", display_name: "Writer", user_id: "user-uuid-writer" }
      ],
      participant_ids: ["u-self", "a-planner", "a-writer"],
      type: "group",
      direct_kind: null,
      created_at: "2026-05-01T00:00:00Z",
      run_state: "idle",
      source_agent_id: "a-writer",
      source_node_id: "node-other"
    }),
    testConversation("c3", "Empty Group", "u-self", {
      participants: [
        { type: "user", id: "u-self", display_name: "You", user_id: "u-self" }
      ],
      participant_ids: ["u-self"],
      type: "group",
      direct_kind: null,
      created_at: "2026-05-01T00:00:00Z",
      run_state: "idle",
      source_agent_id: null,
      source_node_id: null
    })
  ] satisfies Conversation[],
  agents: [
    {agent_id:"a-planner",display_name:"Planner",user_id:"user-uuid-planner"},
    {agent_id:"a-writer",display_name:"Writer",user_id:"user-uuid-writer"},
    {agent_id:"a-reviewer",display_name:"Reviewer",user_id:"user-uuid-reviewer"}
  ],
  messagesC1: [
    {
      id: "m1",
      conversation_id: "c1",
      sender: { type: "user", id: "u-self", display_name: "You" },
      sender_user_id: "u-self",
      sender_type: "user",
      content: "Hi Planner",
      permission_requests: [],
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-05-01T00:00:01Z"
    }
  ]
};

function messageRows<T>(messages: readonly T[]) {
  return messages.map(message => ({type:"message" as const, message}));
}

function historyMessage(id: string, index: number, content = `history ${id}`) {
  return {
    id,
    conversation_id: "c1",
    sender: index % 2 === 0
      ? { type: "user", id: "u-self", display_name: "You" }
      : { type: "agent", id: "a-planner", display_name: "Planner" },
    sender_user_id: index % 2 === 0 ? "u-self" : "user-uuid-planner",
    sender_type: index % 2 === 0 ? "user" : "agent",
    content,
    attachments: [],
    delivery_status: "completed",
    created_at: new Date(Date.UTC(2026, 4, 1, 0, 0, index)).toISOString(),
    permission_requests: []
  };
}

function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" }, ...init });
}

type UploadOutcome = { status: number; body?: string } | { error: Error } | null;

function mockFetch(opts: {
  distillerVisible?: boolean;
  disabledSkills?: string[];
  toolAllowlist?: string[];
  dynamicAgentState?: () => {
    profileVersion: number;
    toolAllowlist: string[];
    commands: Array<{ name: string; description: string }>;
  };
  skillViewToolVisible?: boolean;
  skillViewDefaultOn?: boolean;
  distillPromptError?: string;
  uploadOutcomes?: UploadOutcome[];
} = {}) {
  const distillerVisible = opts.distillerVisible ?? true;
  const disabledSkills = opts.disabledSkills ?? [];
  const toolAllowlist = opts.toolAllowlist ?? ["skill"];
  const skillViewToolVisible = opts.skillViewToolVisible ?? true;
  const skillViewDefaultOn = opts.skillViewDefaultOn ?? true;
  const distillPromptError = opts.distillPromptError;
  const uploadOutcomes = [...(opts.uploadOutcomes ?? [])];
  const conversations: Conversation[] = [...FIXTURES.conversations];
  function addDirectChat(title: string, agentId: string) {
    const created: Conversation = testConversation(`c-distill-${conversations.length}`, title, "u-self", {
      participants: [
        { type: "user", id: "u-self", display_name: "You", user_id: "u-self" },
        { type: "agent", id: agentId, display_name: agentId === "a-writer" ? "Writer" : "Planner", user_id: `user-uuid-${agentId}` }
      ],
      participant_ids: ["u-self", agentId],
      created_at: "2026-05-01T00:02:00Z",
      run_state: "idle",
      source_agent_id: agentId,
      source_node_id: "node-prod"
    });
    conversations.unshift(created);
    return created;
  }
  const fn = httpFixture(async (url, init): Promise<Response> => {
    if (url.endsWith("/im/v1/auth/me")) return jsonResponse(useAuthStore.getState().user);
    if (url.endsWith("/task-activity")) return jsonResponse({ items: [] });
    if (url.includes("/im/v1/contacts?")) return jsonResponse({ items: FIXTURES.agents.map(a => ({ kind:"agent", user_id:a.user_id, agent_id:a.agent_id, display_name:a.display_name, owner_id:"u-self", owner_display_name:"You", node_name:"laptop-prod", status:"online", work_mode:"single_thread" })), next_cursor:null });
    if (url.endsWith("/commands")) { const state = opts.dynamicAgentState?.(); return jsonResponse({items: FIXTURES.agents.filter(a => conversations.find(c => c.id === url.split("/")[4])?.participants.some(p => p.type === "agent" && p.id === a.agent_id)).map(a => ({agent_id:a.agent_id,display_name:a.display_name,status:"available",skills:[],commands:state?.commands ?? []}))}); }
    if (url.endsWith("/read")) { const id=url.split("/")[4]; return jsonResponse(conversations.find(c => c.id===id)); }

    if (url.endsWith("/im/v1/conversations") && (!init || init.method === undefined || init.method === "GET")) {
      return jsonResponse({ items: conversations });
    }
    const detailId = url.match(/\/im\/v1\/conversations\/([^/?]+)$/)?.[1];
    if (detailId && (!init?.method || init.method === "GET")) {
      const detail = conversations.find(chat => chat.id === detailId);
      if (detail) return jsonResponse(detail);
    }
    if (url.endsWith("/im/v1/conversations/distill-prompt") && init?.method === "POST") {
      if (distillPromptError) {
        return jsonResponse({ detail: distillPromptError }, { status: 409 });
      }
      const body = JSON.parse(String(init.body));
      const agentId = body.execution_agent_id;
      const created = addDirectChat("Generate skill", agentId);
      return jsonResponse({
        conversation: created,
        prompt: "/skill:conversation-skill-distiller\\nsource_jsonl_paths:\\n  /gateway-owned/sessions/session.jsonl\\nexecution_agent_id: " + agentId + "\\ntarget_scope: " + body.target_scope,
      }, { status: 201 });
    }
    if (url.endsWith("/im/v1/conversations") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const agent = (body.participants ?? []).find((p: { type?: string }) => p.type === "agent");
      const agentId = agent?.id ?? "a-planner";
      const created = addDirectChat(body.title, agentId);
      return jsonResponse(created, { status: 201 });
    }
    if (/\/im\/v1\/conversations\/c1\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
      return jsonResponse({ items: messageRows(FIXTURES.messagesC1), next_before_message_id: null });
    }
    if (/\/im\/v1\/conversations\/[^/]+\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
      return jsonResponse({ items: [], next_before_message_id: null });
    }
    if (url.endsWith("/im/v1/agents")) {
      return jsonResponse(FIXTURES.agents.map(agent => ({
        ...agent, node_id:agent.agent_id === 'a-writer' ? 'node-other' : 'node-prod',
        owner_id:'u-self',description:'',profile_version:1,default_model:null,workspace_root:null,workspace_is_default:true,
      })));
    }
    if (url.split("?")[0].endsWith("/im/v1/nodes")) {
      return jsonResponse([
        settingsNode({
          node_id: "node-prod",
          owner_id: "u-self",
          node_name: "laptop-prod",
          last_heartbeat_at: "2026-05-01T00:00:00Z",
          agent_count: 1,
          version: "1.0",
        })
      ]);
    }
    if (/\/im\/v1\/agents\/[^/]+\/settings$/.test(url)) {
      const base = url.slice(0, -"/settings".length);
      const config = await (await fn(`${base}/config?source=live`)).json();
      const capabilities = await (await fn(`${base}/capabilities`)).json();
      return jsonResponse({config, node: {node_id: config.node_id, state: "online"},
        display: {source: "current", captured_at: "2026-05-01T00:00:00Z", data: null, error: null},
        live_capabilities: capabilities, pending_operation: null, ready: true});
    }
    if (/\/im\/v1\/agents\/[^/]+\/config\?source=live$/.test(url)) {
      const agentId = decodeURIComponent(url.match(/\/im\/v1\/agents\/([^/]+)\//)![1]!);
      const dynamicAgentState = opts.dynamicAgentState?.();
      return jsonResponse({
        agent_id: agentId,
        owner_id: "u-self",
        display_name: agentId === "a-writer" ? "Writer" : "Planner",
        description: "",
        skills: disabledSkills,
        skills_selection_mode: "explicit_denylist",
        tool_allowlist: dynamicAgentState?.toolAllowlist ?? toolAllowlist,
        collaboration_scope: "team",
        default_model: null, reasoning_effort: null,
        workspace_root: `/tmp/${agentId}`,
        workspace_is_default: false,
        profile_version: dynamicAgentState?.profileVersion ?? 1,
        node_id: "node-prod"
      });
    }
    if (/\/im\/v1\/agents\/[^/]+\/capabilities$/.test(url)) {
      const dynamicAgentState = opts.dynamicAgentState?.();
      return jsonResponse({
        node_id: "node-prod",
        node_name: "laptop-prod",
        node_status: "online",
        skills: distillerVisible
          ? [{ name: "conversation-skill-distiller", description: "Distill conversations", location: "/tmp/distiller/SKILL.md" }]
          : [],
        tools: skillViewToolVisible
          ? [{ name: "skill", description: "View skills", default_on: skillViewDefaultOn }]
          : [],
        models: [], fixed_tools: [], features: [], inherited_approval_rules: null,
        commands: dynamicAgentState?.commands ?? [],
        platform_default_model: null,
      });
    }
    if (/\/interaction-background\/discard$/.test(url) && init?.method === "POST") {
      return jsonResponse({ discarded_through: (JSON.parse(String(init.body)) as { through?: string }).through ?? null });
    }
    if (/\/im\/v1\/conversations\/c1\/messages$/.test(url) && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return jsonResponse({
        id: "m2",
        conversation_id: "c1",
        sender: body.sender,
        sender_user_id: "u-self",
        sender_type: "user",
        content: body.content,
        attachments: body.attachments ?? [],
        permission_requests: [],
        delivery_status: "sent",
        created_at: "2026-05-01T00:00:02Z"
      });
    }
    if (/\/im\/v1\/uploads/.test(url) && init?.method === "POST") {
      const outcome = uploadOutcomes.shift();
      if (outcome && "error" in outcome) throw outcome.error;
      if (outcome && "status" in outcome) {
        return new Response(outcome.body ?? "upload rejected", { status: outcome.status });
      }
      const fileName = new URL(url, "http://im.local").searchParams.get("file_name") ?? "dropped.png";
      return jsonResponse(
        {
          url: "http://im.local/im/uploads/" + fileName,
          content_type: "image/png",
          file_name: fileName
        },
        { status: 201 }
      );
    }
    return new Response("not found", { status: 404 });
  });
  return fn;
}

// App owns directory recovery, so include its subscriber in stream recovery scenarios.
function RecoveringChat() {
  useMembershipCache();
  return <ChatWorkspacePage />;
}

function renderAtRoute(initial: NonNullable<MemoryRouterProps["initialEntries"]>[number], queryClient?: QueryClient, Page = ChatWorkspacePage) {
  const client = queryClient ?? createTestQueryClient();
  return render(
    withMemoryRouter(
      client,
      <Routes>
        <Route path="/settings/agents/a-planner" element={<h1>Planner configuration</h1>} />
        <Route path="/chat" element={<ChatWorkspacePage />} />
        <Route path="/chat/:conversationId" element={<Page />} />
      </Routes>,
      { initialEntries: [initial] },
    )
  );
}

function getChatComposer(): HTMLElement {
  const form = document.querySelector<HTMLFormElement>(".chat-pane-composer");
  if (!form) throw new Error("Expected .chat-pane-composer form");
  return within(form).getByRole("textbox");
}

function pasteImages(composer: HTMLElement, names: string[]) {
  const files = names.map((name) => new File([new Uint8Array(8)], name, { type: "image/png" }));
  fireEvent.paste(composer, {
    clipboardData: {
      items: files.map((file) => ({
        kind: "file",
        type: file.type,
        getAsFile: () => file
      } as DataTransferItem)),
      files
    }
  });
}

function historyPage(items: unknown[]) {
  return jsonResponse({ items: messageRows(items), next_before_message_id: null });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("ChatWorkspacePage — integration", () => {
  let originalWS: typeof WebSocket;
  let fetchSpy: ReturnType<typeof mockFetch>;

  function stubHistoryGet(
    conversationId: "c1" | "c2",
    read: () => Response | Promise<Response>,
    fallback: typeof fetch = (input, init) => mockFetch()(input, init),
  ) {
    const path = `/im/v1/conversations/${conversationId}/messages`;
    fetchSpy = stubHttpOverride(fallback, (url, init) => {
      if (url.includes(path) && (!init || init.method === undefined || init.method === "GET")) {
        return read();
      }
    });
  }

  beforeEach(() => {
    // Draft handles, failures and leave watermarks are module state shared across renders.
    resetInteractionBackground();
    streamSubscribers.clear();
    setLanguage("en");
    capturedStatusHandler = null;
    capturedResyncHandler = null;
    FakeWebSocket.instances = [];
    originalWS = globalThis.WebSocket;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    fetchSpy = mockFetch();
    vi.stubGlobal("fetch", fetchSpy);
    useAuthStore.getState().setSession({
      access_token: "tk",
      user: {
        id: "u-self",
        username: "self",
        display_name: "Self",
        owner_id: "u-self",
        locale: "en",
        default_entry_node_id: null,
        membership_status: "active" as const,
        team_role: "admin" as const, is_company_admin: true,
        owned_node_ids: [],
        created_at: "2026-05-01T00:00:00Z"
      }
    });
  });

  afterEach(() => {
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWS;
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
    forgetComposerUser("u-self");
  });

  it("re-reads and clears a chat-only wait on receipt refresh without a Work event", async () => {
    let wait: Message["agent_wait"];
    stubHistoryGet("c1", () => historyPage([{...historyMessage("mine", 2), agent_handling: "thinking", agent_wait: wait}]));
    const refresh = () => act(() => emitSharedChatEvent({ type: "message.receipts_changed", conversation_id: "c1" }));
    renderAtRoute("/chat/c1");
    expect(await screen.findByText("Thinking…")).toBeVisible();
    wait = {kind:"quiet",since_ms:1000,server_ms:61000};
    refresh();
    expect(await screen.findByText("Still working. Waiting for 1 min")).toBeVisible();
    expect(screen.queryByRole("link", {name:"View details"})).toBeNull();
    wait = {kind:"retrying",since_ms:61000,server_ms:62000,reason:"unknown"};
    refresh();
    expect(await screen.findByText("Retrying automatically…")).toBeVisible();
    wait = undefined;
    refresh();
    expect(await screen.findByText("Thinking…")).toBeVisible();
    expect(screen.queryByText("Retrying automatically…")).toBeNull();
  });

  function mockThreads({readOnly = false} = {}) {
    const roots = ["topic-a", "topic-b", "topic-c"].map((id, index) => ({
      ...historyMessage(id, index * 2 + 1, `Root ${id}`),
      conversation_id: "c2",
      thread: { reply_count: 1 },
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (readOnly && url.endsWith("/conversations/c2")) {
        return jsonResponse({...FIXTURES.conversations[1], can_write: false});
      }
      if (url.includes("/conversations/c2/messages?")) return jsonResponse({ items:messageRows(roots),next_before_message_id:null });
      const root = roots.find(message => url.split("?")[0].endsWith(`/conversations/c2/threads/${message.id}`));
      if (root) return jsonResponse({ root, following: true, items: [{ type:"message",message: {
        ...root, id: `${root.id}-reply`, content: `Reply ${root.id}`, thread: undefined, thread_root_message_id: root.id,
      } }] });
      if (url.includes("/im/v1/contacts?")) return jsonResponse({ items: [{
        kind: "agent", user_id: "user-uuid-planner", agent_id: "a-planner", display_name: "Planner",
        owner_id: "u-self", status: "online", work_mode: "global",
      }], next_cursor:null });
      if (url.endsWith("/a-planner/work/activity")) return jsonResponse({
        revision:1, main_execution:"running", node_connection_state:"online", record_sync_state:"current",
        main_session_id:'main',next_cursor:null,latest_tool:null,waiting_permission_count:0,running_count:0,sessions:[],
      });
      return fetchSpy(input, init);
    }));
  }

  it("batches two roots and preserves a newer cross-device read across late detail, unread and history responses", async () => {
    const roots = ["a", "b"].map((id, index) => ({
      ...historyMessage(id, index + 1), thread: { reply_count: 1, unread_count: 1 },
    }));
    const updated = roots.map(root => ({ ...root, thread: { reply_count: 4, unread_count: 4 } }));
    const unread_threads = updated.map(root => ({
      root_message_id: root.id, unread_count: 4, root_created_at: root.created_at, latest_reply_at: root.created_at,
    }));
    const history = deferredResponse();
    const unread = deferredResponse();
    const details = [deferredResponse(), deferredResponse()];
    let historyGets = 0;
    let unreadGets = 0;
    const detailGets: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/c1/messages?")) return ++historyGets === 1 ? historyPage(roots) : history.promise;
      if (url.endsWith("/c1/unread-threads")) {
        unreadGets++;
        return unread.promise;
      }
      const index = roots.findIndex(root => url.endsWith("/c1/messages/" + root.id));
      if (index >= 0) {
        detailGets.push(roots[index].id);
        return details[index].promise;
      }
      return fetchSpy(input, init);
    });
    const client = createTestQueryClient();
    renderAtRoute("/chat/c1", client);
    const rootA = await screen.findByTestId("thread-entry-a");
    expect(rootA).toHaveAttribute("data-unread-count", "1");
    act(() => {
      for (const id of ["a", "a", "b"]) {
        emitSharedChatEvent({
          type: "message.completed", conversation_id: "c1", thread_root_message_id: id,
          message_id: "reply-" + id, content: "done", token_usage: null,
        });
      }
      emitSharedChatEvent({ type: "message.receipts_changed", conversation_id: "c1" });
    });
    await waitFor(() => expect(detailGets).toEqual(["a", "b"]));
    expect(unreadGets).toBe(1);
    expect(historyGets).toBe(2);
    act(() => emitSharedChatEvent({
      type: "conversation.read", conversation_id: "c1", thread_root_message_id: "a", thread_unread_count: 0,
    }));
    expect(rootA).not.toHaveAttribute("data-unread-count");
    await act(async () => {
      unread.resolve(jsonResponse({ unread_threads }));
      details.forEach((read, i) => read.resolve(jsonResponse({ message: updated[i], execution_cleanup_revision: 0 })));
    });
    await waitFor(() => expect(screen.getByTestId("thread-entry-b")).toHaveAttribute("data-unread-count", "4"));
    expect(rootA).not.toHaveAttribute("data-unread-count");
    await act(async () => history.resolve(jsonResponse({ items: messageRows(updated), next_before_message_id: null, unread_threads })));
    await waitFor(() => expect(client.getQueryData(["chat", "messages", "c1"])).toMatchObject({
      unread_threads: [unread_threads[1]], items: messageRows([{ ...updated[0], thread: { unread_count: 0 } }, updated[1]]),
    }));
    expect(screen.getByTestId("thread-entry-a")).not.toHaveAttribute("data-unread-count");
    expect(screen.getByTestId("thread-entry-b")).toHaveAttribute("data-unread-count", "4");
  });

  it("refreshes the open thread immediately and reads the tail once after overlapping replies", async () => {
    mockThreads();
    const fetchThreads = globalThis.fetch;
    const first = deferredResponse();
    const root = { ...historyMessage("topic-a", 1), conversation_id: "c2" };
    const page = (id: string) => jsonResponse({ root, following: true, items: messageRows([
      { ...root, id, content: id, thread_root_message_id: root.id },
    ]) });
    let pages = 0;
    let timeline = 0;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/c2/threads/topic-a?")) return ++pages === 2 ? first.promise : page(pages === 1 ? "initial" : "last");
      if (url.includes("/c2/messages?")) timeline++;
      return fetchThreads(input, init);
    });
    renderAtRoute("/chat/c2?thread=topic-a");
    await screen.findByText("initial");
    const reply = (id: number) => emitSharedChatEvent({
      type: "message.sent", conversation_id: "c2", thread_root_message_id: root.id, message_id: String(id),
    }, id);
    act(() => reply(1));
    expect(pages).toBe(2);
    act(() => { for (let id = 2; id <= 20; id++) reply(id); });
    expect(pages).toBe(2);
    await act(async () => first.resolve(page("first")));
    expect(await screen.findByText("last")).toBeVisible();
    expect(pages).toBe(3);
    expect(timeline).toBeLessThanOrEqual(3);
  });

  it.each(["Close", "Escape"])("returns to the timeline with one %s after switching threads", async action => {
    mockThreads();
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");

    for (const id of ["topic-a", "topic-b", "topic-c"]) {
      await user.click(await screen.findByTestId(`thread-entry-${id}`));
      const thread = screen.getByRole("complementary", { name: "Thread" });
      await within(thread).findByText(`Reply ${id}`);
    }

    if (action === "Escape") await user.keyboard("{Escape}");
    else await user.click(within(screen.getByRole("complementary", { name: "Thread" })).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("complementary", { name: "Thread" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeVisible();
    expect(screen.getByTestId("thread-entry-topic-c")).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the Work return action after switching away from a linked thread and closing it", async () => {
    mockThreads();
    const user = userEvent.setup();
    renderAtRoute({
      pathname: "/chat/c2", search: "?thread=topic-a&message_id=topic-a-reply&work_source=1",
      state: { workReturnUrl: "/settings/agents/a-planner?view=work" },
    });
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    expect(await within(thread).findByText("Reply topic-a")).toBeVisible();
    expect(thread.querySelector(".im-work-message-target")).toHaveAttribute("id", "thread-message-topic-a-reply");

    await user.click(await screen.findByTestId("thread-entry-topic-b"));
    await user.click(within(screen.getByRole("complementary", { name: "Thread" })).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("complementary", { name: "Thread" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /back to work/i }));
    expect(screen.getByRole("heading", { name: "Planner configuration" })).toBeVisible();
  });

  it("closes a read-only thread on Escape when focus stays on the timeline", async () => {
    mockThreads({readOnly: true});
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");
    await user.click(await screen.findByTestId("thread-entry-topic-a"));
    const nextEntry = screen.getByTestId("thread-entry-topic-b");
    await user.click(nextEntry);
    const thread = screen.getByRole("complementary", { name: "Thread" });
    await within(thread).findByText("Reply topic-b");
    expect(within(thread).queryByRole("textbox")).not.toBeInTheDocument();
    expect(nextEntry).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(thread).not.toBeInTheDocument();
  });

  it.each([false, true])("returns from a thread to the mobile chat (direct link: %s)", async directLink => {
    mockThreads();
    vi.stubGlobal("innerWidth", 390);
    const user = userEvent.setup();
    renderAtRoute(directLink ? "/chat/c2?thread=topic-a" : "/chat/c2");
    if (!directLink) await user.click(await screen.findByTestId("thread-entry-topic-a"));
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    expect(await within(thread).findByText("Reply topic-a")).toBeVisible();

    await user.click(within(thread).getByRole("button", { name: "Back" }));

    expect(screen.queryByRole("complementary", { name: "Thread" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeVisible();
  });

  it("opens Work activity from the thread root and reply and dismisses it before the thread on Escape", async () => {
    mockThreads();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");
    await user.click(await screen.findByTestId("thread-entry-topic-a"));
    const thread = screen.getByRole("complementary", { name: "Thread" });
    const activity = { name: "View Planner’s card" };
    const [rootAvatar, replyAvatar] = await within(thread).findAllByRole("button", activity);
    const timelineAvatar = within(document.getElementById("chat-message-topic-a")!).getByRole("button", activity);

    for (const avatar of [rootAvatar, replyAvatar]) {
      await user.click(avatar);
      const card = await screen.findByRole("dialog", { name: "Planner" });
      expect(await within(card).findByText("Running")).toBeVisible();
      expect(within(card).getByRole("button", { name: "Work records" })).toHaveAttribute(
        "data-testid",
        "identity-card-open-work-sidebar",
      );
      expect(avatar).toHaveAttribute("aria-expanded", "true");
      expect(timelineAvatar).toHaveAttribute("aria-expanded", "false");

      await user.keyboard("{Escape}");

      expect(screen.queryByRole("dialog", { name: "Planner" })).not.toBeInTheDocument();
      expect(thread).toBeVisible();
      expect(avatar).toHaveFocus();
    }
    await user.keyboard("{Escape}");
    expect(thread).not.toBeInTheDocument();
  });

  it("loads the selected chat while the sidebar is pending and fetches its process only after expansion", async () => {
    const sidebar = deferredResponse();
    const conversation = deferredResponse();
    const message = historyMessage("process-message", 1, "Answer from the independent history request");
    const process = { tool_count: 0, thinking_count: 1, background_return_count: 0, reply_process_counts: {},
      has_running_tool: false, approval_allow_count: 0, approval_deny_count: 0 };
    let detailRequests = 0;
    const fetchChat = stubHttpOverride(fetchSpy, url => {
      if (url.endsWith("/im/v1/conversations")) return sidebar.promise.then(response=>response.clone());
      if (url.endsWith("/im/v1/conversations/c1")) return conversation.promise.then(response=>response.clone());
      if (url.includes("/im/v1/conversations/c1/messages?")) {
        expect(url).toContain("view=summary");
        return jsonResponse({ items: [{ type: "message", message: { ...message, process_summary: process } }], next_before_message_id: null });
      }
      if (url.endsWith("/im/v1/conversations/c1/messages/process-message")) {
        if (++detailRequests === 1) return jsonResponse({ detail: "temporary failure" }, { status: 503 });
        return jsonResponse({ message: { ...message, thinking: [{ seq: 1, text: "Complete historical thinking" }] }, execution_cleanup_revision: 0 });
      }
    });

    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await waitFor(() => expect(fetchChat.mock.calls.some(([input]) => String(input).includes("/c1/messages?"))).toBe(true));
    expect(screen.queryByText(message.content)).not.toBeInTheDocument();
    let recovery!: Promise<void>;
    await act(async () => { recovery = capturedResyncHandler!({maxEventId:0}); });
    await act(async () => conversation.resolve(jsonResponse(FIXTURES.conversations.find(chat => chat.id === "c1"))));
    await screen.findByText(message.content);
    await act(async () => recovery);
    const toggle = screen.getByRole("button", { name: /Process.*1 thinking/ });
    expect(detailRequests).toBe(0);
    await user.click(toggle);
    await screen.findByText("Could not load the process.");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await user.click(await screen.findByTestId("process-thinking-toggle"));
    expect(screen.getByTestId("process-thinking-body")).toHaveTextContent("Complete historical thinking");
    await user.click(toggle);
    await user.click(toggle);
    await screen.findByTestId("process-thinking-toggle");
    expect(detailRequests).toBe(2);
    await act(async () => sidebar.resolve(jsonResponse({ items: FIXTURES.conversations })));
  });

  it("keeps the selected header through slow detail and history without flashing either empty state", async () => {
    const detail = deferredResponse();
    const history = deferredResponse();
    const baseFetch = fetchSpy;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/conversations/c2")) return (await detail.promise).clone();
      if (url.includes("/conversations/c2/messages?")) return (await history.promise).clone();
      return baseFetch(input, init);
    });
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await userEvent.click(screen.getByRole("button", { name: /Research Squad/ }));
    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeVisible();
    expect(document.querySelector(".workspace-welcome, .chat-pane-empty")).toBeNull();
    expect(screen.queryByText("Hi Planner")).toBeNull();
    expect(screen.queryByText("Loading messages…")).toBeNull();
    await screen.findByText("Loading messages…");
    await act(async () => detail.resolve(jsonResponse(FIXTURES.conversations[1])));
    expect(screen.getByText("Loading messages…")).toBeVisible();
    expect(screen.queryByText("No messages yet")).toBeNull();
    await act(async () => history.resolve(jsonResponse({items: [], next_before_message_id: null})));
    expect(await screen.findByText("No messages yet")).toBeVisible();
  });

  it("keeps an early history response hidden when detail denies access despite a cached sidebar entry", async () => {
    const conversation = deferredResponse();
    const secret = "History from a revoked conversation";
    const fetchChat = stubHttpOverride(fetchSpy, url => {
      if (url.endsWith("/im/v1/conversations/c1")) return conversation.promise;
      if (url.includes("/im/v1/conversations/c1/messages?")) {
        return jsonResponse({ items: messageRows([historyMessage("revoked", 1, secret)]), next_before_message_id: null });
      }
    });
    const client = new QueryClient();
    client.setQueryData(["chat", "conversations"], FIXTURES.conversations);
    renderAtRoute("/chat/c1", client);
    await waitFor(() => expect(fetchChat.mock.calls.some(([input]) => String(input).includes("/c1/messages?"))).toBe(true));
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    await act(async () => conversation.resolve(jsonResponse({ detail: "conversation_id not found" }, { status: 404 })));
    await screen.findByText("This conversation is no longer accessible.");
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    expect(client.getQueryData(["chat", "messages", "c1"])).toBeUndefined();
  });

  it("shows honest network retry copy on cold-open transient detail error and auto-recovers on retry or online", async () => {
    let unavailable = true;
    stubHttpOverride(fetchSpy, url => {
      if (url.endsWith("/im/v1/conversations/c1") && unavailable) {
        return jsonResponse({ detail: "temporary failure" }, { status: 503 });
      }
    });
    renderAtRoute("/chat/c1", new QueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not load this conversation/i);
    expect(alert).not.toHaveTextContent(/Conversation unavailable/i);
    expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument();
    const retry = within(alert).getByRole("button", { name: "Retry" });
    unavailable = false;
    await userEvent.click(retry);
    expect(await screen.findByText("Hi Planner")).toBeInTheDocument();
  });

  it("keeps loaded messages and unsent draft visible when stream recovery hits a transient detail error, then catches up on next recovery", async () => {
    let unavailable = false;
    let recovered = false;
    stubHttpOverride(fetchSpy, url => {
      if (url.endsWith("/im/v1/conversations/c1") && unavailable) {
        return jsonResponse({ detail: "temporary failure" }, { status: 503 });
      }
      if (url.includes("/im/v1/conversations/c1/messages?") && recovered) {
        return jsonResponse({
          items: [
            ...FIXTURES.messagesC1.map(message => ({ type: "message", message })),
            { type: "message", message: historyMessage("m-recovered", 99, "Caught up after recovery") },
          ],
          next_before_message_id: null,
        });
      }
    });
    renderAtRoute("/chat/c1", new QueryClient());
    expect(await screen.findByText("Hi Planner")).toBeInTheDocument();
    const composer = getChatComposer();
    await userEvent.type(composer, "Keep this draft safe");

    unavailable = true;
    await act(async () => { await capturedResyncHandler!(); });
    expect(screen.getByText("Hi Planner")).toBeVisible();
    expect(readComposerSnapshot(getChatComposer()).draft).toBe("Keep this draft safe");
    expect(screen.queryByText("Conversation unavailable")).not.toBeInTheDocument();

    // Recovery must not wedge membershipReady=false; next recovery catches up new messages automatically.
    unavailable = false;
    recovered = true;
    await act(async () => { await capturedResyncHandler!(); });
    expect(await screen.findByText("Caught up after recovery")).toBeVisible();
    expect(readComposerSnapshot(getChatComposer()).draft).toBe("Keep this draft safe");
  });

  it.each(['active', 'unavailable'])('opens the existing Agent configuration directly for an already-created %s PA', async (status) => {
    stubHttpOverride(fetchSpy, url => {
      if (url.endsWith('/im/v1/personal-agent')) return jsonResponse({binding:{binding_id:'pa',agent_id:'a-planner',owner_id:'u-self',owner_user_id:'u-self',node_id:'node-prod',node_epoch:1,conversation_id:'c1',display_name:'Planner',status},creation:null,policy:{revision:1,excluded_conversation_ids:[]}});
      if (url.endsWith('/im/v1/personal-agent/incidents')) return jsonResponse({items:[]});
    });
    renderAtRoute('/chat/c1');
    await screen.findByText('Hi Planner');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name:/Conversation menu/i}));
    await user.click(screen.getByRole('menuitem', {name:/Agent configuration/i}));
    expect(await screen.findByRole('heading', {name:'Planner configuration'})).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("protects PA starter drafts on Escape, concurrent edits and lost write access before explicit replacement", async () => {
    let writable = true;
    const requests = stubHttpOverride(fetchSpy, url => {
      if (url.endsWith("/im/v1/personal-agent")) return jsonResponse({
        binding: {binding_id:'pa',agent_id:'a-planner',owner_id:'u-self',owner_user_id:'u-self',node_id:'node-prod',node_epoch:1,conversation_id:'c1',display_name:'Planner',status:'active'},
        policy: {revision:1,excluded_conversation_ids:[]},
      });
      if (url.endsWith("/im/v1/conversations/c1")) return jsonResponse({ ...FIXTURES.conversations[0], can_write: writable });
    });
    const store = composerStoreFor('u-self');
    const snapshot = { ...EMPTY_COMPOSER_SNAPSHOT, uploads: [{ id: 'a', file: new File(['doc'], 'a.pdf'), status: 'uploading' as const }] };
    store.set('c1', snapshot);
    renderAtRoute('/chat');
    const starter = await screen.findByRole('button', { name: /Plan the week ahead/ });
    async function requestReplacement() {
      await waitFor(() => expect(starter).toBeEnabled());
      fireEvent.click(starter);
      return within(await screen.findByRole('dialog')).getByRole('button', { name: 'Replace draft' });
    }
    await requestReplacement();
    await userEvent.keyboard('{Escape}');
    expect(store.get('c1')).toEqual(snapshot);
    const replace = await requestReplacement();
    const newer = { ...snapshot, draft: 'A newer draft' };
    store.set('c1', newer);
    fireEvent.click(replace);
    await waitFor(() => expect(starter).toBeEnabled());
    expect(store.get('c1')).toEqual(newer);
    const revoked = await requestReplacement();
    writable = false;
    fireEvent.click(revoked);
    await waitFor(() => expect(starter).toBeEnabled());
    expect(store.get('c1')).toEqual(newer);
    writable = true;
    fireEvent.click(await requestReplacement());
    await waitFor(() => expect(readComposerSnapshot(getChatComposer()).draft).toMatch(/^Help me plan/));
    expect(store.get('c1')?.uploads).toEqual([]);
    expect(requests.mock.calls.some(([url,init]) => String(url).endsWith('/messages') && init?.method === 'POST')).toBe(false);
  });

  it.each(['c1','c2'])('adopts edited text into %s with access checks, explicit replacement and no send', async target => {
    let privateState: Record<string,unknown>={'$reply':'Saved reply'};
    let revision=1;
    let writable=false;
    let checkingDestination=false;
    const upload = deferredResponse();
    const card={...FIXTURES.messagesC1[0],id:'reply-card',sender:{type:'agent',id:'a-planner',display_name:'Planner'},sender_user_id:'user-uuid-planner',sender_type:'agent',content:'Suggested reply',
      interactive:{format:'openui',catalog_version:'nano-iui-1',source:`$reply = "Initial reply"\nroot = Col([TextArea($reply, null, "Reply draft"), Button("Adopt", @ComposeMessage("${target}", $reply))])`}};
    const customFetch=stubHttpOverride(fetchSpy, (url, init) => {
      if (url.includes('/im/v1/uploads') && init?.method === 'POST') return upload.promise;
      if(url.endsWith('/im/v1/personal-agent'))return jsonResponse({binding:{binding_id:'pa',agent_id:'a-planner',owner_id:'u-self',owner_user_id:'u-self',node_id:'node-prod',node_epoch:1,conversation_id:'c1',display_name:'Planner',status:'active'},policy:{revision:1,excluded_conversation_ids:[]}});
      if(url.endsWith('/im/v1/personal-agent/incidents'))return jsonResponse({items:[]});
      if(url.endsWith('/interaction-state')){
        if(init?.method==='PUT'){privateState=JSON.parse(String(init.body)).state;revision++;}
        return jsonResponse({draft_revision:revision,state:privateState,submission_message_id:null,can_interact:true});
      }
      if(url.includes('/conversations/c1/messages')&&(!init?.method||init.method==='GET'))return jsonResponse({items:[{type:'message',message:card}],next_before_message_id:null});
      if(url.endsWith("/im/v1/conversations/c1") && !checkingDestination) {
        return jsonResponse({...FIXTURES.conversations.find(c=>c.id==="c1"),can_write:true});
      }
      if(url.endsWith(`/im/v1/conversations/${target}`)) return jsonResponse({...FIXTURES.conversations.find(c=>c.id===target),can_write:writable});
    });
    const original = 'Existing reply';
    const draftEmojis = target === 'c2'
      ? [{ id: 'smile', token: '[微笑]', start: original.length, end: original.length + 1 }]
      : [];
    const draft = draftEmojis.length ? original + '\u3000' : original;
    composerStoreFor('u-self').set(target,{...EMPTY_COMPOSER_SNAPSHOT,draft,draftEmojis,pending:[{url:'/old.png',file_name:'old.png'}]});
    const dialog = () => screen.findByRole('dialog', { name: 'Replace unsent content?' });
    const view=renderAtRoute('/chat/c1');
    try {
      const field=await screen.findByPlaceholderText('Reply draft', {}, {timeout:10000});
      await waitFor(()=>expect(field).toHaveValue('Saved reply'));
      fireEvent.change(field,{target:{value:'Edited reply'}});
      if(target==='c1') setComposerText(getChatComposer(),'Existing reply');
      if (target === 'c1') {
        pasteImages(getChatComposer(), ['late.png']);
        await waitFor(() => expect(customFetch.sent.some(call => call.url.includes('/im/v1/uploads'))).toBe(true));
      }
      checkingDestination=true;
      fireEvent.click(screen.getByRole('button',{name:'Adopt'}));
      await screen.findByRole('alert');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(field).toHaveValue('Edited reply');
      writable=true;
      fireEvent.click(screen.getByRole('button',{name:'Adopt'}));
      const prompt = await dialog();
      expect(prompt).toHaveTextContent(target === 'c1' ? 'Planner' : 'Research Squad');
      const cancel = within(prompt).getByRole('button', { name: 'Cancel' });
      expect(cancel).toHaveFocus();
      fireEvent.click(cancel);
      await waitFor(() => expect(screen.getByRole('button', {name:'Adopt'})).toBeEnabled());
      expect(composerStoreFor('u-self').get(target)?.pending).toEqual([{url:'/old.png',file_name:'old.png'}]);
      expect(screen.getByRole('heading',{name:'Planner'})).toBeInTheDocument();
      expect(field).toHaveValue('Edited reply');
      expect(composerStoreFor('u-self').get(target)?.draft).toBe(draft);
      expect(composerStoreFor('u-self').get(target)?.draftEmojis).toEqual(draftEmojis);
      expect(privateState['$reply']).toBe('Edited reply');
      fireEvent.click(screen.getByRole('button',{name:'Adopt'}));
      fireEvent.click(within(await dialog()).getByRole('button', { name: 'Replace draft' }));
      await screen.findByRole('heading',{name:target==='c1'?'Planner':'Research Squad'});
      await waitFor(()=>expect(readComposerSnapshot(getChatComposer()).draft).toBe('Edited reply'));
      if (target === 'c1') {
        await act(async () => {
          upload.resolve(jsonResponse({url:'http://im.local/im/uploads/late.png',file_name:'late.png',content_type:'image/png'}, {status:201}));
          await upload.promise;
        });
        expect(composerStoreFor('u-self').get(target)?.uploads).toEqual([]);
      }
      expect(composerStoreFor('u-self').get(target)?.pending).toEqual([]);
      expect(composerStoreFor('u-self').get(target)?.draftEmojis).toEqual([]);
      expect(customFetch.mock.calls.filter(([input,init])=>String(input).endsWith('/messages')&&init?.method==='POST')).toEqual([]);
      if(target!=='c1') fireEvent.click(screen.getByRole('button',{name:/Planner.*Personal assistant/}));
      await waitFor(()=>expect(screen.getByPlaceholderText('Reply draft')).toHaveValue('Edited reply'));
      const adopted = composerStoreFor('u-self').get(target);
      const adopt = screen.getByRole('button',{name:'Adopt'});
      adopt.focus();
      fireEvent.click(adopt);
      await waitFor(() => expect(getChatComposer()).toHaveFocus());
      expect(composerStoreFor('u-self').get(target)).toBe(adopted);
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {view.unmount();}
  }, 15000);

  it("renders the conversation list and the active conversation messages", async () => {
    renderAtRoute("/chat/c1");
    const sidebar = document.querySelector(".chat-sidebar") as HTMLElement;
    expect(await within(sidebar).findByRole("button", { name: /Planner/ })).toBeInTheDocument();
    expect(await screen.findByText("Hi Planner")).toBeInTheDocument();
    // Header title rendered too:
    expect(screen.getByRole("heading", { name: "Planner" })).toBeInTheDocument();
  });

  it("refreshes slash candidates after a saved Workflow and selectable-model profile change", async () => {
    const user = userEvent.setup();
    let workflowEnabled = false;
    fetchSpy = mockFetch({
      dynamicAgentState: () => ({
        profileVersion: workflowEnabled ? 2 : 1,
        toolAllowlist: workflowEnabled ? ["skill", "Workflow"] : ["skill"],
        commands: workflowEnabled
          ? [
              {
                name: "effort",
                description: "Set session reasoning effort: low, medium, high, max",
              },
              { name: "workflows", description: "Inspect and control Workflow runs" },
            ]
          : [],
      }),
    });
    vi.stubGlobal("fetch", fetchSpy);
    const queryClient = createTestQueryClient();

    renderAtRoute("/chat/c1", queryClient);
    await screen.findByRole("heading", { name: "Planner" });
    await waitFor(() => {
      expect(
        queryClient.getQueryData(["chat", "slash-candidates", "u-self", "c1"]),
      ).toMatchObject({ commands: [] });
    });

    const composer = screen.getByRole("textbox");
    await user.type(composer, "/");
    expect(screen.queryByText("/workflows")).not.toBeInTheDocument();
    expect(screen.queryByText("/effort")).not.toBeInTheDocument();

    workflowEnabled = true;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["chat", "slash-candidates"],
      });
    });

    expect(await screen.findByText("/workflows")).toBeInTheDocument();
    expect(screen.getByText("/effort")).toBeInTheDocument();
    expect(
      screen.getByText("Set session reasoning effort: low, medium, high, max"),
    ).toBeInTheDocument();
    await user.click(screen.getByText("/workflows"));
    expect(readComposerSnapshot(composer).draft).toBe("/workflows ");
  });

  it("renders cached route history after client-side navigation without requiring refresh", async () => {
    const queryClient = createTestQueryClient({ queries: { staleTime: Infinity } });
    queryClient.setQueryData(["chat", "conversations"], FIXTURES.conversations);
    queryClient.setQueryData(["chat", "messages", "c1"], {
      items: messageRows(FIXTURES.messagesC1),
      next_before_message_id: null
    });

    renderAtRoute("/chat/c1", queryClient);

    expect(await screen.findByText("Hi Planner")).toBeInTheDocument();
  });

  it.each(["continuous", "socket loss", "offline then online"])("handles previously read messages during revalidation (%s)", async connection => {
    const detail = deferredResponse();
    const baseFetch = fetchSpy;
    let hold = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (hold && String(input).endsWith("/conversations/c1")) return (await detail.promise).clone();
      return baseFetch(input, init);
    });
    renderAtRoute("/chat/c2");
    await screen.findByText("No messages yet");
    const planner = () => screen.getByRole("button", {name: /Planner/});
    await userEvent.click(planner());
    await screen.findByText("Hi Planner");
    await userEvent.click(screen.getByRole("button", {name: /Research Squad/}));
    await screen.findByText("No messages yet");
    if (connection === "offline then online") act(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    if (connection === "socket loss") act(() => {
      for (const subscriber of streamSubscribers) subscriber.onReadContinuity?.(null);
    });
    hold = true;
    await userEvent.click(planner());
    // Previously loaded messages stay visible while revalidating in the background;
    // explicit server revocation (404) closes and retires the conversation immediately.
    expect(await screen.findByText("Hi Planner")).toBeVisible();
    await act(async () => detail.resolve(jsonResponse({detail:"access revoked"}, {status: 404})));
    await waitFor(() => expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument());
    expect(await screen.findByText("This conversation is no longer accessible.")).toBeVisible();
  });

  it.each(["before leaving", "while away"])("removes a message discarded %s from the cached return page", async phase => {
    const client = createTestQueryClient();
    renderAtRoute("/chat/c1", client);
    await screen.findByText("Hi Planner");
    const discard = () => act(() => emitSharedChatEvent({
      type: "message.discarded", conversation_id: "c1", message_id: "m1", reason: "empty_visible_reply"
    }));
    if (phase === "before leaving") discard();
    await userEvent.click(screen.getByRole("button", {name: /Research Squad/}));
    await screen.findByText("No messages yet");
    if (phase === "while away") discard();
    const page = client.getQueryData<import("./chat-api").ListMessagesResult>(["chat", "messages", "c1"]);
    expect(page?.items.some(item => item.type === "message" && item.message.id === "m1")).toBe(false);
  });

  it("refreshes history on a quick return within the workspace query freshness window", async () => {
    const baseFetch = fetchSpy;
    let latest = "Before switching";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/conversations/c1/messages?")) {
        return jsonResponse({items: [{type: "message", message: historyMessage(latest, 1, latest)}], next_before_message_id: null});
      }
      return baseFetch(input, init);
    });
    const client = new QueryClient({defaultOptions: {queries: {staleTime: 5_000, retry: false}}});
    renderAtRoute("/chat/c1", client);
    await screen.findByText(latest);
    await userEvent.click(screen.getByRole("button", {name: /Research Squad/}));
    await screen.findByText("No messages yet");
    latest = "Arrived while away";
    await userEvent.click(screen.getByRole("button", {name: /Planner/}));
    expect(await screen.findByText(latest)).toBeVisible();
  });

  it("merges typed REST boundaries and live agent.config.changed events into the active timeline", async () => {
    const baseFetch = mockFetch();
    stubHistoryGet("c1", () => jsonResponse({ items: [
      {
        type: "agent_config_changed",
        id: "rest-config-boundary",
        conversation_id: "c1",
        agent_id: "a-planner",
        before_message_id: "m1",
        applied_at: "2026-05-01T00:00:00Z"
      },
      { type: "message", message: FIXTURES.messagesC1[0] }
    ], next_before_message_id: null }), baseFetch);

    renderAtRoute("/chat/c1");
    const anchor = await screen.findByText("Hi Planner");
    await waitFor(() => expect(screen.getAllByRole("separator", { name: "Agent 配置已更新" })).toHaveLength(1));
    expect(screen.getByRole("separator", { name: "Agent 配置已更新" }).compareDocumentPosition(anchor)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    act(() => {
      emitSharedChatEvent({
        type: "agent.config.changed",
        id: "live-config-boundary",
        conversation_id: "c1",
        agent_id: "a-planner",
        before_message_id: "m1",
        applied_at: "2026-05-01T00:00:01Z"
      }, 501);
    });

    await waitFor(() => expect(screen.getAllByRole("separator", { name: "Agent 配置已更新" })).toHaveLength(2));
    expect(screen.getAllByRole("separator", { name: "Agent 配置已更新" }).at(-1)!.compareDocumentPosition(anchor)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("does not carry a prior conversation boundary into a reset for another conversation", async () => {
    fetchSpy = stubHttpOverride(mockFetch(), (url, init) => {
      if (/\/im\/v1\/conversations\/c1\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        return jsonResponse({
          items: [
            {
              type: "agent_config_changed",
              id: "c1-config-boundary",
              conversation_id: "c1",
              agent_id: "a-planner",
              before_message_id: "m1",
              applied_at: "2026-05-01T00:00:00Z"
            },
            { type: "message", message: FIXTURES.messagesC1[0] }
          ],
          next_before_message_id: null
        });
      }
      if (/\/im\/v1\/conversations\/c2\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        return jsonResponse({
          // Deliberately shares the opaque anchor id: this makes an accidentally
          // retained c1 boundary visible instead of merely leaving it latent.
          items: [{ type: "message", message: { ...FIXTURES.messagesC1[0], conversation_id: "c2", content: "c2 anchor" } }],
          next_before_message_id: null
        });
      }
    });

    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByRole("separator", { name: "Agent 配置已更新" });
    await user.click(screen.getByRole("button", { name: /Research Squad/ }));

    expect(await screen.findByText("c2 anchor")).toBeInTheDocument();
    expect(screen.queryByRole("separator", { name: "Agent 配置已更新" })).not.toBeInTheDocument();
  });

  it("hides skill distillation in both menus while exposing regular sidebar quick actions", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat");
    const row = await screen.findByRole("button", { name: /Planner/ });
    expect(fireEvent.contextMenu(row)).toBe(false);
    expect(screen.getByRole("menuitem", { name: /Pin|置顶/ })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: /Mute|静音/ })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Distill to skill" })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    const trigger = screen.getByRole("button", { name: "New conversation" });
    expect(trigger.title).not.toContain("Generate skill");
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Generate skill" })).toBeNull();
  });

  function renderWithLegacyDistillation() {
    const entry = vi.spyOn(distillSelection, "DISTILL_ENTRY_ENABLED", "get").mockReturnValue(true);
    onTestFinished(() => entry.mockRestore());
    renderAtRoute("/chat");
  }

  it("prefills the distiller skill prompt for a single-source conversation", async () => {
    const user = userEvent.setup();
    renderWithLegacyDistillation();
    const plannerRow = await screen.findByRole("button", { name: /Planner/ });
    fireEvent.contextMenu(plannerRow);

    await user.click(await screen.findByRole("menuitem", { name: "Distill to skill" }));
    expect(screen.getByRole("checkbox", { name: /Planner/ })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    const composer = await screen.findByRole("textbox");
    await waitFor(() => expect(readComposerSnapshot(composer).draft).toContain("/skill:conversation-skill-distiller"));
    const draft = readComposerSnapshot(composer).draft;
    expect(draft).toContain("source_jsonl_paths:");
    expect(draft).toContain("  /gateway-owned/sessions/session.jsonl");
    expect(draft).toContain("execution_agent_id: a-planner");
    expect(draft).toContain("target_scope: agent");
    const distillRequest = fetchSpy.sent.find(
      (request) => request.url.endsWith("/im/v1/conversations/distill-prompt")
    );
    expect(distillRequest).toBeDefined();
    expect(JSON.parse(String(distillRequest!.init!.body))).toEqual({
      sources: [{ conversation_id: "c1", source_agent_id: "a-planner" }],
      execution_agent_id: "a-planner",
      target_scope: "agent",
    });
  });

  it("does not preselect an ineligible source conversation from the right-click entry and shows a recoverable notice", async () => {
    const user = userEvent.setup();
    renderWithLegacyDistillation();
    const missingTranscriptRow = await screen.findByRole("button", { name: /Empty Group/ });
    fireEvent.contextMenu(missingTranscriptRow);

    await user.click(await screen.findByRole("menuitem", { name: "Distill to skill" }));

    const checkbox = await screen.findByRole("checkbox", { name: /Empty Group/ }) as HTMLInputElement;
    expect(checkbox).toBeDisabled();
    expect(checkbox.checked).toBe(false);
    expect(screen.getByRole("button", { name: "Distill to skill" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Select at least one finished conversation on one Gateway.",
    );
  });

  it("keeps a second Gateway source unavailable while an execution agent can be chosen on the selected Gateway", async () => {
    const user = userEvent.setup();
    renderWithLegacyDistillation();
    await screen.findByRole("button", { name: /Planner/ });
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));

    await user.click(screen.getByRole("checkbox", { name: /Planner/ }));
    const crossGateway = screen.getByRole("checkbox", { name: /Research Squad/ }) as HTMLInputElement;
    expect(crossGateway).toBeDisabled();
    expect(screen.getByText("Different Gateway")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));

    expect(screen.getByText("Execution agent")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /Reviewer/ }));
    await user.click(screen.getByRole("radio", { name: "Global" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    const composer = await screen.findByRole("textbox");
    await waitFor(() => expect(readComposerSnapshot(composer).draft).toContain("execution_agent_id: a-reviewer"));
    const draft = readComposerSnapshot(composer).draft;
    expect(draft).toContain("target_scope: global");
    expect(draft).toContain("  /gateway-owned/sessions/session.jsonl");
  });

  it("does not prefill the distiller command when the execution agent cannot see the skill", async () => {
    const user = userEvent.setup();
    fetchSpy = mockFetch({ distillerVisible: false });
    vi.stubGlobal("fetch", fetchSpy);

    renderWithLegacyDistillation();
    await screen.findByRole("button", { name: /Planner/ });
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));
    await user.click(screen.getByRole("checkbox", { name: /Planner/ }));
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    expect(await screen.findByText(/Enable conversation-skill-distiller/)).toBeInTheDocument();
    const postedConversation = fetchSpy.sent.find(
      (r) => r.url.endsWith("/im/v1/conversations") && r.init?.method === "POST"
    );
    expect(postedConversation).toBeUndefined();
  });

  it("does not prefill distillation when the execution agent disables conversation-skill-distiller", async () => {
    const user = userEvent.setup();
    fetchSpy = mockFetch({ disabledSkills: ["conversation-skill-distiller"] });
    vi.stubGlobal("fetch", fetchSpy);

    renderWithLegacyDistillation();
    await screen.findByRole("button", { name: /Planner/ });
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));
    await user.click(screen.getByRole("checkbox", { name: /Planner/ }));
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    expect(await screen.findByText(/Enable conversation-skill-distiller/)).toBeInTheDocument();
    const request = fetchSpy.sent.find(
      (item) => item.url.endsWith("/im/v1/conversations/distill-prompt") && item.init?.method === "POST"
    );
    expect(request).toBeUndefined();
    const composer = document.querySelector<HTMLElement>(".chat-pane-composer [role='textbox']");
    if (composer) {
      expect(readComposerSnapshot(composer).draft).not.toContain("conversation-skill-distiller");
    }
  });

  it("does not create the distill conversation when the execution agent lacks skill", async () => {
    const user = userEvent.setup();
    fetchSpy = mockFetch({ toolAllowlist: ["read"] });
    vi.stubGlobal("fetch", fetchSpy);

    renderWithLegacyDistillation();
    await screen.findByRole("button", { name: /Planner/ });
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));
    await user.click(screen.getByRole("checkbox", { name: /Planner/ }));
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    expect(await screen.findByText(/Enable skill/)).toBeInTheDocument();
    const postedConversation = fetchSpy.sent.find(
      (r) => r.url.endsWith("/im/v1/conversations") && r.init?.method === "POST"
    );
    expect(postedConversation).toBeUndefined();
  });

  it("does not create the distill conversation when the execution agent has no tools", async () => {
    const user = userEvent.setup();
    fetchSpy = mockFetch({ toolAllowlist: [] });
    vi.stubGlobal("fetch", fetchSpy);

    renderWithLegacyDistillation();
    await screen.findByRole("button", { name: /Planner/ });
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));
    await user.click(screen.getByRole("checkbox", { name: /Planner/ }));
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    expect(await screen.findByText(/Enable skill/)).toBeInTheDocument();
    const postedConversation = fetchSpy.sent.find(
      (r) => r.url.endsWith("/im/v1/conversations") && r.init?.method === "POST"
    );
    expect(postedConversation).toBeUndefined();
  });

  it("keeps the dialog open without creating a chat when Gateway prompt resolution fails", async () => {
    const user = userEvent.setup();
    fetchSpy = mockFetch({ distillPromptError: "source session file is unavailable" });
    vi.stubGlobal("fetch", fetchSpy);

    renderWithLegacyDistillation();
    await screen.findByRole("button", { name: /Planner/ });
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("menuitem", { name: "Generate skill" }));
    await user.click(screen.getByRole("checkbox", { name: /Planner/ }));
    await user.click(screen.getByRole("button", { name: "Distill to skill" }));
    await user.click(screen.getByRole("button", { name: "Start distillation" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not prepare the selected chats.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("createDistillPrompt");
    expect(screen.getByRole("heading", { name: "Distill conversations" })).toBeInTheDocument();
    const postedConversation = fetchSpy.sent.find(
      (request) => request.url.endsWith("/im/v1/conversations") && request.init?.method === "POST"
    );
    expect(postedConversation).toBeUndefined();
  });

  // bugfix-442: 侧边栏会话列表必须随实时消息流 + 读消息刷新，否则未读角标 /
  // preview / 时间 / 排序停在加载时的快照。两条 regression 分别锁住两个触发点。
  function conversationGetCount(spy: ReturnType<typeof mockFetch>): number {
    const sent = spy.sent;
    return sent.filter(
      (s) =>
        s.url.endsWith("/im/v1/conversations") &&
        (!s.init || s.init.method === undefined || s.init.method === "GET")
    ).length;
  }

  it("re-fetches conversations when a message event arrives (unread/preview/order update)", async () => {
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    // 用户维流由 page 订阅，mock 把它的 onEvent 捕到 capturedStatusHandler。
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());
    const before = conversationGetCount(fetchSpy);
    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c2",
          message_id: "m-incoming",
          sender_user_id: "agent:a-planner",
          sender_type: "agent",
          content: "新消息到达",
          created_at: "2026-05-01T00:01:00Z"
        },
        eventId: 42
      });
    });
    await waitFor(() => expect(conversationGetCount(fetchSpy)).toBeGreaterThan(before));
  });

  // Fix A: canonical dotted name message.created（agent 回复触发的事件）必须和
  // message.sent 一样驱动侧边栏刷新。修前只匹配下划线 message_created (legacy alias)，
  // 点号版本被遗漏 → agent 回复不触发 unread/preview 更新。
  it("re-fetches conversations when a message.created (canonical dotted) event arrives", async () => {
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());
    const before = conversationGetCount(fetchSpy);
    act(() => {
      capturedStatusHandler!({
        eventType: "message.created",
        payload: {
          conversation_id: "c2",
          message_id: "m-agent-reply",
          sender_user_id: "user-uuid-planner",
          sender_type: "agent",
          content: "agent 回复",
          tool_calls: [],
          token_usage: null,
          delivery_status: "completed",
          created_at: "2026-05-01T00:01:00Z"
        },
        eventId: 43
      });
    });
    await waitFor(() => expect(conversationGetCount(fetchSpy)).toBeGreaterThan(before));
  });

  it("resumes live replies while the node command catalog is still loading", async () => {
    const commands = deferredResponse();
    const requestCommands = vi.fn(() => commands.promise);
    const contacts = deferredResponse();
    const refreshContacts = vi.fn(() => contacts.promise);
    let reconnecting = false;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/commands")) return requestCommands();
      if (reconnecting && String(input).includes("/im/v1/contacts?")) return refreshContacts();
      return fetchSpy(input, init);
    });
    renderAtRoute("/chat/c1", undefined, RecoveringChat);
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(requestCommands).toHaveBeenCalled());

    // The shared user stream waits for subscribers to finish recovery before replay.
    const resumed = vi.fn();
    try {
      reconnecting = true;
      await act(async () => { void capturedResyncHandler!().then(resumed); });
      await waitFor(() => expect(refreshContacts).toHaveBeenCalled());
      await screen.findByRole("heading", {name: "Planner"});
      await act(async () => contacts.resolve(jsonResponse({items: [], next_cursor: null})));
      await waitFor(() => expect(resumed).toHaveBeenCalled());
      act(() => emitSharedChatEvent({type: "message.created", conversation_id: "c1",
        message_id: "m-first-reply", sender_user_id: "user-uuid-planner", sender_type: "agent",
        content: "First live reply", tool_calls: [], token_usage: null, delivery_status: "completed", created_at: "2026-05-01T00:01:30Z"}));
      expect(await screen.findByText("First live reply")).toBeInTheDocument();
    } finally {
      await act(async () => commands.resolve(jsonResponse({items: []})));
    }
  });

  it("renders a same-conversation message.created event from the shared user stream in the open chat", async () => {
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    act(() => {
      capturedStatusHandler!({
        eventType: "message.created",
        payload: {
          conversation_id: "c1",
          message_id: "m-shared-live",
          sender_user_id: "user-uuid-planner",
          sender_type: "agent",
          content: "shared stream live reply",
          tool_calls: [],
          token_usage: null,
          delivery_status: "completed",
          created_at: "2026-05-01T00:01:30Z"
        },
        eventId: 44
      });
    });

    await waitFor(() => expect(screen.getByText("shared stream live reply")).toBeInTheDocument());
  });

  it("refreshes the active pane when a same-conversation message.sent event updates the sidebar preview", async () => {
    let c1Messages = FIXTURES.messagesC1;
    stubHistoryGet("c1", () => historyPage(c1Messages));

    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    c1Messages = [
      ...FIXTURES.messagesC1,
      {
        id: "m-rest-live",
        conversation_id: "c1",
        sender: { type: "user", id: "u-other", display_name: "Other User" },
        sender_user_id: "u-other",
        sender_type: "user",
        content: "REST live update that refreshed the sidebar",
        permission_requests: [],
        attachments: [],
        delivery_status: "completed",
        created_at: "2026-05-01T00:02:00Z"
      }
    ];

    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "m-rest-live",
          sender_user_id: "u-other",
          sender_type: "user",
          sender: { type: "user", id: "u-other" },
          attachments: [],
          delivery_status: "sent",
          created_at: "2026-05-01T00:02:00Z"
        },
        eventId: 45
      });
    });

    await waitFor(() => {
      expect(screen.getByText("REST live update that refreshed the sidebar")).toBeInTheDocument();
    });
  });

  it("removes a same-conversation relay mirror when the refreshed history suppresses it", async () => {
    const syntheticRelayMirror = {
      id: "turn-1:relay:relay-dup-1",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "user-uuid-planner",
      sender_type: "agent",
      content: "synthetic relay mirror that should disappear",
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-05-01T00:00:02Z",
      permission_requests: []
    };
    const realAgentMessage = {
      id: "real-agent-1",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "user-uuid-planner",
      sender_type: "agent",
      content: "real agent row returned by refreshed history",
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-05-01T00:00:03Z",
      permission_requests: []
    };
    let c1Messages = [...FIXTURES.messagesC1, syntheticRelayMirror];
    stubHistoryGet("c1", () => historyPage(c1Messages));

    renderAtRoute("/chat/c1");
    await screen.findByText("synthetic relay mirror that should disappear");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    c1Messages = [...FIXTURES.messagesC1, realAgentMessage];
    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "real-agent-1",
          sender_user_id: "user-uuid-planner",
          sender_type: "agent",
          delivery_status: "completed",
          created_at: "2026-05-01T00:00:03Z"
        },
        eventId: 46
      });
    });

    await waitFor(() => {
      expect(screen.getByText("real agent row returned by refreshed history")).toBeInTheDocument();
      expect(screen.queryByText("synthetic relay mirror that should disappear")).not.toBeInTheDocument();
    });
  });

  it("clears pending live preserve ids after one history reset so later history can converge", async () => {
    let resolveRefetch!: () => void;
    let c1MessageRequestCount = 0;
    const racedHistoryMessages = FIXTURES.messagesC1.map((message) =>
      message.id === "m1" ? { ...message, content: "Hi Planner after raced reset" } : message
    );
    let c1MessagesResponse = () => Promise.resolve(historyPage(FIXTURES.messagesC1));
    stubHistoryGet("c1", () => {
      c1MessageRequestCount += 1;
      return c1MessagesResponse();
    });

    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    const pendingRefetchResolvers: Array<(response: Response) => void> = [];
    c1MessagesResponse = () => new Promise<Response>((resolve) => {
      pendingRefetchResolvers.push(resolve);
    });
    resolveRefetch = () => {
      for (const resolve of pendingRefetchResolvers.splice(0)) {
        resolve(historyPage(racedHistoryMessages));
      }
    };
    const requestCountBeforeRacedRefetch = c1MessageRequestCount;

    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "sidebar-refresh-1",
          sender_user_id: "u-other",
          sender_type: "user",
          sender: { type: "user", id: "u-other" },
          attachments: [],
          delivery_status: "sent",
          created_at: "2026-05-01T00:02:00Z"
        },
        eventId: 47
      });
    });
    await waitFor(() => expect(c1MessageRequestCount).toBeGreaterThan(requestCountBeforeRacedRefetch));

    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        message_id: "m-live-one-reset-only",
        sender_user_id: "user-uuid-planner",
        content: "live row gets one reset grace",
        created_at: "2026-05-01T00:03:00Z",
      }), 48);
    });

    await screen.findByText("live row gets one reset grace");

    act(() => resolveRefetch());
    await waitFor(() => {
      expect(screen.getByText("Hi Planner after raced reset")).toBeInTheDocument();
      expect(screen.getByText("live row gets one reset grace")).toBeInTheDocument();
    });

    c1MessagesResponse = () => Promise.resolve(historyPage(FIXTURES.messagesC1));
    const requestCountBeforeConvergingRefetch = c1MessageRequestCount;

    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "sidebar-refresh-2",
          sender_user_id: "u-other",
          sender_type: "user",
          sender: { type: "user", id: "u-other" },
          attachments: [],
          delivery_status: "sent",
          created_at: "2026-05-01T00:04:00Z"
        },
        eventId: 49
      });
    });

    await waitFor(() => expect(c1MessageRequestCount).toBeGreaterThan(requestCountBeforeConvergingRefetch));
    await waitFor(() => {
      expect(screen.queryByText("live row gets one reset grace")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Hi Planner")).toBeInTheDocument();
  });

  it("does not let an in-flight stale history response overwrite newer live state for the same message", async () => {
    const staleAgentMessage = {
      ...historyMessage("m-raced-existing", 3, ""),
      delivery_status: "running"
    };
    const initialItems = [...FIXTURES.messagesC1, staleAgentMessage];
    const staleItems = [
      ...FIXTURES.messagesC1.map((message) =>
        message.id === "m1" ? { ...message, content: "history response applied marker" } : message
      ),
      staleAgentMessage
    ];
    let resolveRaced!: (response: Response) => void;
    const readHistory = vi.fn<() => Response | Promise<Response>>(() => historyPage(initialItems));
    stubHistoryGet("c1", readHistory);

    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());
    readHistory.mockImplementation(() => new Promise<Response>((resolve) => { resolveRaced = resolve; }));
    const before = readHistory.mock.calls.length;
    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "trigger-refetch",
          sender_user_id: "u-other",
          sender_type: "user",
          attachments: [],
          delivery_status: "sent",
          created_at: "2026-05-01T00:05:00Z"
        },
        eventId: 60
      });
    });
    await waitFor(() => expect(readHistory.mock.calls.length).toBeGreaterThan(before));

    act(() => {
      emitSharedChatEvent({
        type: "message.delta",
        conversation_id: "c1",
        message_id: "m-raced-existing",
        delta_text: "live final content"
      }, 61);
      emitSharedChatEvent({
        type: "message.completed",
        conversation_id: "c1",
        message_id: "m-raced-existing",
        content: "live final content",
        token_usage: null,
        delivery_status: "completed"
      }, 62);
    });
    expect(await screen.findByText("live final content")).toBeInTheDocument();

    await act(async () => {
      resolveRaced(historyPage(staleItems));
      await Promise.resolve();
    });
    await screen.findByText("history response applied marker");
    expect(screen.getByText("live final content")).toBeInTheDocument();
  });

  it("does not let stale history resurrect a message discarded while the request was in flight", async () => {
    const discardedMessage = historyMessage("m-raced-discarded", 3, "discard this live bubble");
    const initialItems = [...FIXTURES.messagesC1, discardedMessage];
    const staleItems = [
      ...FIXTURES.messagesC1.map((message) =>
        message.id === "m1" ? { ...message, content: "discard race reset marker" } : message
      ),
      discardedMessage
    ];
    let resolveRaced!: (response: Response) => void;
    const readHistory = vi.fn<() => Response | Promise<Response>>(() => historyPage(initialItems));
    stubHistoryGet("c1", readHistory);

    renderAtRoute("/chat/c1");
    await screen.findByText("discard this live bubble");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());
    readHistory.mockImplementation(() => new Promise<Response>((resolve) => { resolveRaced = resolve; }));
    const before = readHistory.mock.calls.length;
    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "trigger-discard-refetch",
          sender_user_id: "u-other",
          sender_type: "user",
          attachments: [],
          delivery_status: "sent",
          created_at: "2026-05-01T00:06:00Z"
        },
        eventId: 63
      });
    });
    await waitFor(() => expect(readHistory.mock.calls.length).toBeGreaterThan(before));

    act(() => {
      emitSharedChatEvent({
        type: "message.discarded",
        conversation_id: "c1",
        message_id: "m-raced-discarded",
        reason: "empty_visible_reply"
      }, 64);
    });
    expect(screen.queryByText("discard this live bubble")).not.toBeInTheDocument();

    await act(async () => {
      resolveRaced(historyPage(staleItems));
      await Promise.resolve();
    });
    await screen.findByText("discard race reset marker");
    expect(screen.queryByText("discard this live bubble")).not.toBeInTheDocument();
  });

  it("keeps a successful optimistic send across an older in-flight history response", async () => {
    const staleItems = FIXTURES.messagesC1.map((message) =>
      message.id === "m1" ? { ...message, content: "optimistic race reset marker" } : message
    );
    const baseFetch = mockFetch();
    let resolveRaced!: (response: Response) => void;
    const readHistory = vi.fn<() => Response | Promise<Response>>(() => historyPage(FIXTURES.messagesC1));
    stubHistoryGet("c1", readHistory, baseFetch);

    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());
    readHistory.mockImplementation(() => new Promise<Response>((resolve) => { resolveRaced = resolve; }));
    const before = readHistory.mock.calls.length;
    act(() => {
      capturedStatusHandler!({
        eventType: "message.sent",
        payload: {
          conversation_id: "c1",
          message_id: "trigger-optimistic-refetch",
          sender_user_id: "u-other",
          sender_type: "user",
          attachments: [],
          delivery_status: "sent",
          created_at: "2026-05-01T00:07:00Z"
        },
        eventId: 65
      });
    });
    await waitFor(() => expect(readHistory.mock.calls.length).toBeGreaterThan(before));

    const user = userEvent.setup();
    const composer = screen.getByRole("textbox");
    await user.type(composer, "optimistic survives stale history");
    await user.click(screen.getByRole("button", { name: /Send/i }));
    await waitFor(() => {
      expect(screen.getByText("optimistic survives stale history", { selector: "span" })).toBeInTheDocument();
    });

    await act(async () => {
      resolveRaced(historyPage(staleItems));
      await Promise.resolve();
    });
    await screen.findByText("optimistic race reset marker");
    expect(screen.getByText("optimistic survives stale history",{selector:"span"})).toBeInTheDocument();
  });

  it("converges active messages, conversations, agents, and nodes after recovery", async () => {
    let recovered = false;
    fetchSpy = stubHttpOverride(mockFetch(), (url, init) => {
      if (url.endsWith("/im/v1/conversations/c1")) {
        const detail = FIXTURES.conversations.find(item => item.id === "c1");
        return jsonResponse(recovered ? { ...detail, title: "Recovered Planner" } : detail);
      }
      if (url.endsWith("/im/v1/conversations") && (!init || init.method === undefined || init.method === "GET")) {
        return jsonResponse({
          items: recovered
            ? FIXTURES.conversations.map((item) => (item.id === "c1" ? { ...item, title: "Recovered Planner" } : item))
            : FIXTURES.conversations
        });
      }
      if (/\/im\/v1\/conversations\/c1\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        return jsonResponse({
          items: messageRows(recovered
            ? [historyMessage("m-recovered", 1, "message restored from REST after recovery")]
            : FIXTURES.messagesC1),
          next_before_message_id: null
        });
      }
      if (url.includes("/im/v1/contacts?")) return jsonResponse({items:[{kind:"agent",user_id:"user-uuid-planner",agent_id:"a-planner",display_name:recovered ? "Recovered Agent":"Planner",owner_id:"u-self",node_name:recovered ? "recovered-node":"laptop-prod",status:recovered ? "offline":"online",work_mode:"single_thread"}],next_cursor:null});
      if (url.endsWith("/im/v1/agents")) {
        return jsonResponse([
          {
            agent_id: "a-planner",
            display_name: recovered ? "Recovered Agent" : "Planner",
            node_id: recovered ? "node-recovered" : "node-prod",
            user_id: "user-uuid-planner"
          }
        ]);
      }
      if (url.split("?")[0].endsWith("/im/v1/nodes")) {
        return jsonResponse([
          {
            node_id: recovered ? "node-recovered" : "node-prod",
            owner_id: "u-self",
            node_name: recovered ? "recovered-node" : "laptop-prod",
            status: recovered ? "offline" : "online",
            last_heartbeat_at: null,
            agent_count: 1,
            version: "1.0",
            relay_enabled: true,
            reporting_enabled: true,
            alias: null,
            last_error: null
          }
        ]);
      }
    });

    renderAtRoute("/chat/c1", undefined, RecoveringChat);
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedResyncHandler).not.toBeNull());
    expect(document.querySelector(".chat-pane-header [aria-label=online]")).not.toBeNull();
    const initialPortrait = document.querySelector(".chat-pane-header [data-avatar]")?.getAttribute("data-avatar");

    recovered = true;
    await act(async () => {
      await capturedResyncHandler!();
    });

    expect(await screen.findByText("message restored from REST after recovery")).toBeInTheDocument();
    expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument();
    expect((await screen.findAllByText("Recovered Planner")).length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector(".chat-pane-header [aria-label=offline]")).not.toBeNull();
    expect(document.querySelector(".chat-pane-header [data-avatar]")).toHaveAttribute("data-avatar", initialPortrait!);
  });

  it("re-fetches conversations after reading so the unread badge can clear", async () => {
    // 读消息走 mark_as_read=true 清零后端 unread；前端须重新拉会话列表角标才落地。
    // 没有这次刷新，/conversations 只会被 GET 一次（初次列表）。
    const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      renderAtRoute("/chat/c1");
      await screen.findByText("Hi Planner");
      await waitFor(() => expect(conversationGetCount(fetchSpy)).toBeGreaterThanOrEqual(2));
    } finally {
      focusSpy.mockRestore();
    }
  });

  it("renders an incoming agent message + delta + completion via the WS stream", async () => {
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        message_id: "m99",
        sender_user_id: "agent:a-planner",
        content: "",
        delivery_status: "running",
        created_at: "2026-05-01T00:00:10Z",
      }));
      emitSharedChatEvent({
        type: "message.delta",
        conversation_id: "c1",
        message_id: "m99",
        delta_text: "Hello "
      });
      emitSharedChatEvent({
        type: "message.delta",
        conversation_id: "c1",
        message_id: "m99",
        delta_text: "there"
      });
      emitSharedChatEvent({
        type: "message.completed",
        conversation_id: "c1",
        message_id: "m99",
        content: "Hello there",
        token_usage: { output: 12, context_used: 200, context_window: 200_000 }
      });
    });

    await waitFor(() => expect(screen.getByText(/Hello there/)).toBeInTheDocument());
  });

  // feat-414-M1: message.completed 带 elapsed_ms → 气泡 status 行显示耗时
  it("shows elapsed_ms in the bubble status row after message.completed", async () => {
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        message_id: "m-elapsed",
        sender_user_id: "agent:a-planner",
        content: "",
        delivery_status: "running",
        created_at: new Date(Date.now() - 5000).toISOString(),
      }));
      emitSharedChatEvent({
        type: "message.completed",
        conversation_id: "c1",
        message_id: "m-elapsed",
        content: "Done answer",
        token_usage: null,
        elapsed_ms: 3721,
      });
    });

    await waitFor(() => {
      const chip = screen.getByTestId("message-elapsed-m-elapsed");
      // formatDuration(3721) = "3.7s"
      expect(chip.textContent).toContain("3.7s");
    });
  });

  it("posts a new message and clears the composer", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    const composer = screen.getByRole("textbox");
    await user.type(composer, "hello");
    await user.click(screen.getByRole("button", { name: /Send/i }));
    await waitFor(() => {
      const sent = fetchSpy.sent;
      const posted = sent.find((r) => /messages$/.test(r.url) && r.init?.method === "POST");
      expect(posted).toBeDefined();
    });
    await waitFor(()=>expect(readComposerSnapshot(composer).draft).toBe(""));
  });

  it("drops an image into the composer, uploads it, and sends with attachments in the payload", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    const composer = screen.getByRole("textbox");
    const dropZone = composer.closest("[data-dragging]") as HTMLElement;
    expect(dropZone).toBeTruthy();

    const file = new File([new Uint8Array(8)], "dropped.png", { type: "image/png" });
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.drop(dropZone, {
      dataTransfer: { files: [file], items: [], types: ["Files"] }
    });

    const chipImg = await screen.findByRole("img", { name: "dropped.png" });
    expect(chipImg.getAttribute("src")).toMatch(/^blob:/);

    await user.type(composer, "see image");
    await user.click(screen.getByRole("button", { name: /Send/i }));

    await waitFor(() => {
      const sent = fetchSpy.sent;
      const posted = sent.find(
        (r) => /\/conversations\/c1\/messages$/.test(r.url) && r.init?.method === "POST"
      );
      expect(posted).toBeDefined();
      const body = JSON.parse(String(posted!.init!.body));
      expect(body.attachments).toEqual([
        {
          url: "http://im.local/im/uploads/dropped.png",
          content_type: "image/png",
          file_name: "dropped.png"
        }
      ]);
      expect(body.content).toBe("see image");
    });

    // composer + chip strip both reset after send. (M18 R9-3: the user's bubble
    // is now rendered optimistically with its attachments, so we scope this
    // assertion to the composer chip strip rather than the whole document.)
    await waitFor(()=>expect(readComposerSnapshot(composer).draft).toBe(""));
    const composerChipStrip = composer.closest("form")?.querySelector(".chat-composer-chip-strip");
    expect(composerChipStrip?.querySelector("img[alt='dropped.png']")).toBeFalsy();
  });

  it.each([
    {
      label: "capacity reached",
      locale: "en" as const,
      outcome: { status: 507, body: "capacity" },
      expected: "Uploads unavailable",
      dismiss: "Dismiss attachment error"
    },
    {
      label: "upload cooldown",
      locale: "zh" as const,
      outcome: { status: 429, body: "cooldown" },
      expected: "请稍后重试",
      dismiss: "关闭附件错误"
    },
    {
      label: "unsupported type",
      locale: "en" as const,
      outcome: { status: 415, body: "unsupported" },
      expected: "Unsupported format",
      dismiss: "Dismiss attachment error"
    },
    {
      label: "too large",
      locale: "en" as const,
      outcome: { status: 413, body: "too large" },
      expected: "File too large",
      dismiss: "Dismiss attachment error"
    },
    {
      label: "network or server failure",
      locale: "en" as const,
      outcome: { status: 503, body: "unavailable" },
      expected: "Upload failed",
      dismiss: "Dismiss attachment error"
    },
    {
      label: "unknown failure",
      locale: "en" as const,
      outcome: { error: new TypeError("unexpected fetch failure") },
      expected: "Upload failed",
      dismiss: "Dismiss attachment error"
    },
    {
      label: "localized Chinese feedback",
      locale: "zh" as const,
      outcome: { status: 415, body: "unsupported" },
      expected: "格式不支持",
      dismiss: "关闭附件错误"
    }
  ])("shows dismissible, localized attachment feedback for $label", async ({ locale, outcome, expected }) => {
    setLanguage(locale);
    fetchSpy = mockFetch({ uploadOutcomes: [outcome] });
    vi.stubGlobal("fetch", fetchSpy);
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    const composer = screen.getByRole("textbox");

    pasteImages(composer, ["rejected.png"]);

    const form = composer.closest("form") as HTMLElement;
    expect(await within(form).findByText(expected)).toBeInTheDocument();
    expect(within(form).getByRole("img", { name: "rejected.png" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(within(form).getByRole("button", { name: "Remove rejected.png" }));
    expect(within(form).queryByRole("img", { name: "rejected.png" })).not.toBeInTheDocument();
  });

  it("keeps every pasted preview in order when another upload fails", async () => {
    fetchSpy = mockFetch({ uploadOutcomes: [null, { status: 413 }, null] });
    vi.stubGlobal("fetch", fetchSpy);
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    const composer = screen.getByRole("textbox");
    const composerForm = composer.closest("form") as HTMLElement;

    pasteImages(composer, ["first-ok.png", "too-large.png", "last-ok.png"]);

    expect(await within(composerForm).findByText("File too large")).toBeInTheDocument();
    expect(within(composerForm).getAllByRole("img").map(image => image.getAttribute("alt"))).toEqual([
      "first-ok.png", "too-large.png", "last-ok.png"
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("blocks an incomplete attachment send and preserves its failure after sending text only", async () => {
    const user = userEvent.setup();
    const upload = deferredResponse();
    const send = deferredResponse();
    const fallbackFetch = mockFetch();
    fetchSpy = httpFixture((url, init, input) => {
      if (/\/im\/v1\/uploads/.test(url) && init?.method === "POST") return upload.promise;
      if (/\/im\/v1\/conversations\/c1\/messages$/.test(url) && init?.method === "POST") return send.promise;
      return fallbackFetch(input, init);
    }, "throw");
    vi.stubGlobal("fetch", fetchSpy);
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    const composer = screen.getByRole("textbox");

    pasteImages(composer, ["late-reject.png"]);
    await waitFor(() => {
      expect(fetchSpy.mock.calls.some(([input, init]) =>
        /\/im\/v1\/uploads/.test(input.toString()) && init?.method === "POST"
      )).toBe(true);
    });
    await user.type(composer, "send while upload is pending");
    expect(screen.getByRole("button", { name: /^Send$/i })).toBeDisabled();
    expect(fetchSpy.mock.calls.some(([input, init]) => /\/im\/v1\/conversations\/c1\/messages$/.test(input.toString()) && init?.method === "POST")).toBe(false);
    await act(async () => {
      upload.resolve(new Response("too large", { status: 413 }));
      await upload.promise;
    });
    expect(await screen.findByText("File too large")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send text only" }));
    await waitFor(() => expect(fetchSpy.mock.calls.some(([input, init]) => /\/im\/v1\/conversations\/c1\/messages$/.test(input.toString()) && init?.method === "POST")).toBe(true));

    await act(async () => {
      send.resolve(jsonResponse({
        id: "m-concurrent",
        conversation_id: "c1",
        sender: { type: "user", id: "u-self", display_name: "You" },
        sender_user_id: "u-self",
        sender_type: "user",
        content: "send while upload is pending",
        permission_requests: [],
        attachments: [],
        delivery_status: "sent",
        created_at: "2026-05-01T00:00:03Z"
      }));
      await send.promise;
    });
    await screen.findByText("send while upload is pending");

    expect(within(composer.closest("form")!).getByText("File too large")).toBeInTheDocument();
  });

  it("does not show a late attachment failure after switching conversations", async () => {
    const user = userEvent.setup();
    const upload = deferredResponse();
    const fallbackFetch = mockFetch();
    fetchSpy = httpFixture((url, init, input) => {
      if (/\/im\/v1\/uploads/.test(url) && init?.method === "POST") return upload.promise;
      return fallbackFetch(input, init);
    }, "throw");
    vi.stubGlobal("fetch", fetchSpy);
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    pasteImages(screen.getByRole("textbox"), ["late-from-planner.png"]);
    await waitFor(() => {
      expect(fetchSpy.mock.calls.some(([input, init]) =>
        /\/im\/v1\/uploads/.test(input.toString()) && init?.method === "POST"
      )).toBe(true);
    });
    await user.click(screen.getByRole("button", { name: /Research Squad/ }));
    await screen.findByRole("heading", { name: "Research Squad" });

    await act(async () => {
      upload.resolve(new Response("too large", { status: 413 }));
      await upload.promise;
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("clears only the background this browser confirmed when leaving a conversation", async () => {
    const user = userEvent.setup();
    // Hydrate this account first, as a mounted workspace does; a later hydration call must
    // then keep the watermark instead of resetting it.
    await loadWatermarks("u-self");
    // This device saved a card edit in c1 and is now switching away from it.
    noteDraftSaved("c1", "2026-05-01T00:00:05.000Z");
    await awaitWatermarkWrite();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    await user.click(screen.getByRole("button", { name: /Research Squad/ }));
    await screen.findByRole("heading", { name: "Research Squad" });

    await waitFor(() => {
      expect(fetchSpy.mock.calls.some(([input, init]) =>
        /\/im\/v1\/conversations\/c1\/interaction-background\/discard$/.test(input.toString()) && init?.method === "POST"
      )).toBe(true);
    });
    const discardCall = fetchSpy.mock.calls.find(([input]) =>
      /\/im\/v1\/conversations\/c1\/interaction-background\/discard$/.test(input.toString()))!;
    // The watermark is this device's own confirmed save time, so another device's later
    // unsent edit stays carryable.
    expect(JSON.parse(String((discardCall[1] as RequestInit).body))).toEqual({ through: "2026-05-01T00:00:05.000Z" });
    // A conversation this browser never saved in is never cleared: it cannot name what it
    // would erase, and a later re-entry must still be able to carry an edit.
    expect(fetchSpy.mock.calls.some(([input]) => /\/c2\/interaction-background\/discard$/.test(input.toString()))).toBe(false);
  });

  it("clears its confirmed background when mobile Back returns to the chat list", async () => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
    try {
      const user = userEvent.setup();
      await loadWatermarks("u-self");
      noteDraftSaved("c1", "2026-05-01T00:00:05.000Z");
      await awaitWatermarkWrite();
      renderAtRoute("/chat/c1");
      await user.click(await screen.findByRole("button", {name:"Back"}));
      await waitFor(() => expect(fetchSpy.mock.calls.some(([input, init]) =>
        /\/c1\/interaction-background\/discard$/.test(input.toString()) && init?.method === "POST"
      )).toBe(true));
    } finally { width.mockRestore(); }
  });

  it.each(["online", "visibilitychange"])("recovers private card saves and conflict refreshes on %s", async event => {
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    const flush = vi.fn(async () => ({updatedAt:"2026-05-01T00:00:05.000Z"}));
    const conflictFlush = vi.fn(async () => ({reason:"conflict" as const}));
    registerDraftHandle("c1", "transient", {flush});
    registerDraftHandle("c1", "conflict", {flush:conflictFlush});
    act(() => { noteDraftFailed("c1", "transient", "transient"); noteDraftFailed("c1", "conflict", "conflict"); });
    act(() => { (event === "online" ? window : document).dispatchEvent(new Event(event)); });
    await waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
    expect(conflictFlush).toHaveBeenCalledOnce();
  });

  it("R9-3: optimistically renders the user's bubble in the pane the instant the POST resolves", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    const composer = screen.getByRole("textbox");
    await user.type(composer, "Say hello briefly");
    await user.click(screen.getByRole("button", { name: /Send/i }));

    // The user-authored bubble should land in the main pane without waiting for
    // a WS replay (which historically only echoed via message.delta for the
    // agent reply, leaving the user-self bubble missing until refetch).
    await waitFor(() => {
      expect(screen.getByText("Say hello briefly")).toBeInTheDocument();
    });

    // A late echo for the same message id must not produce a duplicate bubble.
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());
    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        message_id: "m2",
        sender_user_id: "u-self",
        sender_type: "user",
        content: "Say hello briefly",
        created_at: "2026-05-01T00:00:02Z",
      }));
    });

    await waitFor(() => {
      const bubbles = screen.getAllByText("Say hello briefly");
      expect(bubbles).toHaveLength(1);
    });
  });

  it("refreshes one message through the shared node update and recovery sequence", async () => {
    let current = updateWaitCases[0];
    const content = "Keep this message";
    const read = vi.fn(() => historyPage([{...historyMessage("wait", 2, content), delivery_status: "pending", ...current.snapshot}]));
    stubHistoryGet("c1", read);
    renderAtRoute("/chat/c1");
    await screen.findByText(content);
    for (const [index, step] of updateWaitCases.entries()) {
      current = step;
      const reads = read.mock.calls.length;
      if (step.step === "reconnect") {
        await act(async () => { await capturedResyncHandler!(); });
      } else if (index) {
        act(() => emitSharedChatEvent({
          type: "node.update_wait_changed", conversation_id: "c1", message_id: "wait", ...step.snapshot
        }, 100 + index));
      }
      await waitFor(() => {
        if (index) expect(read.mock.calls.length).toBeGreaterThan(reads);
        const notices = new Set(updateWaitCases.flatMap(x => x.en ? [x.en] : []));
        for (const text of notices) {
          expect(screen.queryAllByText(text)).toHaveLength(text === step.en ? 1 : 0);
        }
        expect(screen.getAllByText(content)).toHaveLength(1);
      });
    }
  });

  it("keeps the update wait from POST when the message echo arrives first", async () => {
    let finishPost!: (response: Response) => void;
    let sentIdempotencyKey: string | undefined;
    fetchSpy = stubHttpOverride(mockFetch(), (url, init) => {
      if (/\/im\/v1\/conversations\/c1\/messages$/.test(url) && init?.method === "POST") {
        sentIdempotencyKey = new Headers(init?.headers).get("Idempotency-Key") ?? undefined;
        return new Promise<Response>((resolve) => { finishPost = resolve; });
      }
    });
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await user.type(screen.getByRole("textbox"), "Continue after update");
    await user.click(screen.getByRole("button", { name: /Send/i }));
    await waitFor(() => expect(finishPost).toBeTypeOf("function"));
    const message = {
      ...FIXTURES.messagesC1[0],
      id: "m2",
      content: "Continue after update",
      update_wait: "updating",
      client_idempotency_key: sentIdempotencyKey,
    };
    act(() => emitSharedChatEvent({
      type: "message.created", conversation_id: "c1", message_id: "m2",
      sender_user_id: "u-self", sender_type: "user", content: message.content,
      client_idempotency_key: sentIdempotencyKey,
      delivery_status: "sent", tool_calls: [], token_usage: null, created_at: message.created_at
    }));
    await screen.findByText(message.content, { selector: "span" });
    await act(async () => { finishPost(jsonResponse(message)); });
    expect(await screen.findByText("Waiting for node update")).toBeInTheDocument();
    await waitFor(()=>expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe(""));
    expect(screen.getAllByText(message.content,{selector:"span"})).toHaveLength(1);
  });

  it("R7-5: header shows the agent's avatar presence and a conversation menu that links to /settings/agents/<id>", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    // avatar presence with the agent's node name; status pill marks it online.
    await waitFor(() => expect(document.querySelector(".chat-pane-header [aria-label=online]")).not.toBeNull());

    // The conversation menu preserves navigation to the agent settings page.
    await user.click(screen.getByRole("button", { name: /Conversation menu/i }));
    await user.click(screen.getByRole("menuitem", { name: /Agent configuration/i }));
    await waitFor(() => {
      // The MemoryRouter test rig doesn't mount /settings; we just assert the
      // workspace stops rendering the chat title because navigate("/settings/...")
      // unmounted the route.
      expect(screen.queryByRole("heading", { name: "Planner" })).not.toBeInTheDocument();
    });
  });

  it("R8-2: WS message.created with sender_user_id UUID renders the agent display_name (Planner), not the UUID", async () => {
    renderAtRoute("/chat/c3");
    await screen.findByRole("heading", {name:"Empty Group"});
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        conversation_id: "c3",
        message_id: "m-live-1",
        sender_user_id: "user-uuid-planner",
        content: "live reply",
        delivery_status: "running",
        created_at: "2026-05-01T00:00:09Z",
      }));
    });

    await waitFor(() => expect(screen.getByText(/live reply/)).toBeInTheDocument());
    // Bubble meta line shows "Planner", not the raw UUID.
    const bubble = screen.getByText(/live reply/).closest(".chat-bubble");
    expect(bubble).not.toBeNull();
    expect(bubble!.textContent).toMatch(/Planner/);
    expect(bubble!.textContent).not.toMatch(/user-uuid-planner/);
  });

  it("clears the queued choice status when the Agent delivery receipt arrives", async () => {
    let delivered = false;
    stubHistoryGet("c1", () => historyPage([{
      ...FIXTURES.messagesC1[0], content:'', delivery_status:delivered?'completed':'pending',
      interaction_reply:{source_message_id:'card',source_summary:'行程',agent_id:'a-planner',state:{},fields:[{name:'mode',label:'方式',value:'bike',display_value:'骑行'}]},
    }]));
    renderAtRoute('/chat/c1');
    await screen.findByText(/Saved, waiting for Agent|已保存，等待 Agent 处理/);
    delivered=true;
    act(()=>emitSharedChatEvent({type:'relay.delivery_receipt',conversation_id:'c1',message_id:'m1',delivery_status:'accepted'}));
    await waitFor(()=>expect(screen.queryByText(/Saved, waiting for Agent|已保存，等待 Agent 处理/)).not.toBeInTheDocument());
    expect(screen.getByText('骑行')).toBeInTheDocument();
  });

  it("bugfix-405 R1: node.status_changed offline event updates avatar presence from online to offline without page refresh", async () => {
    // Page opens and initially shows the node as online (from initial fetch).
    renderAtRoute("/chat/c1");
    await waitFor(() => expect(document.querySelector(".chat-pane-header [aria-label=online]")).not.toBeNull());

    // SSE event: node goes offline. Page must update without a manual refresh.
    await waitFor(() => expect(capturedStatusHandler).not.toBeNull());
    act(() => {
      capturedStatusHandler!({
        eventType: "node.status_changed",
        payload: { node_id: "node-prod", status: "offline" }
      });
    });

    await waitFor(() => {
      expect(document.querySelector(".chat-pane-header [aria-label=offline]")).not.toBeNull();
    });
  });

  it("bugfix-405: agent.status_changed offline event resolves agent→node and patches nodes cache", async () => {
    // Page opens; node-prod starts online (default fixture).
    renderAtRoute("/chat/c1", undefined, RecoveringChat);
    await waitFor(() => expect(document.querySelector(".chat-pane-header [aria-label=online]")).not.toBeNull());

    // SSE event arrives for the agent rather than the node directly.
    // The fix must look up a-planner's node_id (node-prod) from the agents cache
    // and patch the nodes cache accordingly.
    await waitFor(() => expect(capturedStatusHandler).not.toBeNull());
    act(() => {
      capturedStatusHandler!({
        eventType: "agent.status_changed",
        payload: { agent_id: "a-planner", status: "offline" }
      });
    });

    await waitFor(() => {
      expect(document.querySelector(".chat-pane-header [aria-label=offline]")).not.toBeNull();
    });
  });

  // bugfix-419: 乐观插入用户消息后，agent WS 回复有更早 created_at 时，渲染按 created_at 有序
  it("bugfix-419: after optimistic user bubble, agent WS reply with earlier created_at sorts before the user message", async () => {
    // mockFetch sends the POST response with created_at="2026-05-01T00:00:02Z".
    // Agent WS reply arrives with created_at="2026-05-01T00:00:01Z" (earlier).
    // After the fix, agent bubble must appear before the user bubble.
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    // Send message → optimistic bubble lands (created_at from POST response = 2026-05-01T00:00:02Z)
    await user.type(screen.getByRole("textbox"), "user question");
    await user.click(screen.getByRole("button", { name: /Send/i }));
    await waitFor(() => expect(screen.getByText("user question")).toBeInTheDocument());

    // Agent reply via WS with created_at BEFORE the user message (01Z < 02Z)
    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        message_id: "m-agent-reply",
        sender_user_id: "user-uuid-planner",
        content: "agent answer",
        created_at: "2026-05-01T00:00:01Z",
      }));
    });

    await waitFor(() => expect(screen.getByText("agent answer")).toBeInTheDocument());

    // Agent message has earlier created_at → must appear before user message in DOM
    const bubbles = document.querySelectorAll(".chat-bubble");
    const texts = Array.from(bubbles).map((b) => b.textContent ?? "");
    const agentIdx = texts.findIndex((t) => t.includes("agent answer"));
    const userIdx = texts.findIndex((t) => t.includes("user question"));
    expect(agentIdx).toBeGreaterThanOrEqual(0);
    expect(userIdx).toBeGreaterThanOrEqual(0);
    expect(agentIdx).toBeLessThan(userIdx);
  });

  // ─── feat-438-M1 R4: ⚙ entry dispatch by conversation kind ────────────────

  it.each(["stream", "reconnect"] as const)("retires an old execution page after %s and discards its late response", async source => {
    let revision = 0;
    let finishOlder: ((response: Response) => void) | undefined;
    let processSignal: AbortSignal | null | undefined;
    const pendingProcess = deferredResponse();
    const latest = historyMessage("anchor", 1, "Published answer stays readable");
    stubHttpOverride(fetchSpy, (url, init) => {
      if (url.endsWith("/im/v1/conversations")) {
        return jsonResponse({ items: FIXTURES.conversations.map(chat => chat.id === "c1" ? { ...chat, execution_cleanup_revision: revision } : chat) });
      }
      if (url.endsWith("/im/v1/conversations/c1/messages/anchor")) {
        processSignal = init?.signal;
        return pendingProcess.promise;
      }
      if (url.includes("/im/v1/conversations/c1/messages")) {
        if (url.includes("before_message_id=anchor") && revision === 0) {
          return new Promise<Response>(resolve => { finishOlder = resolve; });
        }
        return jsonResponse({ execution_cleanup_revision: revision, items: [{ type: "message", message: revision ? latest : {
          ...latest, process_summary: { tool_count: 0, thinking_count: 1, background_return_count: 0, reply_process_counts: {},
            has_running_tool: false, approval_allow_count: 0, approval_deny_count: 0 }
        } }], next_before_message_id: revision ? null : "anchor" });
      }
    });
    renderAtRoute("/chat/c1");
    await screen.findByText(latest.content);
    fireEvent.click(screen.getByRole("button", {name: /Process.*1 thinking/}));
    await waitFor(() => expect(processSignal).toBeDefined());
    const scroller = document.querySelector<HTMLElement>(".chat-pane-messages")!;
    Object.defineProperties(scroller, {
      scrollTop: { configurable: true, value: 200, writable: true },
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 300 },
    });
    act(() => fireEvent.scroll(scroller));
    await waitFor(() => expect(finishOlder).toBeDefined());

    revision = 1;
    if (source === "stream") {
      act(() => emitSharedChatEvent({ type: "conversation.execution_cleanup", conversation_id: "c1", execution_cleanup_revision: 1 }));
    } else {
      await act(async () => { await capturedResyncHandler?.({ maxEventId: 101, executionCleanupRevisions: { c1: 1 } }); });
    }
    await screen.findByText(latest.content);
    await act(async () => {
      finishOlder?.(jsonResponse({ execution_cleanup_revision: 0, items: messageRows([historyMessage("old", 1, "Old execution-only page")]), next_before_message_id: null }));
      pendingProcess.resolve(jsonResponse({ execution_cleanup_revision: 0,
        message: { ...latest, thinking: [{ seq: 0, text: "Old execution-only process" }] } }));
    });
    expect(processSignal?.aborted).toBe(true);
    expect(screen.queryByText("Old execution-only page")).not.toBeInTheDocument();
    expect(screen.queryByText("Old execution-only process")).not.toBeInTheDocument();
    expect(screen.getByText(latest.content)).toBeVisible();
  });

  it("keeps paginated history when receipts change and shows the full group in a scrollable card", async () => {
    const newestPage = Array.from({ length: 6 }, (_, idx) => historyMessage(`new-${idx + 1}`, idx + 6));
    const olderPage = Array.from({ length: 6 }, (_, idx) => historyMessage(`old-${idx + 1}`, idx, `older ${idx + 1}`));
    const olderReceipt = { recipient_id: "bob", display_name: "Bob", status: "sent" };
    let receiptStatus = "sent";
    fetchSpy = stubHttpOverride((input, init) => mockFetch()(input, init), (url, init) => {
      if (/\/im\/v1\/conversations\/c1\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        if (url.endsWith("/messages/old-1")) {
          return jsonResponse({ message: { ...olderPage[0], receipts: [{ ...olderReceipt, status: "read" }] }, execution_cleanup_revision: 0 });
        }
        if (url.includes("before_message_id=new-1")) {
          return jsonResponse({ items: messageRows([{ ...olderPage[0], receipts: [olderReceipt] }, ...olderPage.slice(1)]), next_before_message_id: null });
        }
        const items = newestPage.map((message, index) => index === 4 ? { ...message, receipts: Array.from({ length: 12 }, (_, idx) => ({
          recipient_id: `member-${idx + 1}`, display_name: `Member ${idx + 1}`, status: receiptStatus
        })) } : message);
        return jsonResponse({ items: messageRows(items), next_before_message_id: "new-1" });
      }
    });
    const sent = fetchSpy.sent;

    renderAtRoute("/chat/c1");
    expect(await screen.findByText("history new-1")).toBeInTheDocument();
    const scroller = document.querySelector(".chat-pane-messages") as HTMLElement;
    const metrics = { scrollTop: 200, scrollHeight: 1200, clientHeight: 300 };
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => metrics.scrollTop,
      set: (value) => {
        metrics.scrollTop = Number(value);
      }
    });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => metrics.scrollHeight
    });
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      get: () => metrics.clientHeight
    });

    act(() => {
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    });

    await screen.findByText("older 1");
    const messageGets = sent.filter((entry) => /\/im\/v1\/conversations\/c1\/messages/.test(entry.url));
    expect(messageGets[0]!.url).toContain("limit=50");
    expect(messageGets[0]!.url).not.toContain("mark_as_read");
    expect(messageGets[1]!.url).toContain("limit=50");
    expect(messageGets[1]!.url).toContain("before_message_id=new-1");
    expect(messageGets[1]!.url).not.toContain("mark_as_read=true");

    receiptStatus = "read";
    act(() => emitSharedChatEvent({ type: "message.receipts_changed", conversation_id: "c1" }));
    const receipt = await screen.findByRole("button", { name: /Member 12 · Read/ });
    expect(screen.getByText("older 1")).toBeInTheDocument();
    fireEvent.scroll(scroller);
    expect(sent.filter(entry => entry.url.includes("before_message_id=new-1"))).toHaveLength(1);
    fireEvent.click(receipt);
    const panel = await screen.findByRole("dialog", { name: "Read" });
    expect(panel.closest(".chat-pane-messages")).toBeNull();
    expect(panel).toHaveClass("overflow-y-auto");
    expect(panel).toHaveClass("overflow-x-hidden");
    expect(panel.querySelector(".grid-cols-1")).toHaveClass("grid", "grid-cols-1");
    expect(within(panel).getByText("Member 12")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Sent, awaiting delivery" }));
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "Read" })).getByText("Bob")).toBeVisible());
  });

  it("does not issue duplicate older-history requests for the same cursor before loading state commits", async () => {
    const newestPage = Array.from({ length: 50 }, (_, idx) => historyMessage(`guard-new-${idx + 1}`, idx + 50));
    const olderPage = Array.from({ length: 50 }, (_, idx) => historyMessage(`guard-old-${idx + 1}`, idx, `guard older ${idx + 1}`));
    let resolveOlder!: () => void;
    const olderResponse = new Promise<Response>((resolve) => {
      resolveOlder = () => resolve(jsonResponse({ items: messageRows(olderPage), next_before_message_id: null }));
    });
    fetchSpy = stubHttpOverride((input, init) => mockFetch()(input, init), (url, init) => {

      if (/\/im\/v1\/conversations\/c1\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        if (url.includes("before_message_id=guard-new-1")) {
          return olderResponse;
        }
        return jsonResponse({ items: messageRows(newestPage), next_before_message_id: "guard-new-1" });
      }
    });
    const sent = fetchSpy.sent;

    renderAtRoute("/chat/c1");
    expect(await screen.findByText("history guard-new-1")).toBeInTheDocument();
    const scroller = document.querySelector(".chat-pane-messages") as HTMLElement;
    const metrics = { scrollTop: 100, scrollHeight: 1200, clientHeight: 300 };
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => metrics.scrollTop,
      set: (value) => {
        metrics.scrollTop = Number(value);
      }
    });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => metrics.scrollHeight
    });
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      get: () => metrics.clientHeight
    });

    act(() => {
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    });

    await waitFor(() => {
      const olderGets = sent.filter((entry) => entry.url.includes("before_message_id=guard-new-1"));
      expect(olderGets).toHaveLength(1);
    });
    act(() => resolveOlder());
    await screen.findByText("guard older 1");
  });

  it("does not show no-more history while a newly selected conversation's history metadata is still unknown", async () => {
    const c2Messages = deferredResponse();
    stubHistoryGet("c2", () => c2Messages.promise);

    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await user.click(screen.getByRole("button", { name: /Research Squad/ }));

    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeInTheDocument();
    expect(screen.queryByText(/No earlier messages/i)).not.toBeInTheDocument();
    act(() => c2Messages.resolve(historyPage([])));
    await screen.findByText(/No messages yet/i);
  });

  it("does not render the previous conversation messages while the newly selected conversation history is still loading", async () => {
    const c2Messages = deferredResponse();
    stubHistoryGet("c2", () => c2Messages.promise);

    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    await user.click(screen.getByRole("button", { name: /Research Squad/ }));

    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeInTheDocument();
    expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument();
    act(() => c2Messages.resolve(historyPage([])));
    await screen.findByText(/No messages yet/i);
  });

  it("ignores shared stream chat events for other conversations before the active conversation history seeds the reducer", async () => {
    const c1Messages = deferredResponse();
    stubHistoryGet("c1", () => c1Messages.promise);

    renderAtRoute("/chat/c1");
    expect(await screen.findByRole("heading", { name: "Planner" })).toBeInTheDocument();
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        conversation_id: "c2",
        message_id: "m-c2-before-c1-seed",
        sender_user_id: "user-uuid-writer",
        content: "c2 should not seed c1 pane",
        created_at: "2026-05-01T00:03:00Z",
      }));
    });

    expect(screen.queryByText("c2 should not seed c1 pane")).not.toBeInTheDocument();
    act(() => c1Messages.resolve(historyPage(FIXTURES.messagesC1)));
    await screen.findByText("Hi Planner");
    expect(screen.queryByText("c2 should not seed c1 pane")).not.toBeInTheDocument();
  });

  it("keeps an active conversation live message that arrives before the switched conversation history resolves", async () => {
    const c2Messages = deferredResponse();
    stubHistoryGet("c2", () => c2Messages.promise);

    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");
    await waitFor(() => expect(capturedStatusHandler).toBeTruthy());

    await user.click(screen.getByRole("button", { name: /Research Squad/ }));
    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeInTheDocument();
    expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument();

    act(() => {
      emitSharedChatEvent(messageCreatedEvent({
        conversation_id: "c2",
        message_id: "m-c2-live-before-history",
        sender_user_id: "user-uuid-writer",
        content: "c2 live before history",
        created_at: "2026-05-01T00:04:00Z",
      }));
    });

    await screen.findByText("c2 live before history");
    expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument();

    act(() => c2Messages.resolve(historyPage([])));
    await waitFor(() => {
      expect(screen.getByText("c2 live before history")).toBeInTheDocument();
    });
    expect(screen.queryByText("Hi Planner")).not.toBeInTheDocument();
  });

  it("keeps a single chat and switches the single right rail cleanly between thread and conversation tasks", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2?thread=m1");
    const chat = await screen.findByRole("region", { name: "Research Squad" });
    expect(await within(chat).findByRole("complementary", { name: "Thread" })).toBeInTheDocument();

    // Opening Conversation tasks yields the single right rail from Thread without remounting chat.
    await user.click(within(chat).getByRole("button", { name: "Open conversation tasks" }));
    const tasks = await screen.findByRole("complementary", { name: "Conversation tasks" });
    expect(within(chat).queryByRole("complementary", { name: "Thread" })).not.toBeInTheDocument();

    await user.click(within(tasks).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary", { name: "Conversation tasks" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Research Squad" })).toBe(chat);
  });

  it("remembers open Thread and Conversation Tasks per conversation and coexists Tasks (Slot 3) with Side Panel (Slot 4)", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2?thread=m1");
    const squadChat = await screen.findByRole("region", { name: "Research Squad" });
    expect(await within(squadChat).findByRole("complementary", { name: "Thread" })).toBeInTheDocument();

    // Switch to another conversation (c1 / Direct with Planner) -> c2's Thread must not leak into c1.
    const sidebar = screen.getByRole("complementary", { name: "Messages" });
    await user.click(within(sidebar).getByRole("button", { name: /Planner/i }));
    const directChat = await screen.findByRole("region", { name: /Planner/i });
    expect(within(directChat).queryByRole("complementary", { name: "Thread" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Conversation tasks" })).not.toBeInTheDocument();

    // Switch back to c2 -> unclosed Thread automatically restores!
    await user.click(within(sidebar).getByRole("button", { name: /Research Squad/i }));
    const restoredChat = await screen.findByRole("region", { name: "Research Squad" });
    expect(await within(restoredChat).findByRole("complementary", { name: "Thread" })).toBeInTheDocument();

    // Switch Slot 3 in c2 from Thread -> Conversation Tasks, and open Side Panel (Slot 4) alongside it.
    await user.click(within(restoredChat).getByRole("button", { name: "Open conversation tasks" }));
    expect(await screen.findByRole("complementary", { name: "Conversation tasks" })).toBeInTheDocument();
    expect(within(restoredChat).queryByRole("complementary", { name: "Thread" })).not.toBeInTheDocument();

    await user.click(within(restoredChat).getByTestId("chat-header-artifacts-toggle"));
    expect(await screen.findByTestId("artifact-panel")).toBeInTheDocument();
    // Scheme A: opening Side Workspace (Slot 4) does NOT force-close Conversation Tasks (Slot 3).
    expect(screen.getByRole("complementary", { name: "Conversation tasks" })).toBeInTheDocument();

    // Switch to c1 -> c2's Tasks MUST NOT leak into c1!
    await user.click(within(sidebar).getByRole("button", { name: /Planner/i }));
    await screen.findByRole("region", { name: /Planner/i });
    expect(screen.queryByRole("complementary", { name: "Conversation tasks" })).not.toBeInTheDocument();

    // Switch back to c2 -> c2's Tasks automatically restores!
    await user.click(within(sidebar).getByRole("button", { name: /Research Squad/i }));
    await screen.findByRole("region", { name: "Research Squad" });
    expect(await screen.findByRole("complementary", { name: "Conversation tasks" })).toBeInTheDocument();

    // Revocation event immediately closes desktop Tasks and purges persisted companion state!
    act(() => {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "c2" }));
    });
    expect(screen.queryByRole("complementary", { name: "Conversation tasks" })).not.toBeInTheDocument();
  });

  it("docks GroupSettings transiently in Slot 3 without overlapping Tasks/Thread, restores previous Slot 3 on close, and coexists with Side Panel", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");
    const chat = await screen.findByRole("region", { name: "Research Squad" });

    // Open Conversation Tasks in Slot 3
    await user.click(within(chat).getByRole("button", { name: "Open conversation tasks" }));
    expect(await screen.findByRole("complementary", { name: "Conversation tasks" })).toBeInTheDocument();

    // Open Group Settings (⚙) -> transiently takes Slot 3 (no overlapping Tasks panel, docked without scrim)
    await user.click(within(chat).getByRole("button", { name: /Config/i }));
    const settingsPanel = await screen.findByRole("dialog", { name: /Group settings/i });
    expect(settingsPanel.className).toContain("group-settings-drawer--docked");
    expect(document.querySelector(".group-settings-scrim")).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Conversation tasks" })).not.toBeInTheDocument();

    // Opening Side Workspace (Slot 4) coexists cleanly beside docked GroupSettings (Slot 3);
    // focusing GroupSettings ensures Slot 3 stays visible even at jsdom's 1024px default viewport.
    await user.click(within(chat).getByTestId("chat-header-artifacts-toggle"));
    expect(await screen.findByTestId("artifact-panel")).toBeInTheDocument();
    const dockedSettings = screen.getByRole("dialog", { name: /Group settings/i });
    expect(dockedSettings).toBeInTheDocument();
    fireEvent.pointerDown(dockedSettings);

    // Closing visible GroupSettings via Escape restores Conversation Tasks in Slot 3 immediately!
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Group settings/i })).not.toBeInTheDocument();
    expect(await screen.findByRole("complementary", { name: "Conversation tasks" })).toBeInTheDocument();
  });

  it("mounts only one S2 splitter when docked GroupSettings supersedes Thread and ignores Cmd+Shift+E while GroupSettings is active", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2?thread=m1");
    const chat = await screen.findByRole("region", { name: "Research Squad" });
    expect(await within(chat).findByRole("complementary", { name: "Thread" })).toBeInTheDocument();

    // Open GroupSettings over open Thread -> exactly ONE S2 splitter exists in DOM
    await user.click(within(chat).getByRole("button", { name: /Config/i }));
    expect(await screen.findByRole("dialog", { name: /Group settings/i })).toBeInTheDocument();
    expect(screen.getAllByTestId("workspace-splitter-s2")).toHaveLength(1);

    // Cmd+Shift+E while GroupSettings supersedes Thread must NOT arm stale thread-focus
    fireEvent.keyDown(window, { key: "E", metaKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Group settings/i })).not.toBeInTheDocument();
    expect(await within(chat).findByRole("complementary", { name: "Thread" })).toBeInTheDocument();
    expect(document.querySelector(".chat-workspace")?.getAttribute("data-focus-mode")).toBe("normal");
  });

  it("feat-438: group ⚙ opens Group settings (does not navigate to an agent config)", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");
    expect(await screen.findByRole("heading", { name: "Research Squad" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Config/i }));

    // The group settings drawer opens in place; the chat is NOT replaced by a
    // navigation to /settings/agents/<first-agent> (the old bug).
    const drawer = await screen.findByRole("dialog", { name: /Group settings/i });
    expect(within(drawer).getByText("Planner")).toBeInTheDocument();
    expect(within(drawer).getByText("Writer")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Research Squad" })).toBeInTheDocument();
  });

  it("feat-438: add-members candidates exclude agents already in the group", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");
    await screen.findByRole("heading", { name: "Research Squad" });
    await user.click(screen.getByRole("button", { name: /Config/i }));
    const drawer = await screen.findByRole("dialog", { name: /Group settings/i });

    await user.click(within(drawer).getByRole("button", { name: /Add members/i }));
    // Only Reviewer (not yet a member) is offered; Planner/Writer are excluded.
    expect(within(drawer).getByLabelText("Reviewer")).toBeInTheDocument();
    expect(within(drawer).queryByLabelText("Planner")).not.toBeInTheDocument();
    expect(within(drawer).queryByLabelText("Writer")).not.toBeInTheDocument();
  });

  it("feat-438: zero-agent group still exposes ⚙ and opens Group settings", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c3");
    expect(await screen.findByRole("heading", { name: "Empty Group" })).toBeInTheDocument();

    // ⚙ must stay available even with no agents, otherwise the group is locked.
    const config = screen.getByRole("button", { name: /Config/i });
    await user.click(config);
    expect(await screen.findByRole("dialog", { name: /Group settings/i })).toBeInTheDocument();
  });

  it("feat-438: direct-agent menu navigates to the agent config (no group settings drawer)", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c1");
    await screen.findByText("Hi Planner");

    await user.click(screen.getByRole("button", { name: /Conversation menu/i }));
    await user.click(screen.getByRole("menuitem", { name: /Agent configuration/i }));
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Planner" })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog", { name: /Group settings/i })).not.toBeInTheDocument();
  });

  it("feat-849: returning to a conversation with cached messagesQuery preserves unread_threads jump pill", async () => {
    const user = userEvent.setup();
    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/im\/v1\/conversations\/c2\/messages/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            items: [{type:"message",message:{
                id: "m-c2-tail",
                conversation_id: "c2",
                sender_user_id: "user-uuid-planner",
                sender_type: "agent",
                sender: { type: "agent", id: "a-planner", display_name: "Planner" },
                content: "Latest tail message",
                attachments: [],
                delivery_status: "completed",
                created_at: "2026-05-01T00:10:00Z",
                permission_requests: []
            }}],
            next_before_message_id: "m-c2-tail",
            unread_threads: [
              {
                root_message_id: "root-offscreen-1",
                unread_count: 2,
                root_created_at: "2026-05-01T00:00:00Z",
                latest_reply_at: "2026-05-01T00:05:00Z"
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return baseFetch(input, init);
    }));

    renderAtRoute("/chat/c2");
    expect(await screen.findByTestId("thread-unread-jump-pill")).toHaveTextContent("1 unread thread");

    const sidebar = document.querySelector(".chat-sidebar") as HTMLElement;
    await user.click(within(sidebar).getByRole("button", { name: /Planner/i }));
    await screen.findByText("Hi Planner");
    expect(screen.queryByTestId("thread-unread-jump-pill")).not.toBeInTheDocument();

    // Return to c2 while messagesQuery.data is already warm in React Query cache.
    await user.click(screen.getByRole("button", { name: /Research Squad/i }));
    expect(await screen.findByTestId("thread-unread-jump-pill")).toHaveTextContent("1 unread thread");
  });

  it("bugfix-987: group @ mention picker excludes selfUserId and matches agent_id / substring", async () => {
    const user = userEvent.setup();
    renderAtRoute("/chat/c2");
    const composer = await screen.findByRole("textbox");
    await user.type(composer, "@");
    const options = await screen.findAllByRole("option");
    const names = options.map((el) => el.querySelector(".chat-mention-picker-name")?.textContent);
    expect(names).toContain("Planner");
    expect(names).not.toContain("You");
    insertComposerText(composer, "a-planner");
    expect(screen.getAllByRole("option").map((el) => el.querySelector(".chat-mention-picker-name")?.textContent)).toEqual(["Planner"]);
  });

  it("bugfix-1014: group @ mention picker falls back to agentsQuery.data and live-updates degraded warning badge on agent.status_changed", async () => {
    const user = userEvent.setup();
    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      // Simulate contacts endpoint omitting owned agent a-planner so mentionCandidates must fall back to agentsQuery.data.
      if (/\/im\/v1\/contacts/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        return new Response(JSON.stringify({ items: [], next_cursor: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (/\/im\/v1\/agents(\?|$)/.test(url) && (!init || init.method === undefined || init.method === "GET")) {
        return new Response(
          JSON.stringify([
            {
              agent_id: "a-planner",
              display_name: "Planner",
              user_id: "user-uuid-planner",
              node_id: "node-prod",
              owner_id: "u-self",
              description: "",
              profile_version: 1,
              default_model: null,
              workspace_root: null,
              workspace_is_default: true,
              node_status: "online",
              health: { state: "healthy" },
            },
            {
              agent_id: "a-writer",
              display_name: "Writer",
              user_id: "user-uuid-writer",
              node_id: "node-other",
              owner_id: "u-self",
              description: "",
              profile_version: 1,
              default_model: null,
              workspace_root: null,
              workspace_is_default: true,
              node_status: "online",
              health: { state: "degraded", failure_category: "model_unavailable" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return baseFetch(input, init);
    }));

    renderAtRoute("/chat/c2");
    const composer = await screen.findByRole("textbox");
    await user.type(composer, "@");

    // Writer is initially degraded via agentsQuery.data fallback; Planner is online (no badge).
    await waitFor(() => {
      const writerOpt = screen.getByRole("option", { name: /Writer/ });
      expect(writerOpt.querySelector(".im-agent-lifecycle-badge.warning")).toBeInTheDocument();
      expect(writerOpt.querySelector(".chat-avatar-status--degraded")).toBeInTheDocument();
    });
    const plannerOptBefore = screen.getByRole("option", { name: /Planner/ });
    expect(plannerOptBefore.querySelector(".im-agent-lifecycle-badge")).toBeNull();

    // Realtime agent.status_changed(degraded) flips Planner into warning badge immediately via agentsQuery.data dependency.
    act(() => {
      emitSharedChatEvent({
        type: "agent.status_changed",
        agent_id: "a-planner",
        status: "online",
        health: { state: "degraded", failure_category: "model_unavailable" },
      });
    });
    await waitFor(() => {
      const plannerOpt = screen.getByRole("option", { name: /Planner/ });
      expect(plannerOpt.querySelector(".im-agent-lifecycle-badge.warning")).toBeInTheDocument();
      expect(plannerOpt.querySelector(".chat-avatar-status--degraded")).toBeInTheDocument();
    });

    // Realtime agent.status_changed(healthy) clears Planner's warning badge and restores online dot.
    act(() => {
      emitSharedChatEvent({
        type: "agent.status_changed",
        agent_id: "a-planner",
        status: "online",
        health: { state: "healthy" },
      });
    });
    await waitFor(() => {
      const plannerOpt = screen.getByRole("option", { name: /Planner/ });
      expect(plannerOpt.querySelector(".im-agent-lifecycle-badge")).toBeNull();
      expect(plannerOpt.querySelector(".chat-avatar-status--online")).toBeInTheDocument();
    });
  });
});
