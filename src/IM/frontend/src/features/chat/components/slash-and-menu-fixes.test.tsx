import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { Conversation, MentionCandidate, Message } from "../chat-types";
import { ChatComposer } from "./chat-composer";
import { ConversationSidebar } from "./conversation-sidebar";
import { MentionDirectory } from "./mention-directory";
import { MessagePane } from "./message-pane";
import {
  buildSlashCommands,
  buildSlashSkills,
  filterSlashCandidates,
  matchSlashTrigger,
} from "./slash-candidates";
import { useOptimisticReedit } from "./optimistic-send-bubble";
import { useComposerHeight } from "./composer-controls";
import {
  EMPTY_COMPOSER_SNAPSHOT,
  type ComposerSnapshot,
} from "./composer-draft-store";

const BUILT_IN_DESC = { stop: "Stop", new: "New", compact: "Compact" };

const MENTION_CANDIDATES: MentionCandidate[] = [
  { user_id: "u_xm", display_name: "张小明", subtitle: "@xiaoming", initials: "张", status: "online" },
  { user_id: "u_coder", agent_id: "agent_coder", display_name: "Coder", subtitle: "Agent", initials: "CO", status: "online" },
  { user_id: "u_plan", agent_id: "agent_plan", display_name: "Plan Two", subtitle: "Agent", initials: "PT", status: "online" },
];

describe("bugfix-992 slash, composer & re-edit fixes", () => {
  it("deduplicates built-in /stop, /new, /compact when gateway also reports them", () => {
    const commands = buildSlashCommands([
      {
        agentId: "agent_coder",
        agentDisplayName: "Coder",
        commands: [
          { name: "stop", description: "Gateway stop" },
          { name: "new", description: "Gateway new" },
          { name: "compact", description: "Gateway compact" },
          { name: "effort", description: "Coder effort" },
        ],
      },
    ]);
    const filtered = filterSlashCandidates({
      skills: [],
      commands,
      query: "",
      skillMode: false,
      isGroup: true,
      builtInDescriptions: BUILT_IN_DESC,
    });
    const names = filtered.filter((c) => c.kind === "command").map((c) => c.name);
    expect(names.filter((n) => n === "stop")).toHaveLength(1);
    expect(names.filter((n) => n === "new")).toHaveLength(1);
    expect(names.filter((n) => n === "compact")).toHaveLength(1);
    expect(names).toContain("effort");
  });

  it("filters both skills and commands for a single leading Agent mention (including mixed human + agent)", () => {
    const skills = buildSlashSkills([
      {
        agentId: "agent_coder",
        agentDisplayName: "Coder",
        skills: [{ name: "code-review", description: "Review", location: "/a" }],
      },
      {
        agentId: "agent_plan",
        agentDisplayName: "Plan Two",
        skills: [{ name: "roadmap", description: "Plan", location: "/b" }],
      },
    ]);
    const commands = buildSlashCommands([
      {
        agentId: "agent_coder",
        agentDisplayName: "Coder",
        commands: [{ name: "effort", description: "Coder effort" }],
      },
      {
        agentId: "agent_plan",
        agentDisplayName: "Plan Two",
        commands: [{ name: "effort", description: "Plan effort" }],
      },
    ]);

    const draft = "@张小明 @Coder /";
    const mentions = [
      { label: "@张小明", type: "user" as const, target_id: "u_xm", start: 0, end: 4 },
      { label: "@Coder", type: "user" as const, target_id: "u_coder", start: 5, end: 11 },
    ];
    const match = matchSlashTrigger(draft, draft.length, draft.length, mentions, MENTION_CANDIDATES);
    expect(match?.leadingAgentId).toBe("agent_coder");
    expect(match?.leadingAgentIds).toEqual(["agent_coder"]);

    const filtered = filterSlashCandidates({
      skills,
      commands,
      query: "",
      skillMode: false,
      isGroup: true,
      builtInDescriptions: BUILT_IN_DESC,
      leadingAgentId: match?.leadingAgentId,
    });
    expect(filtered.filter((c) => c.kind === "skill").map((c) => c.name)).toEqual(["code-review"]);
    expect(
      filtered
        .filter((c): c is Extract<typeof c, { kind: "command" }> => c.kind === "command" && c.name === "effort")
        .map((c) => c.targetAgentId),
    ).toEqual(["agent_coder"]);
  });

  it("preserves leading @张小明 when selecting an Agent-scoped command and replaces full mid-token slash", async () => {
    const user = userEvent.setup();
    const onDraftPatch = vi.fn();
    const inputRef = createRef<HTMLTextAreaElement>();
    const commands = buildSlashCommands([
      {
        agentId: "agent_coder",
        agentDisplayName: "Coder",
        commands: [{ name: "effort", description: "Coder effort" }],
      },
    ]);

    const { container, rerender } = render(
      <ChatComposer
        draftScopeKey="c1"
        isGroup
        isMobile={false}
        visible
        placeholder="Message"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft="@张小明 /eff"
        draftMentions={[{ label: "@张小明", type: "user", target_id: "u_xm", start: 0, end: 4 }]}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={MENTION_CANDIDATES}
        slashCommands={commands}
        renderReplyPreview={() => null}
        onDraftPatch={onDraftPatch}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    // Leading icon buttons stay grouped together while `.chat-slash-picker` stays a direct child of `.chat-pane-composer-row`.
    const leadingActions = container.querySelector(".chat-pane-composer-row > .chat-composer-leading-actions");
    expect(leadingActions?.querySelector(".chat-composer-attach")).not.toBeNull();
    expect(leadingActions?.querySelector(".chat-composer-emoji-btn")).not.toBeNull();
    const picker = container.querySelector(".chat-slash-picker");
    expect(picker?.parentElement?.classList.contains("chat-pane-composer-row")).toBe(true);

    await user.click(screen.getByText("/effort"));
    expect(onDraftPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: "@张小明 @Coder /effort ",
        draftMentions: [
          expect.objectContaining({ label: "@张小明", target_id: "u_xm", start: 0, end: 4 }),
          expect.objectContaining({ label: "@Coder", target_id: "u_coder", start: 5, end: 11 }),
        ],
      }),
    );

    // Mid-token `/ef|fort high` replaces full `/effort` without leaving `fort`.
    onDraftPatch.mockClear();
    rerender(
      <ChatComposer
        draftScopeKey="c1"
        isGroup={false}
        isMobile={false}
        visible
        placeholder="Message"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft="/effort high"
        draftMentions={[]}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={[]}
        slashCommands={commands}
        renderReplyPreview={() => null}
        onDraftPatch={onDraftPatch}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.setSelectionRange(3, 3);
    fireEvent.select(textarea);
    await user.click(screen.getByText("/effort"));
    expect(onDraftPatch).toHaveBeenCalledWith(
      expect.objectContaining({ draft: "/effort high" }),
    );
  });

  it("submits @Agent /stop on a single Enter keypress", () => {
    const onSubmit = vi.fn();
    const inputRef = createRef<HTMLTextAreaElement>();
    render(
      <ChatComposer
        draftScopeKey="c1"
        isGroup
        isMobile={false}
        visible
        placeholder="Message"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft="@Coder /stop"
        draftMentions={[{ label: "@Coder", type: "user", target_id: "u_coder", start: 0, end: 6 }]}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={MENTION_CANDIDATES}
        renderReplyPreview={() => null}
        onDraftPatch={vi.fn()}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(false);
  });

  it("detects replyTo-only draft conflict during failed message re-edit", () => {
    const readDraft = (): ComposerSnapshot => ({
      ...EMPTY_COMPOSER_SNAPSHOT,
      replyTo: {
        message_id: "m1",
        sender: { type: "user", id: "u1", display_name: "Alice" },
        content: "hello",
        attachments: [],
      },
    });
    const writeSnapshot = vi.fn();
    function TriggerHarness() {
      const api = useOptimisticReedit({
        optimisticOwner: "u_me",
        readDraft,
        writeSnapshot,
        focusInput: vi.fn(),
      });
      return (
        <div>
          <button type="button" onClick={() => api.handleReedit("opt-1")}>
            reedit
          </button>
          <span data-testid="conflict-key">{api.pendingReeditKey ?? "none"}</span>
        </div>
      );
    }
    render(<TriggerHarness />);
    fireEvent.click(screen.getByText("reedit"));
    expect(screen.getByTestId("conflict-key")).toHaveTextContent("opt-1");
    expect(writeSnapshot).not.toHaveBeenCalled();
  });

  it("re-measures composer height when ResizeObserver reports a width change", () => {
    const callbacks: ResizeObserverCallback[] = [];
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    }
    const prevRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    try {
      const ref = createRef<HTMLTextAreaElement>();
      function Harness() {
        useComposerHeight(ref, "long draft text", true);
        return <textarea ref={ref} defaultValue="long draft text" />;
      }
      const { unmount } = render(<Harness />);
      const el = ref.current!;
      const triggerObserver = () => {
        for (const cb of callbacks) cb([], {} as ResizeObserver);
      };
      let width = 400;
      let scrollHeight = 40;
      Object.defineProperty(el, "clientWidth", { configurable: true, get: () => width });
      Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => scrollHeight });
      // Prime observer with initial 400px width (jsdom mounts with clientWidth=0 before override).
      triggerObserver();

      // Width unchanged -> does not overwrite style.height.
      el.style.height = "99px";
      triggerObserver();
      expect(el.style.height).toBe("99px");

      // Width changed (e.g. thread column opened) -> recomputes height.
      width = 260;
      scrollHeight = 76;
      triggerObserver();
      expect(el.style.height).toBe("78px");

      unmount();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = prevRO;
    }
  });

  it("keeps composer focus after rAF when choosing Reply or Open Thread from message context menu", () => {
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const conv = {
      id: "c_focus", type: "group", direct_kind: null, title: "Focus Group",
      participants: [{ type: "user", id: "u_me", display_name: "Me" }, { type: "user", id: "u_a", display_name: "Alice" }],
      participant_ids: ["u_me", "u_a"], owner_id: "u_me", creator_id: "u_me",
      created_at: "2026-12-16T01:00:00Z", last_message_at: "2026-12-16T01:00:00Z",
      last_message_preview: "hi", unread_count: 0, is_pinned: false, is_muted: false, can_write: true,
    } as Conversation;
    const msg = {
      id: "m_focus", conversation_id: "c_focus", sender_user_id: "u_a", sender_type: "user",
      delivery_status: "completed", permission_requests: [],
      sender: { type: "user", id: "u_a", display_name: "Alice" },
      content: "Focus target", attachments: [], created_at: "2026-12-16T01:00:00Z",
    } as Message;
    const onOpenThread = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(
        <QueryClientProvider client={qc}>
          <MessagePane conversation={conv} messages={[msg]} mentionCandidates={[]} selfUserId="u_me"
            isSending={false} onSend={vi.fn().mockResolvedValue(undefined)} onOpenThread={onOpenThread} />
        </QueryClientProvider>,
      );
      const bubble = screen.getByTestId("message-bubble-m_focus");
      const composer = screen.getByRole("textbox");
      bubble.focus();
      fireEvent.keyDown(bubble, { key: "F10", shiftKey: true });
      fireEvent.click(screen.getByRole("menuitem", { name: /^(回复|Reply)$/ }));
      act(() => { while (rafQueue.length) rafQueue.shift()!(0); });
      expect(document.activeElement).toBe(composer);

      bubble.focus();
      fireEvent.keyDown(bubble, { key: "F10", shiftKey: true });
      fireEvent.click(screen.getByRole("menuitem", { name: /线程|Thread/i }));
      act(() => { while (rafQueue.length) rafQueue.shift()!(0); });
      expect(onOpenThread).toHaveBeenCalledWith("m_focus");
      expect(document.activeElement).not.toBe(bubble);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it("preserves open sidebar search results when MentionDirectory re-renders with identical contacts", async () => {
    const hit = { message_id: "m1", conversation_id: "c1", conversation_name: "Team", sender_name: "Eve", created_at: "2026-12-16T01:00:00Z", snippet: "plan @Eve" };
    const searchMessages = vi.fn().mockResolvedValue({ messages: [hit], next_cursor: null });
    const draw = (contacts: Array<{ user_id: string; display_name: string }>) => (
      <MentionDirectory viewer={{ id: "u_me", display_name: "Me" }} contacts={contacts}>
        <ConversationSidebar conversations={[]} activeConversationId={null} onSelect={vi.fn()} onNewGroup={vi.fn()} searchMessages={searchMessages} />
      </MentionDirectory>
    );
    const { rerender } = render(draw([{ user_id: "eve", display_name: "Eve" }]));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plan" } });
    await waitFor(() => expect(searchMessages).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/plan/)).toBeInTheDocument();

    rerender(draw([{ user_id: "eve", display_name: "Eve" }]));
    await new Promise((r) => setTimeout(r, 320));
    expect(searchMessages).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/plan/)).toBeInTheDocument();
  });
});
