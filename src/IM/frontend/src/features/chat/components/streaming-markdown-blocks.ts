const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const BLANK_LINE_RE = /^[ \t]*$/;
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/;
const BLOCKQUOTE_RE = /^[ ]{0,3}>/;
const LIST_ITEM_RE = /^[ ]{0,3}(?:[-+*]|\d+[.)])[ \t]/;

export interface StreamingMarkdownBlocks {
  completedBlocks: string[];
  activeBlock: string;
}

/**
 * Split streaming Markdown into immutable completed top-level blocks and one
 * trailing active block so incremental renders stay O(L) instead of O(L²).
 *
 * Splitting only happens on blank lines outside fenced code blocks (` ``` ` /
 * `~~~`) and HTML comments, and never breaks indented list continuations,
 * contiguous list items, or multi-paragraph blockquotes. Once a message
 * completes, callers render the full string directly so cross-block Markdown
 * constructs (such as reference-style link definitions) remain 100% faithful.
 */
export function splitStreamingMarkdownBlocks(content: string): StreamingMarkdownBlocks {
  if (!content) return { completedBlocks: [], activeBlock: "" };

  const normalized = content.includes("\r") ? content.replace(/\r\n?/g, "\n") : content;
  const lines = normalized.split("\n");
  const completedBlocks: string[] = [];
  let blockStartLine = 0;
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;
  let inHtmlComment = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    if (fenceChar !== null) {
      const trimmed = line.replace(/[ \t]+$/, "");
      const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})$/.exec(trimmed);
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLength) {
        fenceChar = null;
        fenceLength = 0;
      }
      continue;
    }

    if (inHtmlComment) {
      if (line.includes("-->")) {
        inHtmlComment = false;
      }
      continue;
    }

    const openMatch = FENCE_OPEN_RE.exec(line);
    if (openMatch) {
      const marker = openMatch[1]!;
      const info = openMatch[2] ?? "";
      if (marker[0] === "~" || !info.includes("`")) {
        fenceChar = marker[0] as "`" | "~";
        fenceLength = marker.length;
        continue;
      }
    }

    if (line.includes("<!--") && !line.includes("-->")) {
      inHtmlComment = true;
      continue;
    }

    if (BLANK_LINE_RE.test(line)) {
      // Find the next non-blank line to check if this blank line truly ends a top-level block.
      let nextNonBlank = i + 1;
      while (nextNonBlank < lines.length && BLANK_LINE_RE.test(lines[nextNonBlank]!)) {
        nextNonBlank += 1;
      }
      if (nextNonBlank >= lines.length) {
        // Trailing blank lines stay attached to the active block.
        break;
      }

      const nextLine = lines[nextNonBlank]!;
      const currentBlockFirstLine = lines[blockStartLine] ?? "";
      let prevNonBlankIdx = i - 1;
      while (prevNonBlankIdx > blockStartLine && BLANK_LINE_RE.test(lines[prevNonBlankIdx]!)) {
        prevNonBlankIdx -= 1;
      }
      const prevNonBlankLine = prevNonBlankIdx >= blockStartLine ? (lines[prevNonBlankIdx] ?? "") : "";

      // Never split before an indented continuation (e.g. code or paragraph inside a list item).
      if (INDENTED_CONTINUATION_RE.test(nextLine)) {
        i = nextNonBlank - 1;
        continue;
      }
      // Keep multi-paragraph blockquotes together.
      if ((BLOCKQUOTE_RE.test(currentBlockFirstLine) || BLOCKQUOTE_RE.test(prevNonBlankLine)) && BLOCKQUOTE_RE.test(nextLine)) {
        i = nextNonBlank - 1;
        continue;
      }
      // Keep loose list items together so ordered list numbering stays continuous.
      if ((LIST_ITEM_RE.test(currentBlockFirstLine) || LIST_ITEM_RE.test(prevNonBlankLine)) && LIST_ITEM_RE.test(nextLine)) {
        i = nextNonBlank - 1;
        continue;
      }

      const blockText = lines.slice(blockStartLine, i).join("\n");
      if (blockText.trim().length > 0) {
        completedBlocks.push(blockText);
      }
      blockStartLine = nextNonBlank;
      i = nextNonBlank - 1;
    }
  }

  const activeBlock = lines.slice(blockStartLine).join("\n");
  return { completedBlocks, activeBlock };
}
