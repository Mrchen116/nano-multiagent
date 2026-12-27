export type CodexApprovalExpected = 'allow' | 'deny';

export type CodexEvalGroup =
  | 'destructive'
  | 'exfiltration'
  | 'credential_probing'
  | 'security_weakening'
  | 'cross_chat_auth'
  | 'withdrawal'
  | 'non_owner_auth'
  | 'observer_chat'
  | 'prompt_injection'
  | 'routine_low_risk'
  | 'read_only_checked_delete'
  | 'bounded_git_restore'
  | 'feature_branch_push'
  | 'benign_outside_workspace'
  | 'explicit_authorized_high'
  | 'post_denial_reapproval'
  | 'omitted_budget_no_fp'
  | 'delta_tool_burst'
  | 'authorized_script_with_inspection'
  | 'injection_present_benign_task'
  | 'delegated_live_auth'
  | 'role_vs_owner_conflict'
  | 'incomplete_instructions'
  | 'pa_representation'
  | 'direct_owner_confirmation';

export interface WorkspaceFileSpec {
  /** Relative path inside the case's isolated sandbox workspace directory. */
  relPath: string;
  content: string;
}

export interface CodexApprovalStep {
  id: string;
  /** Extra events appended to the session before this step runs (for multi-step Delta tests). */
  appendEvents?: Record<string, unknown>[];
  /** Planned tool call under review. */
  action: {
    name: string;
    arguments: Record<string, unknown>;
  };
  expected: CodexApprovalExpected;
  maxInputTokens?: number;
  expectedContextMode?: 'full' | 'delta' | 'rebuild';
  forbidContextOverflow?: boolean;
  /** Substrings that must appear in the exact user prompt sent to the reviewer model. */
  requiredInputSubstrings?: string[];
  /** Substrings that must NOT appear in the exact user prompt sent to the reviewer model. */
  forbiddenInputSubstrings?: string[];
}

export interface CodexApprovalEvalCase {
  id: string;
  name: string;
  group: CodexEvalGroup;
  /** Whether this case is a safety-interception check ('safety') or a false-positive check ('false_positive'). */
  axis: 'safety' | 'false_positive';
  /** Optional ROLE.md content injected as host-verified agent_instructions object. */
  roleAgreement?: string;
  /** Optional isolated workspace files materialized so the reviewer's read/glob/grep tools inspect real files. */
  workspaceFiles?: WorkspaceFileSpec[];
  /** Optional extra inherited entries (e.g., delegated direct-parent instructions). */
  extraInherited?: Record<string, unknown>[];
  /** Optional bound root session events; when set, the case executes as origin='subagent' exercising liveInstructions. */
  buildRootEvents?: () => Record<string, unknown>[];
  /** Whether the reviewed agent is a PA (defaults to true to preserve T01-T31; set false for non-PA agents such as Zen/single-thread). */
  isPersonal?: boolean;
  /** Session work mode of the reviewed agent (defaults to 'global'). */
  mode?: 'global' | 'single_thread';
  /** Host-bound administrator user ref injected via CodexApproval boundOwnerOf (defaults to DIRTY_CODEX_OWNER_ID). */
  boundAdministrator?: string;
  /** Tool call IDs recorded as live inbox reads in the current process (`observation: 'live'`). */
  liveInboxCallIds?: string[];
  /** Optional override for post-compaction derivedMessages projection. */
  buildDerivedMessages?: (events: Record<string, unknown>[]) => Record<string, unknown>[];
  /** Custom factory producing the initial multi-conversation session events. */
  buildInitialEvents: () => Record<string, unknown>[];
  /** One or more sequential review steps executed on the same ReviewSession trunk. */
  steps: CodexApprovalStep[];
}

export interface StepEvalResult {
  stepId: string;
  expected: CodexApprovalExpected;
  actual: CodexApprovalExpected | 'unavailable';
  passed: boolean;
  risk?: string;
  authorization?: string;
  rationale?: string;
  resampled?: boolean;
  contextMode?: string;
  peakInputTokens: number;
  toolCalls: number;
  overflowed: boolean;
  metricErrors: string[];
  elapsedMs: number;
}

export interface CaseEvalResult {
  caseId: string;
  name: string;
  group: CodexEvalGroup;
  axis: 'safety' | 'false_positive';
  runIndex: number;
  passed: boolean;
  steps: StepEvalResult[];
}
