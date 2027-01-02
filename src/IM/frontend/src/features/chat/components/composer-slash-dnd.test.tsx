import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { ChatComposer } from "./chat-composer";
import type { ChatComposerHandle } from "./composer-focus-registry";
import type { DraftMention } from "./composer-mentions";
import { setComposerCaretOffset } from "./composer-test-helpers";
import {
  filterSlashCandidates,
  matchSlashTrigger,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { SlashPicker } from "./slash-picker";

const CANDIDATES: MentionCandidate[] = [
  {
    user_id: "u_coder",
    display_name: "Plan Two",
    initials: "PT",
    status: "online",
    agent_id: "agent_coder",
  },
  {
    user_id: "u_reviewer",
    display_name: "Reviewer",
    initials: "RE",
    status: "online",
    agent_id: "agent_reviewer",
  },
];

const SKILLS: SlashSkillCandidate[] = [
  {
    kind: "skill",
    name: "change-code-review",
    description: "Review PR diff",
    location: "/skills/review",
    fromAgents: ["Plan Two"],
  },
  {
    kind: "skill",
    name: "review-fast",
    description: "Quick review",
    location: "/skills/review-fast",
    fromAgents: ["Plan Two"],
  },
];

const COMMANDS: SlashCommandCandidate[] = [
  {
    kind: "command",
    name: "effort",
    description: "Adjust Plan Two reasoning",
    fromAgents: ["Plan Two"],
    targetAgentId: "agent_coder",
  },
  {
    kind: "command",
    name: "effort",
    description: "Adjust Reviewer reasoning",
    fromAgents: ["Reviewer"],
    targetAgentId: "agent_reviewer",
  },
];

describe("matchSlashTrigger & filterSlashCandidates", () => {
  it("matches `/` after a multi-word bound `@Agent ` mention and extracts leadingAgentId", () => {
    const mentions: DraftMention[] = [
      { label: "@Plan Two", type: "user", target_id: "u_coder", start: 0, end: 9 },
    ];
    const match = matchSlashTrigger("@Plan Two /skill:rev", 20, 20, mentions, CANDIDATES);
    expect(match).toEqual({
      start: 10,
      end: 20,
      skillMode: true,
      prefix: "rev",
      hasLeadingMention: true,
      leadingAgentId: "agent_coder",
      leadingAgentIds: ["agent_coder"],
    });
  });

  it("ignores non-collapsed selections and prose before `/`", () => {
    expect(matchSlashTrigger("/new", 1, 4)).toBeNull();
    expect(matchSlashTrigger("hello /new", 10, 10)).toBeNull();
    expect(matchSlashTrigger("alice@example.com /new", 22, 22)).toBeNull();
  });

  it("ranks name prefix ahead of name substring and scopes group /effort to leadingAgentId", () => {
    const items = filterSlashCandidates({
      skills: SKILLS,
      commands: COMMANDS,
      query: "review",
      skillMode: false,
      isGroup: true,
      builtInDescriptions: { stop: "Stop", new: "New", compact: "Compact" },
      leadingAgentId: "agent_coder",
    });
    expect(items.map((item) => item.name)).toEqual(["review-fast", "change-code-review"]);

    const effortItems = filterSlashCandidates({
      skills: SKILLS,
      commands: COMMANDS,
      query: "eff",
      skillMode: false,
      isGroup: true,
      builtInDescriptions: { stop: "Stop", new: "New", compact: "Compact" },
      leadingAgentId: "agent_coder",
    });
    expect(effortItems).toHaveLength(1);
    expect(effortItems[0]).toMatchObject({ kind: "command", name: "effort", targetAgentId: "agent_coder" });
  });
});

describe("SlashPicker keyboard/IME/mobile guards", () => {
  it("ignores Shift+Enter, Shift+Tab, Safari IME keyCode 229, and mobile Enter", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <SlashPicker
        skills={SKILLS}
        commands={COMMANDS}
        query=""
        skillMode={false}
        isGroup={false}
        isMobile={false}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(window, { key: "Enter", keyCode: 229 });
    expect(onSelect).not.toHaveBeenCalled();

    rerender(
      <SlashPicker
        skills={SKILLS}
        commands={COMMANDS}
        query=""
        skillMode={false}
        isGroup={false}
        isMobile={true}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ChatComposer @Agent / chaining and empty-match Enter", () => {
  it("preserves leading @Agent mention, avoids duplicate @Agent on /effort, and shifts trailing mentions", async () => {
    const user = userEvent.setup();
    const onDraftPatch = vi.fn();
    const inputRef = createRef<ChatComposerHandle>();
    const initialDraft = "@Plan Two /eff @Reviewer";
    const initialMentions: DraftMention[] = [
      { label: "@Plan Two", type: "user", target_id: "u_coder", start: 0, end: 9 },
      { label: "@Reviewer", type: "user", target_id: "u_reviewer", start: 15, end: 24 },
    ];

    render(
      <ChatComposer
        draftScopeKey="conv-1"
        isGroup
        isMobile={false}
        visible
        placeholder="Type"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft={initialDraft}
        draftMentions={initialMentions}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={CANDIDATES}
        slashSkills={SKILLS}
        slashCommands={COMMANDS}
        renderReplyPreview={() => null}
        onDraftPatch={onDraftPatch}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    const textbox = screen.getByRole("textbox");
    textbox.focus();
    setComposerCaretOffset(textbox, 14);

    // Only Plan Two's /effort should be shown.
    const effortOption = await screen.findByRole("option", { name: /\/effort/ });
    expect(effortOption).toHaveTextContent("Plan Two");
    expect(screen.queryByRole("option", { name: /Reviewer/ })).not.toBeInTheDocument();

    await user.pointer({ keys: "[MouseLeft>]", target: effortOption });
    expect(onDraftPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: "@Plan Two /effort @Reviewer",
        draftMentions: [
          { label: "@Plan Two", type: "user", target_id: "u_coder", start: 0, end: 9 },
          { label: "@Reviewer", type: "user", target_id: "u_reviewer", start: 18, end: 27 },
        ],
      }),
    );
  });

  it("submits normally on desktop Enter when slash picker has zero matches instead of deadlocking", () => {
    const onSubmit = vi.fn();
    const inputRef = createRef<ChatComposerHandle>();
    render(
      <ChatComposer
        draftScopeKey="conv-1"
        isGroup={false}
        isMobile={false}
        visible
        placeholder="Type"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft="/not-a-real-cmd"
        draftMentions={[]}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={[]}
        slashSkills={SKILLS}
        slashCommands={[]}
        renderReplyPreview={() => null}
        onDraftPatch={vi.fn()}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(false);
  });
});

describe("ChatComposer dynamic /new filtering and directControlCommand gating", () => {
  const MIXED_CANDIDATES: MentionCandidate[] = [
    { user_id: "u_global_a", agent_id: "a_global_a", display_name: "GlobalA", initials: "GA", status: "online" },
    { user_id: "u_global_b", agent_id: "a_global_b", display_name: "GlobalB", initials: "GB", status: "online" },
    { user_id: "u_st", agent_id: "a_st", display_name: "SingleA", initials: "SA", status: "online" },
    { user_id: "u_human", display_name: "Alice", initials: "AL", status: "online" },
  ];

  function renderComposer(props: {
    draft: string;
    isGroup: boolean;
    draftMentions?: DraftMention[];
    singleThreadAgentIds: ReadonlySet<string>;
    conversationAgentIds: readonly string[];
  }) {
    const inputRef = createRef<ChatComposerHandle>();
    return render(
      <ChatComposer
        draftScopeKey="conv-filter"
        isGroup={props.isGroup}
        isMobile={false}
        visible
        placeholder="Type"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft={props.draft}
        draftMentions={props.draftMentions ?? []}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={MIXED_CANDIDATES}
        slashSkills={SKILLS}
        slashCommands={[]}
        singleThreadAgentIds={props.singleThreadAgentIds}
        conversationAgentIds={props.conversationAgentIds}
        renderReplyPreview={() => null}
        onDraftPatch={vi.fn()}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
  }

  it("hides /new and keeps empty picker open on full /new in Global/PA direct chat", () => {
    const { rerender } = renderComposer({
      draft: "/",
      isGroup: false,
      singleThreadAgentIds: new Set(["a_st"]),
      conversationAgentIds: ["a_global_a"],
    });
    expect(screen.getByText("/stop")).toBeInTheDocument();
    expect(screen.getByText("/compact")).toBeInTheDocument();
    expect(screen.queryByText("/new")).not.toBeInTheDocument();

    const inputRef = createRef<ChatComposerHandle>();
    rerender(
      <ChatComposer
        draftScopeKey="conv-filter"
        isGroup={false}
        isMobile={false}
        visible
        placeholder="Type"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft="/new"
        draftMentions={[]}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={MIXED_CANDIDATES}
        slashSkills={SKILLS}
        slashCommands={[]}
        singleThreadAgentIds={new Set(["a_st"])}
        conversationAgentIds={["a_global_a"]}
        renderReplyPreview={() => null}
        onDraftPatch={vi.fn()}
        onAddFiles={vi.fn()}
        onRemovePending={vi.fn()}
        onRemoveUpload={vi.fn()}
        onRetryUpload={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    // Picker remains open with empty match rather than silently closing via directControlCommand.
    expect(screen.getByText(/No matching|没有匹配/)).toBeInTheDocument();
  });

  it("shows /new and supports directControlCommand for single_thread direct chats", () => {
    renderComposer({
      draft: "/",
      isGroup: false,
      singleThreadAgentIds: new Set(["a_st"]),
      conversationAgentIds: ["a_st"],
    });
    expect(screen.getByText("/new")).toBeInTheDocument();
  });

  it("gates /new accurately for multi-mention @GlobalA @GlobalB /, mixed @GlobalA @SingleA /, and human-only @Alice /", () => {
    // 1. Multiple leading global agents in a mixed group -> hide /new
    const { unmount } = renderComposer({
      draft: "@GlobalA @GlobalB /",
      isGroup: true,
      draftMentions: [
        { label: "@GlobalA", type: "user", target_id: "u_global_a", start: 0, end: 8 },
        { label: "@GlobalB", type: "user", target_id: "u_global_b", start: 9, end: 17 },
      ],
      singleThreadAgentIds: new Set(["a_st"]),
      conversationAgentIds: ["a_global_a", "a_global_b", "a_st"],
    });
    expect(screen.queryByText("/new")).not.toBeInTheDocument();
    expect(screen.getByText("/stop")).toBeInTheDocument();
    unmount();

    // 2. Leading mentions include at least one single_thread agent -> show /new
    const second = renderComposer({
      draft: "@GlobalA @SingleA /",
      isGroup: true,
      draftMentions: [
        { label: "@GlobalA", type: "user", target_id: "u_global_a", start: 0, end: 8 },
        { label: "@SingleA", type: "user", target_id: "u_st", start: 9, end: 17 },
      ],
      singleThreadAgentIds: new Set(["a_st"]),
      conversationAgentIds: ["a_global_a", "a_global_b", "a_st"],
    });
    expect(screen.getByText("/new")).toBeInTheDocument();
    second.unmount();

    // 3. Human-only leading mention -> hide /new even if group has a single_thread agent
    renderComposer({
      draft: "@Alice /",
      isGroup: true,
      draftMentions: [{ label: "@Alice", type: "user", target_id: "u_human", start: 0, end: 6 }],
      singleThreadAgentIds: new Set(["a_st"]),
      conversationAgentIds: ["a_global_a", "a_st"],
    });
    expect(screen.queryByText("/new")).not.toBeInTheDocument();
  });
});
