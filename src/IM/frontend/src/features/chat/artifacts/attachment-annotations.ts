import type { AttachmentAnnotationAnchor } from "@nano/product-contracts";

import type { Message } from "../chat-types";
import type { ArtifactKind } from "./artifact-types";

/** Format a non-negative playback timestamp in seconds as `MM:SS` or `H:MM:SS`. */
export function formatMediaTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

// Matches MAX_ANNOTATION_QUOTE_LENGTH in @nano/product-contracts.
const MAX_ANCHOR_QUOTE_LENGTH = 400;

/** Return whether an artifact kind/mode supports one of the 5 anchored annotation kinds. */
export function isAnnotatableArtifactKind(kind: ArtifactKind, viewMode: "rich" | "raw"): boolean {
  if (kind === "code" || kind === "diff" || kind === "json" || kind === "markdown" || kind === "csv" || kind === "html" || kind === "video" || kind === "audio") {
    return true;
  }
  if (kind === "svg" && viewMode === "raw") {
    return true;
  }
  return false;
}

/** Build a deterministic heading slug for Markdown section anchors. */
export function slugifyMarkdownHeading(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

function clampQuote(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\r\n?/g, "\n").trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_ANCHOR_QUOTE_LENGTH
    ? cleaned.slice(0, MAX_ANCHOR_QUOTE_LENGTH).trimEnd()
    : cleaned;
}

/** Format a localized compact label for an attachment annotation anchor badge. */
export function formatAnchorBadgeLabel(anchor: AttachmentAnnotationAnchor, zh: boolean): string {
  switch (anchor.kind) {
    case "lines":
      return anchor.start === anchor.end ? `L${anchor.start}` : `L${anchor.start}–${anchor.end}`;
    case "md-section":
      return `§ ${anchor.heading_title}`;
    case "csv-rows":
      return anchor.start === anchor.end
        ? `Row ${anchor.start}`
        : `Rows ${anchor.start}–${anchor.end}`;
    case "html-region":
      return zh
        ? `区域 (${Math.round(anchor.x)}, ${Math.round(anchor.y)})`
        : `Region (${Math.round(anchor.x)}, ${Math.round(anchor.y)})`;
    case "media-timestamp":
      return formatMediaTimestamp(anchor.time_sec);
  }
}

/** Return the optional quoted snippet carried on an anchor. */
export function anchorQuoteText(anchor: AttachmentAnnotationAnchor): string | undefined {
  if (anchor.kind === "lines" || anchor.kind === "md-section" || anchor.kind === "csv-rows") {
    return anchor.quote?.trim() || undefined;
  }
  return undefined;
}

/** Numeric sort key ordering annotations by document/media position rather than raw message time. */
export function anchorSortKey(
  anchor: AttachmentAnnotationAnchor,
  headingOrder?: ReadonlyMap<string, number>,
): number {
  switch (anchor.kind) {
    case "lines":
      return anchor.start * 10000 + anchor.end;
    case "csv-rows":
      return anchor.start * 10000 + anchor.end;
    case "media-timestamp":
      return Math.round(anchor.time_sec * 1000);
    case "html-region": {
      const ny = Math.round((anchor.y / Math.max(1, anchor.viewport_height)) * 1000);
      const nx = Math.round((anchor.x / Math.max(1, anchor.viewport_width)) * 1000);
      return ny * 10000 + nx;
    }
    case "md-section": {
      const idx = headingOrder?.get(anchor.heading_id);
      return idx !== undefined ? idx : Number.MAX_SAFE_INTEGER;
    }
  }
}

/** Sort attachment annotations by anchor location (falling back to creation timestamp). */
export function sortAttachmentAnnotations(
  items: readonly Message[],
  headingOrder?: ReadonlyMap<string, number>,
): Message[] {
  return [...items].sort((a, b) => {
    const anchorA = a.attachment_annotation?.anchor;
    const anchorB = b.attachment_annotation?.anchor;
    if (anchorA && anchorB) {
      const keyA = anchorSortKey(anchorA, headingOrder);
      const keyB = anchorSortKey(anchorB, headingOrder);
      if (keyA !== keyB) return keyA - keyB;
    }
    const ta = Date.parse(a.created_at ?? "");
    const tb = Date.parse(b.created_at ?? "");
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

function elementForNode(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentElement;
}

/** Capture a `lines` anchor from an active text selection inside a CodeLinesTable or DiffLinesTable. */
export function captureCodeLineAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
): Extract<AttachmentAnnotationAnchor, { kind: "lines" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const startRow = startEl.closest<HTMLElement>("tr[data-anchor-line]");
  const endRow = endEl.closest<HTMLElement>("tr[data-anchor-line]");
  if (!startRow || !endRow) return null;

  const a = Number.parseInt(startRow.dataset.anchorLine ?? "", 10);
  const b = Number.parseInt(endRow.dataset.anchorLine ?? "", 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) return null;

  const quote = clampQuote(selection.toString());
  return {
    kind: "lines",
    start: Math.min(a, b),
    end: Math.max(a, b),
    ...(quote ? { quote } : {}),
  };
}

/** Capture a `csv-rows` anchor from an active text selection inside a CSV/TSV preview table. */
export function captureCsvRowAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
): Extract<AttachmentAnnotationAnchor, { kind: "csv-rows" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const startRow = startEl.closest<HTMLElement>("tr[data-anchor-row]");
  const endRow = endEl.closest<HTMLElement>("tr[data-anchor-row]");
  if (!startRow || !endRow) return null;

  const a = Number.parseInt(startRow.dataset.anchorRow ?? "", 10);
  const b = Number.parseInt(endRow.dataset.anchorRow ?? "", 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) return null;

  const quote = clampQuote(selection.toString());
  return {
    kind: "csv-rows",
    start: Math.min(a, b),
    end: Math.max(a, b),
    ...(quote ? { quote } : {}),
  };
}

/** Capture a `md-section` anchor from an active text selection inside MarkdownArtifactView. */
export function captureMarkdownSectionAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
  fallbackTitle: string,
): Extract<AttachmentAnnotationAnchor, { kind: "md-section" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const mdRoot = startEl.closest<HTMLElement>('[data-anchor-md-root="true"]');
  if (!mdRoot || !mdRoot.contains(endEl)) return null;

  const quote = clampQuote(selection.toString());
  if (!quote) return null;

  // Walk headings in document order to find the last heading at or preceding the selection start.
  const headings = Array.from(mdRoot.querySelectorAll<HTMLElement>("[data-anchor-heading-id]"));
  let nearest: HTMLElement | null = startEl.closest<HTMLElement>("[data-anchor-heading-id]");
  if (!nearest) {
    for (const heading of headings) {
      const pos = heading.compareDocumentPosition(startEl);
      if (pos === 0 || (pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0) {
        nearest = heading;
      } else {
        break;
      }
    }
  }

  const headingId = nearest?.dataset.anchorHeadingId || "document-top";
  const headingTitle = nearest?.dataset.anchorHeadingTitle || fallbackTitle;
  return {
    kind: "md-section",
    heading_id: headingId,
    heading_title: headingTitle,
    quote,
  };
}

/** Scroll to and briefly flash an element inside the Artifact Panel. */
export function flashAnchorElements(elements: HTMLElement[]): void {
  if (elements.length === 0) return;
  elements[0]?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  for (const el of elements) {
    el.classList.remove("artifact-anchor--flash");
    // Force reflow so consecutive jumps to the same anchor replay the flash.
    void el.offsetWidth;
    el.classList.add("artifact-anchor--flash");
  }
  window.setTimeout(() => {
    for (const el of elements) {
      el.classList.remove("artifact-anchor--flash");
    }
  }, 1900);
}
