import { eventSecretAad } from "@nano/product-contracts/event-sources";
import type { CredentialTarget } from "@nano/product-contracts/node-secrets";
import { credentialTarget, sealSecret } from "../../node-secrets";
import { randomUuid } from "../../../random-uuid";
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

function binding({ node_id, key_id, node_epoch }: CredentialTarget) {
  return { node_id, key_id, node_epoch };
}

function sealPlugin(target: CredentialTarget, agentId: string, sourceId: string, revision: number,
                    input: CreateEventSourceInput | UpdateEventSourceInput) {
  const { display_name, enabled, secret, config } = input;
  if (!display_name || !secret || !config || Object.entries(secret).some(([k, v]) => k.length > 128 || v.length > 8192)) {
    throw new Error("Invalid event source credential");
  }
  const aad = eventSecretAad({
    node_id: target.node_id, owner_id: target.owner_id, agent_id: agentId,
    source_id: sourceId, source_type: "local_plugin", secret_revision: revision,
  }, target.key_id, config);
  return {
    display_name, enabled, config, ...binding(target), secret_revision: revision,
    envelope: sealSecret(target.public_key, "event-source", secret, aad),
  };
}

export async function createAgentEventSource(
  agentId: string,
  input: CreateEventSourceInput,
  draft?: { nodeId: string; sourceId?: string },
): Promise<CreateEventSourceResponse> {
  if (input.secret && Object.keys(input.secret).length) {
    if (input.source_type !== "local_plugin" || !draft?.nodeId) throw new Error("Refresh event source settings");
    const target = await credentialTarget(draft.nodeId, "event-source");
    if (target) {
      const source_id = draft.sourceId ??= randomUuid();
      const body = { ...sealPlugin(target, agentId, source_id, 1, input), source_id, source_type: input.source_type };
      return jsonRequest(eventHttp.createSealed.request({params: {agent_id: agentId}, body}));
    }
  }
  return jsonRequest(eventHttp.create.request({params: {agent_id: agentId}, body: input}));
}

export async function updateAgentEventSource(
  agentId: string,
  sourceId: string,
  input: UpdateEventSourceInput,
  existing?: EventSourceView,
): Promise<{ source: EventSourceView }> {
  const params = {agent_id: agentId, source_id: sourceId};
  if (input.secret && Object.keys(input.secret).length) {
    if (!existing || existing.source_id !== sourceId || existing.agent_id !== agentId || existing.source_type !== "local_plugin"
      || input.expected_revision !== existing.source_revision) throw new Error("Refresh event source settings");
    const target = await credentialTarget(existing.node_id, "event-source");
    if (target) {
      const body = { ...sealPlugin(target, agentId, sourceId, existing.secret_revision + 1, input), expected_revision: existing.source_revision };
      return jsonRequest(eventHttp.updateSealed.request({params, body}));
    }
  }
  return jsonRequest(eventHttp.update.request({params, body: input}));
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

export async function startGmailOAuth(
  agentId: string,
  sourceId: string,
): Promise<{ authorize_url: string; state: string }> {
  const params = {agent_id: agentId, source_id: sourceId};
  const list = await listAgentEventSources(agentId);
  if (!list.node_online || !list.sources.some(s => s.source_id === sourceId && s.source_type === "gmail")) throw new Error("Refresh Gmail settings");
  const target = await credentialTarget(list.node_id, "gmail");
  if (target) return jsonRequest(eventHttp.oauthStartSealed.request({params, body: binding(target)}));
  return jsonRequest(eventHttp.oauthStart.request({params, body: {}}));
}

export async function confirmEventSourceProposal(
  proposal: ChatEventSourceProposal,
): Promise<ConfirmProposalResponse> {
  const params = {proposal_id: proposal.proposal_id};
  if (proposal.source_type === "gmail" && proposal.action === "create") {
    const list = await listAgentEventSources(proposal.agent_id);
    if (!list.node_online) throw new Error("Reconnect the node to authorize Gmail");
    const target = await credentialTarget(list.node_id, "gmail");
    if (target) return jsonRequest(eventHttp.confirmSealed.request({params, body: binding(target)}));
  }
  return jsonRequest(eventHttp.confirm.request({params, body: {}}));
}

export function cancelEventSourceProposal(
  proposalId: string,
): Promise<{ proposal: ChatEventSourceProposal }> {
  return jsonRequest(eventHttp.cancel.request({params: {proposal_id: proposalId}, body: {}}));
}
