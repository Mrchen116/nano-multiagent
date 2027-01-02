import { isLegacyPermissionFallbackContent, normalizePermissionDecision } from "@nano/product-contracts/permission-presentation";
import type { Message } from "../chat-types";
import type { ReadingItem } from "../reading-timeline";
import { shouldGroupWithPreviousMessage } from "./message-grouping";

/** A standalone approval replaces only the generated preview, never accompanying prose or a process panel. */
export function isStandaloneApproval(message: Message): boolean {
  const requests = message.permission_requests;
  if (message.sender.type !== "agent" || !requests?.length) return false;
  const summary = message.process_summary;
  return !message.tool_calls?.length && !message.thinking?.length && !message.background_returns?.length &&
    !message.reply_process?.length && !summary?.tool_count && !summary?.thinking_count && !summary?.background_return_count &&
    !Object.values(summary?.reply_process_counts ?? {}).some(count => count > 0) &&
    !message.attachments?.length && !message.interactive && !message.task_cards?.length &&
    isLegacyPermissionFallbackContent(message.content, requests);
}

function dispatchWorker(message: Message) {
  const request = message.permission_requests![0]!;
  if (!request.agent_id || !request.worker?.workerId.trim() || request.worker.isMainAgent) return;
  return request;
}

function sameDispatch(previous: Message, current: Message) {
  const left = dispatchWorker(previous);
  const right = dispatchWorker(current);
  return left && right && left.agent_id === right.agent_id && previous.conversation_id === current.conversation_id &&
    left.worker!.workerId === right.worker!.workerId && left.worker!.runtime === right.worker!.runtime &&
    left.worker!.label === right.worker!.label && shouldGroupWithPreviousMessage(
      {kind: "live", message: previous}, {kind: "live", message: current}, false,
    );
}

export interface LocalApproval {
  requestId: string;
  atTail: boolean;
  confirmed: boolean;
}

function canFold(message: Message, local: ReadonlyMap<string, LocalApproval>) {
  const request = message.permission_requests![0]!;
  return request.status === "resolved" && normalizePermissionDecision(request.decision) === "allow_once"
    && local.get(message.id)?.requestId !== request.request_id;
}

/** Index the original messages. Number the uninterrupted dispatch independently of allowed-only groups. */
export function approvalRuns(rows: ReadingItem[], times: ReadonlyMap<string, string>,
  topics: ReadonlyMap<string, unknown>, firstUnread: string | null, local: ReadonlyMap<string, LocalApproval>) {
  const runs = new Map<string, Message[]>();
  const positions = new Map<string, number>();
  const deferred = new Set<string>();
  let waitingFor: string | undefined;
  let previewSource: Message | undefined;
  let current: Message[] = [];
  for (const row of rows) {
    const m = row.type === "message" ? row.message : null;
    const previous = current.at(-1);
    const source: Message | undefined = previewSource ?? previous;
    previewSource = undefined;
    const held = source && local.get(source.id);
    const prior = source?.permission_requests?.[0];
    const clickedTail = held?.atTail && held.requestId === prior?.request_id;
    const adjacent = source && m && !times.has(m.id) && firstUnread !== m.id;
    const handingOff = adjacent && (deferred.has(source.id) || clickedTail);
    // Start the bounded wait on arrival of a successor, not on the user's click.
    if (adjacent && clickedTail && !held.confirmed && prior.status !== "resolved") waitingFor = source.id;
    // A preview can sort ahead of another already hydrated request. Carry only
    // the handoff source across it, never membership in a group of allowed actions.
    if (handingOff && !m.permission_requests?.length && m.sender.type === "agent"
      && m.sender.id === source.sender.id && /^\[(权限审批 · 等待确认|Approval · Action needed)\]/.test(m.content)) {
      deferred.add(m.id);
      previewSource = source;
      current = [];
      continue;
    }
    if (!m || m.delivery_status !== "completed" || m.permission_requests?.length !== 1 || !isStandaloneApproval(m) ||
        m.thread || topics.has(m.id) || m.reply_to || m.sticker || m.system_notice || m.interaction_reply ||
        m.pa_operation || m.credential_requests?.length || m.event_source_proposals?.length || m.token_usage) {
      current = [];
      continue;
    }
    const consecutive = adjacent && sameDispatch(source, m);
    if (consecutive) {
      if (previous) positions.set(m.id, (positions.get(previous.id) ?? 1) + 1);
      if (handingOff && m.permission_requests[0]!.status === "pending") deferred.add(m.id);
    }
    if (!previous || !consecutive || !canFold(previous, local) || !canFold(m, local)) current = [];
    current.push(m);
    runs.set(m.id, current);
  }
  return {runs, positions, deferred, waitingFor};
}
