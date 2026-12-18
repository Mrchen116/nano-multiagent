import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ChatComposer } from "./chat-composer";
import {
  composerStoreFor,
  editComposerDraft,
  resetComposerStores,
  type ComposerSnapshot,
} from "./composer-draft-store";
import type { DraftMention } from "./composer-mentions";
import {
  appendTaskLinkToDraft,
  reconcileDraftTaskLinks,
  tryAtomicTaskLinkDeletion,
  type DraftTaskLink,
} from "./composer-task-links";
import { reconstructWireContent, trimDraftWithEntities } from "./mention-parser";

function TaskLinkComposerHarness({
  initialDraft = "",
  initialMentions = [],
  initialTaskLinks = [],
  isGroup = false,
  onOpenTaskLink = vi.fn(),
  onSubmitSpy = vi.fn(),
}: {
  initialDraft?: string;
  initialMentions?: DraftMention[];
  initialTaskLinks?: DraftTaskLink[];
  isGroup?: boolean;
  onOpenTaskLink?: (url: string) => void;
  onSubmitSpy?: (wire: string, displayDraft: string, taskLinks: DraftTaskLink[]) => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState(initialDraft);
  const [draftMentions, setDraftMentions] = useState<DraftMention[]>(initialMentions);
  const [draftTaskLinks, setDraftTaskLinks] = useState<DraftTaskLink[]>(initialTaskLinks);

  return (
    <ChatComposer
      draftScopeKey="conv-task-link"
      isGroup={isGroup}
      isMobile={false}
      visible
      placeholder="Message"
      inputAriaLabel="Message"
      cancelReplyLabel="Cancel"
      inputRef={inputRef}
      draft={draft}
      draftMentions={draftMentions}
      draftTaskLinks={draftTaskLinks}
      pending={[]}
      uploads={[]}
      retryClock={0}
      slashDismissed={false}
      mentionCandidates={[
        { user_id: "u-alice", display_name: "Alice", username: "alice", initials: "A", status: "online" },
        { user_id: "u-zen", display_name: "禅", agent_id: "zen", initials: "禅", status: "online" },
      ]}
      renderReplyPreview={() => null}
      onDraftPatch={(patch: Partial<ComposerSnapshot>) => {
        if (patch.draft !== undefined) setDraft(patch.draft);
        if (patch.draftMentions !== undefined) setDraftMentions(patch.draftMentions);
        if (patch.draftTaskLinks !== undefined) setDraftTaskLinks(patch.draftTaskLinks);
      }}
      onAddFiles={() => undefined}
      onRemovePending={() => undefined}
      onRemoveUpload={() => undefined}
      onRetryUpload={() => undefined}
      onOpenTaskLink={onOpenTaskLink}
      onSubmit={() => {
        const trimmed = trimDraftWithEntities(draft, draftMentions, draftTaskLinks);
        onSubmitSpy(
          reconstructWireContent(trimmed.draft, trimmed.mentions, trimmed.taskLinks),
          trimmed.draft,
          trimmed.taskLinks,
        );
      }}
    />
  );
}

describe("composer task links", () => {
  it("renders clean clickable task title in direct and group chats without raw markdown", () => {
    const seeded = appendTaskLinkToDraft("", [], [], {
      label: "让 PA 私聊里更新后的结果容易找对",
      url: "/tasks/tg_0d957d3f?scope=n1&node=n1",
    });

    render(
      <TaskLinkComposerHarness
        initialDraft={seeded.draft}
        initialTaskLinks={seeded.taskLinks}
        isGroup={false}
      />,
    );

    const textarea = screen.getByRole("textbox");
    expect(textarea).toHaveValue("让 PA 私聊里更新后的结果容易找对");
    const linkEl = document.querySelector(".chat-composer-task-link");
    expect(linkEl).not.toBeNull();
    expect(linkEl).toHaveTextContent("让 PA 私聊里更新后的结果容易找对");
    expect(linkEl?.getAttribute("data-task-link-url")).toBe("/tasks/tg_0d957d3f?scope=n1&node=n1");
  });

  it("atomically deletes the entire task link on one Backspace at span.end without touching adjacent prose", () => {
    const taskLink: DraftTaskLink = {
      label: "重构同步链",
      url: "/tasks/tg_1?scope=n1&node=n1",
      start: 3,
      end: 8,
    };
    render(
      <TaskLinkComposerHarness
        initialDraft="先看 重构同步链 这啥意思"
        initialTaskLinks={[taskLink]}
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.setSelectionRange(8, 8);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: "Backspace" });

    expect(textarea).toHaveValue("先看  这啥意思");
    expect(document.querySelector(".chat-composer-task-link")).toBeNull();
  });

  it("atomically deletes via native beforeinput and mobile soft-keyboard single-char tail deletion fallback", () => {
    const taskLink: DraftTaskLink = {
      label: "验证任务",
      url: "/tasks/tg_2?scope=n1&node=n1",
      start: 2,
      end: 6,
    };

    // Pure helper fallback for mobile soft keyboard deleting last char of link.
    const reconciled = reconcileDraftTaskLinks("看 验证任务 吧", "看 验证任 吧", [taskLink], 5);
    expect(reconciled.expandedAtomic).toBe(true);
    expect(reconciled.draft).toBe("看  吧");
    expect(reconciled.taskLinks).toEqual([]);
    expect(reconciled.cursor).toBe(2);

    // Native beforeinput deleteContentBackward in component.
    render(<TaskLinkComposerHarness initialDraft="看 验证任务 吧" initialTaskLinks={[taskLink]} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.setSelectionRange(6, 6);
    const event = new InputEvent("beforeinput", {
      inputType: "deleteContentBackward",
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      textarea.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(textarea).toHaveValue("看  吧");
    expect(document.querySelector(".chat-composer-task-link")).toBeNull();
  });

  it("opens the linked task when clicking the title rect and ignores clicks on empty space", () => {
    const onOpenTaskLink = vi.fn();
    const taskLink: DraftTaskLink = {
      label: "需求评审",
      url: "/tasks/tg_click?scope=n1&node=n2",
      start: 0,
      end: 4,
    };
    render(
      <TaskLinkComposerHarness
        initialDraft="需求评审 补充说明"
        initialTaskLinks={[taskLink]}
        onOpenTaskLink={onOpenTaskLink}
      />,
    );

    const mirror = document.querySelector(".chat-composer-highlight-mirror") as HTMLElement;
    const span = document.querySelector(".chat-composer-task-link") as HTMLElement;
    mirror.getBoundingClientRect = () => new DOMRect(0, 0, 320, 80);
    span.getClientRects = () => [new DOMRect(12, 8, 64, 22)] as unknown as DOMRectList;

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.setSelectionRange(2, 2);

    // Clicking inside the link rect navigates.
    fireEvent.pointerDown(textarea, { clientX: 30, clientY: 16, button: 0 });
    fireEvent.click(textarea, { clientX: 30, clientY: 16, button: 0, detail: 1 });
    expect(onOpenTaskLink).toHaveBeenCalledTimes(1);
    expect(onOpenTaskLink).toHaveBeenCalledWith("/tasks/tg_click?scope=n1&node=n2");

    // Clicking empty space to the right of the link does NOT navigate.
    onOpenTaskLink.mockClear();
    textarea.setSelectionRange(4, 4);
    fireEvent.pointerDown(textarea, { clientX: 160, clientY: 16, button: 0 });
    fireEvent.click(textarea, { clientX: 160, clientY: 16, button: 0, detail: 1 });
    expect(onOpenTaskLink).not.toHaveBeenCalled();

    // Double-click (detail === 2) does NOT navigate.
    fireEvent.pointerDown(textarea, { clientX: 30, clientY: 16, button: 0 });
    fireEvent.click(textarea, { clientX: 30, clientY: 16, button: 0, detail: 2 });
    expect(onOpenTaskLink).not.toHaveBeenCalled();
  });

  it("shifts task links when deleting a preceding @mention and never triggers pickers for @ or / inside a task title", () => {
    const mention: DraftMention = { label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 };
    const title = "评审 @Alice /new 方案";
    const taskLink: DraftTaskLink = {
      label: title,
      url: "/tasks/tg_at?scope=n1&node=n1",
      start: 7,
      end: 7 + title.length,
    };

    render(
      <TaskLinkComposerHarness
        initialDraft={`@Alice ${title}`}
        initialMentions={[mention]}
        initialTaskLinks={[taskLink]}
        isGroup
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    // Caret at end of task link containing `@Alice` and `/new` must NOT open mention or slash pickers.
    textarea.setSelectionRange(taskLink.end, taskLink.end);
    fireEvent.select(textarea);
    expect(screen.queryByRole("listbox")).toBeNull();

    // Backspace immediately after `@Alice` deletes `@Alice` atomically and shifts the task link left.
    textarea.setSelectionRange(6, 6);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: "Backspace" });

    expect(textarea).toHaveValue(" 评审 @Alice /new 方案");
    const linkEl = document.querySelector(".chat-composer-task-link");
    expect(linkEl).toHaveTextContent("评审 @Alice /new 方案");
  });

  it("serializes mentions and task links in a single pass, escaping brackets and preserving @ inside titles", () => {
    const onSubmitSpy = vi.fn();
    const title = "[紧急] 评审 @Alice 方案";
    const mention: DraftMention = { label: "@禅", type: "user", target_id: "u-zen", start: 2, end: 4 };
    const taskLink: DraftTaskLink = {
      label: title,
      url: "/tasks/tg_9?scope=n1&node=n3",
      start: 5,
      end: 5 + title.length,
    };
    render(
      <TaskLinkComposerHarness
        initialDraft={`  @禅 ${title} 请确认  `}
        initialMentions={[mention]}
        initialTaskLinks={[taskLink]}
        isGroup
        onSubmitSpy={onSubmitSpy}
      />,
    );

    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    expect(onSubmitSpy).toHaveBeenCalledWith(
      '<mention type="user" target_id="u-zen"/> [\\[紧急\\] 评审 @Alice 方案](/tasks/tg_9?scope=n1&node=n3) 请确认',
      `@禅 ${title} 请确认`,
      [{ label: title, url: "/tasks/tg_9?scope=n1&node=n3", start: 3, end: 3 + title.length }],
    );
  });

  it("persists and restores draftTaskLinks in localStorage across store reloads", () => {
    resetComposerStores();
    const store = composerStoreFor("u-persist");
    const seeded = appendTaskLinkToDraft("备注", [], [], {
      label: "跨刷新任务",
      url: "/tasks/tg_p?scope=n1&node=n1",
    });
    editComposerDraft(store, "conv-p", {
      draft: seeded.draft,
      draftMentions: seeded.mentions,
      draftTaskLinks: seeded.taskLinks,
    });

    // Simulate reload by inspecting persisted localStorage payload directly.
    const key = `crewden:composer-drafts::${window.location.origin}::u-persist`;
    const raw = window.localStorage.getItem(key);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed["conv-p"].draft).toBe("备注\n\n跨刷新任务");
    expect(parsed["conv-p"].draftTaskLinks).toEqual([
      { label: "跨刷新任务", title: "跨刷新任务", url: "/tasks/tg_p?scope=n1&node=n1", start: 4, end: 9 },
    ]);
    resetComposerStores();
  });

  it("renders inline task tag chrome (icon + muted label + title) without leaking decoration into wire Markdown", () => {
    const onSubmitSpy = vi.fn();
    const seeded = appendTaskLinkToDraft("", [], [], {
      label: "整理发布说明",
      url: "/tasks/tg_tag?scope=n1&node=n1",
      tagLabel: "任务",
    });
    expect(seeded.draft).toBe("\u2003\u2060任务 · 整理发布说明");

    render(
      <TaskLinkComposerHarness
        initialDraft={`  ${seeded.draft} 帮我看下  `}
        initialTaskLinks={seeded.taskLinks.map((l) => ({ ...l, start: l.start + 2, end: l.end + 2 }))}
        onSubmitSpy={onSubmitSpy}
      />,
    );

    const linkEl = document.querySelector(".chat-composer-task-link");
    expect(linkEl).not.toBeNull();
    expect(linkEl?.querySelector(".chat-composer-task-link-icon")).not.toBeNull();
    expect(linkEl?.querySelector(".chat-composer-task-link-prefix")).toHaveTextContent("任务 ·");
    expect(linkEl?.querySelector(".chat-composer-task-link-title")).toHaveTextContent("整理发布说明");

    // Trimming preserves leading icon-slot inside span, and wire serialization emits ONLY `[title](url)`.
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    expect(onSubmitSpy).toHaveBeenCalledWith(
      "[整理发布说明](/tasks/tg_tag?scope=n1&node=n1) 帮我看下",
      "\u2003\u2060任务 · 整理发布说明 帮我看下",
      [
        {
          label: "\u2003\u2060任务 · 整理发布说明",
          title: "整理发布说明",
          url: "/tasks/tg_tag?scope=n1&node=n1",
          start: 0,
          end: seeded.draft.length,
        },
      ],
    );
  });

  it("supports forward Delete at span.start and ArrowLeft/ArrowRight atomic jumping", () => {
    const taskLink: DraftTaskLink = {
      label: "目标卡",
      url: "/tasks/tg_nav?scope=n1&node=n1",
      start: 2,
      end: 5,
    };
    const forward = tryAtomicTaskLinkDeletion("前 目标卡 后", [], [taskLink], 2, 2, "forward");
    expect(forward).toEqual({
      draft: "前  后",
      mentions: [],
      taskLinks: [],
      cursor: 2,
    });

    render(<TaskLinkComposerHarness initialDraft="前 目标卡 后" initialTaskLinks={[taskLink]} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    textarea.setSelectionRange(5, 5);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: "ArrowLeft" });
    expect(textarea.selectionStart).toBe(2);

    fireEvent.keyDown(textarea, { key: "ArrowRight" });
    expect(textarea.selectionStart).toBe(5);
  });
});
