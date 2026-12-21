import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { MessageApprovalContext, PaPrincipal } from '@nano/product-contracts';
import type { AgentConfiguration } from '../index.js';
import type { ApprovalSources } from './sources.js';
import type { ReviewDecision } from './rules.js';

export type ReviewAction = Pick<ToolExecution, 'agent' | 'callId' | 'arguments' | 'name' | 'signal'>;

/** Bounded authentic thread messages used to review delegated group thread_reply calls. */
export interface ThreadReplyEvidence {
  threadTarget: string;
  conversationId: string;
  conversationName?: string;
  conversationType?: string;
  dispatchSummary?: string;
  boundAdministrator?: string;
  recentMessages: Array<{
    id: string;
    sender_type: 'user' | 'agent' | 'system';
    sender_name: string;
    sender_id?: string;
    represents?: PaPrincipal;
    is_owner?: boolean;
    time?: string;
    text: string;
  }>;
}

/** Frozen inputs shared by the independently installed approval strategies. */
export interface ApprovalReviewRequest {
  exec: ReviewAction;
  worker?: boolean;
  threadReplyEvidence?: ThreadReplyEvidence;
  config: AgentConfiguration;
  sources: ApprovalSources;
  inherited: unknown[];
  messageContext?: MessageApprovalContext;
  reviewer: { provider: string; model: string };
}
export interface ApprovalReviewResult {
  decision: ReviewDecision;
  usage?: unknown;
  source?: string;
  metadata?: { sessionId?: string; contextMode?: string; risk?: string; authorization?: string; resampled?: boolean };
  /** Reject a verdict that became stale while awaiting host publication. */
  assertCurrent?: () => void;
}
