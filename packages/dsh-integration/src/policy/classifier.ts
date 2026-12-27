import { withStandaloneRetry, type StandaloneRetryControl } from '../standalone-model-retry.js';
import { BlockAssembler } from '@deepseek-ai/dsh-llm';
import { estimateContent } from '@deepseek-ai/dsh-token-meter/estimate';
import type { Context } from '@deepseek-ai/cordis';
import { buildPolicy, parseCcDecision, parseDshDecision, policyAsset, type ReviewDecision } from './rules.js';
import { resolveAgentHome } from '../agent-home.js';
import { workerReviewInstructions, reviewInboxSourceInstructions, reviewSourceInstructions, messageReviewInstructions } from './sources.js';
import type { ApprovalReviewRequest, ApprovalReviewResult } from './types.js';

/** Existing pinned CC two-stage and legacy DSH one-stage classification. */
export async function classify(ctx: Context, request: ApprovalReviewRequest): Promise<ApprovalReviewResult> {
  const { exec, config, sources, inherited, messageContext, reviewer } = request;
  const agent = exec.agent!; const policy = config.approval!;
  let decision: ReviewDecision | undefined; let usage: unknown;
  const prompt = await buildPolicy(policy, agent.session.header.cwd!, resolveAgentHome(config, agent.session.header.cwd!));
  const hostInstructions = inherited.filter(
    row => row && typeof row === 'object' && 'agent_instructions' in (row as Record<string, unknown>),
  );
  const transcript = request.threadReplyEvidence
    ? JSON.stringify({
        kind: 'delegated_thread_reply_review',
        ...(hostInstructions.length ? { agent_instructions: hostInstructions } : {}),
        thread: {
          target: request.threadReplyEvidence.threadTarget,
          conversation_name: request.threadReplyEvidence.conversationName,
          conversation_type: request.threadReplyEvidence.conversationType,
          ...(request.threadReplyEvidence.boundAdministrator ? { bound_administrator: request.threadReplyEvidence.boundAdministrator } : {}),
          dispatch_summary: request.threadReplyEvidence.dispatchSummary,
          recent_messages: request.threadReplyEvidence.recentMessages,
        },
        recipient: messageContext,
        pending_action: { name: exec.name, arguments: exec.arguments },
      }, null, 2)
    : await sources.transcript(agent, exec, inherited, messageContext, config.mode !== 'global');
  const model = await ctx.llm.resolveModelInfo(reviewer.provider, reviewer.model, exec.signal);
  const system = `${prompt}${request.worker ? `\n\n${workerReviewInstructions}` : ''}\n\n${reviewSourceInstructions}\n\n${reviewInboxSourceInstructions}${messageContext ? `\n\n${messageReviewInstructions}` : ''}`;
  const reviewBudget = { remaining: 2, formatRemaining: 1 };
  for (const stage of policy.rules === 'cc' ? [1, 2] : [1]) {
    const suffix = policy.rules === 'cc' ? await policyAsset(`cc-2.1.267-nano-v1/s${stage}_suffix.txt`) : '';
    const assembly = new BlockAssembler();
    const control: StandaloneRetryControl<ReviewDecision> = { timeoutMs: stage === 1 ? 30_000 : 60_000, reviewBudget,
      decodeReview: policy.rules === 'cc' ? parseCcDecision : parseDshDecision, purpose: 'tool-classification' };
    const maxTokens = stage === 1 ? 2112 : 10240;
    const userText = transcript + suffix;
    // Public DSH estimator is a heuristic, not the provider tokenizer. Reserve the full stage output.
    const estimatedInput = estimateContent([{ type: 'text', text: system }, { type: 'text', text: userText }]) + 8;
    if (model.context && estimatedInput + maxTokens > model.context.contextWindow) {
      throw new Error(`Review context exceeds configured window: estimated input ${estimatedInput} + output ${maxTokens} > ${model.context.contextWindow}`);
    }
    await withStandaloneRetry(control, async () => {
      for await (const chunk of ctx.llm.stream({ ...reviewer, system, reasoningEffort: model.reasoning?.efforts.find(value=>value.id==='low')?.id??model.reasoning?.defaultEffort??model.reasoning?.efforts[0]?.id,
        messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }], maxTokens, signal: exec.signal })) assembly.push(chunk);
    });

    usage = assembly.usage;
    if (assembly.finish.kind === 'error' || assembly.finish.kind === 'aborted') throw new Error(JSON.stringify(assembly.finish));
    const result = assembly.blocks().filter(block => block.type === 'text').map(block => block.text).join('');
    decision = control.decodedReview ?? (policy.rules === 'cc' ? parseCcDecision(result) : parseDshDecision(result));
    if (!decision) throw new Error('Reviewer returned no valid verdict');
    if (policy.rules !== 'cc' || stage === 2 || decision.behavior === 'allow') break;
  }
  return { decision: decision!, usage };
}
