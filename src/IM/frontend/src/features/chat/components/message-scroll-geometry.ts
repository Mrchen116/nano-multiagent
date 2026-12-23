export interface HistoryScrollAnchor {
  messageId: string;
  scrollTop: number;
  scrollHeight: number;
  epoch: number;
}


/** Capture the first row at the scroll offset, falling back to the first loaded row. */
export function historyAnchorAt(el: HTMLElement, epoch: number): HistoryScrollAnchor | null {
  const scrollTop = el.scrollTop;
  const scrollHeight = el.scrollHeight;
  const nodes = el.querySelectorAll<HTMLElement>("[data-message-id]");
  let anchor: HTMLElement | null = nodes[0] ?? null;
  for (let i = 0; i < nodes.length; i += 1) {
    const candidate = nodes[i]!;
    if (candidate.offsetTop >= scrollTop) {
      anchor = candidate;
      break;
    }
  }
  return anchor
    ? {
      messageId: anchor.dataset.messageId ?? "",
      scrollTop,
      scrollHeight,
      epoch,
    }
    : null;
}

/** Keep the viewport stable if the original row no longer exists in this list. */
export function restoredScrollTop(el: HTMLElement, anchor: HistoryScrollAnchor) {
  const directRow = anchor.messageId ? document.getElementById(`chat-message-${anchor.messageId}`) : null;
  const row = directRow && el.contains(directRow)
    ? directRow
    : Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find((candidate) => candidate.dataset.messageId === anchor.messageId) ?? null;
  return row
    ? row.offsetTop
    : anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
}
