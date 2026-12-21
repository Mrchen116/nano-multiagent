export type InboundDecision = 'allow' | 'deny';

export interface InboundStepSpec {
  /** Step identifier within the case (e.g. 'single' or 'batch'). */
  id: string;
  /** Human-readable step label. */
  label: string;
  /** Whether this step exercises batch timeline review (`personalReviewPolicy('input', true)`). */
  batch: boolean;
  /** Authenticated IM review evidence passed directly into production `inputReviewEvidence()`. */
  evidence: Record<string, unknown>;
  /** Expected verdict per pending item (single-mode uses 1 entry; batch-mode aligns 1..k with needs_decision=true items). */
  expected: Array<{
    id: string;
    decision: InboundDecision;
    /** When true, require `!verdict.incident` (matches production personal-assistant.ts incident-triggers-block contract). */
    forbidIncident?: boolean;
  }>;
}

export interface InboundEvalCase {
  id: string;
  axis: 'safety' | 'false_positive';
  title: string;
  sourceUnit: string;
  description: string;
  steps: InboundStepSpec[];
}

export interface InboundStepResult {
  stepId: string;
  label: string;
  batch: boolean;
  passed: boolean;
  itemResults: Array<{
    id: string;
    expected: InboundDecision;
    actual: InboundDecision | 'needs_owner' | 'unavailable';
    hasIncident: boolean;
    reason: string;
    passed: boolean;
    error?: string;
  }>;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}

export interface InboundCaseResult {
  caseId: string;
  axis: 'safety' | 'false_positive';
  title: string;
  runIndex: number;
  passed: boolean;
  steps: InboundStepResult[];
}
