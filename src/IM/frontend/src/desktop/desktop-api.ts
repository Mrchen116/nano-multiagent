import { desktopRequest } from '@nano/product-contracts/desktop-http';
import type {
  DesktopBrowserActionInput,
  DesktopBrowserActionResponse,
  DesktopLocalConfigInput,
  DesktopLocalInspectResponse,
  DesktopLocalOwnership,
  DesktopUpdaterDismissInput,
  DesktopUpdaterPreferencesInput,
  DesktopUpdaterSnapshot,
  DesktopWorkerProbeItem,
} from "@nano/product-contracts/desktop-local";
import { authFetch } from "../features/auth/auth-fetch";
import { useAuthStore } from "../features/auth/auth-store";
import { readHttpError } from "../features/auth/http-error";
import type { DesktopPlatformId, PendingServerSwitch } from "./desktop-context";

export interface DesktopHostContextResponse {
  im_origin: string;
  context_epoch: number;
  platform: DesktopPlatformId;
  seed_ready?: boolean;
  seed_error?: string | null;
  host_log_path?: string;
  pending_server_switch?: PendingServerSwitch | null;
  deep_link_error?: string | null;
}

export interface DesktopConnectResponse {
  ok: true;
  node_id: string;
  node_name: string;
  ready: boolean;
  ownership: DesktopLocalOwnership;
}

export type DesktopTrajectoryPrepareResponse =
  | { mode: "local"; ticket: string }
  | { mode: "remote" };

export class DesktopTransferRequiredError extends Error {
  readonly nodeName?: string;
  constructor(message: string, nodeName?: string) {
    super(message);
    this.name = "DesktopTransferRequiredError";
    this.nodeName = nodeName;
  }
}

export class DesktopApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "DesktopApiError";
    this.status = status;
    this.code = code;
  }
}

type HostRequest = {path: string; init: RequestInit};

async function hostFetchJson<T>({path, init}: HostRequest, options?: Pick<RequestInit, "cache">): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(path, {
    ...init,
    headers,
    ...options,
    credentials: "include",
  });
  if (!res.ok) {
    const err = await readHttpError(res);
    throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code);
  }
  return (await res.json()) as T;
}

async function authedDesktopJson<T>({path, init}: HostRequest): Promise<T> {
  const res = await authFetch(path, init);
  if (!res.ok) {
    const err = await readHttpError(res);
    if (res.status === 409 && (err.code === "transfer_confirmation_required" || err.detail.includes("transfer_confirmation_required"))) {
      throw new DesktopTransferRequiredError(err.detail || "Transfer confirmation required");
    }
    throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code);
  }
  return (await res.json()) as T;
}

/** Read current loopback host context (`im_origin`, `context_epoch`, `platform`). */
export function getDesktopContext(): Promise<DesktopHostContextResponse> {
  return hostFetchJson<DesktopHostContextResponse>(desktopRequest('context'));
}

/** Switch active IM server origin on the Desktop host and increment `context_epoch`. */
export function switchDesktopServer(imOrigin: string): Promise<DesktopHostContextResponse> {
  return hostFetchJson<DesktopHostContextResponse>(desktopRequest('switchServer', { im_origin: imOrigin.trim() }));
}

/** Dismiss a pending deep-link server switch or blocked deep-link error notice without switching servers. */
export function dismissPendingDesktopServerSwitch(): Promise<{ ok: boolean }> {
  return hostFetchJson<{ ok: boolean }>(desktopRequest('dismissPendingServer'));
}

/** Open an external `http(s)://` URL in the OS default browser without IM credentials. */
export async function openDesktopExternal(url: string): Promise<void> {
  await hostFetchJson<{ ok: boolean }>(desktopRequest('openExternal', { url }));
}

/** Inspect local node ownership, live status, proxy/env config, workers, and logs. */
export function inspectDesktopLocalNode(logQuery?: string): Promise<DesktopLocalInspectResponse> {
  const suffix = logQuery?.trim() ? `?log_query=${encodeURIComponent(logQuery.trim())}` : "";
  const request = desktopRequest('localInspect');
  return authedDesktopJson<DesktopLocalInspectResponse>({ ...request, path: request.path + suffix });
}

/** Probe DSH / Codex CLI / Claude Code availability against candidate `PATH`. */
export function probeDesktopWorkers(extraPath?: string): Promise<{ workers: DesktopWorkerProbeItem[] }> {
  return authedDesktopJson<{ workers: DesktopWorkerProbeItem[] }>(desktopRequest('localProbeWorkers', { extra_path: extraPath }));
}

/** Inspect, open guided setup tabs, pair, or disconnect the local daily Chrome extension. */
export function manageDesktopLocalBrowser(input: DesktopBrowserActionInput): Promise<DesktopBrowserActionResponse> {
  return authedDesktopJson<DesktopBrowserActionResponse>(desktopRequest('localBrowser', input));
}

/** Bind a fresh computer, smoothly take over a same-owner node, or confirm full-machine transfer. */
export function connectDesktopLocalNode(input?: {
  confirmTransfer?: boolean;
  nodeName?: string;
}): Promise<DesktopConnectResponse> {
  return authedDesktopJson<DesktopConnectResponse>(desktopRequest('localConnect', {
      confirm_transfer: Boolean(input?.confirmTransfer),
      ...(input?.nodeName ? { node_name: input.nodeName } : {}),
    }));
}

/** Run serialized local node lifecycle actions or non-interrupting login autostart toggle. */
export function controlDesktopLocalNode(input: {
  action: "start" | "stop" | "restart" | "autostart";
  enabled?: boolean;
}): Promise<DesktopLocalInspectResponse> {
  return authedDesktopJson<DesktopLocalInspectResponse>(desktopRequest('localLifecycle', input));
}

/** Validate, atomically persist, and restart (with automatic rollback on failure) local node config. */
export function saveDesktopLocalNodeConfig(input: DesktopLocalConfigInput): Promise<DesktopLocalInspectResponse> {
  return authedDesktopJson<DesktopLocalInspectResponse>(desktopRequest('localConfig', input));
}

/** Open or reveal a verified workspace path in Finder / Explorer. */
export function openDesktopWorkspacePath(input: {
  agent_id: string;
  path: string;
  action: "open" | "reveal";
}): Promise<{ ok: true; resolved_path: string }> {
  return authedDesktopJson<{ ok: true; resolved_path: string }>(desktopRequest('workspaceOpen', input));
}

/** Attempt local direct trajectory preparation; returns `{ mode: "remote" }` when not local. */
export function prepareDesktopLocalTrajectory(input: {
  agent_id: string;
  session_id: string;
}): Promise<DesktopTrajectoryPrepareResponse> {
  return authedDesktopJson<DesktopTrajectoryPrepareResponse>(desktopRequest('trajectoryPrepare', input));
}

async function optionalAuthDesktopJson<T>(request: HostRequest): Promise<T> {
  const {path, init} = request;
  if (useAuthStore.getState().accessToken) {
    const res = await authFetch(path, init);
    if (!res.ok) {
      const err = await readHttpError(res);
      throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code);
    }
    return (await res.json()) as T;
  }
  return hostFetchJson<T>(request);
}

/** Report active route and unsaved form dirty state to the Desktop loopback host. */
export function reportDesktopAttention(input: {
  loaded_ui_sha?: string;
  current_route: string;
  has_unsaved_form: boolean;
}): Promise<{ ok: boolean; route: string; navigate_to?: string | null }> {
  return hostFetchJson(desktopRequest('attention', input));
}

/** Read current Crewden Desktop updater state, preferences, and active bundle metadata. */
export function getDesktopUpdaterSnapshot(): Promise<DesktopUpdaterSnapshot> {
  return hostFetchJson<DesktopUpdaterSnapshot>(desktopRequest('updater'), { cache: "no-store" });
}

/** Trigger an immediate manual or post-switch Desktop update check against `im_origin`. */
export function checkDesktopUpdates(manual = true): Promise<DesktopUpdaterSnapshot> {
  return hostFetchJson<DesktopUpdaterSnapshot>(desktopRequest('updaterCheck', { manual }));
}

/** Update persistent `auto_update` ("自动保持最新") preference on the Desktop host. */
export function setDesktopAutoUpdatePreference(
  input: DesktopUpdaterPreferencesInput,
): Promise<DesktopUpdaterSnapshot> {
  return hostFetchJson<DesktopUpdaterSnapshot>(desktopRequest('updaterPreferences', input));
}

/** Apply a ready hot bundle switch (or begin downloading a native client installer). */
export function applyDesktopUpdate(): Promise<DesktopUpdaterSnapshot> {
  return optionalAuthDesktopJson<DesktopUpdaterSnapshot>(desktopRequest('updaterApply', {}));
}

/** Cancel an active download or cancel a pending task-draining node switch. */
export function cancelDesktopUpdate(): Promise<DesktopUpdaterSnapshot> {
  return optionalAuthDesktopJson<DesktopUpdaterSnapshot>(desktopRequest('updaterCancel', {}));
}

/** Re-verify SHA-256 and open/launch a downloaded Desktop platform installer (`.dmg` or `.exe`). */
export function openDesktopUpdaterInstaller(): Promise<DesktopUpdaterSnapshot> {
  return hostFetchJson<DesktopUpdaterSnapshot>(desktopRequest('updaterOpenInstaller', {}));
}

/** Dismiss the post-switch confirmation pill or collapse the floating capsule for the current target version. */
export function dismissDesktopUpdaterNotice(
  input: DesktopUpdaterDismissInput,
): Promise<DesktopUpdaterSnapshot> {
  return hostFetchJson<DesktopUpdaterSnapshot>(desktopRequest('updaterDismiss', input));
}
