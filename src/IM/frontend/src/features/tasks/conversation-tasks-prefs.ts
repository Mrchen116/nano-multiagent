import type { TaskActivity, TaskStatus } from "./task-graphs-api";

export type ConversationTaskFilter = "all" | "mine";

export interface ConversationTaskPrefs {
  desktopOpen: boolean;
  filter: ConversationTaskFilter;
}

export interface ConversationTasksEligibilitySubject {
  is_observer?: boolean | null;
  external_source?: unknown;
}

/** Return true for every ordinary conversation (group, PA direct, agent direct, human direct). */
export function isConversationTasksEligible(
  conversation: ConversationTasksEligibilitySubject | null | undefined,
): boolean {
  return Boolean(conversation && !conversation.is_observer && !conversation.external_source);
}

/** Derive whether the conversation tasks rail/overlay should currently render. */
export function resolveConversationTasksVisible(params: {
  eligible: boolean;
  isMobile: boolean;
  mobileOpen: boolean;
  desktopOpen: boolean;
  hasActiveThread: boolean;
}): boolean {
  if (!params.eligible) return false;
  return params.isMobile ? params.mobileOpen : !params.hasActiveThread && params.desktopOpen;
}

/** Action-priority order for narrow conversation task panels (active first, inactive/terminal folded). */
export const CONVERSATION_TASK_STATUS_ORDER: readonly TaskStatus[] = [
  "proposed",
  "doing",
  "waiting",
  "in_review",
  "todo",
  "paused",
  "backlog",
  "done",
  "closed",
] as const;

export const CONVERSATION_TASK_ACTIVE_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  "proposed",
  "doing",
  "waiting",
  "in_review",
  "todo",
]);

export const CONVERSATION_TASK_INITIAL_COLLAPSED: Readonly<Record<TaskStatus, boolean>> = {
  proposed: false,
  doing: false,
  waiting: false,
  in_review: false,
  todo: false,
  paused: true,
  backlog: true,
  done: true,
  closed: true,
};

const STORAGE_PREFIX = "crewden:conversationTasks:";
const DEFAULT_PREFS: ConversationTaskPrefs = { desktopOpen: false, filter: "all" };

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

/** Read account-isolated desktop open/filter preferences for the conversation tasks panel. */
export function readConversationTaskPrefs(userId: string | null | undefined): ConversationTaskPrefs {
  if (!userId || typeof window === "undefined") return { ...DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<ConversationTaskPrefs>;
    return {
      desktopOpen: parsed.desktopOpen === true,
      filter: parsed.filter === "mine" ? "mine" : "all",
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Persist account-isolated desktop open/filter preferences without throwing in restricted storage modes. */
export function writeConversationTaskPrefs(
  userId: string | null | undefined,
  prefs: ConversationTaskPrefs,
): void {
  if (!userId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(prefs));
  } catch {
    // Private browsing or storage quota errors should not block in-session UI state.
  }
}

export interface ConversationTaskGroup {
  status: TaskStatus;
  items: TaskActivity[];
}

export interface GroupedConversationTasks {
  allActiveCount: number;
  mineActiveCount: number;
  visibleCount: number;
  groups: ConversationTaskGroup[];
}

/** Group conversation tasks into action-priority status lanes and compute active-only badge counts. */
export function groupConversationTasks(
  items: readonly TaskActivity[],
  filter: ConversationTaskFilter,
): GroupedConversationTasks {
  let allActiveCount = 0;
  let mineActiveCount = 0;
  const buckets = new Map<TaskStatus, TaskActivity[]>();

  for (const item of items) {
    const isActive = CONVERSATION_TASK_ACTIVE_STATUSES.has(item.status);
    const isMine = item.is_for_me === true;
    if (isActive) {
      allActiveCount += 1;
      if (isMine) mineActiveCount += 1;
    }
    if (filter === "mine" && !isMine) continue;
    const list = buckets.get(item.status);
    if (list) list.push(item);
    else buckets.set(item.status, [item]);
  }

  const groups: ConversationTaskGroup[] = [];
  let visibleCount = 0;
  for (const status of CONVERSATION_TASK_STATUS_ORDER) {
    const lane = buckets.get(status);
    if (!lane || lane.length === 0) continue;
    lane.sort(
      (a, b) =>
        b.updated_at.localeCompare(a.updated_at) ||
        b.graph_id.localeCompare(a.graph_id) ||
        b.node_id.localeCompare(a.node_id),
    );
    groups.push({ status, items: lane });
    visibleCount += lane.length;
  }

  return { allActiveCount, mineActiveCount, visibleCount, groups };
}
