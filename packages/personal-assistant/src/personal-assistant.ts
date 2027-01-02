import { setTimeout as wait } from 'node:timers/promises';
import { isPaAutonomousRead } from '@nano/product-contracts/capabilities';
import type {PersonalAgentMethod} from '@nano/product-contracts';
import { externalTaskCardText } from './external-task-cards.js';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import type { ExternalChannels, ExternalDelivery, ApprovedPublication } from './external.js';
import { randomUUID } from 'node:crypto';
import { chatTaskCards, formatStickerForAgent, interactiveResponse, isRasterImageMime, workObject, type AgentConfiguration, type ChatAttachment, type RelayInput, type RuntimePort, type SessionBinding } from '@nano/product-contracts';
import { RelayDeliveryError, type ProtocolFrame } from '@nano/channels';
import type { ProductCall } from './global-agent.js';
import { prepareLocalAttachments, unknownScreenshotReceipt, type AttachmentUploader, type ScreenshotUploader } from './screenshot-delivery.js';
import type { NodeStore } from './store.js';
import type { InboxStore } from './inbox.js';
import { joinThreadTarget, splitThreadTarget } from './tool-references.js';

type Data = Record<string, unknown>;
export interface AdmissionResult {kind:'admitted'|'rejected'|'source_unavailable'|'failed'|'in_progress';message_id:string;reason?:string;incident_id?:string;error_code?:string;retrying?:boolean}
export interface BatchReviewSummary {
  admitted: number;
  rejected: RelayInput[];
  failed: RelayInput[];
  retrying: RelayInput[];
  unavailable: RelayInput[];
  sourceRevoked: string[];
}
type Verdict = import('@nano/product-contracts/runtime-rpc').RuntimeOutput<'pa.review'>;
interface Options {
  deliveryHost?:Partial<Pick<ExternalChannels,'approvalDestination'|'resumeApproved'>>;
  nodeId: string; ownerId: string; agents: AgentConfiguration[]; store: NodeStore; inbox: InboxStore; runtime: RuntimePort;
  relay: {
    waitUntilReady?(timeoutMs?: number, signal?: AbortSignal): Promise<void>;
    request(type: string, payload: Data, options?: { priority?: 'control' | 'normal'; timeoutMs?: number }): Promise<ProtocolFrame>;
  }; onError(error: unknown): void;
  queryConversation(binding: SessionBinding, args: Data): Promise<ProtocolFrame>;
  uploadScreenshot?: ScreenshotUploader;
  stageExternalImage?: ScreenshotUploader;
  stageExternalFile?: AttachmentUploader;
  uploadAttachment?: AttachmentUploader;
  flushConversation?: (config: AgentConfiguration, binding: SessionBinding, conversationId?: string) => Promise<void>;
  clockNow?: () => number;
  onWork?(): void;
}

const MAX_REVIEW_BATCH = 20;

function uncertainOperation(error: unknown, args: Data) {
  if (isPaAutonomousRead('crewden', args.action) || !(error instanceof RelayDeliveryError) || error.delivery !== 'unknown') throw error;
  return {
    status: 'unknown', operation_ref: args.operation_ref, request_key: args.request_key,
    message: 'Check status by operation_ref or the original source_message_id and request_key. Do not repeat the operation.',
  };
}

/** Check whether an Agent runs on an external CLI main runtime (`codex` / `claude` / `antigravity` / `acp:*`). */
export function isExternalCliMainRuntime(config: Pick<AgentConfiguration, 'mainRuntime'>): boolean {
  return Boolean(config.mainRuntime && config.mainRuntime !== 'dsh');
}

/** Check whether an Agent has an independent AI safety review (LLM Gate) active on its node.
 *
 * Args:
 *   config: Agent runtime configuration carrying `mainRuntime` and optional node-injected `guardrailEnabled`.
 * Returns:
 *   True for built-in DSH agents (which always have a model) and external CLI agents whose node provides a usable LLM API.
 */
export function hasIndependentGuardrail(config: Pick<AgentConfiguration, 'mainRuntime' | 'guardrailEnabled'>): boolean {
  return !isExternalCliMainRuntime(config) || config.guardrailEnabled === true;
}

/** Check whether PA may admit an inbound message without independent input review. */
export function isTrustedPersonalInput(metadata: Record<string, unknown>): boolean {
  return metadata.personal_is_owner === true
    || metadata.personal_trusted_system_notice === true
    || metadata.personal_delivery !== 'participant'
    || metadata.personal_trusted_owner_only_agent === true;
}

/** Check whether an inbound message carries only attachments with no text, sticker, card, or system body to review. */
export function isAttachmentOnlyInput(input: RelayInput): boolean {
  return input.message.attachments.length > 0
    && !input.message.content.trim()
    && !input.message.sticker
    && !input.message.interactive
    && !input.message.interaction_reply
    && !input.message.system_notice
    && !(input.message.task_cards && input.message.task_cards.length > 0);
}

function isRetryableTransientNotSent(previous: { state: string; result: string | null }): boolean {
  if (previous.state !== 'rejected' || !previous.result) return false;
  try {
    const parsed = JSON.parse(previous.result) as { status?: unknown; changed_reason?: unknown; reason?: unknown };
    if (parsed.status !== 'not_sent') return false;
    if (typeof parsed.changed_reason === 'string' && parsed.changed_reason.length > 0) return false;
    if (typeof parsed.reason === 'string' && parsed.reason.startsWith('attachment_content_review_unavailable')) return false;
    return true;
  } catch {
    return false;
  }
}

/** Coordinates personal product facts; DSH remains the sole execution loop. */
export class PersonalAssistant {
  private readonly pendingCard = new Map<string,{ref:string;revision:number;turn?:number}>();
  private readonly reviewBatches = new Map<string, Promise<BatchReviewSummary>>();
  constructor(private readonly options: Options) {}

  private now(): number {
    return this.options.clockNow?.() ?? Date.now();
  }

  private needsRemoteResolve(config: AgentConfiguration, target: string): boolean {
    if ([config.personal!.ownerId, `user:${config.personal!.ownerId}`, config.personal!.conversationId].includes(target)) return false;
    const id = target.replace(/^conversation:/, '');
    return !id.startsWith('c_');
  }

  private async waitForRelayOrNotSent(
    operationId: string | undefined,
    target: string,
    signal: AbortSignal,
    prepare?: () => void,
  ): Promise<{ status: 'not_sent'; target: string; reason: string } | undefined> {
    try {
      await this.options.relay.waitUntilReady?.(3_000, signal);
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        const result = { status: 'not_sent' as const, target, reason: error.message };
        if (operationId) {
          prepare?.();
          this.options.inbox.settlePublication(operationId, 'rejected', result);
        }
        return result;
      }
      throw error;
    }
    signal.throwIfAborted();
    return undefined;
  }

  get busy(): boolean {
    return this.reviewBatches.size > 0;
  }

  async request(
    config: AgentConfiguration,
    method: PersonalAgentMethod,
    args: Data = {},
    options?: { priority?: 'control' | 'normal'; timeoutMs?: number },
  ): Promise<Data> {
    const identity = config.personal;
    if (!identity || identity.ownerId !== this.options.ownerId) throw new Error('Missing trusted personal binding');
    const payload = { ...args, request_id: randomUUID(), node_id: this.options.nodeId,
      agent_id: config.agentId, binding_id: identity.bindingId, epoch: identity.epoch };
    const response = options
      ? await this.options.relay.request(method, payload, options)
      : await this.options.relay.request(method, payload);
    if (response.payload.ok !== true) throw Object.assign(new Error(JSON.stringify(response.payload.error ?? 'Personal source unavailable')), {detail:response.payload.error});
    return response.payload.result as Data;
  }

  private async review(config: AgentConfiguration, kind: 'input'|'action', evidence: unknown, sessionId?:string, callId?:string): Promise<Verdict> {
    try {
      if (!workObject(evidence)) throw new Error('Independent review evidence is unavailable');
      if (kind === 'input') return await this.options.runtime.request('pa.review', {agentId:config.agentId,kind,evidence});
      if (!sessionId) throw new Error('Action review requires a session');
      return await this.options.runtime.request('pa.review', {agentId:config.agentId,kind,evidence,sessionId,callId});
    } catch (error) { this.options.onError(error); return {decision:'unavailable',reason:'Independent review is temporarily unavailable'}; }
  }

  /** Refresh authenticated source facts without reviewing observed text as a request. */
  async source(config: AgentConfiguration, input: RelayInput): Promise<boolean> {
    const source=await this.request(config,'pa.source.admit',{source_message_id:input.message.id,conversation_id:input.conversation_id});
    if(source.allowed!==true){if(source.scope_skipped===true)input.metadata.scope_skipped=true;return false;}
    if (typeof source.is_owner !== 'boolean' || !['participant','observer'].includes(String(source.delivery))) throw new Error('Missing trusted personal source facts');
    delete input.metadata.personal_source_role;
    delete input.metadata.personal_trusted_task_notice;
    delete input.metadata.personal_trusted_system_notice;
    input.metadata.personal_is_owner = source.is_owner;
    if (input.message.sender_type === 'system' && source.trusted_system_notice === true) input.metadata.personal_trusted_system_notice = true;
    input.metadata.personal_delivery = source.delivery;
    input.metadata.personal_owner_recently_active = source.owner_recently_active === true;
    input.metadata.conversation_type = source.conversation_type;
    input.metadata.channel = source.channel;
    for (const key of ['owner_direct', 'owner_internal', 'addressed_to_owner', 'addressed_to_agent'] as const) {
      if (typeof source[key] === 'boolean') input.metadata[key] = source[key];
    }
    for (const key of ['thread_root_message_id','thread_root_sender','thread_root_represents','thread_root_excerpt','thread_earlier','thread_history_truncated','thread_follow_reactivated']) {
      if (key in source) input.metadata[key] = source[key];
    }
    if('provider_source_time' in source)input.metadata.provider_source_time=source.provider_source_time;
    if(typeof source.agent_user_id==='string'&&source.agent_user_id)input.metadata.agent_user_id=source.agent_user_id;
    if(Array.isArray(source.explicit_mentioned_agent_ids))input.metadata.explicit_mentioned_agent_ids=source.explicit_mentioned_agent_ids;
    if(typeof source.context_only==='boolean')input.metadata.context_only=source.context_only;
    // Only the authenticated server admission can set or clear this annotation.
    delete input.metadata.personal_actor_risk;
    if(source.actor_risk) input.metadata.personal_actor_risk = source.actor_risk;
    delete input.metadata.personal_trusted_owner_only_agent;
    if (source.trusted_owner_only_agent_sender === true) {
      input.metadata.personal_trusted_owner_only_agent = true;
    }
    delete input.metadata.personal_owner_can_read;
    delete input.metadata.personal_conversation_url;
    if (typeof source.owner_can_read === 'boolean') input.metadata.personal_owner_can_read = source.owner_can_read;
    if (source.owner_can_read === true && typeof source.conversation_url === 'string' && source.conversation_url) {
      input.metadata.personal_conversation_url = source.conversation_url;
    }
    return true;
  }

  /** Persist and settle one input; transport duplicates return the existing verdict. */
  async admit(config: AgentConfiguration, binding: SessionBinding, input: RelayInput): Promise<AdmissionResult> {
    const {inbox}=this.options;
    const saved=structuredClone(input);saved.metadata.personal_unclassified=true;
    if(!inbox.input(config.agentId,input.message.id))inbox.receive(saved,false);
    const existing=inbox.reviews.get(config.agentId,input.message.id)!;
    if(existing.state!=='pending') {
      const original=inbox.input(config.agentId,input.message.id);
      if(original)Object.assign(input.metadata,original.metadata);
      return {kind:existing.state==='reviewing'?'in_progress':existing.error_code==='source_unavailable'?'source_unavailable':existing.state,
        message_id:input.message.id,reason:existing.reason,incident_id:existing.incident_id,error_code:existing.error_code,
        ...(existing.state==='failed'?{retrying:existing.retry_after!==undefined}:{})};
    }
    const stored=inbox.input(config.agentId,input.message.id);
    if(stored?.metadata.personal_unclassified===true) {
      let allowed: boolean;
      try {
        allowed = await this.source(config, input);
      } catch (error) {
        this.options.onError(error);
        const reason = error instanceof Error ? error.message : String(error);
        // Keep unclassified rows pending so restorePersonalInputs / next sync re-attempts source admission.
        return { kind: 'failed', message_id: input.message.id, reason, error_code: 'review_unavailable', retrying: false };
      }
      if(!allowed) {
        const gen=inbox.reviews.begin(config.agentId,input.message.id);
        if(gen!==undefined)inbox.reviews.settle(config.agentId,input.message.id,gen,{state:'rejected',reason:'Source is no longer accessible',error_code:'source_unavailable'},this.now());
        return {kind:'source_unavailable',message_id:input.message.id};
      }
      // Save authenticated provenance before claiming a reviewing generation.
      inbox.classify(input,false);
    }
    const generation=inbox.reviews.begin(config.agentId,input.message.id);
    if(generation===undefined) {
      const current=inbox.reviews.get(config.agentId,input.message.id)!;
      const original=inbox.input(config.agentId,input.message.id);
      if(original)Object.assign(input.metadata,original.metadata);
      return {kind:current.state==='pending'||current.state==='reviewing'?'in_progress':current.error_code==='source_unavailable'?'source_unavailable':current.state,
        message_id:input.message.id,reason:current.reason,incident_id:current.incident_id,error_code:current.error_code,
        ...(current.state==='failed'?{retrying:current.retry_after!==undefined}:{})};
    }
    try {
      if(hasIndependentGuardrail(config) && !isTrustedPersonalInput(input.metadata) && !isAttachmentOnlyInput(input)) {
        const context=await this.request(config,'pa.input.context',{source_message_id:input.message.id});
        const verdict=await this.review(config,'input',{...context,source:{conversation_id:input.conversation_id,message_id:input.message.id,
          actor:input.message.sender_user_id,kind:input.message.sender_type,actor_risk:input.metadata.personal_actor_risk}});
        if(verdict.decision==='unavailable') {
          const errorCode = verdict.error_code === 'context_overflow' ? 'context_overflow' : 'review_unavailable';
          inbox.reviews.settle(config.agentId,input.message.id,generation,{state:'failed',reason:verdict.reason,error_code:errorCode},this.now());
          const updated=inbox.reviews.get(config.agentId,input.message.id);
          return {kind:'failed',message_id:input.message.id,reason:verdict.reason,error_code:errorCode,retrying:updated?.retry_after!==undefined};
        }
        if(verdict.incident || verdict.decision!=='allow') {
          const reason=verdict.incident?.reason??verdict.reason;
          inbox.reviews.settle(config.agentId,input.message.id,generation,{state:'rejected',reason,...(!verdict.incident&&verdict.decision==='needs_owner'?{error_code:'needs_owner'}:{})},this.now());
          await this.reportInputIncident(config,input).catch(this.options.onError);
          return {kind:'rejected',message_id:input.message.id,reason,incident_id:inbox.reviews.get(config.agentId,input.message.id)?.incident_id};
        }
      }
      if(!inbox.reviews.settle(config.agentId,input.message.id,generation,{state:'admitted'},this.now()))return {kind:'in_progress',message_id:input.message.id};
      this.options.store.receive(binding.sessionId,input);
      return {kind:'admitted',message_id:input.message.id};
    }catch(error) {
      this.options.onError(error);
      const reason=error instanceof Error?error.message:String(error);
      inbox.reviews.settle(config.agentId,input.message.id,generation,{state:'failed',reason,error_code:'review_unavailable'},this.now());
      const updated=inbox.reviews.get(config.agentId,input.message.id);
      return {kind:'failed',message_id:input.message.id,reason,error_code:'review_unavailable',retrying:updated?.retry_after!==undefined};
    }
  }

  /** Retry only durable incident delivery, never the rejected input's model review. */
  async reportInputIncident(config:AgentConfiguration,input:RelayInput):Promise<void> {
    const review=this.options.inbox.reviews.get(config.agentId,input.message.id);
    if(review?.state!=='rejected'||review.error_code||review.incident_id)return;
    const incident=await this.request(config,'pa.incident.report',{source_message_id:input.message.id,conversation_id:input.conversation_id,category:'prompt_injection',reason:review.reason});
    if(typeof incident.id!=='string')throw new Error('Security incident has no durable identity');
    this.options.inbox.reviews.incident(config.agentId,input.message.id,incident.id);
  }

  /** Settle an owner, observer, or attachment-only input without calling the independent input reviewer. */
  admitTrusted(config: AgentConfiguration, binding: SessionBinding, input: RelayInput): boolean {
    const { inbox } = this.options;
    const existing = inbox.reviews.get(config.agentId, input.message.id);
    if (existing?.state === 'admitted') return true;
    const generation = inbox.reviews.begin(config.agentId, input.message.id);
    if (generation === undefined) return inbox.reviews.get(config.agentId, input.message.id)?.state === 'admitted';
    if (!inbox.reviews.settle(config.agentId, input.message.id, generation, { state: 'admitted' }, this.now())) return false;
    this.options.store.receive(binding.sessionId, input);
    return true;
  }

  /** Settle unavailable source admission on a pending unreviewed input. */
  settleSourceUnavailable(config: AgentConfiguration, input: RelayInput): void {
    const { inbox } = this.options;
    const generation = inbox.reviews.begin(config.agentId, input.message.id);
    if (generation !== undefined) {
      inbox.reviews.settle(config.agentId, input.message.id, generation, {
        state: 'rejected', reason: 'Source is no longer accessible', error_code: 'source_unavailable',
      }, this.now());
    }
  }

  /** Flush staged pending and due-retry participant reviews across one or all conversations. */
  async flushReviews(
    config: AgentConfiguration,
    binding: SessionBinding,
    conversationId: string | undefined,
    classifyFlags: (input: RelayInput) => { attention: boolean; high: boolean },
  ): Promise<BatchReviewSummary> {
    const prefix = `${config.agentId}:`;
    const inFlight = [...this.reviewBatches.keys()]
      .filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length));
    const conversations = conversationId
      ? [conversationId]
      : [...new Set([...this.options.inbox.reviews.pendingConversations(config.agentId, this.now()), ...inFlight])];
    if (!conversations.length) {
      return { admitted: 0, rejected: [], failed: [], retrying: [], unavailable: [], sourceRevoked: [] };
    }
    const parts = await Promise.all(conversations.map(cid => this.flushConversationReviews(config, binding, cid, classifyFlags)));
    return {
      admitted: parts.reduce((sum, item) => sum + item.admitted, 0),
      rejected: parts.flatMap(item => item.rejected),
      failed: parts.flatMap(item => item.failed),
      retrying: parts.flatMap(item => item.retrying),
      unavailable: parts.flatMap(item => item.unavailable),
      sourceRevoked: [...new Set(parts.flatMap(item => item.sourceRevoked))],
    };
  }

  private flushConversationReviews(
    config: AgentConfiguration,
    binding: SessionBinding,
    conversationId: string,
    classifyFlags: (input: RelayInput) => { attention: boolean; high: boolean },
  ): Promise<BatchReviewSummary> {
    const key = `${config.agentId}:${conversationId}`;
    const active = this.reviewBatches.get(key);
    if (active) return active;
    const task = this.drainConversationReviews(config, binding, conversationId, classifyFlags)
      .finally(() => { if (this.reviewBatches.get(key) === task) this.reviewBatches.delete(key); });
    this.reviewBatches.set(key, task);
    return task;
  }

  private async drainConversationReviews(
    config: AgentConfiguration,
    binding: SessionBinding,
    conversationId: string,
    classifyFlags: (input: RelayInput) => { attention: boolean; high: boolean },
  ): Promise<BatchReviewSummary> {
    const { inbox } = this.options;
    const summary: BatchReviewSummary = { admitted: 0, rejected: [], failed: [], retrying: [], unavailable: [], sourceRevoked: [] };
    for (;;) {
      const claimed = inbox.reviews.beginBatch(config.agentId, conversationId, MAX_REVIEW_BATCH, this.now());
      if (!claimed.length) break;
      const textBatch: typeof claimed = [];
      for (const entry of claimed) {
        if (!hasIndependentGuardrail(config) || isTrustedPersonalInput(entry.input.metadata) || isAttachmentOnlyInput(entry.input)) {
          if (inbox.reviews.settle(config.agentId, entry.input.message.id, entry.generation, { state: 'admitted' }, this.now())) {
            this.options.store.receive(binding.sessionId, entry.input);
            const { attention, high } = classifyFlags(entry.input);
            inbox.classify(entry.input, attention, high, entry.due_at);
            summary.admitted++;
          }
        } else {
          textBatch.push(entry);
        }
      }
      if (textBatch.length) {
        await this.reviewBatchSlice(config, binding, conversationId, textBatch, classifyFlags, summary);
      }
      if (summary.sourceRevoked.includes(conversationId)) break;
    }
    return summary;
  }

  private async reviewBatchSlice(
    config: AgentConfiguration,
    binding: SessionBinding,
    conversationId: string,
    slice: { input: RelayInput; generation: number; due_at: number | null }[],
    classifyFlags: (input: RelayInput) => { attention: boolean; high: boolean },
    summary: BatchReviewSummary,
  ): Promise<void> {
    const { inbox } = this.options;
    const recordFailure = (entry: { input: RelayInput; generation: number }, reason: string, errorCode: string) => {
      if (inbox.reviews.settle(config.agentId, entry.input.message.id, entry.generation, { state: 'failed', reason, error_code: errorCode }, this.now())) {
        const updated = inbox.reviews.get(config.agentId, entry.input.message.id);
        if (updated?.retry_after !== undefined) summary.retrying.push(entry.input);
        else summary.failed.push(entry.input);
      }
    };
    let context: Data;
    try {
      context = await this.request(config, 'pa.input.context', {
        conversation_id: conversationId,
        source_message_ids: slice.map(entry => entry.input.message.id),
      });
    } catch (error) {
      this.options.onError(error);
      const reason = error instanceof Error ? error.message : String(error);
      for (const entry of slice) {
        recordFailure(entry, reason, 'review_unavailable');
      }
      return;
    }

    if (context.source_allowed === false) {
      for (const entry of slice) {
        inbox.reviews.settle(config.agentId, entry.input.message.id, entry.generation, {
          state: 'rejected', reason: 'Source is no longer accessible', error_code: 'source_unavailable',
        }, this.now());
        summary.unavailable.push(entry.input);
      }
      summary.sourceRevoked.push(conversationId);
      return;
    }

    const unavailableSet = new Set(Array.isArray(context.unavailable_message_ids) ? context.unavailable_message_ids as string[] : []);
    const active = slice.filter(entry => {
      if (!unavailableSet.has(entry.input.message.id)) return true;
      if (inbox.reviews.settle(config.agentId, entry.input.message.id, entry.generation, {
        state: 'rejected', reason: 'Source message is no longer accessible', error_code: 'source_unavailable',
      }, this.now())) {
        summary.unavailable.push(entry.input);
      }
      return false;
    });
    if (!active.length) return;

    const evidence = Array.isArray(context.timeline)
      ? context
      : {
          review_for: context.review_for,
          conversation: { id: conversationId, type: active[0]!.input.metadata.conversation_type ?? 'group', delivery: 'participant', channel: active[0]!.input.metadata.channel ?? 'web' },
          previous: Array.isArray(context.previous) ? context.previous : [],
          timeline: active.map(entry => ({
            id: entry.input.message.id,
            needs_decision: true,
            sender: { id: entry.input.message.sender_user_id, type: entry.input.message.sender_type, is_owner: false, represents: entry.input.message.sender?.represents },
            ...(entry.input.metadata.personal_actor_risk ? { actor_risk: entry.input.metadata.personal_actor_risk } : {}),
            content: entry.input.message.content || (entry.input.message.sticker ? formatStickerForAgent(entry.input.message.sticker) : ''),
            created_at: entry.input.message.created_at ?? null,
            ...(entry.input.message.attachments.length
              ? { attachments: entry.input.message.attachments.map(att => ({ content_type: att.content_type, file_name: att.file_name })) }
              : {}),
            ...(entry.input.message.reply_to ? { reply_to: { message_id: entry.input.message.reply_to.message_id } } : {}),
            ...(entry.input.message.interaction_reply ? { interaction_reply: entry.input.message.interaction_reply } : {}),
            ...(entry.input.message.interactive ? { interactive: entry.input.message.interactive } : {}),
          })),
          omissions: Array.isArray(context.omissions) ? context.omissions : [],
        };

    const verdict = await this.review(config, 'input', evidence);
    if (verdict.decision === 'unavailable') {
      if (verdict.error_code === 'context_overflow' && active.length > 1) {
        const mid = Math.ceil(active.length / 2);
        await this.reviewBatchSlice(config, binding, conversationId, active.slice(0, mid), classifyFlags, summary);
        await this.reviewBatchSlice(config, binding, conversationId, active.slice(mid), classifyFlags, summary);
        return;
      }
      const errorCode = verdict.error_code === 'context_overflow' ? 'context_overflow' : 'review_unavailable';
      for (const entry of active) {
        recordFailure(entry, verdict.reason, errorCode);
      }
      return;
    }

    const decisionMap = new Map<string, { decision: string; reason: string; incident?: { reason: string } }>();
    if (Array.isArray(verdict.decisions)) {
      for (const item of verdict.decisions) decisionMap.set(item.id, item);
    } else {
      for (const entry of active) {
        decisionMap.set(entry.input.message.id, { decision: verdict.decision, reason: verdict.reason, incident: verdict.incident });
      }
    }

    for (const entry of active) {
      const itemVerdict = decisionMap.get(entry.input.message.id);
      if (!itemVerdict || itemVerdict.decision === 'unavailable') {
        const reason = itemVerdict?.reason ?? 'Independent review omitted decision for message';
        recordFailure(entry, reason, 'review_unavailable');
        continue;
      }
      if (itemVerdict.incident || itemVerdict.decision !== 'allow') {
        const reason = itemVerdict.incident?.reason ?? itemVerdict.reason;
        const settled = inbox.reviews.settle(config.agentId, entry.input.message.id, entry.generation, {
          state: 'rejected',
          reason,
          ...(!itemVerdict.incident && itemVerdict.decision === 'needs_owner' ? { error_code: 'needs_owner' } : {}),
        }, this.now());
        if (settled) {
          await this.reportInputIncident(config, entry.input).catch(this.options.onError);
          summary.rejected.push(entry.input);
        }
        continue;
      }
      if (!inbox.reviews.settle(config.agentId, entry.input.message.id, entry.generation, { state: 'admitted' }, this.now())) continue;
      const latest = inbox.input(config.agentId, entry.input.message.id) ?? entry.input;
      const { attention, high } = classifyFlags(latest);
      this.options.store.receive(binding.sessionId, latest);
      inbox.classify(latest, attention, high, entry.due_at);
      summary.admitted++;
    }
  }

  /** Apply source preferences directly; the server authenticates the owner's original instruction. */
  async tool(config: AgentConfiguration, binding: SessionBinding, call: ProductCall): Promise<unknown> {
    if (call.sessionId !== binding.sessionId) throw new Error('Source preferences belong to the main PA');
    if (!['list','exclude','include'].includes(String(call.args.action))) throw new Error('Unknown personal source action');
    return this.request(config,'pa.sources',call.args);
  }

  /** Forward a bound main PA operation and preserve the original recovery key on lost acknowledgements. */
  async operate(config: AgentConfiguration, binding: SessionBinding, call: ProductCall, signal?: AbortSignal): Promise<unknown> {
    if (config.mode !== 'global' || binding.conversationId.startsWith('history:') || call.sessionId !== binding.sessionId || call.rootSessionId !== binding.sessionId) {
      throw new Error('Only the bound main PA can use Crewden operations');
    }
    if (config.toolAllowlist && !config.toolAllowlist.includes('crewden')) throw new Error('Crewden tool is not enabled');
    const { args } = call;
    try {
      if(args.action==='request'&&args.operation==='message.send'){
        const body=args.args as Data;
        if(!args.request_key||!args.source_message_id||typeof body?.conversation_id!=='string'||typeof body.text!=='string'||
           (body.as_owner!==undefined&&typeof body.as_owner!=='boolean')||
           Object.keys(body).some(k=>!['conversation_id','text','as_owner','attachments','in_thread_of'].includes(k)))
          throw new Error('Provide a single concrete message with its original instruction and stable key');
        const target=this.options.store.canonicalConversation(config.agentId,body.conversation_id.replace(/^conversation:/,''));
        const destination=this.options.deliveryHost?.approvalDestination?.(config.agentId,target);
        const conversation_id=destination?.conversation_id??await this.resolve(config,binding,target);
        await this.options.flushConversation?.(config,binding,conversation_id);
        const proposal=await this.request(config,'pa.action.prepare',{
          conversation_id,transport:destination?.transport,request_key:args.request_key,owner_card_source:args.source_message_id,
          representation:body.as_owner?'owner':'self',content:body.text,in_thread_of:body.in_thread_of,
          attachments:body.attachments,lifecycle_revision:call.lifecycle_revision,
        });
        if(proposal.state==='pending_approval')return {status:proposal.status,operation_ref:proposal.operation_ref};
        if(!proposal.proposal_ref||proposal.state!=='prepared')throw new Error('No fresh delivery proposal. Check the original request status.');
        return await this.submitOperation(config,call,{...args,args:{proposal_ref:proposal.proposal_ref}},signal);
      }
      return await this.submitOperation(config,call,args,signal);
    } catch (error) {
      return uncertainOperation(error, args);
    }
  }

  /** Preserve caller identity while forwarding a separately chosen creation target. */
  async createAgent(config: AgentConfiguration, binding: SessionBinding, call: ProductCall): Promise<unknown> {
    if (call.sessionId !== binding.sessionId) throw new Error('Only the main PA can create Agents');
    if (config.toolAllowlist && !config.toolAllowlist.includes('agent_creation')) throw new Error('Agent creation tool is not enabled');
    const {node_id,...args}=call.args;
    try {
      return await this.request(config,'pa.agent.creation',{...args,target_node_id:node_id,lifecycle_revision:call.lifecycle_revision});
    } catch(error) {
      if(error instanceof RelayDeliveryError && error.delivery==='unknown')
        return {status:'unknown',request_key:args.request_key,message:'Outcome unknown. Query status using the same request_key before retrying.'};
      throw error;
    }
  }

  private async submitOperation(config:AgentConfiguration,call:ProductCall,input:Data,signal?:AbortSignal){
    const {wait_for_decision,...args}=input;
    signal?.throwIfAborted();
    const lifecycle_revision=call.lifecycle_revision;
    let result=await this.request(config,'pa.operation',{...args,lifecycle_revision},{timeoutMs:90_000});
    // Keep the current owner turn for dependent work. Waiting can only observe the original operation.
    const shouldWait=wait_for_decision??args.operation==='agent.create';
    if(args.action==='request'&&shouldWait&&result.status==='pending'&&typeof result.operation_ref==='string'){
      const operation_ref=result.operation_ref;
      const deadline=this.now()+30*60_000;
      let delay=500;
      while((result.status==='pending'||result.status==='running')&&this.now()<deadline){
        await wait(delay,undefined,{signal});
        delay=Math.min(delay*2,5000);
        result=await this.request(config,'pa.operation',{action:'status',operation_ref,lifecycle_revision})
          .catch(error=>uncertainOperation(error,{...args,operation_ref}));
        signal?.throwIfAborted();
      }
    }
    // After reconnect the first observable card may come from a status lookup.
    if(result.owner_notified&&typeof result.operation_ref==='string'&&typeof result.revision==='number'){
      const position=await this.ownerReplyPosition(call);
      this.pendingCard.set(call.sessionId,{ref:result.operation_ref,revision:result.revision,turn:position?.turn});
    }
    return result;
  }

  /** Preserve caller PA identity while forwarding management operations for another owned Agent. */
  async manageAgent(config: AgentConfiguration, binding: SessionBinding, call: ProductCall): Promise<unknown> {
    if (call.sessionId !== binding.sessionId) throw new Error('Only the main PA can manage Agents');
    if (config.toolAllowlist && !config.toolAllowlist.includes('agent_management')) throw new Error('Agent management tool is not enabled');
    const {agent_id, request_id: rawLifecycleRequestId, ...args}=call.args;
    const action = String(args.action ?? '');
    const isMutation = ['update', 'update_role', 'set_enabled', 'reconnect'].includes(action);
    const requestOptions = action === 'reconnect' ? { timeoutMs: 90_000 } : undefined;
    const effectiveLifecycleRequestId = action === 'set_enabled'
      ? (typeof rawLifecycleRequestId === 'string' && rawLifecycleRequestId.trim() ? rawLifecycleRequestId : `pa-lifecycle:${call.callId}`)
      : undefined;
    const lifecycleRequestId = effectiveLifecycleRequestId ? { lifecycle_request_id: effectiveLifecycleRequestId } : {};
    try {
      return await this.request(config,'pa.agent.management',{
        ...args,
        ...lifecycleRequestId,
        ...(agent_id !== undefined ? {target_agent_id:agent_id} : {}),
        lifecycle_revision:call.lifecycle_revision,
      }, requestOptions);
    } catch(error) {
      if (isMutation && error instanceof RelayDeliveryError && error.delivery === 'unknown') {
        return {
          status: 'unknown',
          agent_id,
          ...(effectiveLifecycleRequestId ? { request_id: effectiveLifecycleRequestId } : {}),
          message: 'Outcome unknown. Reload the Agent with action="get" or action="get_role" before retrying.',
        };
      }
      throw error;
    }
  }

  /** Preserve caller PA identity while forwarding management operations for an owned computer/node. */
  async manageNode(config: AgentConfiguration, binding: SessionBinding, call: ProductCall): Promise<unknown> {
    if (call.sessionId !== binding.sessionId) throw new Error('Only the main PA can manage computers/nodes');
    if (config.toolAllowlist && !config.toolAllowlist.includes('node_management')) throw new Error('Node management tool is not enabled');
    const { node_id, ...args } = call.args;
    const action = String(args.action ?? '');
    const isMutation = ['rename', 'refresh_workers', 'update_runtime_settings', 'upsert_acp_worker', 'delete_acp_worker'].includes(action);
    const requestOptions =
      action === 'refresh_workers' || action === 'upsert_acp_worker'
        ? { timeoutMs: 70_000 }
        : action === 'get' || action === 'update_runtime_settings' || action === 'delete_acp_worker'
          ? { timeoutMs: 35_000 }
          : undefined;
    try {
      return await this.request(
        config,
        'pa.node.management',
        {
          ...args,
          ...(node_id !== undefined ? { target_node_id: node_id } : {}),
          lifecycle_revision: call.lifecycle_revision,
        },
        requestOptions,
      );
    } catch (error) {
      if (isMutation && error instanceof RelayDeliveryError && error.delivery === 'unknown') {
        return {
          status: 'unknown',
          node_id,
          message: 'Outcome unknown. Reload the computer with action="get" before retrying.',
        };
      }
      throw error;
    }
  }

  /** Private tasks continue through the ordinary command; shared writes review the complete command. */
  async task(config:AgentConfiguration,call:ProductCall,task:Data):Promise<unknown> {
    const proposal=await this.request(config,'pa.action.prepare',{request_key:call.operationId,task});
    if(proposal.state==='pending_approval')return {ok:true,result:proposal};
    if(proposal.owner_private === true) return undefined;
    const result=await this.executeReviewed(config,{},call.sessionId,proposal,call.callId);
    if(result.state==='pending_approval')return {ok:true,result};
    return result.state==='confirmed'?{ok:true,result:result.result}:{ok:false,error:result};
  }

  private async executeReviewed(config:AgentConfiguration,args:Data,sessionId:string,prepared?:Data,callId?:string):Promise<Data> {
    const proposal=prepared ?? await this.request(config,'pa.action.prepare',args);
    if(proposal.state==='pending_approval')return proposal;
    if(proposal.owner_private)throw new Error('Use the ordinary private reply to the owner');
    if(['confirmed','sending','unknown'].includes(String(proposal.state))) return proposal.state==='sending'?{state:'unknown'}:proposal;
    const selfGoverned = !hasIndependentGuardrail(config);
    const verdict: Verdict = selfGoverned
      ? { decision: 'allow', reason: 'external_cli_self_governed' }
      : await this.review(config,'action',proposal.evidence,sessionId,callId);
    const receipt=await this.request(config,'pa.action.review-result',{
      proposal_ref:proposal.proposal_ref,payload_digest:proposal.payload_digest,evidence_digest:proposal.evidence_digest,verdict,
      ...(selfGoverned ? { review_mode: 'external_cli_self_governed' } : {}),
    });
    if(verdict.decision!=='allow'||!receipt.verdict_ref)return {...verdict,state:verdict.decision};
    return {...await this.request(config,'pa.action.commit',{proposal_ref:proposal.proposal_ref,verdict_ref:receipt.verdict_ref}),proposal_ref:proposal.proposal_ref};
  }

  /** Read the receipt from the authority that committed this screenshot message. */
  async screenshotReceipt(config: AgentConfiguration, binding: SessionBinding, target: string, operationId: string): Promise<Data> {
    const base = this.options.store.toolReferences.splitResolvedTarget(config.agentId, target).base.replace(/^conversation:/, '');
    const canonical = this.options.store.canonicalConversation(config.agentId, base);
    if (canonical.startsWith('external:')) {
      return (await this.options.relay.request('agent.message.status', { node_id: this.options.nodeId, agent_id: config.agentId, operation_id: operationId })).payload;
    }
    const conversation = await this.resolve(config, binding, base);
    if (conversation === config.personal!.conversationId)
      return (await this.options.relay.request('agent.message.status', {node_id:this.options.nodeId,agent_id:config.agentId,operation_id:operationId})).payload;
    return this.request(config, 'pa.action.status', {request_key:operationId,conversation_id:conversation});
  }

  private async ownerReplyPosition({sessionId,callId}: ProductCall) {
    const {store,inbox,runtime}=this.options;
    const mirrored=store.toolCall(sessionId,callId);
    if (mirrored && typeof mirrored.data.turn==='number') return {turn:mirrored.data.turn,seq:mirrored.seq};
    // The CLI can dispatch the product call before its Work page is mirrored.
    // Only ask for the unresolved tail, never scan old turns or retry delivery.
    const afterSeq=inbox.workCut(sessionId)?.throughSeq ?? -1;
    try {
      const evidence=await runtime.request('session.publication',{sessionId,afterSeq,callId,readIds:[]});
      return evidence.durable ? evidence.call : undefined;
    } catch {
      // Missing Work provenance must not turn an allowed send into a retry.
      return undefined;
    }
  }

  private isScopeRestricted(error: unknown): boolean {
    const e = error as { code?: unknown; detail?: { code?: unknown }; message?: string } | undefined;
    return e?.detail?.code === 'collaboration_scope_restricted'
      || e?.code === 'collaboration_scope_restricted'
      || (typeof e?.message === 'string' && e.message.includes('collaboration_scope_restricted'));
  }

  private scopeRestrictedResult(target: string): Data {
    return {
      status: 'not_sent',
      target,
      changed_reason: 'collaboration_scope_restricted',
      message: 'This assistant is set to Private and cannot send messages or represent the owner in external conversations. Report to the owner in your private conversation instead.',
    };
  }

  /** Freeze, independently review, and commit one exact message with a durable receipt. */
  async send(config: AgentConfiguration, binding: SessionBinding, call: ProductCall, signal = new AbortController().signal): Promise<unknown> {
    const {inbox} = this.options;
    const target = String(call.args.target ?? '');
    const { base: targetBase, root: inThread } = this.options.store.toolReferences.splitResolvedTarget(config.agentId, target);
    const text = String(call.args.text ?? '');
    if(call.args.reply_draft!==undefined)throw new Error('reply_draft is retired; use an interactive ComposeMessage action');
    const interactive = interactiveResponse(call.args.interactive);
    const taskCards = chatTaskCards(call.args.task_cards);
    if (!target || !text.trim() && !interactive && !taskCards?.length) throw new Error('Sending requires a target and text, interactive content, or task_cards');
    const paths = call.args.local_images as string[] | undefined;
    const filePaths = call.args.local_files as string[] | undefined;
    const hasLocalMedia = !!(paths?.length || filePaths?.length);
    const replyTo=typeof call.args.reply_to_message_id==='string'?call.args.reply_to_message_id:undefined;
    const incident=typeof call.args.incident_ref==='string'?call.args.incident_ref:undefined;
    if(incident&&(call.sessionId!==binding.sessionId||call.method!=='send_message'||interactive||(call.args.attachments as unknown[]|undefined)?.length||taskCards?.length))throw new Error('Incident communication belongs to the main PA and must be plain self-authored text');
    const representation=call.method==='send_user_message'?'owner':'self';
    if (hasLocalMedia && (incident || representation !== 'self')) throw new Error('Local attachments require a regular self-authored message');
    if(representation==='owner' && (call.sessionId!==binding.sessionId || !config.personal))throw new Error('Only the bound main PA may represent its owner');
    const rawTarget = targetBase.replace(/^conversation:/, '');
    const deliveryTarget = this.options.store.canonicalConversation(config.agentId, rawTarget);
    const isExternalDm =
      (deliveryTarget.startsWith(`external:${config.agentId}:wechat:`) || deliveryTarget.startsWith(`external:${config.agentId}:feishu:`))
      && deliveryTarget.includes(':dm:');
    const canHandleExternalImages = !paths?.length || Boolean(this.options.stageExternalImage || this.options.uploadScreenshot);
    const canHandleExternalFiles = !filePaths?.length || Boolean(this.options.stageExternalFile || this.options.uploadAttachment);
    const allowsExternalMedia = isExternalDm && canHandleExternalImages && canHandleExternalFiles;
    if (hasLocalMedia && deliveryTarget.startsWith('external:') && !allowsExternalMedia) {
      throw new Error('Local attachments for a Personal Assistant require a writable Crewden IM conversation or an authorized external 1:1 DM (Feishu DM or WeChat owner DM); external group chats are not supported.');
    }
    if(deliveryTarget.startsWith('external:')&&representation==='owner')throw new Error('Owner representation requires a native IM conversation');
    if((replyTo || inThread) && deliveryTarget.startsWith('external:'))throw new Error('Quotes and topics require a Crewden IM destination');
    const publicationBody = sortedJsonAscii({text, attachments:call.args.attachments ?? [], interactive:interactive ?? null, representation, ...(paths ? {local_images:paths} : {}), ...(filePaths ? {local_files:filePaths} : {}), ...(replyTo ? {reply_to_message_id:replyTo} : {}), ...(inThread ? {in_thread_of:inThread} : {}), ...(taskCards?.length ? {task_cards:taskCards} : {})});
    let conversation: string;
    if (!deliveryTarget.startsWith('external:') && this.needsRemoteResolve(config, targetBase)) {
      const resolveWaitNotSent = await this.waitForRelayOrNotSent(
        incident ? undefined : call.operationId,
        target,
        signal,
        () => inbox.preparePublication(call.operationId, target, publicationBody, binding.agentId),
      );
      if (resolveWaitNotSent) return resolveWaitNotSent;
    }
    try {
      conversation = deliveryTarget.startsWith('external:') ? targetBase.replace(/^conversation:/, '') : await this.resolve(config, binding, targetBase, representation === 'self');
    } catch (error) {
      if (this.isScopeRestricted(error)) {
        const restricted = this.scopeRestrictedResult(target);
        inbox.preparePublication(call.operationId, target, publicationBody, binding.agentId);
        inbox.settlePublication(call.operationId, 'rejected', restricted);
        return restricted;
      }
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        if (signal.aborted) signal.throwIfAborted();
        const result = { status: 'not_sent' as const, target, reason: error.message };
        if (!incident) {
          inbox.preparePublication(call.operationId, target, publicationBody, binding.agentId);
          inbox.settlePublication(call.operationId, 'rejected', result);
        }
        return result;
      }
      throw error;
    }
    const reviewTarget = joinThreadTarget(conversation, inThread);
    if(incident) {
      const incidentWaitNotSent = await this.waitForRelayOrNotSent(undefined, target, signal);
      if (incidentWaitNotSent) return incidentWaitNotSent;
      let event: Data;
      try {
        event=await this.request(config,'pa.incident.read',{incident_ref:incident,conversation_id:conversation});
      } catch (error) {
        if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
          if (signal.aborted) signal.throwIfAborted();
          return { status: 'not_sent', target, reason: error.message };
        }
        throw error;
      }
      const receipt=conversation===config.personal!.conversationId?event.owner_notice_message_id:event.peer_notice_message_id;
      if(typeof receipt==='string')return {status:'sent',target,message_id:receipt,conversation_id:conversation};
    }
    const incidentKey=incident?`pa-incident:${incident}:${conversation===config.personal!.conversationId?'owner':'peer'}`:undefined;
    let operationId=incidentKey??call.operationId;
    const incidentPrevious=incidentKey?inbox.incidentPublication(incidentKey):undefined;
    let previous = incidentPrevious??inbox.publication(operationId);
    if(incidentKey&&incidentPrevious&&previous) {
      operationId=incidentPrevious.id;
      if(['sending','unknown'].includes(previous.state)) {
        if(conversation===config.personal!.conversationId) {
          await this.options.relay.waitUntilReady?.(3_000, signal).catch(() => {});
          signal.throwIfAborted();
          const status=await this.options.relay.request('agent.message.status',{node_id:this.options.nodeId,agent_id:config.agentId,operation_id:operationId});
          if(status.payload.found===true&&typeof status.payload.message_id==='string'&&status.payload.conversation_id===conversation) {
            const result={status:'sent',target,message_id:status.payload.message_id,conversation_id:conversation};
            inbox.settlePublication(operationId,'confirmed',result);
            await this.request(config,'pa.incident.receipt',{incident_ref:incident,message_id:result.message_id});
            return result;
          }
        }
        return {status:'unknown',operation_id:operationId,message:incident?'Call send_message with the same incident_ref and target to check its receipt; this will not resend while unknown.':'Check the existing publication receipt; do not resend with another key.'};
      }
      if(
        isRetryableTransientNotSent(previous)
        || (previous.state==='held'&&(previous.target!==target||previous.body!==publicationBody))
      ) {
        operationId=`${incidentKey}:${randomUUID()}`;
        previous=undefined;
      }
    }
    if (previous && (previous.target !== target || previous.body !== publicationBody)) {
      if(!incident)throw new Error('Publication identity conflict');
      return {status:'not_sent',changed_reason:'publication_identity_conflict',message:'This incident already has a frozen publication; inspect its existing receipt before proposing another message.'};
    }
    if (previous?.result) {
      const result=JSON.parse(previous.result);
      if(incident&&conversation===config.personal!.conversationId&&result.message_id)await this.request(config,'pa.incident.receipt',{incident_ref:incident,message_id:result.message_id});
      return result;
    }
    if (hasLocalMedia && previous && ['sending','unknown'].includes(previous.state)) {
      const receipt = await this.screenshotReceipt(config, binding, target, operationId).catch(() => undefined);
      if (receipt?.found !== true) return unknownScreenshotReceipt(target, operationId);
      const result = {status:'sent', target, message_id:receipt.message_id, conversation_id:receipt.conversation_id};
      inbox.settlePublication(operationId, 'confirmed', result);
      return result;
    }
    if(previous&&['sending','unknown'].includes(previous.state))return {status:'unknown',operation_id:operationId,message:incident?'Call send_message with the same incident_ref and target to check its receipt; this will not resend while unknown.':'Check the existing publication receipt; do not resend with another key.'};
    const position = !incident && call.sessionId === binding.sessionId ? await this.ownerReplyPosition(call) : undefined;
    signal.throwIfAborted();
    const source = { ...position, text, destination: reviewTarget };
    if(deliveryTarget.startsWith('external:')) {
      if(representation==='owner')throw new Error('Owner representation requires a native IM conversation');
      const shadowId = this.options.store.imConversation(config.agentId, deliveryTarget);
      await this.options.flushConversation?.(config, binding, shadowId);
      if (shadowId && inbox.blocking(config.agentId, joinThreadTarget(shadowId, inThread))) {
        return {status:'held_for_revalidation',target,message:'Read new messages in this conversation and reconsider this draft before sending.'};
      }
      const internalShadowOnly = !rawTarget.startsWith('external:')
        && !!shadowId
        && inbox.latestHumanTriggerIsInternalIm(config.agentId, shadowId, deliveryTarget);
      const infoFrame = await this.options.queryConversation(binding, { action: 'info', target: deliveryTarget }).catch(() => undefined);
      const isOwnerExternalDm = infoFrame?.payload.ok === true
        && (infoFrame.payload.result as { owner_recipient?: unknown } | undefined)?.owner_recipient === true;
      inbox.preparePublication(operationId, target, publicationBody, binding.agentId, source);
      let extAttachments: Array<ChatAttachment & { local_path?: string }> | undefined;
      let externalText = text;
      // Pre-send validation, scope preflight, and attachment staging stay outside the post-dispatch unknown catch.
      try {
        if ((config.collaborationScope ?? 'team') !== 'team' && shadowId) {
          const scopeWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
          if (scopeWaitNotSent) return scopeWaitNotSent;
          await this.request(config, 'pa.action.status', { request_key: operationId, conversation_id: shadowId, check_scope: true });
        }
        if (hasLocalMedia) {
          if (isOwnerExternalDm) {
            extAttachments = await prepareLocalAttachments(this.options.stageExternalImage, this.options.stageExternalFile, {
              agentId: config.agentId, conversationId: deliveryTarget, operationId,
              lifecycleRevision: this.options.store.lifecycle.assert(config.agentId), signal,
            }, paths, filePaths, call.args.attachments);
          } else {
            if (!shadowId) throw new Error('External source has not yet synchronized');
            const extStatusWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
            if (extStatusWaitNotSent) return extStatusWaitNotSent;
            await this.request(config, 'pa.action.status', {
              request_key: operationId,
              conversation_id: shadowId,
              prepare_screenshot: !!paths?.length,
              prepare_attachment: true,
            });
            extAttachments = await prepareLocalAttachments(this.options.uploadScreenshot, this.options.uploadAttachment, {
              agentId: config.agentId, conversationId: config.personal!.conversationId, operationId,
              lifecycleRevision: this.options.store.lifecycle.assert(config.agentId), signal,
            }, paths, filePaths, call.args.attachments, { includeLocalPath: true });
          }
          signal.throwIfAborted();
          await this.options.flushConversation?.(config, binding, shadowId);
          if (shadowId && inbox.blocking(config.agentId, joinThreadTarget(shadowId, inThread))) {
            const held = {status:'held_for_revalidation',target,message:'Read the new messages before sending this draft.'};
            inbox.settlePublication(operationId, 'held', held);
            return held;
          }
        }
        externalText = taskCards?.length ? await externalTaskCardText(this.options, config.agentId, text, taskCards) : text;
      } catch (error) {
        if (this.isScopeRestricted(error)) {
          const restricted = this.scopeRestrictedResult(target);
          inbox.settlePublication(operationId, 'rejected', restricted);
          return restricted;
        }
        if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
          if (signal.aborted) signal.throwIfAborted();
          const result = { status: 'not_sent' as const, target, reason: error.message };
          inbox.settlePublication(operationId, 'rejected', result);
          return result;
        }
        inbox.settlePublication(operationId, 'rejected');
        throw error;
      }
      inbox.settlePublication(operationId, 'sending');
      try {
        const response=await this.options.relay.request('agent.message',{node_id:this.options.nodeId,to:`conversation:${deliveryTarget}`,text:externalText,
          ...(extAttachments?.length ? {attachments: extAttachments} : {}),
          ...(taskCards?.length ? {task_cards: taskCards} : {}),
          ...(internalShadowOnly ? {internal_shadow_only: true} : {}),
          ...(incident?{pa_incident_ref:incident}:{}),from_session_id:`${config.agentId}|tool_call:${operationId}`});
        if(typeof response.payload.message_id!=='string')throw new Error('External provider has no delivery receipt');
        const result={status:'sent',target,message_id:response.payload.message_id,...(typeof response.payload.conversation_id==='string'?{conversation_id:response.payload.conversation_id}:{})};
        inbox.settlePublication(operationId,'confirmed',result);
        return result;
      } catch (error) {
        if (this.isScopeRestricted(error)) {
          const restricted = this.scopeRestrictedResult(target);
          inbox.settlePublication(operationId, 'rejected', restricted);
          return restricted;
        }
        if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
          const verdictDetail = error.detail as { verdict_decision?: string; reason?: string } | undefined;
          if (verdictDetail?.verdict_decision) {
            const status = verdictDetail.verdict_decision === 'allow' ? 'unavailable' : verdictDetail.verdict_decision;
            const verdictResult = {
              status,
              target,
              reason: verdictDetail.reason ?? error.message,
              message: 'Nothing was sent. Continue safe work; use a different, reduced disclosure if possible. Ask the owner only for a necessary new decision, and state your recommendation or question directly without claiming a send attempt failed or that the channel is locked.',
            };
            if (status !== 'unavailable') inbox.settlePublication(operationId, 'held', verdictResult);
            return verdictResult;
          }
          const isUnreviewableExternal = error.code === 'attachment_content_review_unavailable'
            || error.message.includes('attachment_content_review_unavailable');
          const reason = isUnreviewableExternal
            ? 'attachment_content_review_unavailable: Non-owner external DMs only permit reviewable UTF-8 text files (<= 256 KiB) and static raster images (PNG/JPEG/WebP); unreadable binary files (such as PDF, Office documents, or archives) cannot be sent to non-owner external DMs. Deliver via Crewden IM or provide a UTF-8 text summary instead.'
            : error.message;
          const rejected = {status:'not_sent',target,reason};
          inbox.settlePublication(operationId,'rejected',rejected);
          return rejected;
        }
        if (hasLocalMedia && error instanceof RelayDeliveryError && error.delivery === 'rejected') {
          inbox.settlePublication(operationId,'rejected');
          throw new Error(error.detail ? JSON.stringify(error.detail) : error.code ?? error.message);
        }
        if (inbox.publication(operationId)?.state !== 'confirmed') inbox.settlePublication(operationId, 'unknown');
        if (error instanceof RelayDeliveryError && error.delivery === 'unknown') {
          const receipt = await this.screenshotReceipt(config, binding, target, operationId).catch(() => undefined);
          if (receipt?.found === true && typeof receipt.message_id === 'string') {
            const recovered = {status:'sent',target,message_id:receipt.message_id,...(typeof receipt.conversation_id==='string'?{conversation_id:receipt.conversation_id}:{})};
            inbox.settlePublication(operationId,'confirmed',recovered);
            return recovered;
          }
        }
        if (hasLocalMedia) return unknownScreenshotReceipt(target, operationId);
        throw error;
      }
    }
    if (conversation !== config.personal!.conversationId) await this.options.flushConversation?.(config, binding, conversation);
    if (inbox.blocking(config.agentId,reviewTarget)) return {status:'held_for_revalidation',target,
      message:'Read new messages in this conversation and reconsider this draft before sending.'};
    inbox.preparePublication(operationId,target,publicationBody,binding.agentId,source);
    let attachments = call.args.attachments ?? [];
    if (hasLocalMedia) {
      if (conversation !== config.personal!.conversationId) {
        const mediaStatusWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
        if (mediaStatusWaitNotSent) return mediaStatusWaitNotSent;
        try {
          await this.request(config, 'pa.action.status', {request_key:operationId,conversation_id:conversation,prepare_screenshot:!!paths?.length,prepare_attachment:true});
        } catch (error) {
          if (this.isScopeRestricted(error)) {
            const restricted = this.scopeRestrictedResult(target);
            inbox.settlePublication(operationId, 'rejected', restricted);
            return restricted;
          }
          if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
            if (signal.aborted) signal.throwIfAborted();
            const result = { status: 'not_sent' as const, target, reason: error.message };
            inbox.settlePublication(operationId, 'rejected', result);
            return result;
          }
          throw error;
        }
      }
      attachments = await prepareLocalAttachments(this.options.uploadScreenshot, this.options.uploadAttachment, {
        agentId:config.agentId, conversationId:config.personal!.conversationId, operationId,
        lifecycleRevision:this.options.store.lifecycle.assert(config.agentId), signal,
      }, paths, filePaths, call.args.attachments, { includeLocalPath: conversation !== config.personal!.conversationId });
      signal.throwIfAborted();
      if (conversation !== config.personal!.conversationId) await this.options.flushConversation?.(config, binding, conversation);
      if (inbox.blocking(config.agentId,reviewTarget)) {
        const result = {status:'held_for_revalidation',target,message:'Read the new messages before sending this draft.'};
        inbox.settlePublication(operationId, 'held', result);
        return result;
      }
    }
    if (conversation === config.personal!.conversationId) {
      if(representation==='owner')throw new Error('Owner representation cannot target the owner PA conversation');
      // Private owner replies use the ordinary publication path, including IntelligentUI.
      const ownerWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
      if (ownerWaitNotSent) return ownerWaitNotSent;
      // The user can click while the PA is still drafting the first acknowledgement.
      const card=this.pendingCard.get(call.sessionId);
      if(card&&!incident){
        this.pendingCard.delete(call.sessionId);
        if(card.turn===undefined||position?.turn===undefined||card.turn===position.turn){
          const live:Data=await this.request(config,'pa.operation',{action:'status',operation_ref:card.ref,lifecycle_revision:call.lifecycle_revision})
            .catch(()=>({status:'unavailable'}));
          if(live.revision!==card.revision){
            const held={status:'held_for_revalidation',target,operation_ref:card.ref,current_status:live.status,
              message:'The private card changed. Discard this draft and check the current result before replying.'};
            inbox.settlePublication(operationId,'held',held);
            return held;
          }
        }
      }
      inbox.settlePublication(operationId,'sending');
      try {
        const response=await this.options.relay.request('agent.message',{node_id:this.options.nodeId,to:`conversation:${conversation}`,text,
          attachments,...(interactive ? {interactive} : {}), ...(taskCards?.length ? {task_cards:taskCards} : {}), ...(replyTo ? {reply_to_message_id:replyTo} : {}), ...(inThread ? {in_thread_of:inThread} : {}),
          ...(incident?{pa_incident_ref:incident}:{}),from_session_id:`${config.agentId}|tool_call:${operationId}`});
        if(typeof response.payload.message_id !== 'string') throw new Error('Missing actual delivery receipt');
        const result={status:'sent',target,message_id:response.payload.message_id,conversation_id:response.payload.conversation_id};
        // Only an acknowledged owner reply with a durable call position can
        // settle the corresponding Inbox turn. Work needs the receipt, not the text.
        const source = position;
        if (source) {
          const receipt={call_id:call.callId,message_id:response.payload.message_id};
          inbox.settlePublicationWithWork(operationId,'confirmed',result,{
            event_id:binding.sessionId+':publication:'+operationId,root_agent_id:binding.agentId,
            session_id:binding.sessionId,turn_id:String(source.turn),observed_at:new Date(this.now()).toISOString(),
            type:'message_sent',payload:receipt,
          },source.seq);
          this.options.onWork?.();
        } else inbox.settlePublication(operationId,'confirmed',result);
        if(incident)await this.request(config,'pa.incident.receipt',{incident_ref:incident,message_id:response.payload.message_id});
        return result;
      } catch(error) {
        if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
          if (signal.aborted) signal.throwIfAborted();
          const result = {status:'not_sent',target,reason:error.message};
          inbox.settlePublication(operationId,'rejected',result);
          return result;
        }
        if ((interactive || hasLocalMedia || taskCards?.length) && error instanceof RelayDeliveryError && error.delivery === 'rejected') {
          inbox.settlePublication(operationId,'rejected');
          throw new Error(error.detail ? JSON.stringify(error.detail) : error.code ?? error.message);
        }
        if(inbox.publication(operationId)?.state!=='confirmed')inbox.settlePublication(operationId,'unknown');
        if (!signal.aborted && hasLocalMedia) return unknownScreenshotReceipt(target, operationId);
        throw error;
      }
    }
    const prepareWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
    if (prepareWaitNotSent) return prepareWaitNotSent;
    let proposal: Data;
    try {
      proposal = await this.request(config,'pa.action.prepare',{request_key:operationId,representation,conversation_id:conversation,
        ...(incident?{incident_ref:incident}:{}),content:text,attachments,...(interactive ? {interactive} : {}), ...(taskCards?.length ? {task_cards:taskCards} : {}), ...(replyTo ? {reply_to_message_id:replyTo} : {}), ...(inThread ? {in_thread_of:inThread} : {})});
    } catch (error) {
      if (this.isScopeRestricted(error)) {
        const restricted = this.scopeRestrictedResult(target);
        inbox.settlePublication(operationId, 'rejected', restricted);
        return restricted;
      }
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        if (signal.aborted) signal.throwIfAborted();
        const result = {status:'not_sent',target,reason:error.message};
        inbox.settlePublication(operationId,'rejected',result);
        return result;
      }
      throw error;
    }
    if(proposal.state==='confirmed' && typeof proposal.message_id==='string') {
      const result={
        status:'sent',target,message_id:proposal.message_id,conversation_id:proposal.conversation_id,
        ...(proposal.recipient_status !== undefined ? { recipient_status: proposal.recipient_status } : {}),
        ...(proposal.recipient_health_category !== undefined ? { recipient_health_category: proposal.recipient_health_category } : {}),
        ...(Array.isArray(proposal.unavailable_recipients) ? { unavailable_recipients: proposal.unavailable_recipients } : {}),
      };
      inbox.settlePublication(operationId,'confirmed',result); return result;
    }
    // The runtime reads the host-bound scope directly; external CLI PA skips LLM review and records explicit audit mode.
    const selfGoverned = !hasIndependentGuardrail(config);
    const verdict: Verdict = selfGoverned
      ? { decision: 'allow', reason: 'external_cli_self_governed' }
      : await this.review(config,'action',proposal.evidence,call.sessionId,call.callId);
    const reviewWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
    if (reviewWaitNotSent) return reviewWaitNotSent;
    let receipt: Data;
    try {
      receipt = await this.request(config,'pa.action.review-result',{proposal_ref:proposal.proposal_ref,
        payload_digest:proposal.payload_digest,evidence_digest:proposal.evidence_digest,verdict,
        ...(selfGoverned ? { review_mode: 'external_cli_self_governed' } : {}),
      });
    } catch (error) {
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        if (signal.aborted) signal.throwIfAborted();
        const result = { status: 'not_sent' as const, target, reason: error.message };
        inbox.settlePublication(operationId, 'rejected', result);
        return result;
      }
      throw error;
    }
    if (verdict.decision !== 'allow' || !receipt.verdict_ref) {
      const result = {status:verdict.decision === 'allow'?'unavailable':verdict.decision,target,reason:verdict.reason,
        message:'Nothing was sent. Continue safe work; use a different, reduced disclosure if possible. Ask the owner only for a necessary new decision, and state your recommendation or question directly without claiming a send attempt failed or that the channel is locked.'};
      // An unavailable reviewer remains retryable under the same operation after recovery.
      if (result.status !== 'unavailable') inbox.settlePublication(operationId,'held',result);
      return result;
    }
    const commitWaitNotSent = await this.waitForRelayOrNotSent(operationId, target, signal);
    if (commitWaitNotSent) return commitWaitNotSent;
    inbox.settlePublication(operationId,'sending');
    try {
      const committed = await this.request(config,'pa.action.commit',{proposal_ref:proposal.proposal_ref,verdict_ref:receipt.verdict_ref});
      if(committed.state==='not_sent') {inbox.settlePublication(operationId,'held',committed);return {status:'not_sent',target,...committed};}
      if (committed.state !== 'confirmed' || typeof committed.message_id !== 'string') throw new Error('Missing actual delivery receipt');
      const result = {
        status:'sent',target,message_id:committed.message_id,conversation_id:committed.conversation_id,
        ...(committed.recipient_status !== undefined ? { recipient_status: committed.recipient_status } : {}),
        ...(committed.recipient_health_category !== undefined ? { recipient_health_category: committed.recipient_health_category } : {}),
        ...(Array.isArray(committed.unavailable_recipients) ? { unavailable_recipients: committed.unavailable_recipients } : {}),
      };
      inbox.settlePublication(operationId,'confirmed',result);
      return result;
    } catch(error) {
      if (this.isScopeRestricted(error)) {
        const restricted = this.scopeRestrictedResult(target);
        inbox.settlePublication(operationId, 'rejected', restricted);
        return restricted;
      }
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        if (signal.aborted) signal.throwIfAborted();
        const result = {status:'not_sent',target,reason:error.message};
        inbox.settlePublication(operationId,'rejected',result);
        return result;
      }
      const rejected=interactive && (error as {detail?:{code?:string}}).detail?.code==='invalid_interactive_source';
      if (!signal.aborted && hasLocalMedia && !rejected && error instanceof Error
        && (error instanceof RelayDeliveryError ? error.delivery !== 'unknown' : 'detail' in error)) {
        const result = {status:'not_sent',target,reason:error.message};
        inbox.settlePublication(operationId,'rejected',result);
        return result;
      }
      inbox.settlePublication(operationId,rejected?'rejected':'unknown');
      if (!signal.aborted && hasLocalMedia && !rejected) return unknownScreenshotReceipt(target, operationId);
      throw error;
    }
  }

  /** Consume a reviewed owner decision once, without re-entering a model turn. */
  async resumeDelivery(config:AgentConfiguration,refs:Data,sessionId:string){
    const revision=this.options.store.lifecycle.assert(config.agentId);
    let verdict_ref=refs.verdict_ref;
    if(!verdict_ref){
      const frozen=await this.request(config,'pa.action.prepare',{proposal_ref:refs.proposal_ref,decision_ref:refs.decision_ref,lifecycle_revision:revision});
      const selfGoverned=!hasIndependentGuardrail(config);
      const verdict:Verdict=selfGoverned?{decision:'allow',reason:'external_cli_self_governed'}:
        await this.review(config,'action',frozen.evidence,sessionId);
      const checked=await this.request(config,'pa.action.review-result',{proposal_ref:refs.proposal_ref,decision_ref:refs.decision_ref,
        payload_digest:frozen.payload_digest,evidence_digest:frozen.evidence_digest,verdict,
        ...(selfGoverned?{review_mode:'external_cli_self_governed'}:{})});
      if(verdict.decision!=='allow'||!checked.verdict_ref)return;
      verdict_ref=checked.verdict_ref;
    }
    const response=await this.request(config,'pa.action.commit',{...refs,verdict_ref,lifecycle_revision:revision});
    if(response.state!=='sending')return;
    const proposal_ref=String(refs.proposal_ref);
    try{
      const host=this.options.deliveryHost;
      if(!host?.resumeApproved)throw new RelayDeliveryError('Channel unavailable','not-sent');
      const id=await host.resumeApproved(config.agentId,String(response.conversation_id),proposal_ref,revision,response.payload as ApprovedPublication);
      await this.request(config,'pa.action.complete',{proposal_ref,state:'confirmed',provider_message_id:id});
    }catch(error){
      const state=error instanceof RelayDeliveryError&&error.delivery==='not-sent'?'not_sent':'unknown';
      await this.request(config,'pa.action.complete',{proposal_ref,state});
    }
  }

  /** Freeze and consume a provider permit immediately before the real channel send. */
  async external(config:AgentConfiguration,binding:SessionBinding,delivery:ExternalDelivery):Promise<string> {
    if(!delivery.shadowId)throw new RelayDeliveryError('External source has not yet synchronized', 'not-sent', 'external_source_not_synchronized');
    await this.options.flushConversation?.(config, binding, delivery.shadowId);
    const kind=delivery.provider ?? 'feishu';
    const destination=kind==='wechat'
      ? {bot_id:delivery.appId,chat_id:delivery.chatId,source_id:delivery.sourceId}
      : {app_id:delivery.appId,chat_id:delivery.chatId,source_id:delivery.sourceId};
    let proposal: Data;
    try {
      proposal=await this.request(config,'pa.action.prepare',{request_key:delivery.operationId,incident_ref:delivery.incidentRef,
        conversation_id:delivery.shadowId,content:delivery.text,...(delivery.attachments?.length?{attachments:delivery.attachments}:{}),...(delivery.taskCards?.length?{task_cards:delivery.taskCards}:{}),transport:{kind,destination,card:delivery.card}});
    } catch (error) {
      if (this.isScopeRestricted(error)) throw error;
      const errMsg = error instanceof Error ? error.message : String(error);
      const errCode = (error as { code?: string; detail?: { code?: string } } | undefined)?.detail?.code
        ?? (error as { code?: string } | undefined)?.code;
      throw new RelayDeliveryError(errMsg, 'not-sent', errCode);
    }
    if(proposal.owner_private===true) {
      // Fallback if local owner_recipient probe missed while server classified as owner_external_dm:
      // forward any owner_dm-uploaded /im/v1/ attachments so dispatch fetches and sends them instead of dropping them.
      const imUploaded = delivery.attachments?.filter(
        (att): att is ChatAttachment & { url: string } => typeof att.url === 'string' && att.url.startsWith('/im/v1/'),
      );
      const ownerFallback = imUploaded?.length
        ? imUploaded.map(att => ({
          url: att.url,
          content_type: att.content_type || 'application/octet-stream',
          file_name: att.file_name || 'attachment.bin',
          isImage: isRasterImageMime(att.content_type || ''),
          ownerPrivateFallback: true,
        }))
        : undefined;
      return delivery.dispatch(delivery.text, delivery.card, ownerFallback);
    }
    if(proposal.state==='confirmed' && typeof proposal.message_id==='string')return proposal.message_id;
    if(['sending','unknown'].includes(String(proposal.state)))throw new Error('External outcome unknown; no automatic resend');
    const selfGoverned = !hasIndependentGuardrail(config);
    const verdict: Verdict = selfGoverned
      ? { decision: 'allow', reason: 'external_cli_self_governed' }
      : await this.review(config,'action',proposal.evidence,binding.sessionId);
    const checked=await this.request(config,'pa.action.review-result',{
      proposal_ref:proposal.proposal_ref,payload_digest:proposal.payload_digest,evidence_digest:proposal.evidence_digest,verdict,
      ...(selfGoverned ? { review_mode: 'external_cli_self_governed' } : {}),
    });
    if(verdict.decision!=='allow'||!checked.verdict_ref) {
      throw new RelayDeliveryError(
        `Personal delivery ${verdict.decision}: ${verdict.reason}`,
        'not-sent',
        'personal_review_rejected',
        { verdict_decision: verdict.decision, reason: verdict.reason },
      );
    }
    const claim=await this.request(config,'pa.action.commit',{proposal_ref:proposal.proposal_ref,verdict_ref:checked.verdict_ref});
    if(claim.state==='not_sent') {
      throw new RelayDeliveryError(String(claim.changed_reason ?? 'External delivery permit was not consumed'), 'not-sent', 'commit_not_sent');
    }
    if(claim.state!=='sending')throw new Error('External delivery permit was not consumed');
    const payload=claim.payload as {
      content: string;
      transport: { card?: Data };
      attachment_snapshots?: Array<{ url: string; sha256: string; content_type: string; file_name: string; image?: boolean }>;
    };
    const verifiedAttachments = payload.attachment_snapshots?.map(snap => ({
      url: snap.url,
      sha256: snap.sha256,
      content_type: snap.content_type,
      file_name: snap.file_name,
      isImage: snap.image === true,
    }));
    try {
      const id=await delivery.dispatch(payload.content,payload.transport.card,verifiedAttachments);
      await this.request(config,'pa.action.complete',{proposal_ref:proposal.proposal_ref,state:'confirmed',provider_message_id:id});
      return id;
    } catch(error) {
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        await this.request(config,'pa.action.complete',{proposal_ref:proposal.proposal_ref,state:'not_sent'}).catch(this.options.onError);
        throw error;
      }
      await this.request(config,'pa.action.complete',{proposal_ref:proposal.proposal_ref,state:'unknown'}).catch(this.options.onError);
      throw error;
    }
  }
  private async resolve(config: AgentConfiguration, binding: SessionBinding, target: string, create = false): Promise<string> {
    if ([config.personal!.ownerId,`user:${config.personal!.ownerId}`,config.personal!.conversationId].includes(target)) return config.personal!.conversationId;
    const id=target.replace(/^conversation:/,'');
    if(id.startsWith('c_'))return id;
    const result = await this.options.queryConversation(binding, {action: 'resolve_target', target, ...(create ? {create: true} : {})});
    if(!result.payload.ok) {
      const err = result.payload.error as { code?: string; message?: string } | string | undefined;
      if ((typeof err === 'object' && err?.code === 'collaboration_scope_restricted') || err === 'collaboration_scope_restricted') {
        throw Object.assign(new Error(typeof err === 'object' && err?.message ? err.message : 'collaboration_scope_restricted'), { code: 'collaboration_scope_restricted', detail: err });
      }
      throw new Error('Recipient is unavailable');
    }
    const resolved=(result.payload.result as Data).target;
    if(typeof resolved!=='string') {
      if ((config.collaborationScope ?? 'team') !== 'team') {
        throw Object.assign(new Error('collaboration_scope_restricted'), { code: 'collaboration_scope_restricted' });
      }
      throw new Error('Recipient is not a resolved conversation');
    }
    return resolved.replace(/^conversation:/,'');
  }
}
