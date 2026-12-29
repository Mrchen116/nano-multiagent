import { act } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { getComposerEditorForElement } from "./chat-composer";
import { serializeDocToSnapshot, type ComposerDocSnapshotFields } from "./composer-doc";

/** Return the mounted Tiptap `Editor` for a rendered `role="textbox"` composer element. */
export function requireComposerEditor(textbox: HTMLElement): Editor {
  const editor = getComposerEditorForElement(textbox);
  if (!editor) {
    throw new Error("Expected mounted Tiptap composer editor on textbox element");
  }
  return editor;
}

/** Read the serialized snapshot text (`draft` + spans) currently held by a Tiptap composer. */
export function readComposerSnapshot(textbox: HTMLElement): ComposerDocSnapshotFields {
  return serializeDocToSnapshot(requireComposerEditor(textbox).state.doc);
}

/** Replace the composer content with plain text and move caret to `caret` (default end). */
export function setComposerText(textbox: HTMLElement, text: string, caret = text.length): void {
  const editor = requireComposerEditor(textbox);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  act(() => {
    editor.commands.setContent(
      {
        type: "doc",
        content: lines.map((line) =>
          line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" },
        ),
      },
      { emitUpdate: true },
    );
    setComposerCaretOffset(textbox, caret);
  });
}

/** Insert plain text at the current selection (or a specific ProseMirror position) inside the composer. */
export function insertComposerText(textbox: HTMLElement, text: string, atPos?: number): void {
  const editor = requireComposerEditor(textbox);
  act(() => {
    const from = typeof atPos === "number" ? atPos : editor.state.selection.from;
    const to = typeof atPos === "number" ? atPos : editor.state.selection.to;
    const tr = editor.state.tr.insertText(text, from, to);
    const nextCaret = from + text.length;
    tr.setSelection(TextSelection.create(tr.doc, Math.min(nextCaret, tr.doc.content.size - 1)));
    editor.view.dispatch(tr);
  });
}

/**
 * Place a collapsed ProseMirror text selection at a linear text offset within the composer
 * (counting each inline atom node by its snapshot `label` length or 1 for emoji, `\n` for paragraph break).
 */
export function setComposerCaretOffset(textbox: HTMLElement, linearOffset: number): void {
  const editor = requireComposerEditor(textbox);
  const pos = linearOffsetToPmPos(editor, linearOffset);
  act(() => {
    const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos));
    editor.view.dispatch(tr);
  });
}

/** Map a linear UTF-16 draft offset (matching `ComposerSnapshot.draft`) to a ProseMirror document position. */
export function linearOffsetToPmPos(editor: Editor, targetOffset: number): number {
  const { doc } = editor.state;
  let seen = 0;
  let result = 1;
  let found = false;

  doc.forEach((block, blockOffset, blockIndex) => {
    if (found) return;
    if (blockIndex > 0) {
      if (targetOffset <= seen) {
        result = blockOffset;
        found = true;
        return;
      }
      seen += 1; // newline between paragraphs
    }
    const contentStart = blockOffset + 1;
    let pmOff = 0;
    if (targetOffset === seen) {
      result = contentStart;
      found = true;
      return;
    }
    block.forEach((child) => {
      if (found) return;
      const childStart = contentStart + pmOff;
      if (child.isText) {
        const len = (child.text ?? "").length;
        if (targetOffset <= seen + len) {
          result = childStart + (targetOffset - seen);
          found = true;
          return;
        }
        seen += len;
      } else {
        const snapLen =
          child.type.name === "inlineEmoji" ? 1 : String(child.attrs.label ?? "").length;
        if (targetOffset <= seen) {
          result = childStart;
          found = true;
          return;
        }
        if (targetOffset <= seen + snapLen) {
          result = childStart + child.nodeSize;
          found = true;
          return;
        }
        seen += snapLen;
      }
      pmOff += child.nodeSize;
    });
    if (!found) {
      result = contentStart + block.content.size;
    }
  });

  return Math.max(1, Math.min(result, doc.content.size - 1));
}
