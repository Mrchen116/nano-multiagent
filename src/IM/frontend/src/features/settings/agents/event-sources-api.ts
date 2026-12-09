import { eventHttp } from "@nano/product-contracts/im-event-source-http";
import type {
  ChatEventSourceProposal,
  EventDeliveryMode,
  EventSourceRecentItem,
  EventSourceType,
  EventSourceView,
} from "@nano/product-contracts";
import { authFetch } from "../../auth/auth-fetch";
import { readHttpError } from "../../auth/http-error";

export type {
  ChatEventSourceProposal,
  EventDeliveryMode,
  EventSourceRecentItem,
  EventSourceType,
  EventSourceView,
};

export type EventSourceListResponse = ReturnType<typeof eventHttp.list.response.parse>;
export type CreateEventSourceInput = Parameters<typeof eventHttp.create.request>[0]["body"];
export type UpdateEventSourceInput = Parameters<typeof eventHttp.update.request>[0]["body"];
export type CreateEventSourceResponse = ReturnType<typeof eventHttp.create.response.parse>;
export type RotateWebhookTokenResponse = ReturnType<typeof eventHttp.rotate.response.parse>;
export type ConfirmProposalResponse = ReturnType<typeof eventHttp.confirm.response.parse>;

async function jsonRequest<T>(request: {path: string; init: RequestInit; decode(value: unknown): T}): Promise<T> {
  const response = await authFetch(request.path, request.init);
  if (!response.ok) {
    const err = await readHttpError(response);
    throw new Error(err.detail || `${request.init.method} ${request.path} failed (${response.status})`);
  }
  return request.decode(await response.json());
}

export function listAgentEventSources(agentId: string): Promise<EventSourceListResponse> {
  return jsonRequest(eventHttp.list.request({params: {agent_id: agentId}}));
}

export function createAgentEventSource(
  agentId: string,
  input: CreateEventSourceInput,
): Promise<CreateEventSourceResponse> {
  return jsonRequest(eventHttp.create.request({params: {agent_id: agentId}, body: input}));
}

export function updateAgentEventSource(
  agentId: string,
  sourceId: string,
  input: UpdateEventSourceInput,
): Promise<{ source: EventSourceView }> {
  return jsonRequest(eventHttp.update.request({params: {agent_id: agentId, source_id: sourceId}, body: input}));
}

export function deleteAgentEventSource(
  agentId: string,
  sourceId: string,
): Promise<{ deleted: true; source_id: string }> {
  return jsonRequest(eventHttp.remove.request({params: {agent_id: agentId, source_id: sourceId}}));
}

export function rotateWebhookToken(
  agentId: string,
  sourceId: string,
): Promise<RotateWebhookTokenResponse> {
  return jsonRequest(eventHttp.rotate.request({params: {agent_id: agentId, source_id: sourceId}, body: {}}));
}

export function retryAgentEventSource(
  agentId: string,
  sourceId: string,
): Promise<{ ok: boolean; error?: string }> {
  return jsonRequest(eventHttp.retry.request({params: {agent_id: agentId, source_id: sourceId}, body: {}}));
}

export function listEventSourceRecent(
  agentId: string,
  sourceId: string,
  limit = 20,
): Promise<{ source_id: string; events: EventSourceRecentItem[] }> {
  return jsonRequest(eventHttp.recent.request({params: {agent_id: agentId, source_id: sourceId}, query: {limit}}));
}

export function startGmailOAuth(
  agentId: string,
  sourceId: string,
): Promise<{ authorize_url: string; state: string }> {
  return jsonRequest(eventHttp.oauthStart.request({params: {agent_id: agentId, source_id: sourceId}, body: {}}));
}

export function confirmEventSourceProposal(
  proposalId: string,
): Promise<ConfirmProposalResponse> {
  return jsonRequest(eventHttp.confirm.request({params: {proposal_id: proposalId}, body: {}}));
}

export function cancelEventSourceProposal(
  proposalId: string,
): Promise<{ proposal: ChatEventSourceProposal }> {
  return jsonRequest(eventHttp.cancel.request({params: {proposal_id: proposalId}, body: {}}));
}
