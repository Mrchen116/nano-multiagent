import { act, fireEvent, render, screen } from "@testing-library/react";
import React, { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { ChatComposer } from "./chat-composer";
import {
  buildHydratedPastedContent,
  hydrateSnapshotToDoc,
  parseCrewdenClipboardHtml,
  serializeDocToSnapshot,
} from "./composer-doc";
import type { ChatComposerHandle } from "./composer-focus-registry";
import {
  filterMentionCandidates,
  resolveMentionSpans,
  trimDraftWithMentions,
  type DraftMention,
} from "./composer-mentions";
import {
  insertComposerText,
  readComposerSnapshot,
  requireComposerEditor,
  setComposerCaretOffset,
  setComposerText,
} from "./composer-test-helpers";
import { reconstructWireContent } from "./mention-parser";

const CANDIDATES: MentionCandidate[] = [
  { user_id: "u-al", display_name: "Al", username: "al_short", subtitle: "@al_short", initials: "AL", status: "online" },
  { user_id: "u-alice", display_name: "Alice", username: "alice_dev", subtitle: "@alice_dev", initials: "AL", status: "online" },
  { user_id: "u-pa", agent_id: "pa_main", display_name: "Personal Assistant", subtitle: "My personal assistant", initials: "PA", status: "online" },
  { user_id: "u-dup-1", display_name: "Planner", username: "planner_a", subtitle: "@planner_a", initials: "PL", status: "online" },
  { user_id: "u-dup-2", display_name: "Planner", username: "planner_b", subtitle: "@planner_b", initials: "PL", status: "online" },
  { user_id: "u-xm", display_name: "张小明", username: "xiaoming", subtitle: "@xiaoming", initials: "张小", status: "online" },
  { user_id: "u-zen", agent_id: "nano-manager", display_name: "禅", subtitle: "由我管理", initials: "禅", status: "online" },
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
  const inputRef = useRef<ChatComposerHandle | null>(null);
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

describe("composer-mentions & composer-doc pure logic (refactor-1246)", () => {
  it("prevents prefix-eating and out-of-order duplicate swap on wire reconstruction", () => {
    const legacy: DraftMention[] = [{ label: "@Al", type: "user", target_id: "u-al" }];
    expect(resolveMentionSpans("@Alice 你好", legacy)).toEqual([]);
    expect(reconstructWireContent("@Alice 你好", legacy)).toBe("@Alice 你好");

    const outOfOrder: DraftMention[] = [
      { label: "@Planner", type: "user", target_id: "u-dup-1", start: 11, end: 19 },
      { label: "@Planner", type: "user", target_id: "u-dup-2", start: 0, end: 8 },
    ];
    expect(reconstructWireContent("@Planner 和 @Planner", outOfOrder)).toBe(
      '<mention type="user" target_id="u-dup-2"/> 和 <mention type="user" target_id="u-dup-1"/>',
    );
  });

  it("trims leading/trailing whitespace while shifting mention offsets accurately", () => {
    const mentions: DraftMention[] = [
      { label: "@Personal Assistant", type: "user", target_id: "u-pa", start: 2, end: 21 },
    ];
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

  it("hydrates legacy offset-less mentions and multiline paragraphs cleanly", () => {
    const doc = hydrateSnapshotToDoc({
      draft: "第一行\n\n@禅 看下",
      draftMentions: [{ label: "@禅", type: "user", target_id: "u-zen" }],
    });
    expect(doc.content).toHaveLength(3);
    expect(doc.content?.[2]?.content?.[0]).toEqual({
      type: "mention",
      attrs: { targetId: "u-zen", label: "@禅", mentionType: "user" },
    });
  });

  it("sanitizes external HTML paste while preserving Crewden internal entities and emoji code-span guards", () => {
    expect(parseCrewdenClipboardHtml("<p><b>bold</b> text</p>")).toBeNull();
    const internal = parseCrewdenClipboardHtml(
      '<p><span data-crewden-mention="u-zen" data-crewden-mention-label="@禅">@禅</span> 定位下</p>',
    );
    expect(internal).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "mention", attrs: { targetId: "u-zen", label: "@禅", mentionType: "user" } },
          { type: "text", text: " 定位下" },
        ],
      },
    ]);
    const hydrated = buildHydratedPastedContent("太棒了 [微笑]\r\n代码 `[微笑]`");
    expect(hydrated).toHaveLength(2);
    expect(hydrated[0]?.content?.[1]).toEqual({
      type: "inlineEmoji",
      attrs: { id: "smile", token: "[微笑]" },
    });
    expect(hydrated[1]?.content).toEqual([{ type: "text", text: "代码 `[微笑]`" }]);
  });
});

describe("ChatComposer Tiptap mention & CJK IME interactions (refactor-1246)", () => {
  it("preserves @禅 binding across macOS Pinyin IME multi-syllable composition (a -> a'g -> a'g'j -> 定位下)", async () => {
    const onSubmitSpy = vi.fn();
    render(<ComposerHarness onSubmitSpy={onSubmitSpy} />);
    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);

    // 1. Trigger and pick @禅
    setComposerText(textbox, "@禅");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("option", { name: /禅/ }));

    expect(readComposerSnapshot(textbox).draft).toBe("@禅 ");
    expect(document.querySelector(".chat-composer-mention-node")).toHaveTextContent("@禅");

    // 2. Simulate macOS WKWebView Pinyin IME composition: "a" -> "a'g" -> "a'g'j" -> commit "定位下"
    act(() => {
      editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
      const startPos = editor.state.selection.from;
      editor.view.dispatch(editor.state.tr.insertText("a", startPos, startPos));
      editor.view.dispatch(editor.state.tr.insertText("a'g", startPos, startPos + 1));
      editor.view.dispatch(editor.state.tr.insertText("a'g'j", startPos, startPos + 3));
      // During active IME composition, Enter must not submit
      fireEvent.keyDown(textbox, { key: "Enter", keyCode: 229 });
      expect(onSubmitSpy).not.toHaveBeenCalled();
      // Commit "定位下"
      editor.view.dispatch(editor.state.tr.insertText("定位下", startPos, startPos + 5));
      editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { data: "定位下" }));
    });
    // Wait for ProseMirror's post-compositionend flush (including Safari 200ms guard) to settle.
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    });

    // Mention node must remain blue/bound throughout and serialize to structured <mention/>
    expect(document.querySelector(".chat-composer-mention-node")).toHaveTextContent("@禅");
    const snap = serializeDocToSnapshot(editor.state.doc);
    expect(snap.draft).toBe("@禅 定位下");
    expect(snap.draftMentions).toEqual([
      { label: "@禅", type: "user", target_id: "u-zen", start: 0, end: 2 },
    ]);

    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith(
      '<mention type="user" target_id="u-zen"/> 定位下',
      "@禅 定位下",
      [{ label: "@禅", type: "user", target_id: "u-zen", start: 0, end: 2 }],
    );
  });

  it("triggers mid-sentence and at start of existing text while preserving trailing text", () => {
    const onSubmitSpy = vi.fn();
    render(<ComposerHarness initialDraft="帮我看看 这个问题" onSubmitSpy={onSubmitSpy} />);
    const textbox = screen.getByRole("textbox");

    insertComposerText(textbox, "@", 1);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("option", { name: /Personal Assistant/ }));
    expect(readComposerSnapshot(textbox).draft).toBe("@Personal Assistant 帮我看看 这个问题");
    expect(document.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Personal Assistant");

    fireEvent.keyDown(textbox, { key: "Enter" });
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
    const textbox = screen.getByRole("textbox");
    insertComposerText(textbox, "@", 1);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("option", { name: /Alice/ }));
    expect(readComposerSnapshot(textbox).draft).toBe("@Alice @Al ");
    expect(
      Array.from(document.querySelectorAll(".chat-composer-mention-highlight")).map((el) => el.textContent),
    ).toEqual(["@Alice", "@Al"]);

    fireEvent.keyDown(textbox, { key: "Enter" });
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
    const textbox = screen.getByRole("textbox");

    setComposerText(textbox, "你好＠小");
    expect(screen.getByRole("option", { name: /张小明/ })).toBeInTheDocument();

    setComposerText(textbox, "alice@example.com");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();

    rerender(<ComposerHarness isGroup={false} />);
    setComposerText(textbox, "@Alice");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();
  });

  it("atomically deletes a bound mention on Backspace without resurrecting old bindings", () => {
    const onSubmitSpy = vi.fn();
    render(<ComposerHarness onSubmitSpy={onSubmitSpy} />);
    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);

    setComposerText(textbox, "@Alice");
    fireEvent.mouseDown(screen.getByRole("option", { name: /^AL\s*Alice|Alice/ }));
    expect(readComposerSnapshot(textbox).draft).toBe("@Alice ");
    expect(document.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Alice");

    // Delete trailing space, then delete atomically with ProseMirror backspace
    act(() => {
      editor.commands.deleteRange({ from: editor.state.selection.from - 1, to: editor.state.selection.from });
    });
    expect(readComposerSnapshot(textbox).draft).toBe("@Alice");
    act(() => {
      editor.commands.keyboardShortcut("Backspace");
    });
    expect(readComposerSnapshot(textbox).draft).toBe("");
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();

    // Typing plain '@Alice' afterward must stay unbound plain text
    setComposerText(textbox, "email @Alice plain");
    expect(document.querySelector(".chat-composer-mention-highlight")).toBeNull();
    fireEvent.keyDown(textbox, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith("email @Alice plain", "email @Alice plain", []);
  });

  it("resets Escape dismiss on re-edit and scope switch, and allows Enter submit in empty-candidates state", () => {
    const onSubmitSpy = vi.fn();
    const { rerender } = render(<ComposerHarness scopeKey="conv-a" onSubmitSpy={onSubmitSpy} />);
    const textbox = screen.getByRole("textbox");

    setComposerText(textbox, "@");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(textbox, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();

    setComposerText(textbox, "");
    setComposerText(textbox, "@");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.keyDown(textbox, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    rerender(<ComposerHarness scopeKey="conv-b" initialDraft="@" onSubmitSpy={onSubmitSpy} />);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // Empty candidate list still submits cleanly on Enter
    rerender(<ComposerHarness key="conv-c" scopeKey="conv-c" candidates={[]} initialDraft="@nobody" onSubmitSpy={onSubmitSpy} />);
    const emptyTextbox = screen.getByRole("textbox");
    setComposerCaretOffset(emptyTextbox, 7);
    fireEvent.keyDown(emptyTextbox, { key: "Enter" });
    expect(onSubmitSpy).toHaveBeenCalledWith("@nobody", "@nobody", []);
  });

  it("supports Shift+Enter newline on desktop and Enter newline on mobile", () => {
    const onSubmitSpy = vi.fn();
    const { rerender } = render(<ComposerHarness key="desktop" initialDraft="第一行" onSubmitSpy={onSubmitSpy} />);
    const textbox = screen.getByRole("textbox");

    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    expect(onSubmitSpy).not.toHaveBeenCalled();
    expect(readComposerSnapshot(textbox).draft).toBe("第一行\n");

    rerender(<ComposerHarness key="mobile" isMobile initialDraft="手机行" onSubmitSpy={onSubmitSpy} />);
    const mobileTextbox = screen.getByRole("textbox");
    fireEvent.keyDown(mobileTextbox, { key: "Enter" });
    expect(onSubmitSpy).not.toHaveBeenCalled();
    expect(readComposerSnapshot(mobileTextbox).draft).toBe("手机行\n");
  });
});
