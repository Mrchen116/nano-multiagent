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

export interface EventSourceListResponse {
  agent_id: string;
  node_id: string;
  node_online: boolean;
  capabilities?: {
    gmail_oauth_configured: boolean;
  };
  sources: EventSourceView[];
}

export interface CreateEventSourceInput {
  source_type: EventSourceType;
  display_name: string;
  enabled?: boolean;
  config: Record<string, unknown>;
  secret?: Record<string, string>;
}

export interface UpdateEventSourceInput {
  display_name?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  secret_mode?: "keep" | "replace";
  secret?: Record<string, string>;
  expected_revision?: number;
}

export interface CreateEventSourceResponse {
  source: EventSourceView;
  webhook_token?: string;
}

export interface RotateWebhookTokenResponse {
  source: EventSourceView;
  webhook_token: string;
}

export interface ConfirmProposalResponse {
  proposal: ChatEventSourceProposal;
  source?: EventSourceView;
  webhook_token?: string;
  oauth_start_url?: string;
  oauth_not_configured?: boolean;
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const err = await readHttpError(response);
    throw new Error(err.detail || `${init?.method ?? "GET"} ${url} failed (${response.status})`);
  }
  return (await response.json()) as T;
}

export function listAgentEventSources(agentId: string): Promise<EventSourceListResponse> {
  return jsonRequest<EventSourceListResponse>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources`,
  );
}

export function createAgentEventSource(
  agentId: string,
  input: CreateEventSourceInput,
): Promise<CreateEventSourceResponse> {
  return jsonRequest<CreateEventSourceResponse>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function updateAgentEventSource(
  agentId: string,
  sourceId: string,
  input: UpdateEventSourceInput,
): Promise<{ source: EventSourceView }> {
  return jsonRequest<{ source: EventSourceView }>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources/${encodeURIComponent(sourceId)}`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function deleteAgentEventSource(
  agentId: string,
  sourceId: string,
): Promise<{ deleted: true; source_id: string }> {
  return jsonRequest<{ deleted: true; source_id: string }>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources/${encodeURIComponent(sourceId)}`,
    { method: "DELETE" },
  );
}

export function rotateWebhookToken(
  agentId: string,
  sourceId: string,
): Promise<RotateWebhookTokenResponse> {
  return jsonRequest<RotateWebhookTokenResponse>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources/${encodeURIComponent(sourceId)}/rotate-token`,
    { method: "POST" },
  );
}

export function retryAgentEventSource(
  agentId: string,
  sourceId: string,
): Promise<{ ok: boolean; error?: string }> {
  return jsonRequest<{ ok: boolean; error?: string }>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources/${encodeURIComponent(sourceId)}/retry`,
    { method: "POST" },
  );
}

export function listEventSourceRecent(
  agentId: string,
  sourceId: string,
  limit = 20,
): Promise<{ source_id: string; events: EventSourceRecentItem[] }> {
  return jsonRequest<{ source_id: string; events: EventSourceRecentItem[] }>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources/${encodeURIComponent(sourceId)}/recent?limit=${limit}`,
  );
}

export function startGmailOAuth(
  agentId: string,
  sourceId: string,
): Promise<{ authorize_url: string; state: string }> {
  return jsonRequest<{ authorize_url: string; state: string }>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/event-sources/${encodeURIComponent(sourceId)}/oauth/gmail/start`,
    { method: "POST" },
  );
}

export function confirmEventSourceProposal(
  proposalId: string,
): Promise<ConfirmProposalResponse> {
  return jsonRequest<ConfirmProposalResponse>(
    `/im/v1/event-source-proposals/${encodeURIComponent(proposalId)}/confirm`,
    { method: "POST" },
  );
}

export function cancelEventSourceProposal(
  proposalId: string,
): Promise<{ proposal: ChatEventSourceProposal }> {
  return jsonRequest<{ proposal: ChatEventSourceProposal }>(
    `/im/v1/event-source-proposals/${encodeURIComponent(proposalId)}/cancel`,
    { method: "POST" },
  );
}
