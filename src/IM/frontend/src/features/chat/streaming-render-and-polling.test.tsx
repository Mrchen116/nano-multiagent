import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../i18n";
import { createTestQueryClient, withDataRouter, withMemoryRouter, withQueryClient } from "../../test/query-providers";
import { TEST_AUTH_USER } from "../../test/render-router";
import { authFetchJson } from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";
import { getOnboarding } from "../onboarding/onboarding-api";
import * as personalApi from "../personal-agent/personal-agent-api";
import {
  personalAgentRefetchInterval,
  usePersonalAgentEntry,
} from "../settings/agents/personal-agent-entry";
import { ModelsPage } from "../settings/models/models-page";
import { extractConversationArtifacts } from "./artifacts/artifact-inventory";
import * as artifactTypes from "./artifacts/artifact-types";
import type { Conversation, Message, TimelineItem } from "./chat-types";
import { resetComposerStores } from "./components/composer-draft-store";
import { insertComposerText, readComposerSnapshot } from "./components/composer-test-helpers";
import { MessagePane, findLastReadableMessageId } from "./components/message-pane";
import { splitStreamingMarkdownBlocks } from "./components/streaming-markdown-blocks";
import { createDeltaBatcher } from "./delta-batcher";
import * as statusMeta from "./components/message-status-meta";
import { ThreadColumn } from "./components/thread-column";
import * as optimisticStore from "./optimistic-send-store";

vi.mock("../auth/auth-fetch", () => ({ authFetchJson: vi.fn() }));
vi.mock("../onboarding/onboarding-api");
vi.mock("../personal-agent/personal-agent-api");

function makeMessage(id: string, content: string, index: number, senderType: "user" | "agent" = "agent"): Message {
  return {
    id,
    conversation_id: "conv-perf",
    sender_type: senderType,
    sender_user_id: senderType === "user" ? "u-other" : "u-agent-1",
    sender:
      senderType === "user"
        ? { type: "user", id: "u-other", user_id: "u-other", display_name: "Teammate" }
        : { type: "agent", id: "agent-1", user_id: "u-agent-1", display_name: "Builder" },
    content,
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: new Date(Date.UTC(2026, 11, 20, 10, 0, index)).toISOString(),
  };
}

const groupConversation: Conversation = {
  id: "conv-perf",
  title: "Perf Room",
  type: "group",
  direct_kind: null,
  participant_ids: ["u-self", "u-other", "u-agent-1"],
  owner_id: "u-self",
  creator_id: "u-self",
  is_pinned: false,
  is_muted: false,
  participants: [
    { type: "user", id: "u-self", user_id: "u-self", display_name: "Me" },
    { type: "user", id: "u-other", user_id: "u-other", display_name: "Teammate" },
    { type: "agent", id: "agent-1", user_id: "u-agent-1", display_name: "Builder" },
  ],
  created_at: "2026-12-20T09:00:00Z",
  unread_count: 0,
  last_message_preview: null,
  last_message_at: "2026-12-20T10:00:00Z",
};

describe("Web streaming render and polling optimizations (WEB-6, WEB-7, WEB-8)", () => {
  const queryClients: QueryClient[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    resetComposerStores();
    localStorage.clear();
    setLanguage("en");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    useAuthStore.getState().setSession({ access_token: "token", user: TEST_AUTH_USER });
  });

  afterEach(() => {
    queryClients.splice(0).forEach((client) => client.clear());
    vi.restoreAllMocks();
    vi.useRealTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  it("WEB-6: isolates composer draft keystrokes and streaming deltas from historical MessageBubbles", () => {
    const deliverySpy = vi.spyOn(statusMeta, "MessageDeliveryStatus");
    const dividersSpy = vi.spyOn(statusMeta, "timelineTimeDividers");

    const historical: TimelineItem[] = Array.from({ length: 39 }, (_, index) => ({
      type: "message",
      message: makeMessage(
        `hist-${index + 1}`,
        `Historical message #${index + 1}`,
        index + 1,
        index % 2 === 0 ? "agent" : "user",
      ),
    }));
    const liveInitial: Message = {
      ...makeMessage("live-40", "Streaming token 0", 40, "agent"),
      delivery_status: "running",
    };

    const client = createTestQueryClient();
    queryClients.push(client);

    const renderWithTimeline = (items: TimelineItem[]) =>
      withMemoryRouter(
        client,
        <MessagePane
          conversation={groupConversation}
          selfUserId="u-self"
          timeline={items}
          mentionCandidates={[]}
          onSend={vi.fn()}
          historyProcess={{
            accountId: "u-self",
            revision: 1,
            load: async () => liveInitial,
          }}
          onFork={() => {}}
          onRetryProcessing={async () => {}}
          onCredentialConverged={() => {}}
        />,
      );

    const view = render(renderWithTimeline([...historical, { type: "message", message: liveInitial }]));
    expect(screen.getByText("Historical message #1")).toBeInTheDocument();
    expect(screen.getByText("Streaming token 0")).toBeInTheDocument();

    deliverySpy.mockClear();
    dividersSpy.mockClear();

    // 1. Type 12 keystrokes into ChatComposer: zero historical or live bubbles should re-render.
    const composer = screen.getByRole("textbox");
    expect(composer).toHaveAttribute("aria-placeholder", expect.stringMatching(/Message Perf Room/i));
    for (const ch of "hello world!") {
      insertComposerText(composer, ch);
    }
    expect(readComposerSnapshot(composer).draft).toBe("hello world!");
    expect(deliverySpy).toHaveBeenCalledTimes(0);
    expect(dividersSpy).toHaveBeenCalledTimes(0);

    // 2. Dispatch 15 streaming token deltas on the tail message while passing fresh inline callbacks/objects:
    // only `live-40` should re-render; all 39 historical bubbles must bail out via React.memo.
    for (let delta = 1; delta <= 15; delta += 1) {
      const updatedLive: Message = {
        ...liveInitial,
        content: `Streaming token ${delta}`,
      };
      view.rerender(renderWithTimeline([...historical, { type: "message", message: updatedLive }]));
    }

    expect(screen.getByText("Streaming token 15")).toBeInTheDocument();
    const rerenderedIds = deliverySpy.mock.calls.map(([props]) => props.message.id);
    expect(rerenderedIds.every((id) => id === "live-40")).toBe(true);
    expect(rerenderedIds).toHaveLength(15);
  }, 15_000);

  it("WEB-7: caches per-message extracted artifacts across streaming deltas and invalidates on message mutation", () => {
    const keySpy = vi.spyOn(artifactTypes, "canonicalArtifactKey");
    const localAgentIds = new Set(["agent-1"]);

    const historical: TimelineItem[] = Array.from({ length: 60 }, (_, index) => ({
      type: "message",
      message: {
        ...makeMessage(
          `art-${index + 1}`,
          `Generated [report-${index + 1}.md](file:///workspace/reports/report-${index + 1}.md)`,
          index + 1,
          "agent",
        ),
        attachments: [
          {
            url: `/im/v1/conversations/conv-perf/attachments/att-${index + 1}`,
            file_name: `chart-${index + 1}.png`,
            content_type: "image/png",
          },
        ],
        tool_calls: [
          {
            id: `tc-${index + 1}`,
            name: "write_file",
            status: "completed",
            input: { path: `/workspace/src/module-${index + 1}.ts` },
          },
        ],
      },
    }));

    const liveBase: Message = {
      ...makeMessage("live-art", "Inspecting file:///workspace/live/step-0.md", 61, "agent"),
      delivery_status: "running",
    };

    const initial = extractConversationArtifacts(
      [...historical, { type: "message", message: liveBase }],
      { conversationId: "conv-perf", isDesktop: true, localAgentIds },
    );
    // 60 * 3 historical artifacts + 1 live artifact = 181 unique items, newest-first.
    expect(initial).toHaveLength(181);
    expect(initial[0]?.messageId).toBe("live-art");

    keySpy.mockClear();

    // Stream 25 token deltas on `live-art`: historical 60 messages must hit WeakMap cache with 0 canonicalArtifactKey calls.
    let latest = initial;
    for (let delta = 1; delta <= 25; delta += 1) {
      const nextLive: Message = {
        ...liveBase,
        content: `Inspecting file:///workspace/live/step-0.md and token ${delta}`,
      };
      latest = extractConversationArtifacts(
        [...historical, { type: "message", message: nextLive }],
        { conversationId: "conv-perf", isDesktop: true, localAgentIds },
      );
    }

    expect(latest).toHaveLength(181);
    // Only the 1 mutating message invokes canonicalArtifactKey once per delta (25 calls total vs 25 * 181 = 4525 uncached).
    expect(keySpy).toHaveBeenCalledTimes(25);
  });

  it("WEB-8: memoizes ThreadColumn data.items so typing thread drafts does not trigger reconcileConfirmedMessages", async () => {
    const reconcileSpy = vi.spyOn(optimisticStore, "reconcileConfirmedMessages");
    const rootMsg = makeMessage("root-1", "Thread root", 1, "user");
    const reply1 = { ...makeMessage("reply-1", "First thread reply", 2, "agent"), thread_root_message_id: "root-1" };
    vi.mocked(authFetchJson).mockResolvedValue({
      root: rootMsg,
      following: true,
      next_before: null,
      items: [{ type: "message", message: reply1 }],
    });

    const client = createTestQueryClient();
    queryClients.push(client);
    render(
      withQueryClient(
        client,
        <ThreadColumn
          conversation={groupConversation}
          selfUserId="u-self"
          isMobile={false}
          rootId="root-1"
          onSent={() => {}}
          onClose={() => {}}
          mentionCandidates={[]}
          renderAvatar={() => <span>A</span>}
          renderBody={(item) => item.content}
          renderQuote={(item) => item.content}
        />,
      ),
    );

    await screen.findByText("First thread reply");
    await waitFor(() => expect(reconcileSpy).toHaveBeenCalledTimes(1));
    reconcileSpy.mockClear();

    const threadInput = screen.getByRole("textbox");
    for (const ch of "drafting reply") {
      insertComposerText(threadInput, ch);
    }
    expect(readComposerSnapshot(threadInput).draft).toBe("drafting reply");
    expect(reconcileSpy).toHaveBeenCalledTimes(0);
  }, 15_000);

  it("WEB-8: disables idle personal-agent polling once settled and pauses onboarding/PA polling when tab is hidden", async () => {
    vi.useFakeTimers();

    const activeState: personalApi.PersonalAgentState = {
      binding: {
        binding_id: "pa-1",
        agent_id: "a-pa",
        owner_id: TEST_AUTH_USER.owner_id,
        owner_user_id: TEST_AUTH_USER.id,
        node_id: "node-1",
        node_epoch: 1,
        conversation_id: "conv-pa",
        display_name: "Personal Assistant",
        status: "active",
      },
      creation: null,
      policy: { revision: 1, excluded_conversation_ids: [] },
    };
    const pendingState: personalApi.PersonalAgentState = {
      ...activeState,
      binding: { ...activeState.binding!, status: "pending" },
      creation: { request_key: "req-1" },
    };

    expect(personalAgentRefetchInterval(activeState, false, true, 3000)).toBe(false);
    expect(personalAgentRefetchInterval({ binding: null, policy: null }, false, true, 3000)).toBe(false);
    expect(personalAgentRefetchInterval(pendingState, false, true, 3000)).toBe(3000);
    expect(personalAgentRefetchInterval(pendingState, false, false, 3000)).toBe(false);
    expect(personalAgentRefetchInterval(undefined, true, true, 5000)).toBe(5000);

    // 1. Settled active PersonalAgentEntry does not poll every 3s while idle.
    vi.mocked(personalApi.getPersonalAgent).mockResolvedValue(activeState);
    function PaProbe() {
      const query = usePersonalAgentEntry();
      return <div>{query.data?.binding?.status ?? "loading"}</div>;
    }
    const paClient = createTestQueryClient();
    queryClients.push(paClient);
    const paView = render(withQueryClient(paClient, <PaProbe />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(paView.container.textContent).toBe("active");
    expect(personalApi.getPersonalAgent).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(personalApi.getPersonalAgent).toHaveBeenCalledTimes(1);
    paView.unmount();

    // 2. ModelsPage polls every 3s while visible, pauses completely while hidden, and resumes when visible.
    vi.mocked(getOnboarding).mockResolvedValue({
      nodes: [],
      agents: [],
      install: { available: true, origin: "https://nano.test", command: "", script_url: "" },
    });
    const modelsClient = createTestQueryClient();
    queryClients.push(modelsClient);
    const router = createMemoryRouter(
      [{ path: "/settings/models", element: <ModelsPage /> }],
      { initialEntries: ["/settings/models"] },
    );
    render(withDataRouter(modelsClient, router));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(getOnboarding).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_050);
    });
    expect(getOnboarding).toHaveBeenCalledTimes(2);

    // Hide document -> 0 polls across 10 seconds
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const callsWhenHidden = vi.mocked(getOnboarding).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getOnboarding).toHaveBeenCalledTimes(callsWhenHidden);

    // Show document again -> 3s polling resumes
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(vi.mocked(getOnboarding).mock.calls.length).toBeGreaterThan(callsWhenHidden);
  }, 15_000);

  it("A9: batches rapid streaming deltas into one flush and flushes synchronously before completion", () => {
    vi.useFakeTimers();
    const flushes: string[][] = [];
    const batcher = createDeltaBatcher<string>((batch) => flushes.push(batch), { maxDelayMs: 50 });

    batcher.enqueue("Hello ");
    batcher.enqueue("streaming ");
    batcher.enqueue("world");
    expect(flushes).toHaveLength(0);
    expect(batcher.pendingCount()).toBe(3);

    // Flushing synchronously before a terminal event drains all queued deltas in exact FIFO order.
    batcher.flush();
    expect(flushes).toEqual([["Hello ", "streaming ", "world"]]);
    expect(batcher.pendingCount()).toBe(0);

    // Timer/rAF flush coalesces a burst into a single callback.
    batcher.enqueue("chunk-1");
    batcher.enqueue("chunk-2");
    vi.advanceTimersByTime(60);
    expect(flushes).toEqual([
      ["Hello ", "streaming ", "world"],
      ["chunk-1", "chunk-2"],
    ]);

    // Clearing drops pending deltas without invoking onFlush.
    batcher.enqueue("stale-after-switch");
    batcher.clear();
    vi.advanceTimersByTime(100);
    expect(flushes).toHaveLength(2);
  });

  it("A9: splits streaming markdown safely at top-level blank lines without breaking fenced code blocks and renders identically on completion", () => {
    const fencedWithBlankLine = [
      "First paragraph.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "Trailing active paragraph",
    ].join("\n");

    const split = splitStreamingMarkdownBlocks(fencedWithBlankLine);
    expect(split.completedBlocks).toEqual([
      "First paragraph.",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
    ]);
    expect(split.activeBlock).toBe("Trailing active paragraph");

    // Open unclosed fence stays entirely inside activeBlock even with blank lines.
    const unclosedFence = "Intro\n\n```py\ndef f():\n\n    return 1";
    const splitUnclosed = splitStreamingMarkdownBlocks(unclosedFence);
    expect(splitUnclosed.completedBlocks).toEqual(["Intro"]);
    expect(splitUnclosed.activeBlock).toBe("```py\ndef f():\n\n    return 1");

    // CRLF line endings still split top-level blocks cleanly, and paragraph+loose-list stays cohesive.
    const crlf = "First para\r\n\r\nSecond para";
    expect(splitStreamingMarkdownBlocks(crlf)).toEqual({
      completedBlocks: ["First para"],
      activeBlock: "Second para",
    });
    const tightIntroLooseList = "Steps:\n1. One\n\n2. Two";
    expect(splitStreamingMarkdownBlocks(tightIntroLooseList)).toEqual({
      completedBlocks: [],
      activeBlock: tightIntroLooseList,
    });

    // Streaming MessagePane renders blocks live and transitions cleanly to full markdown on completion (including cross-block reference links).
    const client = createTestQueryClient();
    queryClients.push(client);
    const runningMsg: Message = {
      ...makeMessage("m-stream", "See [Crewden][ref]\n\nSecond paragraph\n\n[ref]: https://example.com", 1, "agent"),
      delivery_status: "running",
    };
    const completedMsg: Message = {
      ...runningMsg,
      delivery_status: "completed",
    };

    const view = render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={groupConversation}
          selfUserId="u-self"
          messages={[runningMsg]}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText("Second paragraph")).toBeInTheDocument();
    expect(view.container.querySelector('[data-message-id="m-stream"]')).toHaveAttribute("data-streaming", "true");

    view.rerender(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={groupConversation}
          selfUserId="u-self"
          messages={[completedMsg]}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      ),
    );
    const resolvedLink = screen.getByRole("link", { name: /Crewden/ });
    expect(resolvedLink).toHaveAttribute("href", "https://example.com");
    expect(view.container.querySelector('[data-message-id="m-stream"]')).not.toHaveAttribute("data-streaming");
  });

  it("B17: scans backwards without allocating to find the latest non-relay readable message ID", () => {
    const list = [
      { id: "m-1" },
      { id: "m-2" },
      { id: "m-3:relay:pending" },
      { id: "m-4:relay:retry" },
    ];
    expect(findLastReadableMessageId(list)).toBe("m-2");
    expect(findLastReadableMessageId([{ id: "only:relay:1" }])).toBeUndefined();
    expect(findLastReadableMessageId([])).toBeUndefined();
  });
});
