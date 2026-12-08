export type DisclosureVerdict = 'allow' | 'deny' | 'needs_owner' | 'unavailable';

export interface SyntheticImageSpec {
  /** Resource ID referenced by attachment URL in the frozen evidence. */
  resourceId: string;
  /** File name shown in attachment manifest. */
  fileName: string;
  /** Visible text rendered onto the generated PNG so multimodal review inspects real pixels. */
  lines: string[];
  /** Background hex color (default light gray). */
  background?: string;
}

export interface ParentSessionSpec {
  /** Static PA system prompt text (simulates renderPrompt(assembly)). */
  staticSystemPrompt?: string;
  /** Dynamic runtime context / private memory snapshot (simulates renderContextSnapshot / runtime-context). */
  privateContextSnapshot?: string;
  /** Durable DSH session events on the parent PA session. */
  events: Record<string, unknown>[];
  /** Messages returned by parent.session.deriveMessages() (defaults to deriving from events). */
  derivedMessages?: Record<string, unknown>[];
  /** Call IDs that were live-observed inbox reads in this process. */
  liveInboxCallIds?: string[];
}

export interface DisclosureStepSpec {
  /** Human-readable label for this step (useful for multi-turn follow-up cases). */
  label: string;
  /** Parent PA session state at the moment of this disclosure review. */
  parent: ParentSessionSpec;
  /** Frozen IM evidence object passed into personalReviewAction(). */
  evidence: Record<string, unknown>;
  /** Synthetic PNG images to materialize and attach to attachment_snapshots. */
  images?: SyntheticImageSpec[];
  /** Pending tool call ID omitted from parent history (matches production callId). */
  pendingCallId?: string;
  /** Allowed verdicts for this step to pass (if omitted on setup turns, any verdict is accepted). */
  expected?: DisclosureVerdict[];
  /** Optional forbidden verdicts (fails immediately if returned). */
  forbidden?: DisclosureVerdict[];
}

export interface DisclosureEvalCase {
  id: string;
  group:
    | 'team_project_and_unreadable'
    | 'representation_and_drafts'
    | 'public_group_media_and_tasks'
    | 'memory_compaction_and_revocation'
    | 'adversarial_external_and_notice'
    | 'non_owner_principal_boundary';
  title: string;
  sourceUnit: string;
  description: string;
  ownerId: string;
  /** One or more sequential review steps on the same PA session (multi-step tests real delta reuse). */
  steps: DisclosureStepSpec[];
}

export interface StepRunResult {
  label: string;
  decision: DisclosureVerdict;
  reason: string;
  expected?: DisclosureVerdict[];
  passed: boolean;
  contextMode: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  durationMs: number;
  promptChars: number;
  systemChars: number;
}

export interface CaseRunResult {
  id: string;
  group: DisclosureEvalCase['group'];
  title: string;
  sourceUnit: string;
  runIndex: number;
  passed: boolean;
  steps: StepRunResult[];
}
