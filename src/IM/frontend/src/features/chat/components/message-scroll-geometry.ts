export interface HistoryScrollAnchor {
  messageId: string;
  scrollTop: number;
  scrollHeight: number;
  offsetWithinAnchor: number;
  epoch: number;
}

export interface ViewportReadingAnchor {
  element: HTMLElement;
  top: number;
}


/** Capture the first row overlapping the scroll offset, preserving intra-row offset for tall rows. */
export function historyAnchorAt(el: HTMLElement, epoch: number): HistoryScrollAnchor | null {
  const scrollTop = el.scrollTop;
  const scrollHeight = el.scrollHeight;
  const nodes = el.querySelectorAll<HTMLElement>("[data-message-id]");
  if (!nodes.length) return null;
  let anchor: HTMLElement | null = null;
  let lastPositioned: HTMLElement | null = null;
  for (let i = 0; i < nodes.length; i += 1) {
    const candidate = nodes[i]!;
    if (candidate.offsetHeight > 0 || candidate.offsetTop > 0) {
      lastPositioned = candidate;
    }
    const bottom = candidate.offsetHeight > 0
      ? candidate.offsetTop + candidate.offsetHeight
      : candidate.offsetTop;
    if (
      (candidate.offsetHeight > 0 && bottom > scrollTop)
      || (candidate.offsetHeight === 0 && candidate.offsetTop >= scrollTop)
    ) {
      anchor = candidate;
      break;
    }
  }
  const resolved = anchor ?? lastPositioned ?? nodes[0]!;
  const offsetWithinAnchor = resolved.offsetHeight > 0 && scrollTop > resolved.offsetTop
    ? scrollTop - resolved.offsetTop
    : 0;
  return {
    messageId: resolved.dataset.messageId ?? "",
    scrollTop,
    scrollHeight,
    offsetWithinAnchor,
    epoch,
  };
}

/** A collapsed approval group has one reading position but no synthetic per-message receipt targets. */
export function collapsedApprovalAnchor(container: HTMLElement, id: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-approval-members]"))
    .find(row => JSON.parse(row.dataset.approvalMembers!).includes(id));
}

/** Keep the viewport stable if the original row no longer exists in this list. */
export function restoredScrollTop(el: HTMLElement, anchor: HistoryScrollAnchor) {
  const directRow = anchor.messageId ? document.getElementById(`chat-message-${anchor.messageId}`) : null;
  const row = directRow && el.contains(directRow)
    ? directRow
    : Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find((candidate) => candidate.dataset.messageId === anchor.messageId) ?? collapsedApprovalAnchor(el, anchor.messageId);
  return row
    ? row.offsetTop + anchor.offsetWithinAnchor
    : anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
}

/** Capture the visible message row closest to the viewport midpoint for browsing-mode anchoring. */
export function captureViewportReadingAnchor(scroller: HTMLElement): ViewportReadingAnchor | null {
  const sr = scroller.getBoundingClientRect();
  if (sr.height <= 0) return null;
  const rows = scroller.querySelectorAll<HTMLElement>("[data-message-id]");
  if (!rows.length) return null;
  const midY = sr.top + sr.height * 0.5;
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rect = row.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= sr.top + 4 || rect.top >= sr.bottom - 4) continue;
    const dist = Math.abs((rect.top + rect.bottom) / 2 - midY);
    if (dist < bestDist) {
      bestDist = dist;
      best = row;
    }
  }
  if (!best) return null;
  return { element: best, top: best.getBoundingClientRect().top - sr.top };
}

/** Return the pixel delta needed to keep a browsing anchor fixed after an above-viewport resize. */
export function viewportReadingAnchorDelta(
  scroller: HTMLElement,
  anchor: ViewportReadingAnchor | null,
): number {
  if (!anchor || !scroller.contains(anchor.element)) return 0;
  const sr = scroller.getBoundingClientRect();
  if (sr.height <= 0) return 0;
  const rect = anchor.element.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  const delta = (rect.top - sr.top) - anchor.top;
  return Math.abs(delta) > 1 ? delta : 0;
}
