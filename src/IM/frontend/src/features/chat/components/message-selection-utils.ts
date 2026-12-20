/** Maximum length (in UTF-16 code units) persisted for a partial quoted excerpt (matches MAX_REPLY_QUOTED_TEXT_LENGTH). */
export const MAX_SELECTION_QUOTE_LENGTH = 1200;

export interface SingleMessageSelection {
  messageId: string;
  /** Raw selection text with normalized LF line breaks (never trimmed or length-clamped). */
  rawText: string;
  /** Trimmed excerpt clamped to <= 1,200 UTF-16 code units on complete grapheme cluster boundaries. */
  quoteText: string;
  /** Compatibility alias of `quoteText`. */
  text: string;
  rect: DOMRect;
}

export interface SelectionPillPosition {
  left: number;
  top: number;
  placement: "above" | "below";
}

const EXCLUDED_SELECTION_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[data-quote-reply-preview="true"]',
  '[data-selection-ignore="true"]',
].join(", ");

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Truncate text to at most `maxUtf16Units` UTF-16 code units on complete grapheme cluster boundaries. */
export function truncateGraphemeSafeUtf16(text: string, maxUtf16Units = MAX_SELECTION_QUOTE_LENGTH): string {
  if (text.length <= maxUtf16Units) return text;
  let used = 0;
  let out = "";
  if (graphemeSegmenter) {
    for (const { segment } of graphemeSegmenter.segment(text)) {
      if (used + segment.length > maxUtf16Units) break;
      out += segment;
      used += segment.length;
    }
    return out;
  }
  for (const cp of Array.from(text)) {
    if (used + cp.length > maxUtf16Units) break;
    out += cp;
    used += cp.length;
  }
  return out;
}

/** Normalize selected message text while preserving intentional line breaks and intact grapheme clusters. */
export function normalizeSelectedQuoteText(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  return normalized.length > MAX_SELECTION_QUOTE_LENGTH
    ? truncateGraphemeSafeUtf16(normalized, MAX_SELECTION_QUOTE_LENGTH).trimEnd()
    : normalized;
}

/** Return true on desktop-width fine-pointer environments where the floating selection pill is enabled. */
export function isDesktopSelectionPillEligible(): boolean {
  if (typeof window === "undefined") return false;
  if (window.innerWidth < 768) return false;
  try {
    if (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) {
      return false;
    }
  } catch {
    // Default to eligible when matchMedia is unavailable in test environments.
  }
  return true;
}

function elementForNode(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentElement;
}

function closestSelectableBody(node: Node | null): HTMLElement | null {
  const el = elementForNode(node);
  if (!el) return null;
  return el.closest<HTMLElement>('[data-message-selectable="true"]');
}

function isInExcludedSelectionRegion(node: Node | null): boolean {
  const el = elementForNode(node);
  if (!el) return true;
  return Boolean(el.closest(EXCLUDED_SELECTION_SELECTOR));
}

function selectionRect(range: Range): DOMRect | null {
  if (typeof range.getBoundingClientRect === "function") {
    const rect = range.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) return rect;
  }
  if (typeof range.getClientRects === "function") {
    const rects = range.getClientRects();
    if (rects.length > 0) {
      const first = rects[0];
      if (first && (first.width > 0 || first.height > 0)) return first;
    }
  }
  return null;
}

/**
 * Resolve a browser Selection into a single-message quote candidate within `container`.
 *
 * Returns null for collapsed selections, multi-message selections, editable fields,
 * interactive controls, or quote-reply preview blocks.
 */
export function resolveSingleMessageSelection(
  selection: Selection | null,
  container: HTMLElement | null,
  options?: { requireRect?: boolean },
): SingleMessageSelection | null {
  if (!selection || !container || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (range.collapsed) return null;

  if (
    isInExcludedSelectionRegion(range.startContainer)
    || isInExcludedSelectionRegion(range.endContainer)
    || isInExcludedSelectionRegion(range.commonAncestorContainer)
  ) {
    return null;
  }

  const startBody = closestSelectableBody(range.startContainer);
  const endBody = closestSelectableBody(range.endContainer);
  if (!startBody || !endBody || startBody !== endBody) {
    return null;
  }
  if (!container.contains(startBody)) {
    return null;
  }

  const messageId = (
    startBody.dataset.selectableMessageId
    ?? startBody.dataset.messageId
    ?? startBody.closest<HTMLElement>("[data-message-id]")?.dataset.messageId
  )?.trim();
  if (!messageId) return null;

  const rawText = selection.toString().replace(/\r\n?/g, "\n");
  if (!rawText.trim()) return null;
  const quoteText = normalizeSelectedQuoteText(rawText);
  if (!quoteText) return null;

  const rect = selectionRect(range);
  if (!rect) {
    if (options?.requireRect !== false) return null;
    const fallbackRect =
      typeof startBody.getBoundingClientRect === "function"
        ? startBody.getBoundingClientRect()
        : ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    return { messageId, rawText, quoteText, text: quoteText, rect: fallbackRect };
  }

  return { messageId, rawText, quoteText, text: quoteText, rect };
}

/** Compute fixed viewport coordinates for the floating `Copy | Quote` pill. */
export function computeSelectionPillPosition(
  rect: DOMRect,
  pillWidth: number,
  pillHeight: number,
  viewport: { width: number; height: number },
): SelectionPillPosition {
  const gap = 8;
  const margin = 12;
  const preferredTop = rect.top - pillHeight - gap;
  const fitsAbove = preferredTop >= margin;
  const placement: "above" | "below" = fitsAbove ? "above" : "below";
  const rawTop = fitsAbove ? preferredTop : rect.bottom + gap;
  const maxTop = Math.max(margin, viewport.height - pillHeight - margin);
  const top = Math.min(Math.max(rawTop, margin), maxTop);

  const centerLeft = rect.left + rect.width / 2 - pillWidth / 2;
  const maxLeft = Math.max(margin, viewport.width - pillWidth - margin);
  const left = Math.min(Math.max(centerLeft, margin), maxLeft);

  return { left: Math.round(left), top: Math.round(top), placement };
}
