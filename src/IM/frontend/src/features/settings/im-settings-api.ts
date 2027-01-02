import { credentialTarget, submission } from '../node-secrets';
import { mediaHttp } from '@nano/product-contracts/im-media-http';
import { settingsHttp, nodeUpdateHttp } from '@nano/product-contracts/im-settings-http';
import { controlHttp } from '@nano/product-contracts/im-control-http';
import { onboardingHttp } from '@nano/product-contracts/im-onboarding-http';
import type {
  DesktopBrowserActionInput,
  DesktopBrowserActionResponse,
} from "@nano/product-contracts/desktop-local";
import { authFetch } from "../auth/auth-fetch";
import { readHttpError } from "../auth/http-error";

export interface NodeUpdateView {
  installation: 'managed' | 'legacy' | 'source';
  current: {version: string; platform?: string} | null;
  target: {version: string; sha256: string; release_notes?: string} | null;
  available: boolean;
  reason: string;
  operation: {id: string; state: string; cancel_requested: boolean; relay_gated: boolean; request_id: string} | null;
  install_command: string;
}

export interface NodeSettingsProfile {
  node_id: string;
  owner_id: string;
  node_name: string;
  status: "online" | "offline" | "degraded" | string;
  last_heartbeat_at: string;
  agent_count: number;
  version: string;
  relay_enabled: boolean;
  reporting_enabled: boolean;
  alias: string | null;
  last_error: string | null;
  update?: NodeUpdateView;
}

export interface AccountProfile {
  id: string;
  user_id: string;
  username: string;
  signature?: string;
  display_name: string;
  avatar_version?: string | null;
  owner_id: string;
  owned_node_ids: string[];
  default_entry_node_id: string | null;
  locale: string;
  created_at: string;
}

export interface UpdateAccountInput {
  signature?: string;
  display_name: string;
  default_entry_node_id: string | null;
  locale?: string;
}

export interface PolicyProfile {
  default_model: string;
  max_turn_per_run: number;
  max_attachment_size_mb: number;
  retention_days: number;
  audit_level: "off" | "basic" | "strict";
  rate_limit_per_min: number;
}

export class SettingsRequestError extends Error {
  status: number;
  detail: string;
  code?: string;

  constructor(input: { status: number; detail: string; method: string; path: string; code?: string }) {
    super(`${input.method} ${input.path} failed: ${input.status} (${input.detail})`);
    this.name = "SettingsRequestError";
    this.status = input.status;
    this.detail = input.detail;
    this.code = input.code;
  }
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await authFetch(path, init);
  if (!response.ok) {
    const method = init?.method ?? "GET";
    let detail = response.statusText || "request failed";
    let code: string | undefined;
    const rawBody = await response.text();
    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody) as {
          detail?: string | { code?: string; message?: string };
        };
        if (typeof parsed.detail === "string" && parsed.detail.length > 0) {
          detail = parsed.detail;
        } else if (parsed.detail && typeof parsed.detail === "object") {
          code = typeof parsed.detail.code === "string" ? parsed.detail.code : undefined;
          detail =
            typeof parsed.detail.message === "string" && parsed.detail.message.length > 0
              ? parsed.detail.message
              : rawBody;
        } else {
          detail = rawBody;
        }
      } catch {
        detail = rawBody;
      }
    }
    throw new SettingsRequestError({ status: response.status, detail, method, path, code });
  }
  return response.json() as Promise<unknown>;
}

async function sendSettings<T>(request: { path:string; init:RequestInit; decode(value:unknown):T }): Promise<T> {
  return request.decode(await requestJson(request.path,request.init));
}

export class NodeBrowserRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string | null) {
    super(message);
    this.name = "NodeBrowserRequestError";
    this.status = status;
    this.code = code ?? undefined;
  }
}

export async function manageNodeBrowser(
  nodeId: string,
  input: DesktopBrowserActionInput,
): Promise<DesktopBrowserActionResponse> {
  const target=input.action==='pair' ? await credentialTarget(nodeId,'browser') : null;
  const params={node_id:nodeId};
  const request = target && input.action==='pair' ? (() => {
    const {token,...fields}=input;
    return onboardingHttp.sealedBrowser.request({params,body:{input:fields,submission:submission(target,'browser',fields,{token})}});
  })() : onboardingHttp.browser.request({params, body: input});
  const response = await authFetch(request.path, request.init);
  if (!response.ok) {
    const err = await readHttpError(response);
    throw new NodeBrowserRequestError(response.status, err.detail, err.code);
  }
  return request.decode(await response.json());
}

export async function listNodes(signal?: AbortSignal) {
  const request = controlHttp.nodes.request({});
  return sendSettings({...request, init: {...request.init, signal}});
}

export function startNodeUpdate(nodeId: string, input: {request_id: string; version: string; sha256: string}) {
  return sendSettings(nodeUpdateHttp.begin.request({params:{node_id:nodeId},body:input}));
}
export function cancelNodeUpdate(nodeId: string, operationId: string) {
  return sendSettings(nodeUpdateHttp.cancel.request({params:{node_id:nodeId},body:{operation_id:operationId}}));
}

export async function updateNode(nodeId: string, patch: Pick<NodeSettingsProfile, "alias" | "relay_enabled" | "reporting_enabled">) {
  return sendSettings(settingsHttp.nodeConfig.request({params:{node_id:nodeId},body:patch}));
}

export async function getAccount() {
  return sendSettings(settingsHttp.account.request({}));
}

export async function updateAccount(next: UpdateAccountInput) {
  return sendSettings(settingsHttp.updateAccount.request({body:next}));
}

export async function uploadAccountAvatar(blob: Blob): Promise<AccountProfile> {
  const request = mediaHttp.setAvatar.request({body:blob, contentType:blob.type || 'image/webp'});
  return sendSettings(request);
}

export async function deleteAccountAvatar(): Promise<AccountProfile> {
  const request = mediaHttp.deleteAvatar.request({});
  return sendSettings(request);
}

export async function getPolicies() {
  return sendSettings(settingsHttp.policies.request({}));
}

export async function updatePolicies(next: PolicyProfile) {
  return sendSettings(settingsHttp.updatePolicies.request({body:next}));
}
