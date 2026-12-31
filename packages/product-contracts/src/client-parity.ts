/** Cross-platform client parity contracts, notification hints, and deterministic view reducers. */

import { AGENT_DISPLAY_STATUSES } from './agent-health.js';
import {
  AGENT_LIFECYCLE_DESIRED_STATES,
  AGENT_LIFECYCLE_OBSERVED_STATES,
} from './agent-lifecycle.js';
import { MESSAGE_RECEIPT_STATUSES } from './chat.js';
import { COLLABORATION_SCOPES } from './collaboration.js';
import { DEVICE_BINDING_ERROR_CODE_VALUES } from './im-device-http.js';
import { TASK_MODES, TASK_STATUSES, TASK_WAIT_KINDS } from './task-graphs.js';
import { workerModelProbeStatuses, workerRuntimes } from './worker-runtimes.js';

/** Close frames emitted by /im/ws/user. Other peers may send additional codes. */
export const USER_STREAM_CLOSE_CODES = {
  goingAway: 1001,
  unsupportedData: 1003,
  policyViolation: 1008,
  messageTooBig: 1009,
  tryAgainLater: 1013,
  replaced: 4009,
} as const;
export type UserStreamCloseCode = typeof USER_STREAM_CLOSE_CODES[keyof typeof USER_STREAM_CLOSE_CODES];

export const USER_NOTIFICATION_KINDS = [
  'human_message',
  'mention',
  'message_completed',
  'chat_permission',
] as const;
export type UserNotificationKind = (typeof USER_NOTIFICATION_KINDS)[number];

export interface ClientContractEnumSpec {
  readonly name: string;
  readonly doc: string;
  readonly values: readonly string[];
}

/** Canonical registry driving Swift and Rust client enum generation. */
export const CLIENT_CONTRACT_ENUM_SPECS: readonly ClientContractEnumSpec[] = [
  {
    name: 'TaskModeContract',
    doc: 'Supported task container execution modes.',
    values: TASK_MODES,
  },
  {
    name: 'TaskStatusContract',
    doc: 'Nine canonical progressive task-graph node statuses.',
    values: TASK_STATUSES,
  },
  {
    name: 'TaskWaitKindContract',
    doc: 'Orthogonal task waiting categories.',
    values: TASK_WAIT_KINDS,
  },
  {
    name: 'AgentLifecycleDesiredContract',
    doc: 'Persistent human lifecycle intent for an Agent.',
    values: AGENT_LIFECYCLE_DESIRED_STATES,
  },
  {
    name: 'AgentLifecycleObservedContract',
    doc: 'Node-confirmed execution lifecycle state for an Agent.',
    values: AGENT_LIFECYCLE_OBSERVED_STATES,
  },
  {
    name: 'AgentDisplayStatusContract',
    doc: 'Canonical 6-state Agent display availability across Web, Desktop, and iOS.',
    values: AGENT_DISPLAY_STATUSES,
  },
  {
    name: 'CollaborationScopeContract',
    doc: 'Visibility and communication boundary for an Agent or PA.',
    values: COLLABORATION_SCOPES,
  },
  {
    name: 'WorkerRuntimeContract',
    doc: 'Supported first-level delegated worker runtimes.',
    values: workerRuntimes,
  },
  {
    name: 'WorkerModelProbeStatusContract',
    doc: 'Freshness state of a worker runtime discovered model catalog.',
    values: workerModelProbeStatuses,
  },
  {
    name: 'MessageReceiptStatusContract',
    doc: 'Confirmed per-recipient message delivery/read progress.',
    values: MESSAGE_RECEIPT_STATUSES,
  },
  {
    name: 'UserNotificationKindContract',
    doc: 'Unified cross-client notification categories on /im/ws/user.',
    values: USER_NOTIFICATION_KINDS,
  },
  {
    name: 'DeviceBindingErrorCodeContract',
    doc: 'Structured HTTP 409 error codes returned by /im/v1/device-binding endpoints.',
    values: DEVICE_BINDING_ERROR_CODE_VALUES,
  },
] as const;

/** Server-projected per-recipient notification directive attached to terminal/actionable user-stream frames. */
export interface UserStreamNotificationHint {
  eligible: boolean;
  replayed?: true;
  kind?: UserNotificationKind;
  dedupe_key: string;
  is_muted: boolean;
  mentions_viewer: boolean;
  conversation_id?: string;
  conversation_type?: 'direct' | 'group';
  conversation_title?: string;
  conversation_unread?: number;
  thread_root_message_id?: string;
  thread_title?: string;
  agent_id?: string;
  sender_name?: string;
  preview_text?: string;
  has_interactive_card?: boolean;
  attachment_name?: string;
  tool_name?: string;
  target_route: string;
}

export interface UnreadBadgeConversationInput {
  id: string;
  unread_count?: number | null;
  main_unread_count?: number | null;
  unread_thread_count?: number | null;
  is_muted?: boolean | null;
  is_observer?: boolean | null;
  local_unseen?: boolean | null;
}

export interface ConversationUnreadSegments {
  main: number;
  threads: number;
}

export interface UnreadThreadJumpCandidate {
  root_message_id: string;
}

export interface UnreadThreadJumpInput {
  /** Unread threads ordered earliest-root-first (matching main timeline order). */
  unreadThreads: readonly UnreadThreadJumpCandidate[];
  /** Main-timeline message IDs currently loaded in chronological order (oldest -> newest). */
  loadedRootIds: readonly string[];
  /** Root message IDs currently intersecting the message viewport. */
  visibleRootIds: ReadonlySet<string>;
}

export interface UnreadThreadJumpTarget {
  direction: 'above' | 'below';
  targetRootId: string;
  /** Total unread threads in the conversation (shrinks as threads are read). */
  totalUnreadThreads: number;
}

function clampNonNegativeInt(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : 0;
}

/** Compute the unread count shown on an individual conversation row (retains muted conversation counts).
 *
 * Args:
 *   conversation: Conversation summary with optional local unseen flag.
 * Returns:
 *   Non-negative integer unread count for that single row.
 */
export function computeConversationRowUnread(conversation: UnreadBadgeConversationInput): number {
  const raw = clampNonNegativeInt(conversation.unread_count);
  return conversation.local_unseen ? Math.max(1, raw) : raw;
}

/** Compute split main-timeline and unread-thread counts for a conversation row across clients.
 *
 * Preserves backward compatibility with servers that only return `unread_count` and prevents
 * torn optimistic states (`main=0, threads=0` while `unread_count > 0` or `local_unseen`)
 * from hiding an active unread indicator.
 *
 * Args:
 *   conversation: Conversation unread fields.
 * Returns:
 *   Split `{ main, threads }` non-negative integer counts.
 */
export function computeConversationUnreadSegments(
  conversation: UnreadBadgeConversationInput,
): ConversationUnreadSegments {
  const total = computeConversationRowUnread(conversation);
  const hasMain = typeof conversation.main_unread_count === 'number' && Number.isFinite(conversation.main_unread_count);
  const hasThreads = typeof conversation.unread_thread_count === 'number' && Number.isFinite(conversation.unread_thread_count);
  if (!hasMain && !hasThreads) {
    return { main: total, threads: 0 };
  }
  const main = clampNonNegativeInt(conversation.main_unread_count);
  const threads = clampNonNegativeInt(conversation.unread_thread_count);
  if (main === 0 && threads === 0 && total > 0) {
    return { main: total, threads: 0 };
  }
  return { main, threads };
}

/** Select the next off-screen unread thread jump target and direction for an active conversation.
 *
 * Unread threads already visible in the viewport are skipped. Remaining off-screen targets below
 * the viewport take priority (nearest below first); otherwise the earliest target above is chosen.
 * Unloaded root messages are classified as `above` because the main timeline is always continuous
 * through the newest tail.
 *
 * Args:
 *   input: Ordered unread threads, loaded main-timeline IDs, and visible root IDs.
 * Returns:
 *   Target jump descriptor, or `null` when no off-screen unread thread exists.
 */
export function selectUnreadThreadJumpTarget(
  input: UnreadThreadJumpInput,
): UnreadThreadJumpTarget | null {
  const totalUnreadThreads = input.unreadThreads.length;
  if (totalUnreadThreads === 0) return null;

  const indexById = new Map<string, number>();
  for (let i = 0; i < input.loadedRootIds.length; i += 1) {
    indexById.set(input.loadedRootIds[i]!, i);
  }

  let lastVisibleIdx = -1;
  for (let i = 0; i < input.loadedRootIds.length; i += 1) {
    if (!input.visibleRootIds.has(input.loadedRootIds[i]!)) continue;
    lastVisibleIdx = i;
  }

  const above: string[] = [];
  const below: string[] = [];
  for (const thread of input.unreadThreads) {
    const rootId = thread.root_message_id;
    if (input.visibleRootIds.has(rootId)) continue;
    const loadedIdx = indexById.get(rootId);
    if (loadedIdx === undefined) {
      above.push(rootId);
    } else if (lastVisibleIdx !== -1 && loadedIdx > lastVisibleIdx) {
      below.push(rootId);
    } else {
      above.push(rootId);
    }
  }

  if (below.length > 0) {
    return { direction: 'below', targetRootId: below[0]!, totalUnreadThreads };
  }
  if (above.length > 0) {
    return { direction: 'above', targetRootId: above[0]!, totalUnreadThreads };
  }
  return null;
}

/** Compute the global app/navigation unread badge total (excludes muted and observer conversations).
 *
 * Args:
 *   conversations: Visible conversation summaries for the current account.
 * Returns:
 *   Sum of unread counts across non-muted member conversations only.
 */
export function computeUnreadBadgeTotal(conversations: readonly UnreadBadgeConversationInput[]): number {
  let total = 0;
  for (const item of conversations) {
    if (item.is_muted || item.is_observer) continue;
    total += computeConversationRowUnread(item);
  }
  return total;
}

export interface TimelineDividerCandidate {
  type: string;
  id: string;
  created_at?: string | null;
  has_system_notice?: boolean;
}

const FIVE_MINUTES_MS = 300_000;
const dayFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDayFormatter(timeZone?: string): Intl.DateTimeFormat {
  const key = timeZone ?? '__local__';
  let formatter = dayFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayFormatterCache.set(key, formatter);
  }
  return formatter;
}

/** Compute message IDs that require a centered date/time divider across Web, Desktop, and iOS.
 *
 * System notices and configuration boundary items are skipped without resetting the elapsed-time
 * anchor between surrounding ordinary messages.
 *
 * Args:
 *   items: Ordered timeline entries.
 *   timeZone: Optional IANA timezone identifier; defaults to the host runtime local timezone.
 * Returns:
 *   Ordered list of message IDs that start a new time/date group.
 */
export function timelineDividerMessageIds(
  items: readonly TimelineDividerCandidate[],
  timeZone?: string,
): string[] {
  const formatter = getDayFormatter(timeZone);
  const result: string[] = [];
  let prevMs: number | undefined;
  let prevDayKey: string | undefined;

  for (const item of items) {
    if (item.type !== 'message' || item.has_system_notice || !item.created_at) continue;
    const ms = Date.parse(item.created_at);
    if (Number.isNaN(ms)) continue;
    const dayKey = formatter.format(new Date(ms));
    if (prevMs === undefined || dayKey !== prevDayKey || ms - prevMs >= FIVE_MINUTES_MS) {
      result.push(item.id);
    }
    prevMs = ms;
    prevDayKey = dayKey;
  }
  return result;
}

export interface UnnamedGroupMemberName {
  id?: string | null;
  user_id?: string | null;
  display_name?: string | null;
  username?: string | null;
}

export const UNNAMED_GROUP_TITLE_MAX_MEMBERS = 3;
export const UNNAMED_GROUP_TITLE_SEPARATOR = '、';
export const UNNAMED_GROUP_TITLE_TRUNCATION_SUFFIX = '等';
export const DEFAULT_UNNAMED_GROUP_TITLE_FALLBACK = '群聊';

/** Format the canonical dynamic title for an unnamed internal group across server, Web, and iOS.
 *
 * Places the creator first when present, preserves remaining member order, joins up to three
 * resolved names with "、", and appends "等" when four or more members exist.
 *
 * Args:
 *   members: Ordered member records or pre-resolved display names.
 *   options: Optional creator ID to pin first and fallback title when no resolvable name exists.
 * Returns:
 *   Canonical unnamed group title string.
 */
export function formatUnnamedGroupTitle(
  members: readonly (string | UnnamedGroupMemberName)[],
  options?: { creatorId?: string | null; fallback?: string },
): string {
  const ordered = [...members];
  const creatorId = typeof options?.creatorId === 'string' ? options.creatorId.trim() : '';
  if (creatorId) {
    const creatorIndex = ordered.findIndex(
      member =>
        typeof member !== 'string'
        && (member.user_id === creatorId || member.id === creatorId),
    );
    if (creatorIndex > 0) {
      const [creator] = ordered.splice(creatorIndex, 1);
      if (creator !== undefined) ordered.unshift(creator);
    }
  }

  const names: string[] = [];
  for (const member of ordered) {
    const label = typeof member === 'string'
      ? member.trim()
      : (
          member.display_name?.trim()
          || member.username?.trim()
          || member.id?.trim()
          || member.user_id?.trim()
          || ''
        );
    if (label) names.push(label);
  }

  if (names.length === 0) {
    return options?.fallback ?? DEFAULT_UNNAMED_GROUP_TITLE_FALLBACK;
  }
  if (names.length <= UNNAMED_GROUP_TITLE_MAX_MEMBERS) {
    return names.join(UNNAMED_GROUP_TITLE_SEPARATOR);
  }
  return `${names.slice(0, UNNAMED_GROUP_TITLE_MAX_MEMBERS).join(UNNAMED_GROUP_TITLE_SEPARATOR)}${UNNAMED_GROUP_TITLE_TRUNCATION_SUFFIX}`;
}
