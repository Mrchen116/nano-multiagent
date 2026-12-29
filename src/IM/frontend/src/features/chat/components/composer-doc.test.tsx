import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChatComposer, type ChatComposerProps } from "./chat-composer";
import {
  buildHydratedPastedContent,
  hydrateSnapshotToDoc,
  serializeDocToSnapshot,
  type ComposerDocSnapshotFields,
} from "./composer-doc";
import type { ChatComposerHandle } from "./composer-focus-registry";
import {
  insertComposerText,
  readComposerSnapshot,
  requireComposerEditor,
} from "./composer-test-helpers";
import { TASK_LINK_ICON_PLACEHOLDER } from "./composer-task-links";
import { COMPOSER_EMOJI_PLACEHOLDER } from "../emoji/composer-emoji";

function makeBaseProps(overrides: Partial<ChatComposerProps> = {}): ChatComposerProps {
  return {
    draftScopeKey: "test-scope",
    isGroup: true,
    isMobile: false,
    visible: true,
    placeholder: "Message…",
    cancelReplyLabel: "Cancel reply",
    inputRef: createRef<ChatComposerHandle | null>(),
    draft: "",
    draftMentions: [],
    draftTaskLinks: [],
    draftEmojis: [],
    pending: [],
    uploads: [],
    retryClock: 0,
    slashDismissed: false,
    mentionCandidates: [],
    renderReplyPreview: () => null,
    onDraftPatch: vi.fn(),
    onAddFiles: vi.fn(),
    onRemovePending: vi.fn(),
    onRemoveUpload: vi.fn(),
    onRetryUpload: vi.fn(),
    onSubmit: vi.fn(),
    ...overrides,
  };
}

describe("composer-doc schema, paste sanitization, CRLF & legacy round-trip", () => {
  it("hydrates and serializes legacy mentions (without start/end), task links, emojis, and multiline text losslessly", () => {
    const taskLabel = `${TASK_LINK_ICON_PLACEHOLDER}Fix IME`;
    const emojiPlaceholder = COMPOSER_EMOJI_PLACEHOLDER;
    const draft = `@禅 请看 ${taskLabel}\n第二行 ${emojiPlaceholder}`;
    const taskStart = draft.indexOf(taskLabel);
    const emojiStart = draft.indexOf(emojiPlaceholder);

    const legacySnapshot: ComposerDocSnapshotFields = {
      draft,
      // Legacy persisted mention without start/end fields
      draftMentions: [{ target_id: "agent-zen", label: "@禅", type: "agent" }],
      draftTaskLinks: [
        {
          url: "http://localhost:5173/tasks/g-1?task=t-1",
          label: taskLabel,
          title: "Fix IME",
          start: taskStart,
          end: taskStart + taskLabel.length,
        },
      ],
      draftEmojis: [
        {
          id: "smile",
          token: "[微笑]",
          start: emojiStart,
          end: emojiStart + emojiPlaceholder.length,
        },
      ],
    };

    const docJson = hydrateSnapshotToDoc(legacySnapshot);
    expect(docJson.type).toBe("doc");
    expect(docJson.content?.length).toBe(2);

    render(
      <ChatComposer
        {...makeBaseProps({
          draft: legacySnapshot.draft,
          draftMentions: legacySnapshot.draftMentions,
          draftTaskLinks: legacySnapshot.draftTaskLinks,
          draftEmojis: legacySnapshot.draftEmojis,
        })}
      />,
    );

    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);
    const roundTripped = serializeDocToSnapshot(editor.state.doc);

    expect(roundTripped.draft).toBe(draft);
    expect(roundTripped.draftMentions).toEqual([
      {
        target_id: "agent-zen",
        label: "@禅",
        type: "agent",
        start: 0,
        end: 2,
      },
    ]);
    expect(roundTripped.draftTaskLinks).toEqual([
      {
        url: "http://localhost:5173/tasks/g-1?task=t-1",
        label: taskLabel,
        title: "Fix IME",
        start: taskStart,
        end: taskStart + taskLabel.length,
      },
    ]);
    expect(roundTripped.draftEmojis).toEqual([
      {
        id: "smile",
        token: "[微笑]",
        start: emojiStart,
        end: emojiStart + emojiPlaceholder.length,
      },
    ]);
  });

  it("normalizes CRLF and CR line endings and preserves code-span emoji literals when building pasted content", () => {
    const content = buildHydratedPastedContent("line1\r\n`[微笑]` [微笑]\rline3");
    expect(content).toHaveLength(3);
    expect(content[0].content).toEqual([{ type: "text", text: "line1" }]);
    // Second line keeps `[微笑]` inside backticks as plain text and hydrates bare [微笑] as inlineEmoji
    expect(content[1].content).toEqual([
      { type: "text", text: "`[微笑]` " },
      { type: "inlineEmoji", attrs: { id: "smile", token: "[微笑]" } },
    ]);
    expect(content[2].content).toEqual([{ type: "text", text: "line3" }]);
  });

  it("sanitizes external rich HTML pastes into plain text while preserving internal Crewden atom pastes", () => {
    const onDraftPatch = vi.fn();
    const { rerender } = render(<ChatComposer {...makeBaseProps({ onDraftPatch })} />);
    const textbox = screen.getByRole("textbox");

    // 1. External rich HTML (with <b>, <a>, <script>, CRLF plain text) must paste as clean plain text.
    act(() => {
      fireEvent.paste(textbox, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/html", "text/plain"],
          getData: (type: string) => {
            if (type === "text/html") {
              return '<b>bold</b><a href="https://evil.example">link</a><script>window.__xss=1</script>';
            }
            if (type === "text/plain") {
              return "bold link\r\nsecond line";
            }
            return "";
          },
        },
      });
    });

    const afterExternal = readComposerSnapshot(textbox);
    expect(afterExternal.draft).toBe("bold link\nsecond line");
    expect(textbox.querySelector("b, strong, a, script")).toBeNull();
    expect(textbox.querySelectorAll("p")).toHaveLength(2);

    // 2. Internal Crewden HTML paste preserves MentionNode + InlineEmojiNode atoms.
    rerender(<ChatComposer {...makeBaseProps({ draftScopeKey: "test-scope-2", onDraftPatch })} />);

    const internalHtml =
      '<p><span data-crewden-mention="agent-zen" data-crewden-mention-label="@禅" data-crewden-mention-type="agent">@禅</span> <span data-crewden-emoji-id="smile" data-crewden-emoji-token="[微笑]">[微笑]</span></p>';

    act(() => {
      fireEvent.paste(textbox, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/html", "text/plain"],
          getData: (type: string) => {
            if (type === "text/html") return internalHtml;
            if (type === "text/plain") return "@禅 [微笑]";
            return "";
          },
        },
      });
    });

    const afterInternal = readComposerSnapshot(textbox);
    expect(afterInternal.draft).toBe(`@禅 ${COMPOSER_EMOJI_PLACEHOLDER}`);
    expect(afterInternal.draftMentions).toEqual([
      { target_id: "agent-zen", label: "@禅", type: "agent", start: 0, end: 2 },
    ]);
    expect(afterInternal.draftEmojis).toEqual([
      { id: "smile", token: "[微笑]", start: 3, end: 3 + COMPOSER_EMOJI_PLACEHOLDER.length },
    ]);
  });

  it("supports Shift+Enter paragraph splits and undo/redo history commands", () => {
    render(<ChatComposer {...makeBaseProps()} />);

    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);

    insertComposerText(textbox, "hello");
    act(() => {
      fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    });
    insertComposerText(textbox, "world");

    expect(readComposerSnapshot(textbox).draft).toBe("hello\nworld");
    expect(textbox.querySelectorAll("p")).toHaveLength(2);

    act(() => {
      editor.commands.undo();
    });
    expect(readComposerSnapshot(textbox).draft).not.toBe("hello\nworld");

    act(() => {
      editor.commands.redo();
    });
    expect(readComposerSnapshot(textbox).draft).toBe("hello\nworld");
  });

  it("shows placeholder decoration on empty mount and restores it immediately after clearing draft", () => {
    const { rerender } = render(
      <ChatComposer {...makeBaseProps({ placeholder: "发到日常协作…", draft: "" })} />,
    );
    const textbox = screen.getByRole("textbox");
    expect(textbox.querySelector("p.is-editor-empty")?.getAttribute("data-placeholder")).toBe(
      "发到日常协作…",
    );

    rerender(
      <ChatComposer {...makeBaseProps({ placeholder: "发到日常协作…", draft: "hello" })} />,
    );
    expect(textbox.querySelector("p.is-editor-empty")).toBeNull();

    rerender(
      <ChatComposer {...makeBaseProps({ placeholder: "发到日常协作…", draft: "" })} />,
    );
    expect(textbox.querySelector("p.is-editor-empty")?.getAttribute("data-placeholder")).toBe(
      "发到日常协作…",
    );
  });

  it("preserves internal MentionNode across copy/paste when WKWebView omits text/html, without bypassing external HTML sanitization", () => {
    const { rerender } = render(
      <ChatComposer
        {...makeBaseProps({
          draftScopeKey: "wk-copy-1",
          draft: "@禅 剪贴板测试",
          draftMentions: [
            { target_id: "agent-zen", label: "@禅", type: "agent", start: 0, end: 2 },
          ],
        })}
      />,
    );

    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);
    act(() => {
      editor.commands.selectAll();
      fireEvent.copy(textbox);
    });

    // Clear and paste with plain text only (simulating macOS WKWebView stripping public.html)
    rerender(<ChatComposer {...makeBaseProps({ draftScopeKey: "wk-copy-2", draft: "" })} />);
    act(() => {
      fireEvent.paste(textbox, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? "@禅 剪贴板测试" : ""),
        },
      });
    });

    const pastedInternal = readComposerSnapshot(textbox);
    expect(pastedInternal.draft).toBe("@禅 剪贴板测试");
    expect(pastedInternal.draftMentions).toEqual([
      { target_id: "agent-zen", label: "@禅", type: "agent", start: 0, end: 2 },
    ]);

    // External HTML with the exact same plain text must NOT trigger the internal fallback
    rerender(<ChatComposer {...makeBaseProps({ draftScopeKey: "wk-copy-3", draft: "" })} />);
    act(() => {
      fireEvent.paste(textbox, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/html", "text/plain"],
          getData: (type: string) => {
            if (type === "text/html") return "<b>@禅 剪贴板测试</b>";
            if (type === "text/plain") return "@禅 剪贴板测试";
            return "";
          },
        },
      });
    });

    const pastedExternal = readComposerSnapshot(textbox);
    expect(pastedExternal.draft).toBe("@禅 剪贴板测试");
    expect(pastedExternal.draftMentions).toEqual([]);
  });

  it("replaces an active selection with a paragraph break on desktop Shift+Enter and mobile Enter (F-01)", () => {
    const { rerender } = render(
      <ChatComposer {...makeBaseProps({ draftScopeKey: "f01-desktop", draft: "hello world!" })} />,
    );

    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);

    // Select "world" (linear offsets 6..11 -> ProseMirror positions 7..12 inside single paragraph)
    act(() => {
      editor.commands.setTextSelection({ from: 7, to: 12 });
      fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    });

    expect(readComposerSnapshot(textbox).draft).toBe("hello \n!");
    expect(textbox.querySelectorAll("p")).toHaveLength(2);

    // Mobile Enter with non-empty selection behaves identically
    rerender(
      <ChatComposer
        {...makeBaseProps({
          draftScopeKey: "f01-mobile",
          isMobile: true,
          draft: "alpha beta gamma",
        })}
      />,
    );

    // Select "beta " (linear offsets 6..11 -> ProseMirror positions 7..12)
    act(() => {
      editor.commands.setTextSelection({ from: 7, to: 12 });
      fireEvent.keyDown(textbox, { key: "Enter" });
    });

    expect(readComposerSnapshot(textbox).draft).toBe("alpha \ngamma");
    expect(textbox.querySelectorAll("p")).toHaveLength(2);
  });

  it("strips Windows CF_HTML StartFragment wrapper newlines so internal Ctrl+C/Ctrl+V produces no phantom blank line", () => {
    render(<ChatComposer {...makeBaseProps({ draftScopeKey: "win-cf-html" })} />);
    const textbox = screen.getByRole("textbox");

    const winCfHtml =
      '<html>\r\n<body>\r\n<!--StartFragment--><p data-pm-slice="0 0 []"><span data-crewden-mention="u_zen" data-crewden-mention-label="@禅" data-crewden-mention-type="user">@禅</span> Win蓝字剪贴板</p><!--EndFragment-->\r\n</body>\r\n</html>';

    act(() => {
      fireEvent.paste(textbox, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/html", "text/plain"],
          getData: (type: string) => {
            if (type === "text/html") return winCfHtml;
            if (type === "text/plain") return "@禅 Win蓝字剪贴板";
            return "";
          },
        },
      });
    });

    const snap = readComposerSnapshot(textbox);
    expect(snap.draft).toBe("@禅 Win蓝字剪贴板");
    expect(snap.draftMentions).toEqual([
      { target_id: "u_zen", label: "@禅", type: "user", start: 0, end: 2 },
    ]);
    expect(textbox.querySelectorAll("p")).toHaveLength(1);
  });
});
