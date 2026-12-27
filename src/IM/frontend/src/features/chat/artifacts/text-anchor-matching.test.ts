import { describe, expect, it } from "vitest";
import {
  applyMultiNodeTextHighlights,
  buildFlatTextIndex,
  captureTextSelectionContext,
  locateTextQuoteRange,
} from "./text-anchor-matching";

describe("text-anchor-matching W3C context disambiguation & multi-node highlights", () => {
  it("disambiguates repeated identical phrases via prefix/suffix and text_start/text_end", () => {
    const root = document.createElement("div");
    root.innerHTML =
      "<p>First section mentions latency budget for startup.</p>" +
      "<p>Second section mentions latency budget for streaming.</p>" +
      "<p>Third section mentions latency budget for shutdown.</p>";
    document.body.appendChild(root);
    try {
      const index = buildFlatTextIndex(root);
      const secondP = root.querySelectorAll("p")[1]!;
      const textNode = secondP.firstChild as Text;
      const startOffset = (textNode.nodeValue ?? "").indexOf("latency budget");
      const range = document.createRange();
      range.setStart(textNode, startOffset);
      range.setEnd(textNode, startOffset + "latency budget".length);

      const captured = captureTextSelectionContext(root, range);
      expect(captured).not.toBeNull();
      expect(captured!.quote).toBe("latency budget");
      expect(captured!.prefix).toContain("Second section mentions ");
      expect(captured!.suffix).toContain(" for streaming.");

      // Exact fast path
      const direct = locateTextQuoteRange(index, captured!);
      expect(direct).toEqual({ start: captured!.text_start, end: captured!.text_end });

      // Shifted offsets (simulating document edit earlier in file) still pick second occurrence via prefix/suffix
      const shifted = locateTextQuoteRange(index, {
        quote: captured!.quote,
        prefix: captured!.prefix,
        suffix: captured!.suffix,
      });
      expect(shifted).toEqual({ start: captured!.text_start, end: captured!.text_end });
    } finally {
      root.remove();
    }
  });

  it("wraps quotes spanning inline formatting tags and PDF spans without breaking DOM and cleanly unwraps", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p>The <strong>quick <em>brown</em></strong> <code>fox</code> jumps over.</p>' +
      '<span class="katex-mathml">quick brown fox</span>';
    const originalHtml = root.innerHTML;
    document.body.appendChild(root);
    try {
      const index = buildFlatTextIndex(root);
      // .katex-mathml must be excluded so math does not duplicate text or corrupt offsets
      expect(index.text).toBe("The quick brown fox jumps over.");

      const unwrap = applyMultiNodeTextHighlights(
        root,
        [
          {
            id: "ann-1",
            selector: { quote: "quick brown fox", prefix: "The ", suffix: " jumps" },
            payload: { id: "ann-1" },
          },
        ],
        target => {
          const mark = document.createElement("mark");
          mark.dataset.artifactHighlightId = target.id;
          return mark;
        },
      );

      const marks = root.querySelectorAll('mark[data-artifact-highlight-id="ann-1"]');
      // Spans across <strong>, <em>, whitespace text node, and <code>
      expect(marks.length).toBeGreaterThanOrEqual(3);
      const highlightedText = Array.from(marks)
        .map(m => m.textContent)
        .join("");
      expect(highlightedText).toBe("quick brown fox");

      // Unwrap must losslessly restore original DOM structure
      unwrap();
      expect(root.querySelectorAll("mark").length).toBe(0);
      expect(root.innerHTML).toBe(originalHtml);
    } finally {
      root.remove();
    }
  });

  it("matches multi-span PDF text layers even when whitespace differs between spans", () => {
    const root = document.createElement("div");
    root.className = "textLayer";
    root.innerHTML = "<span>Opaque  </span><span>origin\n</span><span>sandbox</span>";
    document.body.appendChild(root);
    try {
      const index = buildFlatTextIndex(root);
      const matched = locateTextQuoteRange(index, {
        quote: "Opaque origin sandbox",
      });
      expect(matched).not.toBeNull();
      const unwrap = applyMultiNodeTextHighlights(
        root,
        [{ id: "pdf-1", selector: { quote: "Opaque origin sandbox" }, payload: null }],
        target => {
          const mark = document.createElement("mark");
          mark.dataset.artifactHighlightId = target.id;
          return mark;
        },
      );
      expect(root.querySelectorAll('mark[data-artifact-highlight-id="pdf-1"]').length).toBe(3);
      unwrap();
      expect(root.querySelectorAll("mark").length).toBe(0);
    } finally {
      root.remove();
    }
  });

  it("preserves newlines across paragraphs and handles triple-click endOffset=0 without capturing the next paragraph", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p id='p1'>First paragraph</p><p id='p2'>Second paragraph</p>";
    document.body.appendChild(root);
    try {
      const p1 = root.querySelector("#p1")!;
      const p2 = root.querySelector("#p2")!;

      // Cross-paragraph selection preserves newline and round-trips through locateTextQuoteRange
      const crossRange = document.createRange();
      crossRange.setStart(p1.firstChild!, 6);
      crossRange.setEnd(p2.firstChild!, 6);
      const crossCaptured = captureTextSelectionContext(root, crossRange);
      expect(crossCaptured?.quote).toBe("paragraph\nSecond");
      const index = buildFlatTextIndex(root);
      expect(locateTextQuoteRange(index, crossCaptured!)).toEqual({
        start: crossCaptured!.text_start,
        end: crossCaptured!.text_end,
      });

      // Triple-click on p1 sets endContainer = p2, endOffset = 0 -> must NOT capture p2 text
      const tripleRange = document.createRange();
      tripleRange.setStart(p1.firstChild!, 0);
      tripleRange.setEnd(p2, 0);
      const tripleCaptured = captureTextSelectionContext(root, tripleRange);
      expect(tripleCaptured?.quote).toBe("First paragraph");
    } finally {
      root.remove();
    }
  });
});
