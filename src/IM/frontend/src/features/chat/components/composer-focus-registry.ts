/**
 * Imperative composer handle and scope focus registry shared across chat panes,
 * thread columns, pickers, and task panels.
 */

export interface ChatComposerHandle {
  /** Focus the editable composer surface without moving the current selection. */
  focus(options?: FocusOptions): void;
  /** Focus the editable composer surface and collapse selection to the document end. */
  focusEnd(options?: FocusOptions): void;
  /** Return true when `node` is the composer editing element or any descendant inside it. */
  contains(node: EventTarget | Node | null): boolean;
  /** Underlying `.ProseMirror` editing root when mounted. */
  readonly domElement: HTMLElement | null;
}

export type ComposerOwnerTarget = ChatComposerHandle | HTMLElement | null | undefined;

/**
 * Check whether an event target or active element belongs to a composer handle or DOM root.
 * Works uniformly for both `ChatComposerHandle` and plain `HTMLElement` refs in tests.
 */
export function ownerContainsNode(
  owner: ComposerOwnerTarget,
  node: EventTarget | Node | null | undefined,
): boolean {
  if (!owner || !node) return false;
  if (owner instanceof Node) {
    return node instanceof Node ? owner === node || owner.contains(node) : false;
  }
  if (typeof owner.contains === "function") {
    return owner.contains(node);
  }
  return false;
}

/**
 * Return the DOM element backing a composer handle or element ref, if mounted.
 */
export function resolveOwnerElement(owner: ComposerOwnerTarget): HTMLElement | null {
  if (!owner) return null;
  if (owner instanceof HTMLElement) return owner;
  return owner.domElement ?? null;
}

const activeComposerHandles = new Map<string, ChatComposerHandle>();

/**
 * Register a mounted composer handle under its `draftScopeKey` so sibling surfaces
 * (such as the conversation tasks panel) can focus the composer without querying `<textarea>`.
 */
export function registerComposerHandle(
  scopeKey: string | undefined,
  handle: ChatComposerHandle,
): () => void {
  if (!scopeKey) return () => {};
  activeComposerHandles.set(scopeKey, handle);
  return () => {
    if (activeComposerHandles.get(scopeKey) === handle) {
      activeComposerHandles.delete(scopeKey);
    }
  };
}

/**
 * Focus the registered composer for `scopeKey` at the end of its document, if currently mounted.
 */
export function focusComposerScopeEnd(
  scopeKey: string | undefined,
  options?: FocusOptions,
): boolean {
  if (!scopeKey) return false;
  const handle = activeComposerHandles.get(scopeKey);
  if (!handle) return false;
  handle.focusEnd(options);
  return true;
}
