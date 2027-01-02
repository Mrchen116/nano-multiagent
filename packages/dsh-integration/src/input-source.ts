import type { Message, MessageSource, MessageSourceMap } from '@deepseek-ai/dsh-llm';

interface NanoInputIdentity {
  actorId: string;
  roleAccountId?: string;
  channel: string;
  messageId: string;
  contextEnvelope?: string;
  directHumanText?: string;
  computerOwnerRequest?: string;
  nanoTeamChat?: boolean;
  trackReceipt?: boolean;
  sender?: Record<string, unknown>;
  represents?: { id: string; name: string };
  representedAccountId?: string;
  pa_agent_id?: string;
  background_returns?: Record<string, unknown>[];
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'nano-user': { kind: 'user' } & NanoInputIdentity;
    // Read existing logs and pending inputs without rewriting their provenance.
    'nano-human': { kind: 'nano-human' } & NanoInputIdentity;
    'nano-represented': { kind: 'nano-represented' } & NanoInputIdentity;
  }
}

// A human operator may restart the process without authorizing any new task.
export function isRestartContinuation(source: MessageSource | undefined): boolean {
  return source?.kind === 'nano-system' && source.channel === 'runtime-recovery' &&
    source.messageId.startsWith('runtime-recovery:restart:');
}

export function isIdleRestartNotice(source: MessageSource): boolean {
  return source.kind === 'nano-system' && source.channel === 'runtime-recovery' &&
    source.messageId.startsWith('runtime-recovery:idle:');
}

/** Identify host-attested humans; native child task prompts also use `user`. */
export function isHumanSource(source: MessageSource): source is MessageSourceMap['nano-user' | 'nano-human'] {
  return source.kind === 'nano-human' || source.kind === 'user'
    && 'actorId' in source && 'channel' in source && 'messageId' in source;
}

/**
 * Identify single-session messages submitted by a host-verified PA on behalf of a user.
 *
 * Args:
 *   source: Candidate message source from a DSH session event or derived message.
 *
 * Returns:
 *   True when `source` carries `kind === 'nano-represented'`.
 */
export function isRepresentedSource(source: MessageSource | undefined): source is MessageSourceMap['nano-represented'] {
  return source?.kind === 'nano-represented';
}

/**
 * Identify either a direct human message or a host-verified PA-represented user message.
 *
 * Args:
 *   source: Candidate message source from a DSH session event or derived message.
 *
 * Returns:
 *   True when `source` satisfies `isHumanSource` or `isRepresentedSource`.
 */
export function isPrincipalSource(source: MessageSource | undefined): source is MessageSourceMap['nano-user' | 'nano-human' | 'nano-represented'] {
  return source !== undefined && (isHumanSource(source) || isRepresentedSource(source));
}

/** Apply Nano chat withdrawals to original turn evidence while preserving native display projections. */
export function scopedChatEvents(events: readonly import('@deepseek-ai/dsh-session').SessionEvent[]) {
  type Event = (typeof events)[number];
  const identity = (event:Event) => event.type==='user/message' ? 'input:'+event.data.id :
    event.type==='tool/result' ? 'tool:'+event.data.message.toolCallId : undefined;
  const changes = new Map<string,Event>();
  for (const event of events) {
    if (typeof event.surfaceOp !== 'object') continue;
    const source = event.type==='user/message' ? event.data.source : event.type==='tool/result' ? event.data.message.source : undefined;
    if (source && 'nanoScopeReplacement' in source && source.nanoScopeReplacement===event.surfaceOp.startSeq) changes.set(identity(event)!,event);
  }
  if (!changes.size) return events;
  return events.flatMap(original => {
    const id=identity(original);
    const projected=id && changes.get(id);
    if (!projected) return [original];
    if (typeof original.surfaceOp==='object') return [];
    return [{...projected,seq:original.seq}];
  });
}

/** Earlier work and read-back material must never supply fresh authority to a reviewer. */
export function withoutHandoff(messages: readonly Message[]): Message[] {
  const lookups = new Set<string>();
  const result: Message[] = [];
  for (const message of messages) {
    if (message.role === 'user' && message.source.kind === 'nano-system' && message.source.channel === 'harness-handoff') continue;
    if (message.role === 'tool' && lookups.has(message.toolCallId)) continue;
    if (message.role === 'assistant') {
      const content = message.content.filter(block => {
        if (block.type !== 'tool-call' || block.name !== 'read_handoff') return true;
        lookups.add(block.id);
        return false;
      });
      if (content.length !== message.content.length) {
        if (content.length) result.push({...message, content});
        continue;
      }
    }
    result.push(message);
  }
  return result;
}
