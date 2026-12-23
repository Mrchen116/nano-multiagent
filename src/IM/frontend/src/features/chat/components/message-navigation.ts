export const CHAT_NAVIGATE_MESSAGE_EVENT = "nano:chat-navigate-message";

/**
 * Notify the enclosing chat message scroller to enter browsing mode before a
 * programmatic `scrollIntoView` jump so height expansion cannot snap it back to bottom.
 */
export function notifyMessageScrollerNavigation(target: HTMLElement | null) {
  target?.dispatchEvent(new CustomEvent(CHAT_NAVIGATE_MESSAGE_EVENT, { bubbles: true }));
}

export const MESSAGE_TARGET_HIGHLIGHT_MS = 1800;

let activeMessageTargetTimer: number | null = null;

/**
 * Clears any active jumped-message highlight and cancels its pending auto-clear timer.
 *
 * Args:
 *   root: DOM subtree to clear highlights from; defaults to the full document.
 */
export function clearMessageTargetHighlight(root: ParentNode | null = document): void {
  if (activeMessageTargetTimer !== null) {
    window.clearTimeout(activeMessageTargetTimer);
    activeMessageTargetTimer = null;
  }
  root?.querySelectorAll(".im-work-message-target").forEach((node) => {
    node.classList.remove("im-work-message-target");
  });
}

/**
 * Briefly highlights a located target message and clears the highlight automatically.
 *
 * Args:
 *   element: The message container element to highlight and focus.
 *   root: DOM subtree to clear prior highlights from before applying the new one.
 */
export function flashMessageTarget(element: HTMLElement, root: ParentNode | null = document): void {
  clearMessageTargetHighlight(root);
  // Trigger reflow so re-clicking the same quote restarts the fade-out keyframes.
  void element.offsetWidth;
  element.classList.add("im-work-message-target");
  element.tabIndex = -1;
  element.focus({ preventScroll: true });
  activeMessageTargetTimer = window.setTimeout(() => {
    element.classList.remove("im-work-message-target");
    activeMessageTargetTimer = null;
  }, MESSAGE_TARGET_HIGHLIGHT_MS);
}
