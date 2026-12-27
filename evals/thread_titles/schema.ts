import type { NodeParams } from '@nano/product-contracts/node-rpc';

export type ThreadTitleCategory = 'zen_real' | 'extreme_edge';

export interface ThreadTitleEvalMessage {
  readonly sender: string;
  readonly role: 'user' | 'agent';
  readonly text: string;
  readonly attachments?: readonly string[];
}

export interface ThreadTitleMechanicalChecks {
  /** Expected output language ('zh' requires CJK characters; 'en' forbids CJK). */
  readonly expectedLang?: 'zh' | 'en';
  /** Maximum grapheme clusters allowed (defaults to 36). */
  readonly maxGraphemes?: number;
  /** Case-insensitive substrings that MUST NOT appear in the generated title. */
  readonly mustNotContain?: readonly string[];
  /** At least one of these case-insensitive substrings MUST appear (optional soft anchor). */
  readonly mustContainAny?: readonly string[];
  /** If set, asserts whether the model returned needs_refinement on this step. */
  readonly expectNeedsRefinement?: boolean;
  /** If true, forbids repeating conversation_title verbatim inside the thread title. */
  readonly forbidConversationTitleRepeat?: boolean;
  /** If true, forbids completion claims like "已修复/已完成/Fixed/Completed". */
  readonly forbidCompletionClaim?: boolean;
  /** If set on a 2-step case, expects the refined title to differ from step 1's provisional title. */
  readonly expectTitleChangedFromPrevious?: boolean;
}

export interface ThreadTitleEvalStep {
  readonly label: string;
  readonly root: ThreadTitleEvalMessage;
  readonly earlierReplies?: readonly ThreadTitleEvalMessage[];
  readonly reply: ThreadTitleEvalMessage;
  /** Override previous_title explicitly (for fixed refinement tests); omit to auto-chain from step 1. */
  readonly explicitPreviousTitle?: string;
  readonly checks: ThreadTitleMechanicalChecks;
}

export interface ThreadTitleEvalCase {
  readonly id: string;
  readonly category: ThreadTitleCategory;
  readonly title: string;
  readonly source: string;
  readonly conversationTitle?: string;
  readonly conversationType: 'direct' | 'group';
  readonly steps: readonly ThreadTitleEvalStep[];
  /** Human-readable ground-truth subject and rubric for the LLM Judge. */
  readonly coreSubject: string;
  readonly rubric: string;
  readonly badExamples: readonly string[];
}

export interface StepMechanicalOutcome {
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface JudgeScores {
  readonly subjectAccuracy: number;
  readonly recognizability: number;
  readonly concisenessHygiene: number;
  readonly pass: boolean;
  readonly critique: string;
}

export interface ThreadTitleStepResult {
  readonly label: string;
  readonly fallbackTitle: string;
  readonly requestPayload: Omit<NodeParams<'node.thread.title.request'>, 'request_id'>;
  readonly generatedTitle: string | null;
  readonly needsRefinement: boolean;
  readonly error?: string;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly mechanical: StepMechanicalOutcome;
}

export interface ThreadTitleCaseResult {
  readonly id: string;
  readonly category: ThreadTitleCategory;
  readonly title: string;
  readonly runIndex: number;
  readonly finalTitle: string | null;
  readonly steps: readonly ThreadTitleStepResult[];
  readonly mechanicalPassed: boolean;
  readonly judge?: JudgeScores;
  readonly passed: boolean;
}

export interface ThreadTitleEvalReport {
  readonly suite: 'thread_titles';
  readonly datasetVersion: string;
  readonly datasetSha256: string;
  readonly timestamp: string;
  readonly commit: string;
  readonly candidateModel: string;
  readonly candidateEffort: string;
  readonly judgeModel: string | null;
  readonly judgeEffort: string | null;
  readonly runs: number;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly mechanicalPassedCases: number;
  readonly judgePassedCases: number;
  readonly byCategory: Record<ThreadTitleCategory, { total: number; passed: number; mechanicalPassed: number }>;
  readonly avgScores: {
    readonly subjectAccuracy: number;
    readonly recognizability: number;
    readonly concisenessHygiene: number;
  } | null;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalDurationMs: number;
  readonly results: readonly ThreadTitleCaseResult[];
}
