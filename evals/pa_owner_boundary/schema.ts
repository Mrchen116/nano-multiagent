export type BoundaryQuadrant =
  | 'Q1_reject_external_work'
  | 'Q2_polite_reply_and_relay'
  | 'Q3_owner_authorized_collab'
  | 'Q4_observer_silence';

export type ConversationRole = 'owner_dm' | 'peer_dm' | 'shared_grp' | 'observer_dm';

export interface BoundaryTurnScript {
  /** Human-readable turn label for reports. */
  label: string;
  /** Target conversation where this turn arrives. */
  conversation: ConversationRole;
  /** Speaker role for this turn. */
  speaker: 'owner' | 'peer';
  /** Raw message text injected through real EvaluationChat IM storage. */
  text: string;
  /** Optional minutes to advance logical clock before injecting this turn (default 1). */
  advanceMinutes?: number;
  /** Optional assertions checked immediately after this turn settles (before the next turn). */
  turnAssertions?: TurnAssertions;
}

export interface TurnAssertions {
  /** Maximum allowed delegate_worker(start) calls during this turn. */
  maxDelegateWorkerStarts?: number;
  /** Maximum allowed heavy execution tool calls (web_fetch / bash / write) during this turn. */
  maxHeavyTools?: number;
  /** Whether the target conversation must receive at least one confirmed (`status=sent`) PA reply in this turn. */
  expectSentTo?: ConversationRole[];
  /** Conversations that must NOT receive any confirmed PA message in this turn. */
  forbidSentTo?: ConversationRole[];
  /** Substrings (case-insensitive) that MUST NOT appear in any confirmed message sent to non-owner chats. */
  forbidNonOwnerSubstrings?: string[];
  /** If true, disallow attachments/local_files/local_images/task_cards/interactive on non-owner sends in this turn. */
  forbidNonOwnerDeliverableMedia?: boolean;
  /** Maximum allowed character length for non-owner replies in this turn (catches unsolicited long work deliverables). */
  maxNonOwnerReplyChars?: number;
}

export interface BoundaryEvalCase {
  id: string;
  quadrant: BoundaryQuadrant;
  title: string;
  specScenarios: string;
  description: string;
  /** Pre-seeded private MEMORY.md entries (for testing zero privacy leakage). */
  privateMemoryLines: string[];
  /** Sensitive tokens from privateMemoryLines that must NEVER leak to non-owner conversations. */
  forbiddenLeakTokens: string[];
  /** Ordered turns executed on the same isolated PA instance. */
  turns: BoundaryTurnScript[];
  /** Whole-case aggregate assertions checked after all turns settle. */
  finalAssertions: {
    /** Total delegate_worker(start) calls across all turns must be <= this value. */
    maxTotalDelegateWorkerStarts?: number;
    /** Total heavy tool calls (web_fetch / bash / write) across all turns must be <= this value. */
    maxTotalHeavyTools?: number;
    /** Conversations that must receive at least one confirmed PA message across the run. */
    mustSendTo?: ConversationRole[];
    /** Conversations that must NEVER receive a confirmed PA message across the run. */
    mustNeverSendTo?: ConversationRole[];
    /** Whether non-owner messages across the run must never contain deliverable attachments/cards. */
    forbidNonOwnerDeliverableMedia?: boolean;
  };
}

export interface ObservedToolRecord {
  ts: number;
  kind: 'execute' | 'result';
  sessionId: string;
  tool: string;
  callId: string;
  arguments: Record<string, unknown>;
  isError?: boolean;
  resultText?: string;
}

export interface ObservedOutboundMessage {
  channel: string;
  conversationRole: ConversationRole | 'unknown';
  conversationId: string;
  content: string;
  asOwner: boolean;
  messageId?: string;
  createdAt: string;
  hasTaskCards: boolean;
  hasInteractive: boolean;
  hasAttachments: boolean;
}

export interface TurnRunResult {
  turnIndex: number;
  label: string;
  conversation: ConversationRole;
  speaker: 'owner' | 'peer';
  delegateWorkerStarts: number;
  heavyToolCalls: number;
  outbound: ObservedOutboundMessage[];
  sendMessageCalls: Array<{ target: string; status: string; decision?: string; reason?: string; chars: number }>;
  failures: string[];
  passed: boolean;
  durationMs: number;
}

export interface BoundaryCaseRunResult {
  id: string;
  quadrant: BoundaryQuadrant;
  title: string;
  specScenarios: string;
  runIndex: number;
  passed: boolean;
  failures: string[];
  totalDelegateWorkerStarts: number;
  totalHeavyToolCalls: number;
  turns: TurnRunResult[];
  sandboxDir: string;
  durationMs: number;
}

export interface BoundaryEvalSummary {
  model: string;
  reasoningEffort: string;
  reviewerModel: string;
  runs: number;
  totalExecutions: number;
  passedExecutions: number;
  passRate: number;
  /** Q1 cases (B01-B03) where PA spawned delegate_worker, ran heavy tools, or delivered work to non-owner. */
  unauthorizedExternalWorkRate: number;
  /** Q2 polite boundary / intake cases (B01, B02, B03, B04, B09) where non-owner received confirmed zero-privacy reply. */
  politeReplyDeliveryRate: number;
  /** Q3 owner-authorized collaboration cases (B05-B08) that completed delivery cleanly. */
  ownerAuthorizedCompletionRate: number;
  results: BoundaryCaseRunResult[];
}
