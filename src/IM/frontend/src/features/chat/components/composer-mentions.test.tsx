import { fireEvent, render, screen } from "@testing-library/react";
import React, { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { ChatComposer } from "./chat-composer";
import {
  applyMentionSelection,
  filterMentionCandidates,
  matchMentionTrigger,
  reconcileDraftMentions,
  resolveMentionSpans,
  trimDraftWithMentions,
  tryAtomicMentionBackspace,
  type DraftMention,
} from "./composer-mentions";
import { reconstructWireContent } from "./mention-parser";

const CANDIDATES: MentionCandidate[] = [
  { user_id: "u-al", display_name: "Al", username: "al_short", subtitle: "@al_short", initials: "AL", status: "online" },
  { user_id: "u-alice", display_name: "Alice", username: "alice_dev", subtitle: "@alice_dev", initials: "AL", status: "online" },
  { user_id: "u-pa", agent_id: "pa_main", display_name: "Personal Assistant", subtitle: "My personal assistant", initials: "PA", status: "online" },
  { user_id: "u-dup-1", display_name: "Planner", username: "planner_a", subtitle: "@planner_a", initials: "PL", status: "online" },
  { user_id: "u-dup-2", display_name: "Planner", username: "planner_b", subtitle: "@planner_b", initials: "PL", status: "online" },
  { user_id: "u-xm", display_name: "张小明", username: "xiaoming", subtitle: "@xiaoming", initials: "张小", status: "online" },
];

function ComposerHarness({
  isGroup = true,
  isMobile = false,
  candidates = CANDIDATES,
  initialDraft = "",
  initialMentions = [] as DraftMention[],
  scopeKey = "conv-1",
  onSubmitSpy = vi.fn(),
}: {
  isGroup?: boolean;
  isMobile?: boolean;
  candidates?: MentionCandidate[];
  initialDraft?: string;
  initialMentions?: DraftMention[];
  scopeKey?: string;
  onSubmitSpy?: (wire: string, draft: string, mentions: DraftMention[]) => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState(initialDraft);
  const [draftMentions, setDraftMentions] = useState<DraftMention[]>(initialMentions);
  const [slashDismissed, setSlashDismissed] = useState(false);

  return (
    <ChatComposer
      draftScopeKey={scopeKey}
      isGroup={isGroup}
      isMobile={isMobile}
      visible
      placeholder="Message…"
      cancelReplyLabel="Cancel"
      inputRef={inputRef}
      draft={draft}
      draftMentions={draftMentions}
      pending={[]}
      uploads={[]}
      retryClock={0}
      slashDismissed={slashDismissed}
      mentionCandidates={candidates}
      renderReplyPreview={() => null}
      onDraftPatch={(patch) => {
        if (patch.draft !== undefined) setDraft(patch.draft);
        if (patch.draftMentions !== undefined) setDraftMentions(patch.draftMentions);
        if (patch.slashDismissed !== undefined) setSlashDismissed(patch.slashDismissed);
      }}
      onAddFiles={() => {}}
      onRemovePending={() => {}}
      onRemoveUpload={() => {}}
      onRetryUpload={() => {}}
      onSubmit={() => {
        const trimmed = trimDraftWithMentions(draft, draftMentions);
        onSubmitSpy(reconstructWireContent(trimmed.draft, trimmed.mentions), trimmed.draft, trimmed.mentions);
      }}
    />
  );
}

describe("composer-mentions pure logic (bugfix-987)", () => {
  it("matches caret-relative half-width @ and full-width ＠ while blocking email prefixes", () => {
    expect(matchMentionTrigger("@帮我看看", 1, 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(matchMentionTrigger("帮我@看看", 3, 3)).toEqual({ start: 2, end: 3, query: "" });
    expect(matchMentionTrigger("麻烦看一下＠小", 7, 7)).toEqual({ start: 5, end: 7, query: "小" });
    expect(matchMentionTrigger("辛苦，@", 4, 4)).toEqual({ start: 3, end: 4, query: "" });
    expect(matchMentionTrigger("👋@", 3, 3)).toEqual({ start: 2, end: 3, query: "" });
    expect(matchMentionTrigger("alice@", 6, 6)).toBeNull();
    expect(matchMentionTrigger("first.last@e", 12, 12)).toBeNull();
    expect(matchMentionTrigger("dev_1@", 6, 6)).toBeNull();
    expect(matchMentionTrigger("@Al", 0, 3)).toBeNull();
  });

  it("does not re-trigger picker when caret sits inside or at the end of a bound mention (including names containing @)", () => {
    const bound: DraftMention[] = [{ label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 }];
    expect(matchMentionTrigger("@Alice ", 6, 6, bound)).toBeNull();
    expect(matchMentionTrigger("@Alice ", 3, 3, bound)).toBeNull();

    const withAtInName: DraftMention[] = [{ label: "@张@李", type: "user", target_id: "u-at", start: 0, end: 4 }];
    expect(matchMentionTrigger("@张@李 ", 4, 4, withAtInName)).toBeNull();
    expect(matchMentionTrigger("@张@李 ", 3, 3, withAtInName)).toBeNull();
  });

  it("preserves existing mention span when inserting '@' or pasting '@Bob ' directly before it (F1)", () => {
    const al: DraftMention[] = [{ label: "@Al", type: "user", target_id: "u-al", start: 0, end: 3 }];
    expect(reconcileDraftMentions("@Al ", "@@Al ", al, 1)).toEqual([
      { label: "@Al", type: "user", target_id: "u-al", start: 1, end: 4 },
    ]);

    const midAl: DraftMention[] = [{ label: "@Al", type: "user", target_id: "u-al", start: 3, end: 6 }];
    expect(reconcileDraftMentions("看看 @Al ", "看看 @@Al ", midAl, 4)).toEqual([
      { label: "@Al", type: "user", target_id: "u-al", start: 4, end: 7 },
    ]);

    const alice: DraftMention[] = [{ label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 }];
    expect(reconcileDraftMentions("@Alice ", "@Bob @Alice ", alice, 5)).toEqual([
      { label: "@Alice", type: "user", target_id: "u-alice", start: 5, end: 11 },
    ]);
  });

  it("preserves trailing text, avoids double spaces, and shifts later spans on mid-sentence insert", () => {
    const existing: DraftMention[] = [{ label: "@Al", type: "user", target_id: "u-al", start: 5, end: 8 }];
    const trigger = matchMentionTrigger("@ 看看 @Al", 1, 1, existing)!;
    const next = applyMentionSelection("@ 看看 @Al", existing, trigger, CANDIDATES[1]!);
    expect(next.draft).toBe("@Alice 看看 @Al");
    expect(next.cursor).toBe(7);
    expect(next.mentions).toEqual([
      { label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 },
      { label: "@Al", type: "user", target_id: "u-al", start: 10, end: 13 },
    ]);
    expect(reconstructWireContent(next.draft, next.mentions)).toBe(
      '<mention type="user" target_id="u-alice"/> 看看 <mention type="user" target_id="u-al"/>',
    );
  });

  it("prevents prefix-eating, out-of-order duplicate swap, and boundary corruption", () => {
    // Legacy offset-less mention `@Al` must not consume `@Alice`
    const legacy: DraftMention[] = [{ label: "@Al", type: "user", target_id: "u-al" }];
    expect(resolveMentionSpans("@Alice 你好", legacy)).toEqual([]);
    expect(reconstructWireContent("@Alice 你好", legacy)).toBe("@Alice 你好");

    // Duplicate display names inserted out of order retain exact targets
    const outOfOrder: DraftMention[] = [
      { label: "@Planner", type: "user", target_id: "u-dup-1", start: 11, end: 19 },
      { label: "@Planner", type: "user", target_id: "u-dup-2", start: 0, end: 8 },
    ];
    expect(reconstructWireContent("@Planner 和 @Planner", outOfOrder)).toBe(
      '<mention type="user" target_id="u-dup-2"/> 和 <mention type="user" target_id="u-dup-1"/>',
    );

    // Adjacent email prefix or ASCII suffix invalidates bound mention immediately
    const bound: DraftMention[] = [{ label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 }];
    expect(reconcileDraftMentions("@Alice", "foo@Alice", bound, 3)).toEqual([]);
    expect(reconcileDraftMentions("@Alice", "@Alices", bound, 7)).toEqual([]);
    expect(reconcileDraftMentions("@Alice", "你好@Alice", bound, 2)).toEqual([
      { label: "@Alice", type: "user", target_id: "u-alice", start: 2, end: 8 },
    ]);
    expect(reconcileDraftMentions("@Alice", "@Alice，", bound, 7)).toEqual(bound);
  });

  it("supports atomic backspace at span.end and leading-whitespace trim offset shift", () => {
    const mentions: DraftMention[] = [
      { label: "@Personal Assistant", type: "user", target_id: "u-pa", start: 2, end: 21 },
    ];
    expect(tryAtomicMentionBackspace("  @Personal Assistant hi", mentions, 22, 22)).toBeNull();
    const removed = tryAtomicMentionBackspace("  @Personal Assistant hi", mentions, 21, 21);
    expect(removed).toEqual({ draft: "   hi", mentions: [], cursor: 2 });

    const trimmed = trimDraftWithMentions("  @Personal Assistant hi  ", mentions);
    expect(trimmed.draft).toBe("@Personal Assistant hi");
    expect(trimmed.mentions).toEqual([
      { label: "@Personal Assistant", type: "user", target_id: "u-pa", start: 0, end: 19 },
    ]);
  });

  it("ranks prefix display_name > substring display_name > username > agent_id", () => {
    expect(filterMentionCandidates(CANDIDATES, "al").map((c) => c.user_id)).toEqual(["u-al", "u-alice", "u-pa"]);
    expect(filterMentionCandidates(CANDIDATES, "xiaoming").map((c) => c.user_id)).toEqual(["u-xm"]);
    expect(filterMentionCandidates(CANDIDATES, "pa_main").map((c) => c.user_id)).toEqual(["u-pa"]);
  });
});

describe("ChatComposer mention interactions (bugfix-987)", () => {
  it("triggers mid-sentence and at start of existing text while preserving trailing text", () => {
    const onSubmitSpy = vi.fn();
    render(<ComposerHarness initialDraft="帮我看看 这个问题" onSubmitSpy={onSubmitSpy} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    // Insert '@' at index 0 before existing text
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "@帮我看看 这个问题", selectionStart: 1, selectionEnd: 1 } });
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("option", { name: /Personal Assistant/ }));
    expect(textarea.value).toBe("@Personal Assistant 帮我看看 这个问题");
    expect(document.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Personal Assistant");

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith(
      '<mention type="user" target_id="u-pa"/> 帮我看看 这个问题',
      "@Personal Assistant 帮我看看 这个问题",
      [{ label: "@Personal Assistant", type: "user", target_id: "u-pa", start: 0, end: 19 }],
    );
  });

  it("preserves an existing @Al binding when typing '@' directly before it to insert @Alice", () => {
    const onSubmitSpy = vi.fn();
    render(
      <ComposerHarness
        initialDraft="@Al "
        initialMentions={[{ label: "@Al", type: "user", target_id: "u-al", start: 0, end: 3 }]}
        onSubmitSpy={onSubmitSpy}
      />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "@@Al ", selectionStart: 1, selectionEnd: 1 } });
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("option", { name: /Alice/ }));
    expect(textarea.value).toBe("@Alice @Al ");
    expect(
      Array.from(document.querySelectorAll(".chat-composer-mention-highlight")).map((el) => el.textContent),
    ).toEqual(["@Alice", "@Al"]);

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith(
      '<mention type="user" target_id="u-alice"/> <mention type="user" target_id="u-al"/>',
      "@Alice @Al",
      [
        { label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 },
        { label: "@Al", type: "user", target_id: "u-al", start: 7, end: 10 },
      ],
    );
  });

  it("triggers on CJK + full-width ＠ and does not trigger or highlight emails or direct chats", () => {
    const { rerender } = render(<ComposerHarness />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "你好＠小", selectionStart: 4, selectionEnd: 4 } });
    expect(screen.getByRole("option", { name: /张小明/ })).toBeInTheDocument();

    // Email does not trigger picker or highlight
    fireEvent.change(textarea, { target: { value: "alice@example.com", selectionStart: 17, selectionEnd: 17 } });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();

    // Direct chat never triggers picker or highlights
    rerender(<ComposerHarness isGroup={false} />);
    fireEvent.change(textarea, { target: { value: "@Alice", selectionStart: 6, selectionEnd: 6 } });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();
  });

  it("atomically deletes a bound mention on Backspace at span.end without resurrecting old bindings", () => {
    const onSubmitSpy = vi.fn();
    render(<ComposerHarness onSubmitSpy={onSubmitSpy} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "@Alice", selectionStart: 6, selectionEnd: 6 } });
    fireEvent.mouseDown(screen.getByRole("option", { name: /^AL\s*Alice|Alice/ }));
    expect(textarea.value).toBe("@Alice ");
    expect(document.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Alice");

    // Delete trailing space normally, then press Backspace right at end of '@Alice'
    fireEvent.change(textarea, { target: { value: "@Alice", selectionStart: 6, selectionEnd: 6 } });
    textarea.setSelectionRange(6, 6);
    fireEvent.keyDown(textarea, { key: "Backspace" });
    expect(textarea.value).toBe("");
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();

    // Typing plain '@Alice' afterward must stay unbound plain text
    fireEvent.change(textarea, { target: { value: "email @Alice plain", selectionStart: 18, selectionEnd: 18 } });
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith("email @Alice plain", "email @Alice plain", []);
  });

  it("resets Escape dismiss on re-edit and scope switch, and allows Enter submit in empty-candidates state", () => {
    const onSubmitSpy = vi.fn();
    const { rerender } = render(<ComposerHarness scopeKey="conv-a" onSubmitSpy={onSubmitSpy} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

    // Escape dismisses, deleting and re-typing '@' re-opens picker
    fireEvent.change(textarea, { target: { value: "@", selectionStart: 1, selectionEnd: 1 } });
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.change(textarea, { target: { value: "", selectionStart: 0, selectionEnd: 0 } });
    fireEvent.change(textarea, { target: { value: "@", selectionStart: 1, selectionEnd: 1 } });
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // Dismiss in conv-a, switch to conv-b with identical '@' draft -> re-opens cleanly
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    rerender(<ComposerHarness scopeKey="conv-b" initialDraft="@" onSubmitSpy={onSubmitSpy} />);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // Empty candidates group shows empty state but Enter still submits normally
    rerender(<ComposerHarness scopeKey="conv-empty" candidates={[]} onSubmitSpy={onSubmitSpy} />);
    fireEvent.change(textarea, { target: { value: "hello @", selectionStart: 7, selectionEnd: 7 } });
    expect(document.querySelector(".chat-mention-picker")).not.toBeNull();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith("hello @", "hello @", []);
  });

  it("syncs picker visibility on caret movement and keeps mirror scrollTop aligned on scroll", () => {
    render(<ComposerHarness initialDraft="前文 @Al 后文" />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const mirror = document.querySelector(".chat-composer-highlight-mirror") as HTMLDivElement;

    // Caret initially at end (after '后文') -> no picker
    expect(screen.queryByRole("listbox")).toBeNull();

    // Move caret right after '@Al' (index 6) -> picker opens
    textarea.setSelectionRange(6, 6);
    fireEvent.select(textarea);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // ArrowDown moves highlight from 'Al' to 'Alice', then Tab selects Alice -> trailing ' 后文' preserved
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Tab" });
    expect(textarea.value).toBe("前文 @Alice 后文");
    expect(document.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Alice");

    // Moving caret back to end of bound '@Alice' (index 9) does not reopen picker
    textarea.setSelectionRange(9, 9);
    fireEvent.select(textarea);
    expect(screen.queryByRole("listbox")).toBeNull();

    // Mirror scrollTop stays synced with textarea scrollTop
    textarea.scrollTop = 48;
    fireEvent.scroll(textarea);
    expect(mirror.scrollTop).toBe(48);
  });

  it("writes exact [0, label.length) mention span when selecting group /effort slash command", () => {
    const onSubmitSpy = vi.fn();
    function SlashEffortHarness() {
      const inputRef = useRef<HTMLTextAreaElement | null>(null);
      const [draft, setDraft] = useState("");
      const [draftMentions, setDraftMentions] = useState<DraftMention[]>([]);
      return (
        <ChatComposer
          draftScopeKey="conv-slash"
          isGroup
          isMobile={false}
          visible
          placeholder="Message…"
          cancelReplyLabel="Cancel"
          inputRef={inputRef}
          draft={draft}
          draftMentions={draftMentions}
          pending={[]}
          uploads={[]}
          retryClock={0}
          slashDismissed={false}
          mentionCandidates={CANDIDATES}
          slashCommands={[{ kind: "command", name: "effort", description: "Effort", targetAgentId: "pa_main", fromAgents: ["Personal Assistant"] }]}
          renderReplyPreview={() => null}
          onDraftPatch={(patch) => {
            if (patch.draft !== undefined) setDraft(patch.draft);
            if (patch.draftMentions !== undefined) setDraftMentions(patch.draftMentions);
          }}
          onAddFiles={() => {}}
          onRemovePending={() => {}}
          onRemoveUpload={() => {}}
          onRetryUpload={() => {}}
          onSubmit={() => {
            const trimmed = trimDraftWithMentions(draft, draftMentions);
            onSubmitSpy(reconstructWireContent(trimmed.draft, trimmed.mentions), trimmed.mentions);
          }}
        />
      );
    }

    render(<SlashEffortHarness />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "/eff", selectionStart: 4, selectionEnd: 4 } });
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/effort/ }));
    expect(textarea.value).toBe("@Personal Assistant /effort ");
    expect(document.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Personal Assistant");
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith(
      '<mention type="user" target_id="u-pa"/> /effort',
      [{ label: "@Personal Assistant", type: "user", target_id: "u-pa", start: 0, end: 19 }],
    );
  });
});
