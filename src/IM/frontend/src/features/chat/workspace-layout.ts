/**
 * Pure four-pane desktop workspace layout solver & persistence contract.
 *
 * Manages the four workspace panes to the right of the fixed 88px primary rail:
 *   1. Conversation List (`list`)
 *   2. Main Chat (`main`, flex remainder)
 *   3. Thread Column (`thread`)
 *   4. Side Workspace / Artifact Panel (`side`)
 *
 * Strictly separates user-preferred widths & explicit collapse state from
 * temporary responsive yielding and focus modes.
 */

export const RAIL_WIDTH_PX = 88;
export const DESKTOP_FOUR_PANE_MIN_VIEWPORT_PX = 1024;

export const MIN_PANE_WIDTHS = {
  list: 216,
  main: 340,
  thread: 360,
  side: 360,
} as const;

export const MAX_LIST_WIDTH_PX = 380;
export const MAX_THREAD_OR_SIDE_WIDTH_PX = 1200;

export const DEFAULT_PANE_WIDTHS = {
  list: 280,
  thread: 460,
  side: 480,
  pairSideRatio: 0.48,
} as const;

/** Dragging S1 left below this pixel threshold collapses List live during drag. */
export const SNAP_COLLAPSE_THRESHOLD_PX = 152;
/** Dragging back right past threshold + hysteresis reopens List live before mouseup. */
export const SNAP_REOPEN_HYSTERESIS_PX = 24;

export const WORKSPACE_LAYOUT_STORAGE_KEY = "crewden:workspace-layout:v1";
const LEGACY_ARTIFACT_WIDTH_KEY = "crewden:artifact-panel-width:v1";

export type WorkspaceFocusMode = "normal" | "thread-focus" | "thread-side" | "side-focus";
export type WorkspaceDiscussionPane = "main" | "thread";
export type WorkspaceSplitterKind = "s1" | "s2" | "s3";

export interface WorkspacePreferredWidths {
  list: number;
  thread: number;
  side: number;
  /** Independent split ratio for `side` in `thread-side` pair mode (0.25..0.75). */
  pairSideRatio: number;
}

export interface SolveWorkspaceLayoutInput {
  /** Available width of `.chat-workspace` in CSS px (excluding the 88px primary rail). */
  workspaceWidth: number;
  /** Whether a conversation is currently selected (welcome screen disallows collapsing List). */
  hasConversation: boolean;
  /** Explicit user collapse state for the conversation list (never mutated by auto-yielding). */
  userCollapsedList: boolean;
  /** Whether a thread is open in the active conversation (Slot 3: Thread). */
  threadOpen: boolean;
  /** Whether the inline desktop side panel (Artifact / Browser / Terminal / Work) is open (Slot 4). */
  sideOpen: boolean;
  /** Whether the desktop conversation tasks panel is open in Slot 3 (mutually exclusive with Thread, coexists with Side). */
  tasksRailOpen?: boolean;
  /** Current user-intent focus mode. */
  focusMode: WorkspaceFocusMode;
  /** Which discussion pane owns user focus when space forces one chat pane to yield. */
  activeDiscussion: WorkspaceDiscussionPane;
  /** Persisted user-preferred pane widths. */
  prefWidths: WorkspacePreferredWidths;
}

export interface SolvedWorkspaceLayout {
  visible: {
    list: boolean;
    main: boolean;
    thread: boolean;
    side: boolean;
  };
  widths: {
    list: number;
    main: number;
    thread: number;
    side: number;
  };
  yielded: {
    list: boolean;
    main: boolean;
    thread: boolean;
  };
  /** Normalized effective focus mode given current open states. */
  effectiveFocusMode: WorkspaceFocusMode;
  /** Available width after subtracting splitter hairlines & open tasks rail. */
  availableWidth: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Compute deterministic visibility, pixel widths, and auto-yielding flags for the
 * four desktop workspace panes given the current workspace width and user intent.
 */
export function solveWorkspaceLayout(input: SolveWorkspaceLayoutInput): SolvedWorkspaceLayout {
  const {
    workspaceWidth,
    hasConversation,
    userCollapsedList,
    threadOpen,
    sideOpen,
    tasksRailOpen = false,
    activeDiscussion,
    prefWidths,
  } = input;

  const effectiveCollapsedList = hasConversation && userCollapsedList;
  // Slot 3 hosts either Thread or Conversation Tasks (mutually exclusive) and shares the
  // unified 4-pane geometry, S2 resize handle, and responsive yielding with Slot 4 (Side).
  const slot3Open = threadOpen || tasksRailOpen;

  let effectiveFocusMode: WorkspaceFocusMode = input.focusMode;
  if (effectiveFocusMode === "thread-focus" && !threadOpen) {
    effectiveFocusMode = "normal";
  } else if (effectiveFocusMode === "thread-side" && (!threadOpen || !sideOpen)) {
    effectiveFocusMode = threadOpen ? "thread-focus" : "normal";
  } else if (effectiveFocusMode === "side-focus" && !sideOpen) {
    effectiveFocusMode = "normal";
  }

  let wantList = !effectiveCollapsedList;
  let wantMain = true;
  let wantThread = slot3Open;
  let wantSide = sideOpen;

  if (effectiveFocusMode === "thread-focus") {
    wantList = false;
    wantMain = false;
    wantThread = true;
    wantSide = false;
  } else if (effectiveFocusMode === "thread-side") {
    wantList = false;
    wantMain = false;
    wantThread = true;
    wantSide = true;
  } else if (effectiveFocusMode === "side-focus") {
    wantList = false;
    wantMain = false;
    wantThread = false;
    wantSide = true;
  }

  const yielded = { list: false, main: false, thread: false };
  const usableW = Math.max(0, Math.floor(workspaceWidth));

  const minRequired = (l: boolean, m: boolean, t: boolean, s: boolean): number => {
    const count = Number(l) + Number(m) + Number(t) + Number(s);
    const splitters = Math.max(0, count - 1);
    return (
      (l ? MIN_PANE_WIDTHS.list : 0) +
      (m ? MIN_PANE_WIDTHS.main : 0) +
      (t ? MIN_PANE_WIDTHS.thread : 0) +
      (s ? MIN_PANE_WIDTHS.side : 0) +
      splitters
    );
  };

  // Priority yield step 1: Conversation List yields first when a conversation is active.
  if (hasConversation && wantList && minRequired(wantList, wantMain, wantThread, wantSide) > usableW) {
    wantList = false;
    yielded.list = true;
  }

  // Priority yield step 2: Non-anchor chat pane yields next so active discussion + side stay paired.
  if (minRequired(wantList, wantMain, wantThread, wantSide) > usableW) {
    if (wantSide && wantMain && wantThread) {
      if (activeDiscussion === "thread") {
        wantMain = false;
        yielded.main = true;
      } else {
        wantThread = false;
        yielded.thread = true;
      }
    } else if (!wantSide && wantMain && wantThread) {
      if (activeDiscussion === "thread") {
        wantMain = false;
        yielded.main = true;
      } else {
        wantThread = false;
        yielded.thread = true;
      }
    }
  }

  const visible = { list: wantList, main: wantMain, thread: wantThread, side: wantSide };
  const visibleCount = Number(wantList) + Number(wantMain) + Number(wantThread) + Number(wantSide);
  const splitterSpace = Math.max(0, visibleCount - 1);
  const availableWidth = Math.max(240, usableW - splitterSpace);
  const widths = { list: 0, main: 0, thread: 0, side: 0 };

  if (visibleCount === 1) {
    if (wantList) widths.list = availableWidth;
    if (wantMain) widths.main = availableWidth;
    if (wantThread) widths.thread = availableWidth;
    if (wantSide) widths.side = availableWidth;
  } else if (wantThread && wantSide && !wantMain && !wantList) {
    // Paired Thread + Side (intentional `thread-side` or narrow-yielded pair).
    const ratio = clampNumber(prefWidths.pairSideRatio, 0.25, 0.75);
    const desiredSide = Math.round(availableWidth * ratio);
    const sideW = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, availableWidth - MIN_PANE_WIDTHS.thread);
    widths.side = sideW;
    widths.thread = Math.max(MIN_PANE_WIDTHS.thread, availableWidth - sideW);
  } else if (wantMain && wantSide && !wantThread && !wantList) {
    const sideW = clampNumber(
      Math.round(prefWidths.side),
      MIN_PANE_WIDTHS.side,
      availableWidth - MIN_PANE_WIDTHS.main,
    );
    widths.side = sideW;
    widths.main = Math.max(MIN_PANE_WIDTHS.main, availableWidth - sideW);
  } else {
    // 2-, 3-, or 4-pane split with Main Chat absorbing flexible remainder.
    let listW = wantList ? clampNumber(Math.round(prefWidths.list), MIN_PANE_WIDTHS.list, MAX_LIST_WIDTH_PX) : 0;
    let threadW = wantThread
      ? clampNumber(Math.round(prefWidths.thread), MIN_PANE_WIDTHS.thread, MAX_THREAD_OR_SIDE_WIDTH_PX)
      : 0;
    let sideW = wantSide
      ? clampNumber(Math.round(prefWidths.side), MIN_PANE_WIDTHS.side, MAX_THREAD_OR_SIDE_WIDTH_PX)
      : 0;
    const mainMin = wantMain ? MIN_PANE_WIDTHS.main : 0;

    let overflow = listW + mainMin + threadW + sideW - availableWidth;
    if (overflow > 0) {
      if (wantList && listW > MIN_PANE_WIDTHS.list) {
        const cut = Math.min(overflow, listW - MIN_PANE_WIDTHS.list);
        listW -= cut;
        overflow -= cut;
      }
      const flexSide = wantSide ? Math.max(0, sideW - MIN_PANE_WIDTHS.side) : 0;
      const flexThread = wantThread ? Math.max(0, threadW - MIN_PANE_WIDTHS.thread) : 0;
      const totalFlex = flexSide + flexThread;
      if (overflow > 0 && totalFlex > 0) {
        const shrinkRatio = Math.min(1, overflow / totalFlex);
        if (wantSide) sideW = Math.max(MIN_PANE_WIDTHS.side, Math.floor(sideW - flexSide * shrinkRatio));
        if (wantThread) threadW = Math.max(MIN_PANE_WIDTHS.thread, Math.floor(threadW - flexThread * shrinkRatio));
        // Trim any residual 1px rounding overshoot strictly so total width never exceeds availableWidth.
        let residual = listW + mainMin + threadW + sideW - availableWidth;
        if (residual > 0 && wantSide && sideW > MIN_PANE_WIDTHS.side) {
          const cut = Math.min(residual, sideW - MIN_PANE_WIDTHS.side);
          sideW -= cut;
          residual -= cut;
        }
        if (residual > 0 && wantThread && threadW > MIN_PANE_WIDTHS.thread) {
          const cut = Math.min(residual, threadW - MIN_PANE_WIDTHS.thread);
          threadW -= cut;
        }
      }
    }

    widths.list = listW;
    widths.thread = threadW;
    widths.side = sideW;
    widths.main = wantMain ? Math.max(MIN_PANE_WIDTHS.main, availableWidth - listW - threadW - sideW) : 0;
  }

  return {
    visible,
    widths,
    yielded,
    effectiveFocusMode,
    availableWidth,
  };
}

export interface ApplySplitterResizeInput {
  kind: WorkspaceSplitterKind;
  /** Pointer/nudge horizontal delta in px (positive = right, negative = left). */
  deltaPx: number;
  startWidths: SolvedWorkspaceLayout["widths"];
  visible: SolvedWorkspaceLayout["visible"];
  availableWidth: number;
  prevPrefs: WorkspacePreferredWidths;
}

/**
 * Pure adjacent-first splitter resize helper shared by pointer drags and keyboard nudges.
 *
 * Anchors visible neighbor widths from `startWidths` so compressed multi-pane layouts
 * (e.g. 4 panes at 1440px) track 1:1 with the pointer instead of jumping backwards when
 * another pane's stored preferred width exceeds its current compressed width.
 */
export function applySplitterResize(input: ApplySplitterResizeInput): WorkspacePreferredWidths {
  const { kind, deltaPx, startWidths, visible, availableWidth, prevPrefs } = input;

  if (kind === "s1") {
    const rightMin =
      (visible.main ? MIN_PANE_WIDTHS.main : 0) +
      (visible.thread ? MIN_PANE_WIDTHS.thread : 0) +
      (visible.side ? MIN_PANE_WIDTHS.side : 0);
    const maxList = Math.min(MAX_LIST_WIDTH_PX, Math.max(MIN_PANE_WIDTHS.list, availableWidth - rightMin));
    const nextList = clampNumber(Math.round(startWidths.list + deltaPx), MIN_PANE_WIDTHS.list, maxList);
    const deltaList = nextList - startWidths.list;

    let nextThread = visible.thread ? startWidths.thread : prevPrefs.thread;
    let nextSide = visible.side ? startWidths.side : prevPrefs.side;

    if (deltaList > 0) {
      // Absorb widening List from adjacent right panes in strict order: Main slack -> Thread -> Side.
      let remaining = deltaList;
      if (visible.main) {
        const mainSlack = Math.max(0, startWidths.main - MIN_PANE_WIDTHS.main);
        remaining -= Math.min(remaining, mainSlack);
      }
      if (remaining > 0 && visible.thread) {
        const takeThread = Math.min(remaining, Math.max(0, startWidths.thread - MIN_PANE_WIDTHS.thread));
        nextThread = startWidths.thread - takeThread;
        remaining -= takeThread;
      }
      if (remaining > 0 && visible.side) {
        const takeSide = Math.min(remaining, Math.max(0, startWidths.side - MIN_PANE_WIDTHS.side));
        nextSide = startWidths.side - takeSide;
      }
    }

    return { ...prevPrefs, list: nextList, thread: nextThread, side: nextSide };
  }

  if (kind === "s2") {
    // Moving divider left (deltaPx < 0) widens Thread; moving right narrows Thread.
    const sideFixed = visible.side ? startWidths.side : 0;
    const maxWithCascade = Math.max(
      MIN_PANE_WIDTHS.thread,
      Math.min(
        MAX_THREAD_OR_SIDE_WIDTH_PX,
        availableWidth - sideFixed - (visible.list ? MIN_PANE_WIDTHS.list : 0) - MIN_PANE_WIDTHS.main,
      ),
    );
    const maxWithoutCascade = availableWidth - sideFixed - (visible.list ? startWidths.list : 0) - MIN_PANE_WIDTHS.main;
    const nextThread = clampNumber(Math.round(startWidths.thread - deltaPx), MIN_PANE_WIDTHS.thread, maxWithCascade);

    let nextList = visible.list ? startWidths.list : prevPrefs.list;
    if (visible.list && nextThread > maxWithoutCascade) {
      nextList = Math.max(MIN_PANE_WIDTHS.list, startWidths.list - (nextThread - maxWithoutCascade));
    }
    // Anchor Side at its current visible width so an uncompressed prefWidths.side never steals pixels mid-drag.
    const nextSide = visible.side ? startWidths.side : prevPrefs.side;

    return { ...prevPrefs, list: nextList, thread: nextThread, side: nextSide };
  }

  // kind === "s3"
  const desiredSide = Math.round(startWidths.side - deltaPx);
  if (visible.thread && visible.side && !visible.main && !visible.list) {
    // Pair mode: update independent pairSideRatio ONLY (never pollute normal side preferred width).
    const clampedSide = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, availableWidth - MIN_PANE_WIDTHS.thread);
    return {
      ...prevPrefs,
      pairSideRatio: availableWidth > 0 ? clampedSide / availableWidth : DEFAULT_PANE_WIDTHS.pairSideRatio,
    };
  }

  const leftMin =
    (visible.list ? MIN_PANE_WIDTHS.list : 0) +
    (visible.main ? MIN_PANE_WIDTHS.main : 0) +
    (visible.thread ? MIN_PANE_WIDTHS.thread : 0);
  const maxSide = Math.max(
    MIN_PANE_WIDTHS.side,
    Math.min(MAX_THREAD_OR_SIDE_WIDTH_PX, availableWidth - leftMin),
  );
  const nextSide = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, maxSide);
  const deltaSide = nextSide - startWidths.side;

  let nextThread = visible.thread ? startWidths.thread : prevPrefs.thread;
  let nextList = visible.list ? startWidths.list : prevPrefs.list;

  if (deltaSide > 0) {
    // Widening Side pushes left neighbors in strict adjacent-first order: Thread -> Main slack -> List.
    let remaining = deltaSide;
    if (visible.thread) {
      const takeThread = Math.min(remaining, Math.max(0, startWidths.thread - MIN_PANE_WIDTHS.thread));
      nextThread = startWidths.thread - takeThread;
      remaining -= takeThread;
    }
    if (remaining > 0 && visible.main) {
      const mainSlack = Math.max(0, startWidths.main - MIN_PANE_WIDTHS.main);
      remaining -= Math.min(remaining, mainSlack);
    }
    if (remaining > 0 && visible.list) {
      const takeList = Math.min(remaining, Math.max(0, startWidths.list - MIN_PANE_WIDTHS.list));
      nextList = startWidths.list - takeList;
    }
  } else if (deltaSide < 0 && visible.thread) {
    // Narrowing Side releases space directly into its immediate left neighbor (Thread).
    const maxThread = Math.min(
      MAX_THREAD_OR_SIDE_WIDTH_PX,
      availableWidth - (visible.list ? nextList : 0) - (visible.main ? MIN_PANE_WIDTHS.main : 0) - nextSide,
    );
    nextThread = clampNumber(startWidths.thread + (-deltaSide), MIN_PANE_WIDTHS.thread, Math.max(MIN_PANE_WIDTHS.thread, maxThread));
  }

  return { ...prevPrefs, list: nextList, thread: nextThread, side: nextSide };
}

/** Load persisted per-device preferred pane widths with legacy artifact-width fallback. */
export function loadWorkspaceLayoutPrefs(): WorkspacePreferredWidths {
  const defaults: WorkspacePreferredWidths = { ...DEFAULT_PANE_WIDTHS };
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkspacePreferredWidths>;
      return {
        list:
          typeof parsed.list === "number" && Number.isFinite(parsed.list)
            ? clampNumber(Math.round(parsed.list), MIN_PANE_WIDTHS.list, MAX_LIST_WIDTH_PX)
            : defaults.list,
        thread:
          typeof parsed.thread === "number" && Number.isFinite(parsed.thread)
            ? clampNumber(Math.round(parsed.thread), MIN_PANE_WIDTHS.thread, MAX_THREAD_OR_SIDE_WIDTH_PX)
            : defaults.thread,
        side:
          typeof parsed.side === "number" && Number.isFinite(parsed.side)
            ? clampNumber(Math.round(parsed.side), MIN_PANE_WIDTHS.side, MAX_THREAD_OR_SIDE_WIDTH_PX)
            : defaults.side,
        pairSideRatio:
          typeof parsed.pairSideRatio === "number" && Number.isFinite(parsed.pairSideRatio)
            ? clampNumber(parsed.pairSideRatio, 0.25, 0.75)
            : defaults.pairSideRatio,
      };
    }
    // Migrate existing persisted ArtifactPanel width if present.
    const legacyRaw = window.localStorage.getItem(LEGACY_ARTIFACT_WIDTH_KEY);
    if (legacyRaw) {
      const parsed = Number.parseInt(legacyRaw, 10);
      if (Number.isFinite(parsed) && parsed >= MIN_PANE_WIDTHS.side && parsed <= MAX_THREAD_OR_SIDE_WIDTH_PX) {
        defaults.side = parsed;
      }
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return defaults;
}

/** Persist user-manually-adjusted pane width preferences (never called for yielded/focus widths). */
export function saveWorkspaceLayoutPrefs(prefs: WorkspacePreferredWidths): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      WORKSPACE_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        list: Math.round(prefs.list),
        thread: Math.round(prefs.thread),
        side: Math.round(prefs.side),
        pairSideRatio: Number(prefs.pairSideRatio.toFixed(4)),
      }),
    );
  } catch {
    // Ignore restricted storage environments.
  }
}

/** Return the platform-appropriate primary+Shift shortcut display label (`⌘⇧S` on macOS, `Ctrl+Shift+S` elsewhere). */
export function formatWorkspaceShiftShortcut(key: string): string {
  const isMac =
    typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
  return isMac ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
}
