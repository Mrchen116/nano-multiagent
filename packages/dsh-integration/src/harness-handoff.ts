import type { Context } from '@deepseek-ai/cordis';
import { parsePatch } from '@deepseek-ai/dsh-fs-patch';
import { freezeMessage, MessageId } from '@deepseek-ai/dsh-llm';
import { SessionId, TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN, type SessionEvent } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-token-meter';
import { HANDOFF_TOOL_DESCRIPTION, handoffEventPage, type RuntimeEvent } from '@nano/product-contracts';
import type { ControlInput, ControlResult } from '@nano/product-contracts/runtime-rpc';
import type { ChatScope } from './chat-scope.js';
import type { SessionBinding } from './index.js';
import { isPrincipalSource, scopedChatEvents } from './input-source.js';
import { RpcError, type RpcPeer } from './rpc.js';

/** The root owns this reader. Explicit forks retain a matching declaration with no product access. */
export function registerHandoffTool(ctx: Context) {
  ctx.tools.register({
    name: 'read_handoff',
    description: HANDOFF_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      maxProperties: 1,
      properties: { target: { type: 'string' }, ref: { type: 'string' }, cursor: { type: 'string' } },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
    execute: async (args, exec) => {
      if (exec.agent?.session.header.origin === 'subagent' || exec.parent)
        throw new Error('Only direct root calls can read earlier work');
      return (await ctx.nanoProduct.call('read_handoff', args, exec)) as Record<string, unknown>;
    },
  });
}

/** Prepare only the live root inputs which survived all admission hooks. */
export function installHandoff(
  ctx: Context,
  peer: RpcPeer,
  bindings: Map<string, SessionBinding>,
  scope: ChatScope,
) {
  const confirm = async (agentId: string, sessionId: string, token: string) => {
    await peer.request('product.handoff.commit', { agentId, sessionId, token }, { timeoutMs: 2_000 });
  };
  ctx.on(
    'agent/pre-step',
    async ({ agent, modelSelection, signal }, next) => {
      const decision = await next();
      const binding = bindings.get(agent.id);
      if (decision.kind !== 'enter' || !binding?.hasHandoff || agent.session.header.origin === 'subagent')
        return decision;
      const { agentId, sessionId } = binding;
      const trigger = decision.messages.filter(
        ({ source }) => isPrincipalSource(source) || (source.kind === 'nano-system' && source.channel === 'inbox'),
      );
      if (!trigger.length) return decision;
      const valid = scope.handoffGuard(agentId);
      if (!valid()) return decision;
      try {
        const parts = decision.messages.flatMap((message) => message.content);
        const model = await ctx.llm.resolveModelInfo(modelSelection.provider, modelSelection.model, signal);
        const prepared = (await peer.request(
          'product.handoff.prepare',
          {
            agentId,
            sessionId,
            inputIds: trigger.flatMap((m) => [
              ...((m.source as { coalescedInboxIds?: string[] }).coalescedInboxIds ?? []),
              m.id,
            ]),
            currentBytes: parts.reduce(
              (size, part) => size + (part.type === 'text' ? Buffer.byteLength(part.text) : 0),
              0,
            ),
            images: parts.filter((part) => part.type === 'image').length,
            files: parts.filter((part) => part.type === 'file').length,
            windowTokens: model.context?.contextWindow,
            usedTokens: ctx.get('tokenMeter')?.measure(agent.session).totalTokens,
          },
          { timeoutMs: 2_000 },
        )) as ControlResult<'product.handoff.prepare'>;
        const { content, token } = prepared;
        if (!prepared.managed || !content || !token || !valid() || signal.aborted) return decision;
        const previous = agent.session
          .snapshotEvents()
          .findLast(
            (event) =>
              event.type === 'user/message' &&
              event.data.source.kind === 'nano-system' &&
              event.data.source.channel === 'harness-handoff' &&
              event.data.source.messageId === token &&
              agent.session.isOwnSeq(event.seq),
          );
        const id = MessageId('nano-handoff:' + token + ':' + trigger[0]!.id);
        if (previous?.type === 'user/message') {
          const prior = previous.data.id;
          if (await scope.delivered(sessionId, prior)) {
            await confirm(agentId, sessionId, token);
            return decision;
          }
          // A withdrawn undelivered copy cannot consume the next independent request.
          if (prior === id || scope.pendingHandoff(sessionId, prior) || !valid() || signal.aborted)
            return decision;
        }
        const message = freezeMessage({
          id,
          role: 'user' as const,
          content: [{ type: 'text', text: content }],
          source: { kind: 'nano-system', channel: 'harness-handoff', actorId: agentId, messageId: token },
        });
        scope.trackHandoff({ sessionId, inputId: id }, valid, async () => {
          if (await ctx.sessions.flush(agent.session)) await confirm(agentId, sessionId, token);
        });
        const messages = decision.messages.slice();
        messages.splice(messages.indexOf(trigger[0]!), 0, message);
        return { ...decision, messages };
      } catch {
        // A missing retired partition or lost receipt must not withhold the new request.
        signal.throwIfAborted();
        return decision;
      }
    },
    { prepend: true },
  );
}

const mixedSources = new Set(['read_messages', 'search_messages', 'conversations', 'read_handoff']);
const commands = new Set(['bash', 'pwsh']);
const edits = new Set(['write', 'edit', 'apply_patch']);

/** Export own source identifiers and recognized action fields, never old prompts or reasoning. */
function handoffEvents(events: readonly SessionEvent[]): RuntimeEvent[] {
  const result: RuntimeEvent[] = [];
  const calls = new Map<string, string>();
  // The source marker may lie outside the requested page. Keep topic checks independent of pagination.
  const mixed = new Set(
    events.flatMap((event) =>
      event.type === 'tool/call' && mixedSources.has(event.data.name) ? [event.data.turn] : [],
    ),
  );
  let turn: number | undefined;
  for (const event of scopedChatEvents(events)) {
    const { type, seq, time } = event;
    const add = (data: Record<string, unknown>) => result.push({ type, seq, time, data });
    if (type === 'turn/start' || type === 'turn/end') {
      turn = event.data.turn;
      add({ turn });
      calls.clear();
    } else if (event.type === 'user/message') {
      const { id, source } = event.data;
      if (isPrincipalSource(source) || (source.kind === 'nano-system' && source.channel === 'inbox'))
        add({ id, turn });
    } else if (event.type === 'assistant/message') {
      if (mixed.has(event.data.turn)) continue;
      const content = event.data.message.content.filter((part) => part.type === 'text');
      if (content.length && !event.data.interrupted) add({ turn: event.data.turn, message: { content } });
    } else if (event.type === 'tool/call') {
      const { name, callId, turn } = event.data;
      if (mixedSources.has(name)) {
        // The host uses only this marker to exclude mixed-source turns from future handoffs.
        add({ turn, name, callId });
        continue;
      }
      if (name !== 'inbox' && (mixed.has(turn) || (!commands.has(name) && !edits.has(name)))) continue;
      calls.set(callId, name);
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(event.data.arguments) ?? {};
      } catch {
        /* Failed native parse has no validated arguments. */
      }
      if (name === 'apply_patch' && typeof args.input === 'string') {
        try {
          const changes = parsePatch(args.input).flatMap((op) =>
            op.kind === 'update' && op.moveTo ? [{ path: op.path }, { path: op.moveTo }] : [{ path: op.path }],
          );
          add({ turn, name, callId, arguments: { changes } });
        } catch {
          /* Unparseable patches have no trustworthy targets. */
        }
        continue;
      }
      const allowed = commands.has(name)
        ? ['command']
        : edits.has(name)
          ? ['path', 'file_path']
          : ['target', 'action'];
      add({
        turn,
        callId,
        name: name === 'pwsh' ? 'shell' : name,
        arguments: Object.fromEntries(
          allowed.filter((key) => typeof args[key] === 'string').map((key) => [key, args[key]]),
        ),
      });
    } else if (event.type === 'tool/result') {
      const { message, turn, error } = event.data;
      const name = calls.get(message.toolCallId);
      if (!name) continue;
      const synthetic =
        error &&
        [TOOL_OUTCOME_UNKNOWN, TOOL_NOT_STARTED, 'ABORTED', 'ABORTED_BEFORE_DISPATCH'].includes(error.code);
      const content =
        !synthetic && commands.has(name) ? message.content.filter((part) => part.type === 'text') : [];
      add({
        turn,
        handoff_terminal: synthetic ? 'synthetic' : commands.has(name) ? 'command' : 'result',
        reason_code: error?.code === 'APPROVAL_REJECTED' ? 'denied' : error?.code,
        message: { toolCallId: message.toolCallId, isError: message.isError, content },
      });
    }
  }
  return result;
}

/** The Node owns retired-link authorization. Observation never mounts or resumes the historical Agent. */
export async function readHandoff(
  ctx: Context,
  input: ControlInput<'session.handoff.read'>,
  binding: SessionBinding | undefined,
  present: (sessionId: string, event: SessionEvent) => Promise<SessionEvent>,
) {
  const { agentId, sessionId } = input;
  using cut = await ctx.sessionQuery.observeSession(SessionId(sessionId), { projectionMode: 'none' });
  const preset = cut.header.agentPreset;
  if (
    cut.header.id !== sessionId ||
    cut.header.origin === 'subagent' ||
    !preset?.startsWith('nano:' + agentId + ':') ||
    (binding &&
      (binding.agentId !== agentId ||
        preset !== 'nano:' + agentId + ':' + binding.revision ||
        binding.cwd !== cut.header.cwd))
  )
    throw new RpcError(-32004, 'Handoff history unavailable');
  const events = handoffEvents(cut.events.slice(cut.inheritedEventCount));
  // Fetch only the command sidecars needed for this page, before accounting for the byte cap.
  let remaining = input.detailSeq === undefined ? input.limit : 1;
  for (let i = events.length - 1; i >= 0 && remaining > 0; i--) {
    const record = events[i]!;
    if(input.resultFor && (record.type!=='tool/result' ||
      (record.data.message as {toolCallId?:string})?.toolCallId!==input.resultFor))continue;
    if (
      input.detailSeq !== undefined ? record.seq !== input.detailSeq : record.seq >= (input.beforeSeq ?? Infinity)
    )
      continue;
    remaining--;
    if (record.data.handoff_terminal !== 'command') continue;
    const projected = await present(sessionId, cut.events[record.seq]!);
    const code = (projected.data as { nanoToolView?: { commandExitCode?: number | null } }).nanoToolView
      ?.commandExitCode;
    if (typeof code === 'number') {
      record.data.exit_code = code;
      record.data.handoff_terminal = 'result';
    } else record.data.handoff_terminal = 'synthetic';
  }
  return handoffEventPage(events, input);
}
