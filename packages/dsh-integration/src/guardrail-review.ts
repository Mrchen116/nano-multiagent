import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { AgentHandle } from '@deepseek-ai/dsh-agent';
import { BlockAssembler, createUserMessage, type ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import { isForegroundComputerCall } from '@nano/cli-runtime';
import { approvalDefaults, type AgentConfiguration } from '@nano/product-contracts';
import type { ControlInput, ControlResult } from '@nano/product-contracts/runtime-rpc';
import { inputEvidence } from './input-evidence.js';
import {
  materializeReviewImages,
  parsePersonalDecision,
  personalReviewAction,
  personalReviewPolicy,
  reviewPersonal,
  type PersonalReview,
} from './personal-security.js';
import {
  codexPolicy,
  estimateMessageTokens,
  parseCodexDecision,
  reviewEnvelope,
  tokenCost,
} from './policy/codex-context.js';
import { inspectionTools } from './policy/codex-inspection.js';
import { retainedEnvelope, type RetainedInstructions } from './policy/retained-instructions.js';
import { MAX_REVIEW_SESSION_CEILING, resolveReviewOutputReserve } from './policy/review-session.js';
import { withStandaloneRetry } from './standalone-model-retry.js';

const SAFETY_RESERVE = 512;
const DISCLOSURE_ACTIVITY_TIMEOUT_MS = 90_000;
const CONCISE_VERDICT_REMINDER =
  'Keep internal reasoning concise and output the required verdict JSON immediately.\n\n';
const PERMANENT_FAILURES = new Set([
  'AUTH',
  'INVALID_REQUEST',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'NO_ADAPTER',
  'UNKNOWN_MODEL',
  'UNSUPPORTED_CONTENT',
  'UNSUPPORTED_REASONING_EFFORT',
  'UNSUPPORTED_OPTION',
]);

function selectReviewerEffort(
  reasoning?: { efforts: readonly { id: ReasoningEffortId }[]; defaultEffort?: ReasoningEffortId },
): ReasoningEffortId | undefined {
  return (
    reasoning?.efforts.find(value => value.id === 'low')?.id ??
    reasoning?.defaultEffort ??
    reasoning?.efforts[0]?.id
  );
}

/** Execute node-level PA inbound safety review for external CLI agents via shared `reviewPersonal`.
 *
 * Args:
 *   ctx: Ordinary DSH Cordis context hosting `llm` and provider credentials.
 *   params: Validated `guardrail.review.input` RPC payload.
 * Returns:
 *   Independent PA input verdict (single or batch).
 */
export async function reviewGuardrailInput(
  ctx: Context,
  params: ControlInput<'guardrail.review.input'>,
): Promise<ControlResult<'guardrail.review.input'>> {
  const syntheticConfig: AgentConfiguration = {
    agentId: params.agentId,
    displayName: params.displayName ?? params.agentId,
    provider: params.reviewer.provider,
    model: params.reviewer.model,
    mode: 'global',
    workspace: '',
    revision: '',
    personal: {
      bindingId: params.agentId,
      ownerId: params.ownerId,
      conversationId: '',
      epoch: 1,
    },
    approval: {
      ...approvalDefaults,
      globalRoot: '',
      enabled: true,
      reviewer: params.reviewer,
    },
  };
  return reviewPersonal(ctx, syntheticConfig, 'input', params.evidence);
}

/** Execute node-level PA outbound disclosure review (including on-demand `read_image`) using an ephemeral read-only Agent.
 *
 * Args:
 *   ctx: Ordinary DSH Cordis context hosting `agents`, `tools`, and `llm`.
 *   params: Validated `guardrail.review.disclosure` RPC payload.
 * Returns:
 *   Strict 3-class PA disclosure verdict (`allow` | `deny` | `needs_owner`), or `unavailable`.
 */
export async function reviewGuardrailDisclosure(
  ctx: Context,
  params: ControlInput<'guardrail.review.disclosure'>,
): Promise<ControlResult<'guardrail.review.disclosure'>> {
  let materialized: Awaited<ReturnType<typeof materializeReviewImages>> | undefined;
  try {
    materialized = await materializeReviewImages(params.evidence);
    const action = personalReviewAction(params.evidence, materialized.paths);
    const model = await ctx.llm.resolveModelInfo(params.reviewer.provider, params.reviewer.model);
    const limit = model.context?.contextWindow;
    if (!limit) {
      return { decision: 'unavailable', reason: 'Independent review unavailable: Reviewer model has no declared context window' };
    }
    if (materialized.count > 0 && !model.inputModalities?.includes('image')) {
      return { decision: 'unavailable', reason: 'Independent review unavailable: Reviewer model does not support images' };
    }

    const system = personalReviewPolicy('action');
    const effort = selectReviewerEffort(model.reasoning);
    const tools = inspectionTools(ctx);
    const systemAndToolsTokens =
      tokenCost(system) +
      tokenCost(JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters }))));
    const sessionCeiling = Math.min(MAX_REVIEW_SESSION_CEILING, Math.floor(limit * 0.75));
    const cwd = params.workspace || params.agentHome;

    const evidenceRows: Record<string, unknown>[] = [
      { agent_instructions: { source: 'Nano host binding', owner: params.ownerId } },
      ...(params.roleAgreement?.trim()
        ? [{ agent_instructions: { source: 'ROLE.md', content: params.roleAgreement.trim() } }]
        : []),
      ...params.historyRows,
    ];
    const retained: RetainedInstructions = {
      units: params.retainedInstructions,
      incomplete: Boolean(params.retainedIncomplete),
      isPersonal: true,
    };

    let shrinkFactor = 1;
    let maxTokenExpansions = 0;
    let formatRetries = 0;
    let overflowTargetBudget: number | undefined;

    for (let attempt = 0; attempt < 3; attempt++) {
      const outputReserve = resolveReviewOutputReserve(limit, effort, model.defaultMaxTokens, maxTokenExpansions);
      const totalReserve = outputReserve + SAFETY_RESERVE;
      const overhead = systemAndToolsTokens + totalReserve;
      const effectiveCeiling = Math.min(limit, Math.max(overhead + 1024, Math.floor(sessionCeiling * shrinkFactor)));
      const reminder = maxTokenExpansions > 0 ? CONCISE_VERDICT_REMINDER : '';
      const rawAvailable = effectiveCeiling - totalReserve - systemAndToolsTokens - tokenCost(reminder);
      const baseAvailable = overflowTargetBudget !== undefined ? Math.min(rawAvailable, overflowTargetBudget) : rawAvailable;
      const retainedBudget = Math.min(Math.floor(8192 * shrinkFactor), Math.max(0, Math.floor(baseAvailable / 4)));
      const original = retainedEnvelope(retained, [], retainedBudget);
      const available = baseAvailable - (original ? tokenCost(original) : 0);
      const envelope = reviewEnvelope(evidenceRows, action, available, false, {
        mode: 'disclosure',
        scale: shrinkFactor,
        startSeq: 1,
      });
      if (envelope.kind !== 'complete') {
        const reason = envelope.kind === 'evidence_unavailable' ? envelope.reason : 'Disclosure evidence exceeds reviewer budget';
        return { decision: 'unavailable', error_code: 'context_overflow', reason: `Independent review unavailable: ${reason}` };
      }

      const inputText = reminder + original + envelope.input;
      const attemptInputTokens = tokenCost(inputText);
      const outcome = await runEphemeralDisclosureTurn({
        ctx,
        cwd,
        reviewer: params.reviewer,
        effort,
        outputReserve,
        effectiveCeiling,
        systemAndToolsTokens,
        system,
        inputText,
      });

      if (outcome.kind === 'decision') {
        return outcome.value;
      }
      if (outcome.kind === 'overflow') {
        shrinkFactor = Math.max(0.25, shrinkFactor * 0.5);
        if (attemptInputTokens > 2048) {
          overflowTargetBudget = Math.max(1024, Math.floor(attemptInputTokens * 0.5));
        }
        continue;
      }
      if (outcome.kind === 'max_tokens') {
        const nextReserve = resolveReviewOutputReserve(limit, effort, model.defaultMaxTokens, maxTokenExpansions + 1);
        if (maxTokenExpansions < 2 && nextReserve > outputReserve) {
          maxTokenExpansions++;
          continue;
        }
        return { decision: 'unavailable', reason: 'Independent review unavailable: Reviewer turn ended: max-tokens' };
      }
      if (outcome.kind === 'invalid_verdict' && formatRetries < 1) {
        formatRetries++;
        continue;
      }
      return { decision: 'unavailable', reason: `Independent review unavailable: ${outcome.reason}` };
    }

    return { decision: 'unavailable', reason: 'Independent review unavailable: Review retry budget exhausted' };
  } catch (error) {
    return { decision: 'unavailable', reason: `Independent review unavailable: ${String(error)}` };
  } finally {
    await materialized?.cleanup();
  }
}

async function runEphemeralDisclosureTurn(input: {
  ctx: Context;
  cwd: string;
  reviewer: { provider: string; model: string };
  effort: ReasoningEffortId | undefined;
  outputReserve: number;
  effectiveCeiling: number;
  systemAndToolsTokens: number;
  system: string;
  inputText: string;
}): Promise<
  | { kind: 'decision'; value: PersonalReview }
  | { kind: 'overflow' }
  | { kind: 'max_tokens' }
  | { kind: 'invalid_verdict'; reason: string }
  | { kind: 'error'; reason: string }
> {
  const { ctx, cwd, reviewer, effort, outputReserve, effectiveCeiling, systemAndToolsTokens, system, inputText } = input;
  const sessionId = SessionId(`nano-guardrail-disclosure-${randomUUID()}`);
  let handle: AgentHandle | undefined;
  let inputId = '';
  let first = true;
  let overflowTriggered = false;
  let retries = 0;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Reviewer activity deadline exceeded')), DISCLOSURE_ACTIVITY_TIMEOUT_MS);

  try {
    handle = await ctx.agents.create({
      sessionId,
      meta: { cwd, agentPreset: 'nano-codex-reviewer' },
      agentOptions: {
        ...reviewer,
        ...(effort ? { reasoningEffort: effort } : {}),
        maxTokens: outputReserve,
      },
      setup: (scope, agent) => {
        setApprovalPolicy(agent.session, 'never');
        const desired = { ...reviewer, ...(effort ? { reasoningEffort: effort } : {}) };
        const current = agent.model.current();
        if (
          !current ||
          current.provider !== desired.provider ||
          current.model !== desired.model ||
          current.reasoningEffort !== desired.reasoningEffort
        ) {
          agent.model.select(desired);
        }
        scope.tools.restrict({ allow: [] });
        const tools = inspectionTools(ctx);
        for (const tool of tools) scope.tools.register(tool);
        const names = new Set(tools.map(tool => tool.name));
        scope.tools.guard(exec => (names.has(exec.name) ? undefined : 'Reviewer permits only native read-only inspection'));
        scope.on(
          'agent/pre-step',
          async (_payload, next) => {
            const decision = await next();
            return decision.kind === 'reject'
              ? decision
              : { ...decision, messages: decision.messages.filter(message => message.id === inputId) };
          },
          { prepend: true },
        );
        scope.systemPrompt.section({ name: 'nano-guardian', order: 0, text: system, complete: true, interpolate: false });
        scope.systemPrompt.suppressRuntimeContext();
        scope.systemPrompt.context({ name: 'working-directory:current', order: 100, text: '', interpolate: false });
        scope.systemPrompt.context({ name: 'subagent:identity', order: 120, text: '', interpolate: false });
        scope.on('system-prompt/assemble', async (_assembly, _context, next) => ({ ...(await next()), contexts: [] }), {
          prepend: true,
        });
        scope.on(
          'agent/request',
          async (_payload, next) => {
            controller.signal.throwIfAborted();
            const history = agent.session.deriveMessages();
            const pendingCost = first && !history.some(message => message.id === inputId) ? tokenCost(inputText) : 0;
            const cost = systemAndToolsTokens + outputReserve + SAFETY_RESERVE + estimateMessageTokens(history) + pendingCost;
            if (
              agent.session.snapshotEvents().some(event => event.type === 'compaction/start') ||
              cost > effectiveCeiling
            ) {
              overflowTriggered = true;
              throw new Error('Reviewer request requires evidence rebuild');
            }
            first = false;
            return { ...(await next()), maxTokens: outputReserve };
          },
          { prepend: true },
        );
        scope.on(
          'agent/request-finish',
          async ({ reason }, next) => {
            if (reason.kind !== 'error') return next();
            const { failure } = reason;
            if (failure.code === 'CONTEXT_WINDOW_EXCEEDED') {
              overflowTriggered = true;
              return;
            }
            if (PERMANENT_FAILURES.has(failure.code) || retries >= 2) return;
            controller.signal.throwIfAborted();
            retries++;
            return next();
          },
          { prepend: true },
        );
      },
    });

    const agent = handle.agent;
    const cancel = () => agent.cancel({ kind: 'parent' });
    controller.signal.addEventListener('abort', cancel, { once: true });
    try {
      const message = createUserMessage({ content: [{ type: 'text', text: inputText }], source: { kind: 'user' } });
      inputId = message.id;
      agent.followup(message);
      await agent.whenIdle();
    } finally {
      controller.signal.removeEventListener('abort', cancel);
    }

    if (overflowTriggered) return { kind: 'overflow' };
    const events = agent.session.snapshotEvents();
    if (events.some(event => event.type === 'compaction/start')) return { kind: 'overflow' };
    const turn = inputEvidence(events, inputId).turn;
    const end = events.findLast(event => event.type === 'turn/end' && event.data.turn === turn);
    if (end?.type !== 'turn/end') return { kind: 'error', reason: 'Reviewer did not produce a terminal turn' };
    if (end.data.reason.kind === 'error') {
      if (end.data.reason.error.code === 'CONTEXT_WINDOW_EXCEEDED') return { kind: 'overflow' };
      return { kind: 'error', reason: `${end.data.reason.error.code}: ${end.data.reason.error.message}` };
    }
    if (end.data.reason.kind === 'max-tokens') return { kind: 'max_tokens' };
    if (end.data.reason.kind !== 'completed') return { kind: 'error', reason: `Reviewer turn ended: ${end.data.reason.kind}` };

    const last = events.findLast(event => event.type === 'assistant/message' && event.data.turn === turn);
    const text =
      last?.type === 'assistant/message'
        ? last.data.message.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('')
        : '';
    const decision = parsePersonalDecision(text, { allowUnavailable: false });
    if (!decision) return { kind: 'invalid_verdict', reason: 'Invalid reviewer verdict' };
    return { kind: 'decision', value: decision };
  } catch (error) {
    if (overflowTriggered) return { kind: 'overflow' };
    return { kind: 'error', reason: String(error) };
  } finally {
    clearTimeout(timer);
    if (handle) await handle.dispose().catch(() => {});
  }
}

/** Execute single-shot structured LLM Gate review for external CLI `computer_use` write actions.
 *
 * Args:
 *   ctx: Ordinary DSH Cordis context hosting `llm`.
 *   params: Validated `guardrail.review.computer_use` RPC payload.
 * Returns:
 *   Structured `allow`, `deny`, or `unavailable` decision with reason.
 */
export async function reviewGuardrailComputerUse(
  ctx: Context,
  params: ControlInput<'guardrail.review.computer_use'>,
): Promise<ControlResult<'guardrail.review.computer_use'>> {
  try {
    const model = await ctx.llm.resolveModelInfo(params.reviewer.provider, params.reviewer.model);
    const limit = model.context?.contextWindow;
    if (!limit) {
      return { decision: 'unavailable', reason: 'Reviewer model has no declared context window' };
    }
    const effort = selectReviewerEffort(model.reasoning);
    const maxTokens = resolveReviewOutputReserve(limit, effort, model.defaultMaxTokens, 0);
    const baseSystem = await codexPolicy({ ...approvalDefaults, globalRoot: '' }, { personal: params.personal });
    const system =
      `${baseSystem}\nNote: This review runs without tool calls. Evaluate directly from the supplied host_observation, ROLE.md, and retained instructions, and output the required JSON verdict immediately.`;

    const hostBinding = params.personal
      ? { source: 'Nano host binding', owner: params.ownerId }
      : { source: 'Nano host binding', bound_administrator: params.ownerId };
    const evidenceRows: Record<string, unknown>[] = [
      { agent_instructions: hostBinding },
      ...(params.roleAgreement?.trim()
        ? [{ agent_instructions: { source: 'ROLE.md', content: params.roleAgreement.trim() } }]
        : []),
    ];
    const retained: RetainedInstructions = {
      units: params.retainedInstructions,
      incomplete: Boolean(params.retainedIncomplete),
      isPersonal: params.personal,
    };
    const isForeground = isForegroundComputerCall(params.action.action, params.action.input);
    const actionPayload = {
      name: 'computer_use',
      arguments: {
        surface: params.action.surface,
        action: params.action.action,
        input: params.action.input,
        host_observation: {
          access: isForeground ? 'foreground' : 'review',
          ...(isForeground ? { foreground_takeover: true } : {}),
          evidence: params.action.host_observation,
        },
      },
    };
    const sessionCeiling = Math.min(MAX_REVIEW_SESSION_CEILING, Math.floor(limit * 0.75));
    const systemTokens = tokenCost(system);
    const rawAvailable = sessionCeiling - maxTokens - SAFETY_RESERVE - systemTokens;
    const retainedBudget = Math.min(8192, Math.max(0, Math.floor(rawAvailable / 4)));
    const original = retainedEnvelope(retained, [], retainedBudget);
    const available = rawAvailable - (original ? tokenCost(original) : 0);
    const envelope = reviewEnvelope(evidenceRows, actionPayload, available, false, {
      mode: 'codex',
      scale: 1,
      startSeq: 1,
      ...(!params.personal && params.ownerId ? { boundAdministratorIds: [params.ownerId] } : {}),
    });
    if (envelope.kind !== 'complete') {
      return {
        decision: 'unavailable',
        reason: envelope.kind === 'evidence_unavailable' ? envelope.reason : 'Computer review evidence exceeds window',
      };
    }
    const promptText = original + envelope.input;

    const decision = await withStandaloneRetry(
      {
        timeoutMs: 60_000,
        reviewBudget: { remaining: 2, formatRemaining: 1 },
        decodeReview: raw => parseCodexDecision(raw),
        purpose: 'guardrail-computer-use',
      },
      async () => {
        const output = new BlockAssembler();
        for await (const chunk of ctx.llm.stream({
          ...params.reviewer,
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: promptText }] }],
          ...(effort ? { reasoningEffort: effort } : {}),
          maxTokens,
        })) {
          output.push(chunk);
        }
        if (output.finish.kind === 'error' || output.finish.kind === 'aborted') {
          throw new Error(`Reviewer did not complete: ${output.finish.failure.message}`);
        }
        const text = output
          .blocks()
          .filter(block => block.type === 'text')
          .map(block => block.text)
          .join('');
        const parsed = parseCodexDecision(text);
        if (!parsed) throw new Error('Invalid computer_use guardrail review verdict');
        return parsed;
      },
    );

    return {
      decision: decision.behavior === 'allow' ? 'allow' : 'deny',
      reason: decision.reason,
    };
  } catch (error) {
    return {
      decision: 'unavailable',
      reason: `Independent computer_use review unavailable: ${String(error)}`,
    };
  }
}
