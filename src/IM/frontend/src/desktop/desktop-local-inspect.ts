import type { DesktopReply } from "@nano/product-contracts/desktop-http";

export interface InspectDesktopLocalNodeOptions {
  logQuery?: string;
  includeLogs?: boolean;
  includeBrowser?: boolean;
  probeChrome?: boolean;
  includeWorkers?: boolean;
}

export const STATUS_ONLY_LOCAL_INSPECT_OPTIONS: InspectDesktopLocalNodeOptions = {
  includeLogs: false,
  includeBrowser: false,
  includeWorkers: false,
};

export const DETAIL_LOCAL_INSPECT_OPTIONS: InspectDesktopLocalNodeOptions = {
  includeLogs: false,
  includeBrowser: true,
  probeChrome: true,
  includeWorkers: true,
};

export const LOGS_ONLY_LOCAL_INSPECT_OPTIONS: InspectDesktopLocalNodeOptions = {
  includeLogs: true,
  includeBrowser: false,
  includeWorkers: false,
};

export type ScopedDesktopLocalInspect = DesktopReply<"localInspect"> & {
  inspectionScope?: string;
  /** Whether the inspect request that produced this snapshot asked for workers/browser detail. */
  inspectRequestHasDetail?: boolean;
};

/** Build `/desktop/v1/local-node/inspect` query fields from string or structured options. */
export function buildLocalInspectQuery(input?: string | InspectDesktopLocalNodeOptions): Record<string, string | undefined> {
  const opts: InspectDesktopLocalNodeOptions = typeof input === "string" ? { logQuery: input } : (input ?? {});
  return {
    log_query: opts.logQuery?.trim() || undefined,
    ...(opts.includeLogs !== undefined ? { include_logs: String(opts.includeLogs) } : {}),
    ...(opts.includeBrowser !== undefined ? { include_browser: String(opts.includeBrowser) } : {}),
    ...(opts.probeChrome !== undefined ? { probe_chrome: String(opts.probeChrome) } : {}),
    ...(opts.includeWorkers !== undefined ? { include_workers: String(opts.includeWorkers) } : {}),
  };
}

/** Preserve already-loaded detail diagnostics when a lightweight status-only poll refreshes the shared cache. */
export function mergeDesktopLocalInspect(
  prev: ScopedDesktopLocalInspect | undefined,
  next: ScopedDesktopLocalInspect,
): ScopedDesktopLocalInspect {
  if (
    !prev ||
    (next.ownership !== "managed_online" && next.ownership !== "managed_stopped") ||
    prev.inspectionScope !== next.inspectionScope ||
    prev.node_id !== next.node_id
  ) {
    return next;
  }
  return {
    ...next,
    ...(next.workers === undefined && prev.workers !== undefined ? { workers: prev.workers } : {}),
    ...(next.browser === undefined && prev.browser !== undefined ? { browser: prev.browser } : {}),
  };
}
