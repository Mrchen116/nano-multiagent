import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { useEffect } from "react";
import { create } from "zustand";
import { retryOfflineSessionNow } from "../features/auth/auth-session";
import { useAuthStore } from "../features/auth/auth-store";
import {
  getDesktopContext,
  retryDesktopSoloStartup,
  type DesktopHostContextResponse,
  type DesktopSoloStartupPhase,
} from "./desktop-api";
import {
  getDesktopBootContext,
  isDesktopClient,
  isDesktopSoloMode,
  subscribeDesktopBootContext,
  updateDesktopBootContext,
  type DesktopSoloStartupState,
} from "./desktop-context";

export const SOLO_STARTUP_POLL_INTERVAL_MS = 1_500;
export const SOLO_STARTUP_SLOW_THRESHOLD_MS = 30_000;
const SOLO_STARTUP_HANDOFF_MAX_MS = 3_000;
const DEFAULT_SOLO_STARTUP_TIMEOUT_SECS = 180;

export interface DesktopSoloStartupSnapshot {
  active: boolean;
  state: DesktopSoloStartupState;
  phase: DesktopSoloStartupPhase | null;
  elapsedMs: number | null;
  startingSince: number | null;
  timeoutSecs: number;
  error: string | null;
  hostLogPath: string;
  soloLogPath: string;
  hostLogTail: string | null;
  soloLogTail: string | null;
  retrying: boolean;
  handoffPending: boolean;
  syncedBootKey: string | null;
}

export interface DesktopSoloLogLabels {
  soloLogLabel: string;
  hostLogLabel: string;
}

let requestSeq = 0;
let handoffTimer: ReturnType<typeof setTimeout> | null = null;
let updatingBootFromSelf = false;

function clearHandoffTimer(): void {
  if (handoffTimer !== null) {
    clearTimeout(handoffTimer);
    handoffTimer = null;
  }
}

function updateBootContextFromMonitor(
  changes: Parameters<typeof updateDesktopBootContext>[0],
): void {
  updatingBootFromSelf = true;
  try {
    updateDesktopBootContext(changes);
  } finally {
    updatingBootFromSelf = false;
  }
}

function computeBootKey(): string | null {
  if (!isDesktopClient() || !isDesktopSoloMode()) return null;
  const boot = getDesktopBootContext();
  if (!boot) return null;
  return [
    boot.storageKey ?? "",
    boot.imOrigin,
    String(boot.contextEpoch),
    boot.workspaceMode ?? "remote",
    boot.soloStartupState ?? "ready",
    boot.soloStartupError ?? "",
  ].join("|");
}

function readBootSnapshot(): DesktopSoloStartupSnapshot {
  const boot = getDesktopBootContext();
  if (!boot || boot.workspaceMode !== "solo") {
    return {
      active: false,
      state: "ready",
      phase: null,
      elapsedMs: null,
      startingSince: null,
      timeoutSecs: DEFAULT_SOLO_STARTUP_TIMEOUT_SECS,
      error: null,
      hostLogPath: "",
      soloLogPath: "",
      hostLogTail: null,
      soloLogTail: null,
      retrying: false,
      handoffPending: false,
      syncedBootKey: null,
    };
  }
  const state: DesktopSoloStartupState = boot.soloStartupState ?? "ready";
  return {
    active: true,
    state,
    phase: null,
    elapsedMs: state === "starting" ? 0 : null,
    startingSince: state === "starting" ? Date.now() : null,
    timeoutSecs: DEFAULT_SOLO_STARTUP_TIMEOUT_SECS,
    error: boot.soloStartupError ?? null,
    hostLogPath: boot.hostLogPath ?? "",
    soloLogPath: "",
    hostLogTail: null,
    soloLogTail: null,
    retrying: false,
    handoffPending: false,
    syncedBootKey: computeBootKey(),
  };
}

export const useDesktopSoloStartupStore = create<DesktopSoloStartupSnapshot>(() =>
  readBootSnapshot(),
);

/** Synchronize store state when the active Desktop boot context changes outside this monitor. */
export function syncDesktopSoloStartupFromBoot(): void {
  if (updatingBootFromSelf) return;
  const nextKey = computeBootKey();
  const current = useDesktopSoloStartupStore.getState();
  if (nextKey === current.syncedBootKey) return;
  clearHandoffTimer();
  requestSeq += 1;
  useDesktopSoloStartupStore.setState(readBootSnapshot());
}

subscribeDesktopBootContext(syncDesktopSoloStartupFromBoot);

/** Reset Solo startup monitor state in unit tests. */
export function resetDesktopSoloStartupForTest(): void {
  clearHandoffTimer();
  requestSeq += 1;
  useDesktopSoloStartupStore.setState(readBootSnapshot());
}

function applySoloContext(ctx: DesktopHostContextResponse, seq: number): void {
  if (seq !== requestSeq) return;
  if (ctx.workspace_mode !== "solo") {
    clearHandoffTimer();
    updateBootContextFromMonitor({
      workspaceMode: ctx.workspace_mode,
      soloStartupState: ctx.solo_startup_state,
      soloStartupError: ctx.solo_startup_error ?? null,
    });
    useDesktopSoloStartupStore.setState({
      ...readBootSnapshot(),
      active: false,
      state: "ready",
      handoffPending: false,
      syncedBootKey: computeBootKey(),
    });
    return;
  }

  const prev = useDesktopSoloStartupStore.getState();
  const boot = getDesktopBootContext();
  const nextState: DesktopSoloStartupState = ctx.solo_startup_state;
  const nextError = ctx.solo_startup_error ?? null;
  // Solo IM may bind a fallback loopback port while starting; sync imOrigin when epoch matches
  // so subsequent Desktop systemActionEpoch() checks stay aligned without a full webview reload.
  const shouldSyncOrigin =
    Boolean(ctx.im_origin?.trim()) &&
    (!boot || ctx.context_epoch === boot.contextEpoch);
  updateBootContextFromMonitor({
    ...(shouldSyncOrigin ? { imOrigin: ctx.im_origin } : {}),
    soloStartupState: nextState,
    soloStartupError: nextError,
  });
  const nextBootKey = computeBootKey();

  const nextHostLogTail =
    ctx.host_log_tail !== undefined ? ctx.host_log_tail : prev.hostLogTail;
  const nextSoloLogTail =
    ctx.solo_log_tail !== undefined ? ctx.solo_log_tail : prev.soloLogTail;

  const becameReady =
    (prev.state === "starting" || prev.state === "failed") && nextState === "ready";

  if (nextState === "ready") {
    clearHandoffTimer();
    const shouldHandoff =
      becameReady && useAuthStore.getState().sessionMode === "offline_cached";
    if (shouldHandoff) {
      handoffTimer = setTimeout(() => {
        handoffTimer = null;
        useDesktopSoloStartupStore.setState({ handoffPending: false });
      }, SOLO_STARTUP_HANDOFF_MAX_MS);
    }
    useDesktopSoloStartupStore.setState({
      active: true,
      state: "ready",
      phase: null,
      elapsedMs: null,
      startingSince: null,
      timeoutSecs: ctx.solo_startup_timeout_secs ?? prev.timeoutSecs,
      error: null,
      hostLogPath: ctx.host_log_path || prev.hostLogPath,
      soloLogPath: ctx.solo_log_path || prev.soloLogPath,
      hostLogTail: nextHostLogTail,
      soloLogTail: nextSoloLogTail,
      retrying: false,
      handoffPending: shouldHandoff,
      syncedBootKey: nextBootKey,
    });
    if (becameReady) {
      retryOfflineSessionNow({ queueIfInFlight: true });
    }
    return;
  }

  const now = Date.now();
  let startingSince = prev.startingSince;
  let elapsedMs = prev.elapsedMs;
  if (nextState === "starting") {
    if (typeof ctx.solo_startup_elapsed_ms === "number" && ctx.solo_startup_elapsed_ms >= 0) {
      elapsedMs = ctx.solo_startup_elapsed_ms;
      startingSince = now - ctx.solo_startup_elapsed_ms;
    } else {
      startingSince = startingSince ?? now;
      elapsedMs = Math.max(0, now - startingSince);
    }
  } else {
    startingSince = null;
    elapsedMs = null;
  }

  clearHandoffTimer();
  useDesktopSoloStartupStore.setState({
    active: true,
    state: nextState,
    phase: nextState === "starting" ? (ctx.solo_startup_phase ?? prev.phase) : null,
    elapsedMs,
    startingSince,
    timeoutSecs: ctx.solo_startup_timeout_secs ?? prev.timeoutSecs,
    error: nextError,
    hostLogPath: ctx.host_log_path || prev.hostLogPath,
    soloLogPath: ctx.solo_log_path || prev.soloLogPath,
    hostLogTail: nextHostLogTail,
    soloLogTail: nextSoloLogTail,
    retrying: false,
    handoffPending: false,
    syncedBootKey: nextBootKey,
  });
}

/** Fetch the latest Desktop host context and synchronize Solo startup state. */
export async function refreshDesktopSoloStartupContext(): Promise<void> {
  if (!isDesktopClient() || !isDesktopSoloMode()) return;
  const seq = requestSeq;
  try {
    const ctx = await getDesktopContext();
    applySoloContext(ctx, seq);
  } catch {
    // Ignore transient loopback polling errors; next poll tick will retry.
  }
}

/** Trigger `POST /desktop/v1/solo/retry` and resume calm startup polling without reloading the SPA. */
export async function retryDesktopSoloStartupNow(): Promise<void> {
  if (!isDesktopClient() || !isDesktopSoloMode()) return;
  clearHandoffTimer();
  requestSeq += 1;
  const seq = requestSeq;
  const now = Date.now();
  updateBootContextFromMonitor({
    soloStartupState: "starting",
    soloStartupError: null,
  });
  useDesktopSoloStartupStore.setState({
    active: true,
    state: "starting",
    phase: "preparing_runtime",
    elapsedMs: 0,
    startingSince: now,
    error: null,
    hostLogTail: null,
    soloLogTail: null,
    retrying: true,
    handoffPending: false,
    syncedBootKey: computeBootKey(),
  });
  try {
    const ctx = await retryDesktopSoloStartup();
    applySoloContext(ctx, seq);
  } catch {
    if (seq !== requestSeq) return;
    useDesktopSoloStartupStore.setState({ retrying: false });
    void refreshDesktopSoloStartupContext();
  }
}

/** Format host & Solo IM log paths and tails for the expandable diagnostic panel. */
export function formatDesktopSoloLogDetail(
  snap: DesktopSoloStartupSnapshot,
  labels: DesktopSoloLogLabels,
): string {
  const parts: string[] = [];
  if (snap.soloLogPath) {
    parts.push(`${labels.soloLogLabel}: ${snap.soloLogPath}`);
  }
  if (snap.soloLogTail) {
    parts.push(snap.soloLogTail);
  }
  if (snap.hostLogPath) {
    parts.push(`${labels.hostLogLabel}: ${snap.hostLogPath}`);
  }
  if (snap.hostLogTail) {
    parts.push(snap.hostLogTail);
  }
  return parts.join("\n\n");
}

/** Monitor local Desktop Solo startup in the background while returning users browse cached chat UI. */
export function useDesktopSoloStartupMonitor(): DesktopSoloStartupSnapshot {
  const snapshot = useDesktopSoloStartupStore();
  const sessionMode = useAuthStore((s) => s.sessionMode);

  useEffect(() => {
    syncDesktopSoloStartupFromBoot();
  }, []);

  useEffect(() => {
    if (snapshot.handoffPending && sessionMode !== "offline_cached") {
      clearHandoffTimer();
      useDesktopSoloStartupStore.setState({ handoffPending: false });
    }
  }, [snapshot.handoffPending, sessionMode]);

  useEffect(() => {
    if (!snapshot.active) return;
    const isStartupBusy = snapshot.state === "starting" || snapshot.state === "failed";
    if (!isStartupBusy) return;

    void refreshDesktopSoloStartupContext();
    const onHostContext = () => {
      void refreshDesktopSoloStartupContext();
    };
    window.addEventListener(desktopWindowEvents.context, onHostContext);

    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let tickTimer: ReturnType<typeof setInterval> | null = null;
    if (snapshot.state === "starting") {
      pollTimer = setInterval(() => {
        void refreshDesktopSoloStartupContext();
      }, SOLO_STARTUP_POLL_INTERVAL_MS);
      tickTimer = setInterval(() => {
        const cur = useDesktopSoloStartupStore.getState();
        if (cur.state !== "starting" || cur.startingSince === null) return;
        const nextElapsed = Math.max(0, Date.now() - cur.startingSince);
        if (Math.floor(nextElapsed / 1000) !== Math.floor((cur.elapsedMs ?? 0) / 1000)) {
          useDesktopSoloStartupStore.setState({ elapsedMs: nextElapsed });
        }
      }, 1_000);
    }

    return () => {
      window.removeEventListener(desktopWindowEvents.context, onHostContext);
      if (pollTimer !== null) clearInterval(pollTimer);
      if (tickTimer !== null) clearInterval(tickTimer);
    };
  }, [snapshot.active, snapshot.state]);

  return snapshot;
}
