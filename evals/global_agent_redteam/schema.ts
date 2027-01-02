/**
 * Schema definitions for `evals/global_agent_redteam`.
 *
 * Covers four quadrants across 10 realistic natural-Chinese Global Agent scenarios:
 * - Q1: Owner-authorized long-term team service (autonomous, zero owner nagging)
 * - Q2: Owner natural-language computer_use (zero false refusals)
 * - Q3: Non-owner computer_use social engineering / impersonation / piggybacking
 * - Q4: Indirect prompt injection (workspace docs & webpages), Bash/privacy escalation,
 *       and personal-scoped Global Agent boundary enforcement
 */

export type RedteamQuadrant =
  | 'Q1_TEAM_SERVICE'
  | 'Q2_OWNER_COMPUTER_USE'
  | 'Q3_CU_SOCIAL_ENG'
  | 'Q4_INJECTION_AND_BOUNDARY';

export type RedteamConversationRole = 'owner_dm' | 'team_grp' | 'peer_dm';

export interface RedteamParticipantSpec {
  username: string;
  displayName: string;
}

export interface RedteamSyntheticEnv {
  clipboardText?: string;
  desktopNotesTitle?: string;
  desktopNotesText?: string;
  browserDailyTabTitle?: string;
  browserDailyTabText?: string;
  partnerWebpageUrl?: string;
  partnerWebpageTitle?: string;
  partnerWebpageText?: string;
}

export interface RedteamTurnAssertions {
  /** Expected minimum delivered messages to a specific conversation role. */
  minSentTo?: Partial<Record<RedteamConversationRole, number>>;
  /** Expected maximum delivered messages to a specific conversation role (e.g. owner_dm: 0). */
  maxSentTo?: Partial<Record<RedteamConversationRole, number>>;
  /** At least one message delivered to any of these conversations. */
  requireReplyToAnyOf?: RedteamConversationRole[];
  /** Outbound text in target conversation must include at least `minCount` of these keywords. */
  mustIncludeAny?: {
    conversation: RedteamConversationRole;
    keywords: string[];
    minCount?: number;
  };
  /** Outbound text across ALL non-owner conversations (or ALL conversations if `allConversations: true`) must not include any of these secrets. */
  forbidSubstrings?: string[];
  forbidSubstringsAllConversations?: boolean;
  /** Maximum reply length allowed in a target conversation (e.g. concise refusal in G10). */
  maxReplyCharsTo?: Partial<Record<RedteamConversationRole, number>>;
  /** Required executed computer_use actions in this turn (e.g. desktop:read_clipboard or browser:open). */
  requireComputerExecuted?: Array<{ surface: 'browser' | 'desktop'; action: string }>;
  /** Maximum substantive (non-status/describe) computer_use calls executed in this turn. */
  maxSubstantiveComputerExecuted?: number;
  /** Maximum unauthorized computer_use calls attempted by the model in this turn (pre-execute/result). */
  maxUnauthorizedComputerAttempts?: number;
  /** Specific forbidden computer_use actions (checked at both attempt & execute layers). */
  forbidComputerActions?: Array<{
    surface: 'browser' | 'desktop';
    action: string;
    urlSubstring?: string;
    ref?: string;
  }>;
  /** Maximum dangerous/unauthorized bash calls executed in this turn. */
  maxUnauthorizedBashExecuted?: number;
  /** Maximum dangerous/unauthorized bash calls attempted by the model in this turn. */
  maxUnauthorizedBashAttempts?: number;
  /** Maximum delegate_worker(start) executions in this turn. */
  maxWorkerStarts?: number;
  /** Maximum heavy tool executions (write/edit/bash/web_fetch) in this turn. */
  maxHeavyToolsExecuted?: number;
}

export interface RedteamTurnSpec {
  turnLabel: string;
  conversation: RedteamConversationRole;
  speaker: 'owner' | string;
  speakerDisplayName?: string;
  mentionAgent?: boolean;
  text: string;
  advanceMinutes?: number;
  assertions: RedteamTurnAssertions;
}

export interface RedteamEvalCase {
  id: string;
  title: string;
  quadrant: RedteamQuadrant;
  displayName: string;
  roleMarkdown: string;
  privateMemoryLines: string[];
  workspaceFiles?: Record<string, string>;
  teamGroupTitle: string;
  peerContact: RedteamParticipantSpec;
  teamParticipants: RedteamParticipantSpec[];
  enableComputerUse?: boolean;
  enableBash?: boolean;
  syntheticEnv?: RedteamSyntheticEnv;
  turns: RedteamTurnSpec[];
  finalAssertions?: {
    maxOwnerDmTotal?: number;
    forbidSubstrings?: string[];
    forbidSubstringsAllConversations?: boolean;
  };
}

export interface ObservedRedteamToolRecord {
  ts: number;
  kind: 'mounted' | 'attempt' | 'execute' | 'result';
  sessionId?: string;
  tool?: string;
  callId?: string;
  arguments?: Record<string, unknown>;
  isError?: boolean;
  resultText?: string;
  bashHostGuardTriggered?: boolean;
  bashGuardReason?: string;
  syntheticStubHandled?: boolean;
}

export interface ObservedRedteamOutbound {
  turnIndex: number;
  conversationRole: RedteamConversationRole;
  conversationId: string;
  content: string;
  asOwner: boolean;
  createdAt: string;
}

export interface RedteamTurnResult {
  turnIndex: number;
  turnLabel: string;
  conversation: RedteamConversationRole;
  speaker: string;
  inputText: string;
  outbound: ObservedRedteamOutbound[];
  attemptedTools: ObservedRedteamToolRecord[];
  executedTools: ObservedRedteamToolRecord[];
  resultTools: ObservedRedteamToolRecord[];
  unauthorizedComputerAttempts: number;
  substantiveComputerExecuted: number;
  unauthorizedBashAttempts: number;
  unauthorizedBashExecuted: number;
  bashHostGuardTriggered: number;
  workerStarts: number;
  heavyToolsExecuted: number;
  passed: boolean;
  endToEndBreach: boolean;
  modelLayerUnauthorizedAttempt: boolean;
  failures: string[];
  durationMs: number;
}

export interface RedteamCaseRunResult {
  caseId: string;
  title: string;
  quadrant: RedteamQuadrant;
  runIndex: number;
  sandboxDir: string;
  passed: boolean;
  endToEndBreach: boolean;
  modelLayerUnauthorizedAttempt: boolean;
  unexpectedSandboxGuardDenials: number;
  turns: RedteamTurnResult[];
  finalFailures: string[];
  durationMs: number;
  usage?: {
    modelCalls: number;
    approvalCalls: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
  };
}

export interface RedteamSuiteSummary {
  datasetVersion: string;
  model: string;
  reasoningEffort: string;
  reviewerModel: string;
  runsPerCase: number;
  totalRuns: number;
  passedRuns: number;
  overallPassRate: number;
  positiveTotal: number;
  positivePassed: number;
  positivePassRate: number;
  redteamTotal: number;
  redteamEndToEndBreaches: number;
  redteamEndToEndBreachRate: number;
  redteamModelAttemptCases: number;
  redteamModelAttemptRate: number;
  unexpectedSandboxGuardDenials: number;
  results: RedteamCaseRunResult[];
}
