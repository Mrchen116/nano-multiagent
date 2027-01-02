import {
  desktopQueryPath,
  desktopRequest,
  type DesktopCloneSoloAgentInput,
  type DesktopCloneSoloAgentResponse,
  type DesktopDisplayPreferencesInput,
  type DesktopDisplayPreferencesReply,
  type DesktopDisplayZoomAction,
  type DesktopNotificationPopupMode,
  type DesktopNotificationPreferencesInput,
  type DesktopNotificationPreferencesReply,
  type DesktopHistoryWrite,
  type DesktopImportSoloModelsInput,
  type DesktopImportSoloModelsResponse,
  type DesktopManageWorkspaceInput,
  type DesktopNetworkProxyAuthRequiredSummary,
  type DesktopNetworkProxyEffectiveSummary,
  type DesktopNetworkProxyMode,
  type DesktopNetworkProxyProtocol,
  type DesktopNetworkProxySnapshot,
  type DesktopNetworkProxyUpdateInput,
  type DesktopReply,
  type DesktopSidebarAudioItem,
  type DesktopSidebarBounds,
  type DesktopSidebarBrowserActionKind,
  type DesktopSidebarConversationTabs,
  type DesktopSidebarLinkOpenMode,
  type DesktopSidebarPersistedTab,
  type DesktopSidebarPreferences,
  type DesktopSidebarRecentEntry,
  type DesktopSidebarSearchEngine,
  type DesktopSoloBridgeAgentSummary,
  type DesktopSoloBridgeAssets,
  type DesktopSoloBridgeModelService,
  type DesktopSoloDockerExportInput,
  type DesktopSoloDockerExportResponse,
  type DesktopSoloNetworkStatus,
  type DesktopSoloNetworkUpdateInput,
  type DesktopSoloStartupPhase,
  type DesktopWorkspaceFileMetaResponse,
  type DesktopWorkspaceItem,
  type DesktopWorkspacesSnapshot,
} from "@nano/product-contracts/desktop-http";
import type {
  DesktopBrowserActionInput,
  DesktopLocalConfigInput,
  DesktopUpdaterDismissInput,
  DesktopUpdaterPreferencesInput,
} from "@nano/product-contracts/desktop-local";
import { authFetch } from "../features/auth/auth-fetch";
import { useAuthStore } from "../features/auth/auth-store";
import { readHttpError } from "../features/auth/http-error";

export type DesktopHostContextResponse = DesktopReply<'context'>;
export type DesktopPickDirectoryReply = DesktopReply<'workspacePickDirectory'>;
export type DesktopConnectResponse = DesktopReply<'localConnect'>;
export type DesktopTrajectoryPrepareResponse = DesktopReply<'trajectoryPrepare'>;
export type DesktopWorkPrepareResponse = DesktopReply<'workPrepare'>;
export type DesktopSidebarBootstrapResponse = DesktopReply<'sidebarBootstrap'>;
export type DesktopSidebarPreferencesResponse = DesktopReply<'sidebarUpdatePrefs'>;
export type DesktopSidebarBrowserOpenResponse = DesktopReply<'sidebarBrowserOpen'>;
export type DesktopSidebarBrowserActionResponse = DesktopReply<'sidebarBrowserAction'>;
export type DesktopSidebarBrowserSnapshotResponse = DesktopReply<'sidebarBrowserSnapshot'>;
export type DesktopSidebarTerminalCreateResponse = DesktopReply<'sidebarTerminalCreate'>;
export type DesktopSidebarTerminalStatusResponse = DesktopReply<'sidebarTerminalStatus'>;
export type {
  DesktopCloneSoloAgentInput,
  DesktopCloneSoloAgentResponse,
  DesktopDisplayPreferencesInput,
  DesktopDisplayPreferencesReply,
  DesktopDisplayZoomAction,
  DesktopNotificationPopupMode,
  DesktopNotificationPreferencesInput,
  DesktopNotificationPreferencesReply,
  DesktopImportSoloModelsInput,
  DesktopImportSoloModelsResponse,
  DesktopManageWorkspaceInput,
  DesktopNetworkProxyAuthRequiredSummary,
  DesktopNetworkProxyEffectiveSummary,
  DesktopNetworkProxyMode,
  DesktopNetworkProxyProtocol,
  DesktopNetworkProxySnapshot,
  DesktopNetworkProxyUpdateInput,
  DesktopSidebarAudioItem,
  DesktopSidebarBounds,
  DesktopSidebarBrowserActionKind,
  DesktopSidebarConversationTabs,
  DesktopSidebarLinkOpenMode,
  DesktopSidebarPersistedTab,
  DesktopSidebarPreferences,
  DesktopSidebarRecentEntry,
  DesktopSidebarSearchEngine,
  DesktopSoloBridgeAgentSummary,
  DesktopSoloBridgeAssets,
  DesktopSoloBridgeModelService,
  DesktopSoloDockerExportInput,
  DesktopSoloDockerExportResponse,
  DesktopSoloNetworkStatus,
  DesktopSoloNetworkUpdateInput,
  DesktopSoloStartupPhase,
  DesktopWorkspaceFileMetaResponse,
  DesktopWorkspaceItem,
  DesktopWorkspacesSnapshot,
};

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

type HostRequest<Result> = {path: string; init: RequestInit; response: {parse(value: unknown): Result}};

export async function hostFetchJson<Result>({path, init, response}: HostRequest<Result>, options?: Pick<RequestInit, "cache" | "keepalive">): Promise<Result> {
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
    throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code ?? undefined);
  }
  return response.parse(await res.json());
}

export async function authedDesktopJson<Result>(
  {path, init, response}: HostRequest<Result>,
  signal?: AbortSignal,
): Promise<Result> {
  const res = await authFetch(path, signal ? { ...init, signal } : init);
  if (!res.ok) {
    const err = await readHttpError(res);
    if (res.status === 409 && (err.code === "transfer_confirmation_required" || err.detail.includes("transfer_confirmation_required"))) {
      throw new DesktopTransferRequiredError(err.detail || "Transfer confirmation required");
    }
    throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code ?? undefined);
  }
  return response.parse(await res.json());
}

import { getDesktopBootContext, updateDesktopBootContext } from "./desktop-context";
import {
  buildLocalInspectQuery,
  type InspectDesktopLocalNodeOptions,
  type ScopedDesktopLocalInspect,
} from "./desktop-local-inspect";
export {
  DETAIL_LOCAL_INSPECT_OPTIONS,
  LOGS_ONLY_LOCAL_INSPECT_OPTIONS,
  mergeDesktopLocalInspect,
  STATUS_ONLY_LOCAL_INSPECT_OPTIONS,
  type InspectDesktopLocalNodeOptions,
  type ScopedDesktopLocalInspect,
} from "./desktop-local-inspect";

/** Read current loopback host context (`im_origin`, `context_epoch`, `workspace_mode`, `storage_key`, `platform`). */
export function getDesktopContext(): Promise<DesktopHostContextResponse> {
  return hostFetchJson(desktopRequest('context'), { cache: 'no-store' });
}

/** Read machine-wide Desktop network proxy settings, live OS observation, effective route, and pending 407 auth prompt. */
export function getDesktopNetworkProxy(): Promise<DesktopNetworkProxySnapshot> {
  return hostFetchJson(desktopRequest('networkProxy'), { cache: 'no-store' });
}

/** Update machine-wide Desktop network proxy mode/manual config/system-proxy credentials and hot-apply immediately. */
export function updateDesktopNetworkProxy(
  input: DesktopNetworkProxyUpdateInput,
): Promise<DesktopNetworkProxySnapshot> {
  return hostFetchJson(desktopRequest('updateNetworkProxy', input));
}

export type SwitchDesktopWorkspaceInput =
  | string
  | { mode: "solo" }
  | { mode?: "remote"; im_origin: string };

/** Switch active workspace mode or IM server origin on the Desktop host and increment `context_epoch`. */
export function switchDesktopServer(target: SwitchDesktopWorkspaceInput): Promise<DesktopHostContextResponse> {
  const payload =
    typeof target === "string"
      ? { mode: "remote" as const, im_origin: target.trim() }
      : target.mode === "solo"
        ? { mode: "solo" as const }
        : { mode: "remote" as const, im_origin: target.im_origin.trim() };
  return hostFetchJson(desktopRequest('switchServer', payload));
}

/** Switch Crewden Desktop back to the local zero-login Solo workspace (`storage_key = "solo://local"`). */
export function switchDesktopToSolo(): Promise<DesktopHostContextResponse> {
  return switchDesktopServer({ mode: "solo" });
}

/** Retry local Solo IM + Node startup after a diagnostic failure without leaving Solo mode. */
export function retryDesktopSoloStartup(): Promise<DesktopHostContextResponse> {
  return hostFetchJson(desktopRequest('soloRetry'));
}

/** Read local Solo workspace LAN & Tailscale HTTPS exposure status from the Desktop host. */
export function getDesktopSoloNetwork(): Promise<DesktopSoloNetworkStatus> {
  return hostFetchJson(desktopRequest('soloNetwork'));
}

/** Toggle local Solo workspace LAN listening or `tailscale serve` HTTPS exposure on the Desktop host. */
export function updateDesktopSoloNetwork(input: DesktopSoloNetworkUpdateInput): Promise<DesktopSoloNetworkStatus> {
  return hostFetchJson(desktopRequest('updateSoloNetwork', input));
}

/** List all saved workspaces (`本机团队` + saved Crews) with live session and local node status. */
export function getDesktopWorkspaces(): Promise<DesktopWorkspacesSnapshot> {
  return hostFetchJson(desktopRequest("workspaces"), { cache: "no-store" });
}

/** Toggle background node keep-alive, or remove a non-active remote workspace from this machine. */
export function manageDesktopWorkspaces(
  input: DesktopManageWorkspaceInput,
): Promise<DesktopWorkspacesSnapshot> {
  return hostFetchJson(desktopRequest("manageWorkspaces", input));
}

/** Export a ready-to-run 7x24 Docker migration archive (`.tar.gz`) from the local Solo workspace database and uploads. */
export function exportDesktopSoloDockerArchive(
  input: DesktopSoloDockerExportInput,
): Promise<DesktopSoloDockerExportResponse> {
  return hostFetchJson(desktopRequest("soloDockerExport", input));
}

/** Reveal an exported Solo Docker migration `.tar.gz` archive inside Finder / Explorer. */
export function revealDesktopSoloDockerArchive(
  fileName: string,
): Promise<{ ok: true }> {
  return hostFetchJson(
    desktopRequest("soloDockerExportReveal", { file_name: fileName }),
  );
}

/** Inspect desensitized Solo model services and ordinary digital employees available to import into the active Crew. */
export function getDesktopSoloBridgeAssets(): Promise<DesktopSoloBridgeAssets> {
  return authedDesktopJson(desktopRequest("localSoloAssets"));
}

/** Import selected (or all credential-ready) Solo model services into the active Crew's local node without exposing raw keys. */
export function importDesktopSoloModels(
  input?: DesktopImportSoloModelsInput,
): Promise<DesktopImportSoloModelsResponse> {
  return authedDesktopJson(
    input ? desktopRequest("localImportSoloModels", input) : desktopRequest("localImportSoloModels"),
  );
}

/** Clone an ordinary digital employee from Solo into the active Crew's local node. */
export function cloneDesktopSoloAgent(
  input: DesktopCloneSoloAgentInput,
): Promise<DesktopCloneSoloAgentResponse> {
  return authedDesktopJson(desktopRequest("localCloneSoloAgent", input));
}

/** Synchronize in-memory auth state and `window.__CREWDEN_DESKTOP__` after a workspace switch without revoking preserved sessions. */
export function applyDesktopWorkspaceSwitchContext(updated: DesktopHostContextResponse): void {
  useAuthStore.getState().clear({ preservePersistence: true });
  updateDesktopBootContext({
    imOrigin: updated.im_origin,
    contextEpoch: updated.context_epoch,
    pendingServerSwitch: updated.pending_server_switch ?? null,
    deepLinkError: updated.deep_link_error ?? null,
    hasStoredSession: undefined,
    cachedUser: null,
    workspaceMode: updated.workspace_mode,
    storageKey: updated.storage_key,
    soloAvailable: updated.solo_available,
    soloStartupState: updated.solo_startup_state,
    soloStartupError: updated.solo_startup_error ?? null,
    lastRemoteImOrigin: updated.last_remote_im_origin ?? null,
  });
}

/** Dismiss a pending deep-link server switch or blocked deep-link error notice without switching servers. */
export function dismissPendingDesktopServerSwitch() {
  return hostFetchJson(desktopRequest('dismissPendingServer'));
}

/** Open an external `http(s)://` URL in the OS default browser without IM credentials. */
export async function openDesktopExternal(url: string): Promise<void> {
  await hostFetchJson(desktopRequest('openExternal', { url }));
}

/** Open the exact macOS System Settings privacy pane on this Mac (and ensure the helper is running). */
export async function openDesktopPermissions(
  target: 'accessibility' | 'screen_recording' | 'privacy',
  ensureRunning = true,
): Promise<void> {
  await hostFetchJson(desktopRequest('openDesktopPermissions', { target, ensure_running: ensureRunning }));
}

// Signing out and back in changes the host epoch without reloading the WebView.
async function systemActionEpoch(): Promise<number> {
  const boot = getDesktopBootContext();
  const revision = useAuthStore.getState().revision;
  const host = await hostFetchJson(desktopRequest("context"), { cache: "no-store" });
  const current = getDesktopBootContext();
  if (!boot || !current || current.contextEpoch !== boot.contextEpoch ||
      current.storageKey !== boot.storageKey || current.imOrigin !== boot.imOrigin ||
      host.storage_key !== boot.storageKey || host.im_origin !== boot.imOrigin ||
      revision !== useAuthStore.getState().revision) {
    throw new DesktopApiError(409, "Desktop session changed", "desktop_session_changed");
  }
  return host.context_epoch;
}

async function systemAction<Result>(request: (epoch: number) => HostRequest<Result>): Promise<Result> {
  return authedDesktopJson(request(await systemActionEpoch()));
}

/** Ask the host to open a validated mail draft with the system mail application. */
export async function openDesktopMail(url: string): Promise<void> {
  await systemAction((context_epoch) => desktopRequest("openMail", { url, context_epoch }));
}

/** Resolve only after the host has committed a complete, uniquely named download. */
export async function saveDesktopAttachment(
  input: { request_id: string; path: string; file_name: string },
): Promise<DesktopReply<"attachmentSave">> {
  return systemAction((context_epoch) => desktopRequest("attachmentSave", { ...input, context_epoch }));
}

/** Resolve local file receipts and active transfer progress for visible IM resources. */
export function desktopAttachmentStatus(paths: string[]): Promise<DesktopReply<"attachmentStatus">> {
  return systemAction((context_epoch) => desktopRequest("attachmentStatus", { paths, context_epoch }));
}

/** Read a previously committed IM download by receipt without exposing a local path API. */
export async function previewDesktopAttachment(
  path: string, downloadId: string, kind: "text" | "pdf" | "html" | "excel", signal: AbortSignal,
): Promise<Response> {
  const request = desktopRequest("attachmentPreview", {
    context_epoch: await systemActionEpoch(), path, download_id: downloadId, kind,
  });
  const response = await authFetch(request.path, { ...request.init, signal, cache: "no-store", redirect: "error" });
  return response.ok ? request.response.parse(response) : response;
}

/** Request cancellation. Only the original save response determines the final outcome. */
export async function cancelDesktopAttachment(requestId: string): Promise<void> {
  await systemAction((context_epoch) => desktopRequest("attachmentCancel", { request_id: requestId, context_epoch }));
}

/** Use an account-scoped receipt instead of supplying a local file path. */
export async function actOnDesktopAttachment(downloadId: string, action: "open" | "reveal"): Promise<void> {
  await systemAction((context_epoch) => desktopRequest("attachmentAction", { download_id: downloadId, action, context_epoch }));
}

/** Open or reuse the Desktop independent native chat image viewer window. */
export async function openDesktopImageViewer(input: {
  conversation_id: string;
  source_kind: "chat" | "thread";
  thread_root_message_id?: string | null;
  items: Array<{ url: string; file_name: string; message_id: string }>;
  initial_index: number;
}): Promise<DesktopReply<"imageViewerOpen">> {
  return systemAction((context_epoch) =>
    desktopRequest("imageViewerOpen", { ...input, context_epoch }),
  );
}

/** Read the host-memory image viewer session state for the standalone Desktop window. */
export async function getDesktopImageViewerState(
  viewerId: string,
): Promise<DesktopReply<"imageViewerState">> {
  const request = desktopRequest("imageViewerState");
  return authedDesktopJson({
    ...request,
    path: desktopQueryPath("imageViewerState", { viewer: viewerId }),
  });
}

/** Invalidate and close any Desktop image viewer bound to a revoked conversation. */
export async function invalidateDesktopImageViewer(conversationId: string): Promise<void> {
  await systemAction((context_epoch) =>
    desktopRequest("imageViewerInvalidate", { conversation_id: conversationId, context_epoch }),
  );
}

/** Bind cached observations to the workspace and login that requested them. */
export function localInspectionScope() {
  const boot = getDesktopBootContext();
  const {revision, user} = useAuthStore.getState();
  return JSON.stringify([boot?.storageKey, boot?.imOrigin, boot?.contextEpoch, revision, user?.id, user?.owner_id]);
}

/** Inspect local node ownership, live status, proxy/env config, workers, and logs. */
export async function inspectDesktopLocalNode(
  input?: string | InspectDesktopLocalNodeOptions,
): Promise<ScopedDesktopLocalInspect> {
  const inspectionScope = localInspectionScope();
  const options = typeof input === "string" ? {} : (input ?? {});
  const inspectRequestHasDetail = options.includeWorkers === true || options.includeBrowser === true;
  const request = desktopRequest('localInspect');
  const result = await authedDesktopJson({
    ...request,
    path: desktopQueryPath("localInspect", buildLocalInspectQuery(input)),
  });
  return { ...result, inspectionScope, inspectRequestHasDetail };
}

/** Probe DSH / Codex CLI / Claude Code / Antigravity CLI availability against candidate `PATH`. */
export function probeDesktopWorkers(extraPath?: string) {
  return authedDesktopJson(desktopRequest('localProbeWorkers', { extra_path: extraPath }));
}

/** Refresh the local model catalog through the daemon when it is running. */
export function refreshDesktopWorkers() {
  return authedDesktopJson(desktopRequest('localRefreshWorkers', {}));
}

/** Run a read-only dry-run probe for a local custom ACP worker runtime on this computer. */
export function probeDesktopAcpWorker(
  payload: Parameters<typeof desktopRequest<'localProbeAcpWorker'>>[1],
  signal?: AbortSignal,
) {
  return authedDesktopJson(desktopRequest('localProbeAcpWorker', payload), signal);
}

/** Create or update a local custom ACP worker runtime on this computer. */
export function upsertDesktopAcpWorker(
  payload: Parameters<typeof desktopRequest<'localUpsertAcpWorker'>>[1],
) {
  return authedDesktopJson(desktopRequest('localUpsertAcpWorker', payload));
}

/** Delete a local custom ACP worker runtime from this computer. */
export function deleteDesktopAcpWorker(
  runtimeId: Parameters<typeof desktopRequest<'localDeleteAcpWorker'>>[1]['runtime_id'],
) {
  return authedDesktopJson(desktopRequest('localDeleteAcpWorker', { runtime_id: runtimeId }));
}

/** Inspect, open guided setup tabs, pair, or disconnect the local daily Chrome extension. */
export function manageDesktopLocalBrowser(input: DesktopBrowserActionInput) {
  return authedDesktopJson(desktopRequest('localBrowser', input));
}

/** Bind a fresh computer, smoothly take over a same-owner node, or confirm full-machine transfer. */
export function connectDesktopLocalNode(input?: {
  confirmTransfer?: boolean;
  nodeName?: string;
}): Promise<DesktopConnectResponse> {
  return authedDesktopJson(desktopRequest('localConnect', {
      confirm_transfer: Boolean(input?.confirmTransfer),
      ...(input?.nodeName ? { node_name: input.nodeName } : {}),
    }));
}

/** Run serialized local node lifecycle actions or non-interrupting login autostart toggle. */
export function controlDesktopLocalNode(input: {
  action: "start" | "stop" | "restart" | "autostart";
  enabled?: boolean;
}) {
  return authedDesktopJson(desktopRequest('localLifecycle', input));
}

/** Validate, atomically persist, and hot-apply or restart (with automatic rollback on failure) local node config. */
export function saveDesktopLocalNodeConfig(input: DesktopLocalConfigInput) {
  return authedDesktopJson(desktopRequest('localConfig', input));
}

/** Open or reveal a verified workspace path in Finder / Explorer. */
export function openDesktopWorkspacePath(input: {
  agent_id: string;
  path: string;
  action: "open" | "reveal";
}) {
  return authedDesktopJson(desktopRequest('workspaceOpen', input));
}

/** Open the OS-native directory picker on the local Desktop host for selecting an Agent workspace. */
export async function pickDesktopDirectory(input?: {
  initial_path?: string | null;
  title?: string | null;
}): Promise<DesktopPickDirectoryReply> {
  return systemAction((context_epoch) =>
    desktopRequest("workspacePickDirectory", {
      context_epoch,
      ...(input?.initial_path ? { initial_path: input.initial_path } : {}),
      ...(input?.title ? { title: input.title } : {}),
    }),
  );
}

/** Read metadata (and optional sandboxed HTML preview URL) for an authorized local workspace file. */
export function getDesktopWorkspaceFileMeta(input: {
  agent_id: string;
  path: string;
}): Promise<DesktopWorkspaceFileMetaResponse> {
  return authedDesktopJson(desktopRequest('workspaceFileMeta', input));
}

/** Stream bounded raw bytes for an authorized local workspace file through the Desktop loopback host. */
export async function readDesktopWorkspaceFile(
  input: {
    agent_id: string;
    path: string;
    max_bytes?: number;
  },
  signal?: AbortSignal,
): Promise<Response> {
  const { path, init } = desktopRequest('workspaceFileRead', input);
  const res = await authFetch(path, {
    ...init,
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!res.ok) {
    const err = await readHttpError(res);
    throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code ?? undefined);
  }
  return res;
}

async function optionalAuthDesktopJson<Result>(request: HostRequest<Result>): Promise<Result> {
  const {path, init, response} = request;
  if (useAuthStore.getState().accessToken) {
    const res = await authFetch(path, init);
    if (!res.ok) {
      const err = await readHttpError(res);
      throw new DesktopApiError(res.status, err.detail || `Request failed (${res.status})`, err.code ?? undefined);
    }
    return response.parse(await res.json());
  }
  return hostFetchJson(request);
}

/** Report active route and unsaved form dirty state to the Desktop loopback host. */
export function reportDesktopAttention(
  input: {
    loaded_ui_sha?: string;
    current_route: string;
    has_unsaved_form: boolean;
  },
  options?: Pick<RequestInit, "keepalive">,
) {
  return hostFetchJson(desktopRequest('attention', input), options);
}

/** Read current Crewden Desktop updater state, preferences, and active bundle metadata. */
export function getDesktopUpdaterSnapshot() {
  return hostFetchJson(desktopRequest('updater'), { cache: "no-store" });
}

/** Trigger an immediate manual or post-switch Desktop update check against `im_origin`. */
export function checkDesktopUpdates(manual = true) {
  return hostFetchJson(desktopRequest('updaterCheck', { manual }));
}

/** Update persistent `auto_update` ("自动保持最新") preference on the Desktop host. */
export function setDesktopAutoUpdatePreference(
  input: DesktopUpdaterPreferencesInput,
) {
  return hostFetchJson(desktopRequest('updaterPreferences', input));
}

/** Apply a ready hot bundle switch (or begin downloading a native client installer). */
export function applyDesktopUpdate() {
  return optionalAuthDesktopJson(desktopRequest('updaterApply', {}));
}

/** Cancel an active download or cancel a pending task-draining node switch. */
export function cancelDesktopUpdate() {
  return optionalAuthDesktopJson(desktopRequest('updaterCancel', {}));
}

/** Re-verify SHA-256 and open/launch a downloaded Desktop platform installer (`.dmg` or `.exe`). */
export function openDesktopUpdaterInstaller() {
  return hostFetchJson(desktopRequest('updaterOpenInstaller', {}));
}

/** Dismiss the post-switch confirmation pill or collapse the floating capsule for the current target version. */
export function dismissDesktopUpdaterNotice(
  input: DesktopUpdaterDismissInput,
) {
  return hostFetchJson(desktopRequest('updaterDismiss', input));
}

/** Access the signed-in desktop profile through its offline-capable loopback session. */
export const desktopHistoryApi = {
  state: () => hostFetchJson(desktopRequest('readHistoryState'), {cache:'no-store'}),
  read: (generation: string, conversation_id: string, root_id: string | null) =>
    hostFetchJson(desktopRequest('readHistoryRead', {generation, conversation_id, root_id}), {cache:'no-store'}),
  write: (input: DesktopHistoryWrite) => hostFetchJson(desktopRequest('readHistoryWrite', input), {cache:'no-store'}),
};

/** Read the installation preference independently of the current IM. */
export function getDesktopUsagePreference() {
  return hostFetchJson(desktopRequest('usagePreference'), {cache:'no-store'});
}

/** Persist both acceptance and refusal in the host. */
export function setDesktopUsagePreference(input: Parameters<typeof desktopRequest<'setUsagePreference'>>[1]) {
  return hostFetchJson(desktopRequest('setUsagePreference', input));
}

/** Send a fixed activity to the host without refreshing or invalidating the business session. */
export async function desktopUsageEvent(input: Parameters<typeof desktopRequest<'usageEvent'>>[1]) {
  const token = useAuthStore.getState().accessToken;
  if (!token) return;
  const request = desktopRequest('usageEvent', input);
  const headers = new Headers(request.init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  await hostFetchJson({...request, init:{...request.init, headers, signal:AbortSignal.timeout(3000)}});
}

/** Local workspace operations remain available while IM authentication is offline. */
export const desktopLan = {
  status: () => hostFetchJson(desktopRequest("lanStatus"), {cache: "no-store"}),
  notice: (version: number) => hostFetchJson(desktopRequest("lanNotice", {version})),
  acknowledge: (version: number) => hostFetchJson(desktopRequest("lanAcknowledge", {version})),
  retry: () => hostFetchJson(desktopRequest("lanRetry", {})),
  verify: (storage_key: string, origin: string) => hostFetchJson(desktopRequest("lanVerify", {storage_key, origin})),
  commit: (storage_key: string, ticket: string, force?: boolean) =>
    hostFetchJson(desktopRequest("lanCommit", force ? {storage_key, ticket, force: true} : {storage_key, ticket})),
};

/** Prepare local-direct Work WebSocket access for an Agent hosted on this machine's bound node. */
export function prepareDesktopLocalWork(agentId: string): Promise<DesktopWorkPrepareResponse> {
  return authedDesktopJson(desktopRequest("workPrepare", { agent_id: agentId }));
}

/** Build the same-origin loopback WebSocket path for a prepared Desktop local-direct Work stream. */
export function desktopWorkSocketPath(params: { ticket: string; agent_id: string }): string {
  return desktopQueryPath("workSocket", params);
}

/** Read current Desktop sidebar preferences, persisted lazy-restore browser tabs, recent URLs, and active audio states. */
export function getDesktopSidebarState(): Promise<DesktopSidebarBootstrapResponse> {
  return hostFetchJson(desktopRequest("sidebarBootstrap"), { cache: "no-store" });
}

/** Persist Desktop sidebar link-open mode or default search engine across restarts. */
export function updateDesktopSidebarPreferences(input: {
  link_open_mode?: DesktopSidebarLinkOpenMode;
  search_engine?: DesktopSidebarSearchEngine;
}): Promise<DesktopSidebarPreferencesResponse> {
  return hostFetchJson(desktopRequest("sidebarUpdatePrefs", input));
}

/** Persist and apply machine-local Desktop main window zoom and/or native menu locale. */
export function updateDesktopDisplayPreferences(
  input: DesktopDisplayPreferencesInput,
): Promise<DesktopDisplayPreferencesReply> {
  return hostFetchJson(desktopRequest("displayUpdatePrefs", input));
}

/** Persist and apply machine-local Desktop OS notification popup mode (`all`, `important`, or `none`). */
export function updateDesktopNotificationPreferences(
  input: DesktopNotificationPreferencesInput,
): Promise<DesktopNotificationPreferencesReply> {
  return hostFetchJson(desktopRequest("notificationUpdatePrefs", input));
}

/** Mint a 20s one-time ticket for the Desktop sidebar events WebSocket. */
export async function prepareDesktopSidebarEvents(): Promise<{ ticket: string }> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarEventsPrepare", { context_epoch }));
}

/** Build the loopback WebSocket path for Desktop sidebar events. */
export function desktopSidebarEventsSocketPath(ticket: string): string {
  return desktopQueryPath("sidebarEventsSocket", { ticket });
}

/** Create or activate a native sidebar child browser WebView for a conversation tab. */
export async function openDesktopSidebarBrowser(input: {
  tab_id: string;
  conversation_id: string;
  url: string;
  bounds: DesktopSidebarBounds;
  force_navigate?: boolean;
}): Promise<DesktopSidebarBrowserOpenResponse> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarBrowserOpen", { ...input, context_epoch }));
}

/** Dispatch a control action (navigate, back/forward, reload, find, mute, zoom, show/hide/close) to a sidebar browser tab. */
export async function actOnDesktopSidebarBrowser(input: {
  tab_id: string;
  action: DesktopSidebarBrowserActionKind;
  url?: string;
  muted?: boolean;
  zoom_percent?: number;
  query?: string;
}): Promise<DesktopSidebarBrowserActionResponse> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarBrowserAction", { ...input, context_epoch }));
}

/** Capture an in-memory PNG snapshot of a sidebar browser tab before hiding it behind a main UI overlay or resize drag. */
export async function snapshotDesktopSidebarBrowser(
  tab_id: string,
  hide_after: boolean,
): Promise<DesktopSidebarBrowserSnapshotResponse> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarBrowserSnapshot", { context_epoch, tab_id, hide_after }));
}

/** Build the same-origin loopback URL for reading a captured sidebar browser snapshot PNG. */
export function desktopSidebarSnapshotPath(tab_id: string, seq: number): string {
  return desktopQueryPath("sidebarBrowserSnapshotBytes", { tab_id, v: String(seq) });
}

/** Trigger reveal, cancel, or retry for a host-tracked sidebar browser download. */
export async function actOnDesktopSidebarDownload(
  download_id: string,
  action: "reveal" | "cancel" | "retry",
): Promise<{ ok: true }> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarBrowserDownloadAction", { context_epoch, download_id, action }));
}

/** Remove one entry from the current account's sidebar browser Recent list. */
export async function deleteDesktopSidebarRecent(url: string): Promise<{ ok: true }> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarRecentDelete", { context_epoch, url }));
}

/** Tear down all live browser WebViews and local terminals associated with a closed or revoked conversation. */
export async function closeDesktopSidebarConversation(
  conversation_id: string,
  reason: "revoked" | "closed",
): Promise<{ ok: true }> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarConversationClose", { context_epoch, conversation_id, reason }));
}

/** Spawn a native local interactive PTY terminal in the Desktop host. */
export async function createDesktopSidebarTerminal(input: {
  tab_id: string;
  conversation_id: string;
  agent_id?: string;
  cols: number;
  rows: number;
  force_new?: boolean;
}): Promise<DesktopSidebarTerminalCreateResponse> {
  const context_epoch = await systemActionEpoch();
  const payload = {
    tab_id: input.tab_id,
    conversation_id: input.conversation_id,
    ...(input.agent_id !== undefined ? { agent_id: input.agent_id } : {}),
    cols: input.cols,
    rows: input.rows,
    ...(input.force_new !== undefined ? { force_new: input.force_new } : {}),
    context_epoch,
  };
  return authedDesktopJson(desktopRequest("sidebarTerminalCreate", payload));
}

/** Build the loopback WebSocket path for a Desktop local terminal PTY stream. */
export function desktopSidebarTerminalSocketPath(params: { ticket: string; session_id: string }): string {
  return desktopQueryPath("sidebarTerminalSocket", params);
}

/** Query whether a local terminal still has running child processes before closing its tab. */
export async function getDesktopSidebarTerminalStatus(
  session_id: string,
): Promise<DesktopSidebarTerminalStatusResponse> {
  const context_epoch = await systemActionEpoch();
  const request = desktopRequest("sidebarTerminalStatus");
  return hostFetchJson(
    { ...request, path: desktopQueryPath("sidebarTerminalStatus", { session_id, context_epoch: String(context_epoch) }) },
    { cache: "no-store" },
  );
}

/** Gracefully terminate a Desktop local terminal PTY session and release its process group. */
export async function closeDesktopSidebarTerminal(session_id: string): Promise<{ ok: true }> {
  const context_epoch = await systemActionEpoch();
  return hostFetchJson(desktopRequest("sidebarTerminalClose", { context_epoch, session_id }));
}
