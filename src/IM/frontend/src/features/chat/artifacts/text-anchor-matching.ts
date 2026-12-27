/** Pure DOM W3C TextQuoteSelector / TextPositionSelector indexing, disambiguation, and safe multi-node `<mark>` wrapping. */

export const MAX_TEXT_ANCHOR_QUOTE_LENGTH = 400;
export const MAX_TEXT_ANCHOR_CONTEXT_LENGTH = 64;

export interface FlatTextSegment {
  node: Text;
  start: number;
  end: number;
}

export interface FlatTextIndex {
  text: string;
  segments: FlatTextSegment[];
  collapsed: string;
  collapsedToRaw: number[];
}

export interface CapturedTextAnchorContext {
  quote: string;
  prefix?: string;
  suffix?: string;
  text_start: number;
  text_end: number;
}

export interface TextAnchorSelector {
  quote: string;
  prefix?: string;
  suffix?: string;
  text_start?: number;
  text_end?: number;
}

export interface FlatTextRange {
  start: number;
  end: number;
}

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "BUTTON", "SVG"]);
const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

function stripInvisibleChars(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "");
}

function shouldSkipTextNode(node: Text, root: HTMLElement): boolean {
  let el: HTMLElement | null = node.parentElement;
  while (el && el !== root) {
    const tag = el.tagName.toUpperCase();
    if (SKIP_TAGS.has(tag)) return true;
    if (el.classList.contains("katex-mathml")) return true;
    if (el.getAttribute("aria-hidden") === "true" && el.classList.contains("katex-mathml")) return true;
    el = el.parentElement;
  }
  return false;
}

function nearestBlockAncestor(node: Text, root: HTMLElement): HTMLElement {
  let el: HTMLElement | null = node.parentElement;
  while (el && el !== root) {
    if (BLOCK_TAGS.has(el.tagName.toUpperCase())) return el;
    el = el.parentElement;
  }
  return root;
}

function collapseWhitespaceWithMap(raw: string): { collapsed: string; collapsedToRaw: number[] } {
  let collapsed = "";
  const collapsedToRaw: number[] = [];
  let inWs = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (/\s/.test(ch)) {
      if (!inWs) {
        collapsed += " ";
        collapsedToRaw.push(i);
        inWs = true;
      }
    } else {
      collapsed += ch;
      collapsedToRaw.push(i);
      inWs = false;
    }
  }
  return { collapsed, collapsedToRaw };
}

/** Build a flattened DOM text index skipping KaTeX MathML, SVG, script/style, and button nodes.
 *
 * Args:
 *   root: Container element whose visible text nodes are indexed.
 *
 * Returns:
 *   Linear character map and whitespace-collapsed lookup map for exact & cross-node matching.
 */
export function buildFlatTextIndex(root: HTMLElement): FlatTextIndex {
  const segments: FlatTextSegment[] = [];
  let text = "";
  let prevBlock: HTMLElement | null = null;

  const tw = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  let node: Node | null;
  while ((node = tw.nextNode())) {
    const textNode = node as Text;
    const value = textNode.nodeValue ?? "";
    if (value.length === 0) continue;
    if (shouldSkipTextNode(textNode, root)) continue;

    const block = nearestBlockAncestor(textNode, root);
    if (prevBlock && block !== prevBlock && text.length > 0 && !/\s$/.test(text) && !/^\s/.test(value)) {
      text += "\n";
    }
    const start = text.length;
    text += value;
    const end = text.length;
    segments.push({ node: textNode, start, end });
    prevBlock = block;
  }

  const { collapsed, collapsedToRaw } = collapseWhitespaceWithMap(text);
  return { text, segments, collapsed, collapsedToRaw };
}

function resolveBoundaryOffset(
  index: FlatTextIndex,
  container: Node,
  offset: number,
  isEnd: boolean,
): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    const seg = index.segments.find(item => item.node === container);
    if (!seg) return null;
    const clamped = Math.max(0, Math.min(seg.end - seg.start, offset));
    return seg.start + clamped;
  }
  if (container.nodeType === Node.ELEMENT_NODE) {
    const el = container as Element;
    const children = el.childNodes;
    if (children.length === 0) {
      const seg = index.segments.find(item => el.contains(item.node));
      return seg ? (isEnd ? seg.end : seg.start) : null;
    }
    if (isEnd && offset === 0) {
      // Triple-click often lands endContainer on the next block with offset 0; stop before `el`.
      const firstInEl = index.segments.find(item => el.contains(item.node));
      return firstInEl ? firstInEl.start : null;
    }
    if (!isEnd && offset >= children.length) {
      const allInEl = index.segments.filter(item => el.contains(item.node));
      return allInEl.length > 0 ? allInEl[allInEl.length - 1]!.end : null;
    }
    const targetChild = isEnd
      ? children[Math.max(0, Math.min(children.length - 1, offset - 1))]
      : children[Math.max(0, Math.min(children.length - 1, offset))];
    if (targetChild) {
      const matching = index.segments.filter(item => targetChild === item.node || targetChild.contains(item.node));
      if (matching.length > 0) {
        return isEnd ? matching[matching.length - 1]!.end : matching[0]!.start;
      }
    }
    const allInEl = index.segments.filter(item => el.contains(item.node));
    if (allInEl.length > 0) {
      return isEnd ? allInEl[allInEl.length - 1]!.end : allInEl[0]!.start;
    }
  }
  return null;
}

/** Capture W3C `quote`, `prefix`, `suffix`, and flat `text_start`/`text_end` offsets for a DOM `Range`.
 *
 * Args:
 *   root: Scoped container element (e.g. Markdown root or PDF page container).
 *   range: Active non-collapsed DOM range inside `root`.
 *
 * Returns:
 *   Captured quote + disambiguating context fields, or `null` if the range has no visible text.
 */
export function captureTextSelectionContext(
  root: HTMLElement | null,
  range: Range | null,
): CapturedTextAnchorContext | null {
  if (!root || !range || range.collapsed) return null;
  const index = buildFlatTextIndex(root);
  if (index.segments.length === 0) return null;

  const rawStart = resolveBoundaryOffset(index, range.startContainer, range.startOffset, false);
  const rawEnd = resolveBoundaryOffset(index, range.endContainer, range.endOffset, true);
  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;

  const slice = index.text.slice(rawStart, rawEnd);
  const leadingWs = slice.length - slice.trimStart().length;
  const trailingWs = slice.length - slice.trimEnd().length;
  const trimmedStart = rawStart + leadingWs;
  const trimmedEnd = Math.max(trimmedStart, rawEnd - trailingWs);
  if (trimmedEnd <= trimmedStart) return null;

  const fullQuote = stripInvisibleChars(index.text.slice(trimmedStart, trimmedEnd)).replace(/\r\n?/g, "\n").trim();
  if (!fullQuote) return null;
  const clampedQuote =
    fullQuote.length > MAX_TEXT_ANCHOR_QUOTE_LENGTH
      ? fullQuote.slice(0, MAX_TEXT_ANCHOR_QUOTE_LENGTH).trimEnd()
      : fullQuote;
  const effectiveEnd = Math.min(trimmedEnd, trimmedStart + clampedQuote.length);

  // Preserve boundary whitespace in prefix/suffix so word boundaries stay distinct.
  const rawPrefix = stripInvisibleChars(
    index.text.slice(Math.max(0, trimmedStart - MAX_TEXT_ANCHOR_CONTEXT_LENGTH), trimmedStart),
  );
  const rawSuffix = stripInvisibleChars(
    index.text.slice(effectiveEnd, Math.min(index.text.length, effectiveEnd + MAX_TEXT_ANCHOR_CONTEXT_LENGTH)),
  );

  return {
    quote: clampedQuote,
    ...(rawPrefix ? { prefix: rawPrefix.slice(-MAX_TEXT_ANCHOR_CONTEXT_LENGTH) } : {}),
    ...(rawSuffix ? { suffix: rawSuffix.slice(0, MAX_TEXT_ANCHOR_CONTEXT_LENGTH) } : {}),
    text_start: trimmedStart,
    text_end: effectiveEnd,
  };
}

function commonSuffixScore(actualBefore: string, expectedPrefix: string | undefined): number {
  if (!expectedPrefix) return 0;
  const a = actualBefore.toLowerCase();
  const b = expectedPrefix.toLowerCase();
  let matched = 0;
  while (matched < a.length && matched < b.length && a[a.length - 1 - matched] === b[b.length - 1 - matched]) {
    matched += 1;
  }
  if (matched > 0) return matched * 2;
  const ca = actualBefore.replace(/\s+/g, " ").toLowerCase();
  const cb = expectedPrefix.replace(/\s+/g, " ").toLowerCase();
  let cMatched = 0;
  while (cMatched < ca.length && cMatched < cb.length && ca[ca.length - 1 - cMatched] === cb[cb.length - 1 - cMatched]) {
    cMatched += 1;
  }
  return cMatched;
}

function commonPrefixScore(actualAfter: string, expectedSuffix: string | undefined): number {
  if (!expectedSuffix) return 0;
  const a = actualAfter.toLowerCase();
  const b = expectedSuffix.toLowerCase();
  let matched = 0;
  while (matched < a.length && matched < b.length && a[matched] === b[matched]) {
    matched += 1;
  }
  if (matched > 0) return matched * 2;
  const ca = actualAfter.replace(/\s+/g, " ").toLowerCase();
  const cb = expectedSuffix.replace(/\s+/g, " ").toLowerCase();
  let cMatched = 0;
  while (cMatched < ca.length && cMatched < cb.length && ca[cMatched] === cb[cMatched]) {
    cMatched += 1;
  }
  return cMatched;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  if (!needle) return positions;
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    positions.push(idx);
    from = idx + Math.max(1, Math.min(needle.length, 1));
  }
  return positions;
}

/** Locate the best matching `[start, end)` range in `index` using W3C position + prefix/suffix scoring.
 *
 * Args:
 *   index: Precomputed `FlatTextIndex` of the container.
 *   selector: Quote plus optional `prefix`, `suffix`, `text_start`, and `text_end`.
 *
 * Returns:
 *   Best matching flat character range, or `null` when unmatched.
 */
export function locateTextQuoteRange(
  index: FlatTextIndex,
  selector: TextAnchorSelector,
): FlatTextRange | null {
  const quote = selector.quote.trim();
  if (quote.length < 1 || index.text.length === 0) return null;

  const collapse = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const collapsedQuote = collapse(quote);

  // Tier 1: Direct text_start/text_end fast path when the document is unchanged.
  if (
    typeof selector.text_start === "number" &&
    typeof selector.text_end === "number" &&
    selector.text_start >= 0 &&
    selector.text_end > selector.text_start &&
    selector.text_end <= index.text.length
  ) {
    const direct = index.text.slice(selector.text_start, selector.text_end);
    if (direct === quote || direct.toLowerCase() === quote.toLowerCase() || collapse(direct) === collapsedQuote) {
      return { start: selector.text_start, end: selector.text_end };
    }
  }

  // Tier 2: Collect all exact/case-insensitive candidates, falling back to whitespace-collapsed search.
  const candidates: FlatTextRange[] = [];
  const exactHits = findAllOccurrences(index.text, quote);
  if (exactHits.length > 0) {
    for (const start of exactHits) candidates.push({ start, end: start + quote.length });
  } else {
    const lowerHits = findAllOccurrences(index.text.toLowerCase(), quote.toLowerCase());
    if (lowerHits.length > 0) {
      for (const start of lowerHits) candidates.push({ start, end: start + quote.length });
    } else if (collapsedQuote.length > 0) {
      const collapsedHits = findAllOccurrences(index.collapsed.toLowerCase(), collapsedQuote);
      for (const cStart of collapsedHits) {
        const cEnd = cStart + collapsedQuote.length - 1;
        const rawStart = index.collapsedToRaw[cStart];
        const rawEndChar = index.collapsedToRaw[cEnd];
        if (rawStart !== undefined && rawEndChar !== undefined) {
          candidates.push({ start: rawStart, end: Math.min(index.text.length, rawEndChar + 1) });
        }
      }
    }
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  // Disambiguate multiple occurrences via W3C prefix/suffix context and optional position proximity.
  let best = candidates[0]!;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const cand of candidates) {
    const before = index.text.slice(Math.max(0, cand.start - MAX_TEXT_ANCHOR_CONTEXT_LENGTH), cand.start);
    const after = index.text.slice(cand.end, Math.min(index.text.length, cand.end + MAX_TEXT_ANCHOR_CONTEXT_LENGTH));
    let score = commonSuffixScore(before, selector.prefix) + commonPrefixScore(after, selector.suffix);
    if (typeof selector.text_start === "number") {
      const dist = Math.abs(cand.start - selector.text_start);
      score += 1 / (1 + dist / 50);
    }
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

export interface MultiNodeMarkTarget<T> {
  id: string;
  selector: TextAnchorSelector;
  payload: T;
  priority?: number;
}

interface TextNodeSlice<T> {
  startOffset: number;
  endOffset: number;
  target: MultiNodeMarkTarget<T>;
}

/** Resolve all targets against one unwrapped index and safely wrap each covered `Text` node in reverse order.
 *
 * Args:
 *   root: Container element to highlight.
 *   targets: Ordered quote targets with optional W3C context selectors.
 *   createMark: Factory creating a `<mark>` element for each wrapped text segment.
 *
 * Returns:
 *   `unwrap` cleanup function that losslessly restores the original DOM text nodes.
 */
export function applyMultiNodeTextHighlights<T>(
  root: HTMLElement | null,
  targets: readonly MultiNodeMarkTarget<T>[],
  createMark: (target: MultiNodeMarkTarget<T>, isFirstSegment: boolean) => HTMLElement,
): () => void {
  if (!root || targets.length === 0 || typeof document === "undefined") {
    return () => {};
  }

  const index = buildFlatTextIndex(root);
  if (index.segments.length === 0) return () => {};

  const slicesByNode = new Map<Text, TextNodeSlice<T>[]>();
  const firstSegmentIds = new Set<string>();

  for (const target of targets) {
    const match = locateTextQuoteRange(index, target.selector);
    if (!match) continue;
    for (const seg of index.segments) {
      if (seg.end <= match.start || seg.start >= match.end) continue;
      const startOffset = Math.max(0, match.start - seg.start);
      const endOffset = Math.min(seg.end - seg.start, match.end - seg.start);
      if (endOffset <= startOffset) continue;
      const list = slicesByNode.get(seg.node) ?? [];
      list.push({ startOffset, endOffset, target });
      slicesByNode.set(seg.node, list);
    }
  }

  const createdMarks: HTMLElement[] = [];

  for (const [textNode, rawSlices] of slicesByNode.entries()) {
    if (!textNode.parentNode) continue;
    // Resolve overlaps per text node (higher priority or earlier target wins) then wrap right-to-left.
    const sortedForPriority = [...rawSlices].sort(
      (a, b) => (b.target.priority ?? 0) - (a.target.priority ?? 0) || a.startOffset - b.startOffset,
    );
    const nonOverlapping: TextNodeSlice<T>[] = [];
    for (const slice of sortedForPriority) {
      const overlaps = nonOverlapping.some(
        existing => slice.startOffset < existing.endOffset && existing.startOffset < slice.endOffset,
      );
      if (!overlaps) nonOverlapping.push(slice);
    }

    // Wrap from the end of the text node backwards so earlier offsets remain exact.
    nonOverlapping.sort((a, b) => b.startOffset - a.startOffset);
    for (const slice of nonOverlapping) {
      const currentLen = textNode.nodeValue?.length ?? 0;
      if (slice.endOffset > currentLen || slice.startOffset < 0 || slice.endOffset <= slice.startOffset) continue;
      try {
        if (slice.endOffset < currentLen) {
          textNode.splitText(slice.endOffset);
        }
        const targetTextNode = slice.startOffset > 0 ? textNode.splitText(slice.startOffset) : textNode;
        const parent = targetTextNode.parentNode;
        if (!parent) continue;
        const isFirst = !firstSegmentIds.has(slice.target.id);
        firstSegmentIds.add(slice.target.id);
        const mark = createMark(slice.target, isFirst);
        parent.insertBefore(mark, targetTextNode);
        mark.appendChild(targetTextNode);
        createdMarks.push(mark);
      } catch {
        // Ignore unexpected detached node mutation.
      }
    }
  }

  return () => {
    for (let i = createdMarks.length - 1; i >= 0; i -= 1) {
      const mark = createdMarks[i]!;
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      parent.normalize();
    }
    createdMarks.length = 0;
  };
}
