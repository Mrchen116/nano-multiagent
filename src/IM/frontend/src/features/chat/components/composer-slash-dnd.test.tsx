import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { ChatComposer } from "./chat-composer";
import type { DraftMention } from "./composer-mentions";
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
    const inputRef = createRef<HTMLTextAreaElement>();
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

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(14, 14);
    fireEvent.select(textarea);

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
    const inputRef = createRef<HTMLTextAreaElement>();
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
