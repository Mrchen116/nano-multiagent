import {
  desktopBootGlobal,
  desktopBootPayload,
  type DesktopBootPayload,
  type DesktopShellCapabilities,
  type DesktopSoloStartupState,
  type DesktopWorkspaceMode,
} from "@nano/product-contracts/desktop-local-wire";

export const OFFICIAL_IM_ORIGIN = "https://im.nanoim.win";

export type { DesktopShellCapabilities, DesktopSoloStartupState, DesktopWorkspaceMode };
export type DesktopPlatformId = DesktopBootPayload["platform"];
export type PendingServerSwitch = NonNullable<DesktopBootPayload["pendingServerSwitch"]>;

export type DesktopOriginSecurityKind =
  | "https"
  | "loopback_http"
  | "private_http"
  | "rejected_public_http"
  | "invalid";

export type DesktopWindowBootContext = Omit<DesktopBootPayload, "bundleSha"> & { bundleSha?: string };
declare global {
  interface Window {
    [desktopBootGlobal]?: DesktopBootPayload;
  }
}

let testOverride: DesktopWindowBootContext | null | undefined = undefined;
const bootContextListeners = new Set<() => void>();

function notifyDesktopBootContextListeners(): void {
  for (const listener of bootContextListeners) {
    listener();
  }
}

/** Subscribe to changes applied via `updateDesktopBootContext` or `setDesktopBootContextForTest`. */
export function subscribeDesktopBootContext(listener: () => void): () => void {
  bootContextListeners.add(listener);
  return () => {
    bootContextListeners.delete(listener);
  };
}

function parseStrictIpv4(hostname: string): [number, number, number, number] | null {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return null;
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/** Classify a candidate IM server URL using strict literal IP parsing and reserved-domain protection. */
export function classifyDesktopImOrigin(rawUrl: string): {
  kind: DesktopOriginSecurityKind;
  normalizedOrigin?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { kind: "invalid" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: "invalid" };
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    return { kind: "invalid" };
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "https:") {
    return { kind: "https", normalizedOrigin: parsed.origin };
  }
  if (host === "crewden.work" || host.endsWith(".crewden.work")) {
    return { kind: "rejected_public_http", normalizedOrigin: parsed.origin };
  }
  if (host === "localhost" || host === "::1" || host === "[::1]") {
    return { kind: "loopback_http", normalizedOrigin: parsed.origin };
  }
  if (host.startsWith("[") && host.endsWith("]")) {
    const inner = host.slice(1, -1);
    if (inner === "::1" || inner === "0:0:0:0:0:0:0:1") {
      return { kind: "loopback_http", normalizedOrigin: parsed.origin };
    }
    if (/^f[cd][0-9a-f]{0,2}:/i.test(inner) || /^fe[89ab][0-9a-f]?:/i.test(inner)) {
      return { kind: "private_http", normalizedOrigin: parsed.origin };
    }
    return { kind: "rejected_public_http", normalizedOrigin: parsed.origin };
  }
  const ipv4 = parseStrictIpv4(host);
  if (ipv4) {
    if (ipv4[0] === 127) return { kind: "loopback_http", normalizedOrigin: parsed.origin };
    if (
      ipv4[0] === 10 ||
      (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31) ||
      (ipv4[0] === 192 && ipv4[1] === 168)
    ) {
      return { kind: "private_http", normalizedOrigin: parsed.origin };
    }
    return { kind: "rejected_public_http", normalizedOrigin: parsed.origin };
  }
  if (host.endsWith(".local") && host.length > ".local".length && !host.startsWith(".")) {
    return { kind: "private_http", normalizedOrigin: parsed.origin };
  }
  return { kind: "rejected_public_http", normalizedOrigin: parsed.origin };
}

function normalizeBootContext(
  raw: DesktopWindowBootContext | DesktopBootPayload,
): DesktopWindowBootContext {
  const cleanOrigin = raw.imOrigin.replace(/\/+$/, "");
  const workspaceMode: DesktopWorkspaceMode = raw.workspaceMode ?? "remote";
  const storageKey =
    raw.storageKey?.trim() ||
    (workspaceMode === "solo" ? "solo://local" : cleanOrigin);
  return {
    bundleSha: raw.bundleSha ?? undefined,
    imOrigin: cleanOrigin,
    contextEpoch: raw.contextEpoch,
    platform: raw.platform,
    ...(raw.shellProtocol !== undefined ? { shellProtocol: raw.shellProtocol } : {}),
    ...(raw.capabilities !== undefined ? { capabilities: raw.capabilities } : {}),
    seedReady: raw.seedReady ?? true,
    seedError: raw.seedError ?? null,
    hostLogPath: raw.hostLogPath,
    pendingServerSwitch: raw.pendingServerSwitch ?? null,
    deepLinkError: raw.deepLinkError ?? null,
    ...(raw.readHistorySocket ? { readHistorySocket: true } : {}),
    ...(raw.readHistory ? { readHistory: true } : {}),
    hasStoredSession: raw.hasStoredSession,
    cachedUser: raw.cachedUser ?? null,
    workspaceMode,
    storageKey,
    soloAvailable: raw.soloAvailable ?? false,
    soloStartupState: raw.soloStartupState,
    soloStartupError: raw.soloStartupError ?? null,
    lastRemoteImOrigin: raw.lastRemoteImOrigin ?? null,
    ...(raw.displayZoomPercent !== undefined ? { displayZoomPercent: raw.displayZoomPercent } : {}),
    ...(raw.notificationPopupMode !== undefined ? { notificationPopupMode: raw.notificationPopupMode } : {}),
  };
}

/** Synchronize `html[data-crewden-desktop="true"]` and `data-crewden-workspace` with active Desktop runtime state. */
export function syncDesktopDocumentAttribute(): void {
  if (typeof document === "undefined") return;
  const boot = getDesktopBootContext();
  if (boot !== null) {
    document.documentElement.dataset.crewdenDesktop = "true";
    document.documentElement.dataset.crewdenWorkspace = boot.workspaceMode ?? "remote";
  } else {
    delete document.documentElement.dataset.crewdenDesktop;
    delete document.documentElement.dataset.crewdenWorkspace;
  }
}

/** Override Desktop runtime detection inside unit tests.
 *
 * Args:
 *   context: Simulated boot context, or `undefined` to restore `window.__CREWDEN_DESKTOP__`.
 */
export function setDesktopBootContextForTest(context: DesktopWindowBootContext | null | undefined): void {
  testOverride = context ? normalizeBootContext(context) : context;
  syncDesktopDocumentAttribute();
  notifyDesktopBootContextListeners();
}

/** Return the active Crewden Desktop boot context injected by the Tauri loopback host.
 *
 * Returns:
 *   Normalized boot context when running inside Crewden Desktop, otherwise `null`.
 */
export function getDesktopBootContext(): DesktopWindowBootContext | null {
  if (testOverride !== undefined) return testOverride;
  if (typeof window === "undefined") return null;
  const parsed = desktopBootPayload.safeParse(window[desktopBootGlobal]);
  if (!parsed.success || !parsed.data.imOrigin.trim()) return null;
  return normalizeBootContext(parsed.data);
}

/** Apply the new active host configuration to the injected context after a confirmed workspace or server switch. */
export function updateDesktopBootContext(changes: Partial<DesktopBootPayload>): void {
  if (testOverride && typeof testOverride === "object") {
    testOverride = normalizeBootContext({ ...testOverride, ...changes });
  }
  if (typeof window !== "undefined") {
    const current = window[desktopBootGlobal];
    if (current) {
      window[desktopBootGlobal] = desktopBootPayload.parse({ ...current, ...changes });
    }
  }
  syncDesktopDocumentAttribute();
  notifyDesktopBootContextListeners();
}

if (typeof document !== "undefined") {
  syncDesktopDocumentAttribute();
}

/** Check whether the current SPA instance is running inside the Crewden Desktop host. */
export function isDesktopClient(): boolean {
  return getDesktopBootContext() !== null;
}

/** Return the active Desktop platform ID (`"darwin-arm64"` or `"win32-x64"`), or `null` on Web. */
export function getDesktopPlatform(): DesktopPlatformId | null {
  return getDesktopBootContext()?.platform ?? null;
}

/** Return the Desktop host's declared `shell_protocol` generation, or `null` on Web or legacy shells. */
export function getDesktopShellProtocol(): number | null {
  return getDesktopBootContext()?.shellProtocol ?? null;
}

/** Return the Desktop host's tri-state optional capability flag (`true` / `false` / `undefined`). */
export function getDesktopCapability<K extends keyof DesktopShellCapabilities>(
  capability: K,
): DesktopShellCapabilities[K] {
  return getDesktopBootContext()?.capabilities?.[capability];
}

/** Return the active Desktop workspace mode (`"solo"` or `"remote"`), or `null` on Web. */
export function getDesktopWorkspaceMode(): DesktopWorkspaceMode | null {
  const boot = getDesktopBootContext();
  return boot ? (boot.workspaceMode ?? "remote") : null;
}

/** Check whether Crewden Desktop is currently running in local zero-login Solo workspace mode. */
export function isDesktopSoloMode(): boolean {
  return getDesktopWorkspaceMode() === "solo";
}

/** Check whether the bundled Desktop runtime supports local Solo workspace mode. */
export function isDesktopSoloAvailable(): boolean {
  return Boolean(getDesktopBootContext()?.soloAvailable);
}

/** Return the last remembered remote IM origin (`last_remote_im_origin`) on Desktop, or `null`. */
export function getDesktopLastRemoteImOrigin(): string | null {
  return getDesktopBootContext()?.lastRemoteImOrigin ?? null;
}

/** Return the active runtime IM origin managed by Crewden Desktop, or `null` on Web. */
export function getDesktopImOrigin(): string | null {
  return getDesktopBootContext()?.imOrigin ?? null;
}

/** Return the stable storage isolation key (`"solo://local"` in Solo mode, `imOrigin` in Remote mode), or `null` on Web. */
export function getDesktopStorageKey(): string | null {
  const boot = getDesktopBootContext();
  if (!boot) return null;
  return boot.storageKey || boot.imOrigin;
}

/** Partition client-side persistence keys by `storageKey` (`"solo://local"` or `imOrigin`) in Desktop mode.
 *
 * Web mode keeps existing keys unchanged because browser origin isolation already
 * separates different IM deployments. Desktop reuses one fixed loopback origin, and
 * Solo mode uses the port-invariant `"solo://local"` key so local caches survive
 * dynamic Solo IM port fallback without mixing across switched team servers.
 *
 * Args:
 *   baseKey: Unscoped storage or database name.
 * Returns:
 *   Workspace-scoped key in Desktop mode, or `baseKey` unchanged in Web mode.
 */
export function desktopScopedKey(baseKey: string): string {
  const key = getDesktopStorageKey();
  return key ? `${baseKey}::${key}` : baseKey;
}
