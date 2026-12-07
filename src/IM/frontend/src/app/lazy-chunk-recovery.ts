import { lazy, type ComponentType, type LazyExoticComponent } from "react";

export const CHUNK_RELOAD_STORAGE_KEY = "crewden.chunk-reload.v1";
export const CHUNK_RELOAD_WINDOW_MS = 30_000;

const STALE_CHUNK_MESSAGE_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css for/i,
  /loading chunk [\w-]+ failed/i
];

let reloadInFlight = false;

export interface ChunkReloadOptions {
  /** Override current location key (pathname + search + hash). */
  url?: string;
  /** Override timestamp in milliseconds for deterministic tests. */
  now?: number;
  /** Override sessionStorage-compatible store for deterministic tests. */
  storage?: Storage | null;
  /** Override reload implementation for deterministic tests. */
  reload?: () => void;
}

export interface VitePreloadRecoveryOptions {
  /** Event target to attach the `vite:preloadError` listener to. */
  target?: EventTarget;
  /** Override URL resolver for deterministic tests. */
  getUrl?: () => string;
  /** Override clock for deterministic tests. */
  now?: () => number;
  /** Override sessionStorage-compatible store for deterministic tests. */
  storage?: Storage | null;
  /** Override reload implementation for deterministic tests. */
  reload?: () => void;
}

function getDefaultUrl(): string {
  if (typeof window === "undefined" || !window.location) return "/";
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

function getDefaultStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function defaultReload(): void {
  if (typeof window !== "undefined" && window.location) {
    window.location.reload();
  }
}

/**
 * Report whether the current document has already initiated a stale-chunk reload.
 *
 * Returns:
 *   True once a reload has been triggered in this document lifetime.
 */
export function isStaleChunkReloadInFlight(): boolean {
  return reloadInFlight;
}

/**
 * Reset in-memory document reload state between isolated test cases.
 */
export function resetStaleChunkReloadStateForTests(): void {
  reloadInFlight = false;
}

/**
 * Determine whether the current runtime lacks RegExp lookbehind support.
 *
 * Returns:
 *   True when constructing a lookbehind RegExp throws a SyntaxError.
 */
export function browserLacksLookbehind(): boolean {
  try {
    // A string keeps the probe parseable on browsers that lack lookbehind.
    new RegExp("(?<=a)b");
    return false;
  } catch {
    return true;
  }
}

/**
 * Determine whether an error is the legacy Safari missing-lookbehind SyntaxError.
 *
 * Args:
 *   error: Caught route or dynamic-import error.
 * Returns:
 *   True only when both the error and runtime probe confirm missing lookbehind.
 */
export function isLegacyBrowserLookbehindError(error: unknown): boolean {
  return (
    error instanceof SyntaxError &&
    /invalid group specifier name/i.test(error.message) &&
    browserLacksLookbehind()
  );
}

function extractErrorFields(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  if (error && typeof error === "object") {
    const record = error as { name?: unknown; message?: unknown; payload?: unknown };
    if (record.payload !== undefined && record.payload !== error) {
      return extractErrorFields(record.payload);
    }
    return {
      name: typeof record.name === "string" ? record.name : "",
      message: typeof record.message === "string" ? record.message : ""
    };
  }
  return { name: "", message: typeof error === "string" ? error : "" };
}

/**
 * Detect Vite / browser dynamic-import chunk load failures caused by a stale deployment.
 *
 * Args:
 *   error: Error thrown by dynamic `import()` or carried by `vite:preloadError`.
 * Returns:
 *   True when the error matches a known stale chunk or preload failure signature.
 */
export function isStaleChunkError(error: unknown): boolean {
  if (isLegacyBrowserLookbehindError(error)) return false;
  const { name, message } = extractErrorFields(error);
  if (name === "ChunkLoadError") return true;
  return STALE_CHUNK_MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Record the current URL's reload guard timestamp so a manual reload will not trigger a second
 * automatic reload immediately if the underlying network or chunk failure persists.
 *
 * Args:
 *   options: Optional overrides for URL, timestamp, and storage.
 */
export function recordStaleChunkReloadMark(
  options: Pick<ChunkReloadOptions, "url" | "now" | "storage"> = {}
): void {
  const url = options.url ?? getDefaultUrl();
  const now = options.now ?? Date.now();
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  if (!storage) return;
  try {
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, JSON.stringify({ url, at: now }));
  } catch {
    // Ignore storage write failures in restricted browsing modes.
  }
}

/**
 * Attempt a single loop-guarded full-page reload to fetch the latest app entry and chunks.
 *
 * Args:
 *   options: Optional overrides for URL, clock, storage, and reload callback.
 * Returns:
 *   True if a reload was initiated (or is already in flight for this document); false if
 *   suppressed to prevent a reload loop or if sessionStorage is unavailable.
 */
export function attemptStaleChunkReload(options: ChunkReloadOptions = {}): boolean {
  // Concurrent failures in the same document must share the already-started navigation.
  if (reloadInFlight) return true;

  const url = options.url ?? getDefaultUrl();
  const now = options.now ?? Date.now();
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const reload = options.reload ?? defaultReload;

  // Without persistent per-tab storage we cannot guarantee single-shot reload protection.
  if (!storage) return false;

  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: unknown; at?: unknown };
      if (
        parsed.url === url &&
        typeof parsed.at === "number" &&
        now - parsed.at >= 0 &&
        now - parsed.at < CHUNK_RELOAD_WINDOW_MS
      ) {
        return false;
      }
    }
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, JSON.stringify({ url, at: now }));
  } catch {
    return false;
  }

  reloadInFlight = true;
  reload();
  return true;
}

/**
 * Register a global listener for Vite's `vite:preloadError` event that reloads once on stale chunks.
 *
 * Intentionally does NOT call `event.preventDefault()`: in Vite 7's `__vitePreload`, preventing
 * default causes a failed CSS preload to keep firing the JS import and causes a failed JS import
 * to resolve to `undefined` (triggering `Cannot read properties of undefined` in chained `.then()`
 * export selectors). Letting Vite rethrow allows `lazyWithChunkRecovery` to observe
 * `isStaleChunkReloadInFlight()` and hold Suspense pending cleanly until the browser finishes
 * reloading.
 *
 * Args:
 *   options: Optional target, URL, clock, storage, and reload overrides.
 * Returns:
 *   A cleanup function that removes the registered event listener.
 */
export function installVitePreloadErrorRecovery(
  options: VitePreloadRecoveryOptions = {}
): () => void {
  const target = options.target ?? (typeof window !== "undefined" ? window : undefined);
  if (!target) return () => undefined;

  const handler = (event: Event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    if (payload !== undefined && !isStaleChunkError(payload)) {
      return;
    }
    attemptStaleChunkReload({
      url: options.getUrl?.(),
      now: options.now?.(),
      storage: options.storage,
      reload: options.reload
    });
  };

  target.addEventListener("vite:preloadError", handler);
  return () => target.removeEventListener("vite:preloadError", handler);
}

/**
 * Wrap `React.lazy` with loop-guarded automatic reload when a stale deployment chunk fails to load.
 *
 * Never clears the per-URL sessionStorage reload guard when a single chunk succeeds, because nested
 * lazy components (for example `InteractiveCard` inside `ChatWorkspacePage`) share the same page
 * URL and clearing on the outer chunk would cause an infinite reload loop if the inner chunk fails.
 * Future deployments recover cleanly once the 30-second guard window expires.
 *
 * Args:
 *   loader: Dynamic import factory preserving static bundler code-splitting.
 *   options: Optional overrides for testing reload and storage behavior.
 * Returns:
 *   A lazy React component that recovers once from stale chunk errors before surfacing them.
 */
export function lazyWithChunkRecovery<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  options: Omit<ChunkReloadOptions, "now"> & { now?: () => number } = {}
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await loader();
    } catch (error) {
      // If `vite:preloadError` or a sibling lazy chunk already started reloading this document,
      // keep Suspense pending so no error fallback flashes before navigation completes.
      if (isStaleChunkReloadInFlight()) {
        return new Promise<never>(() => undefined);
      }
      if (isStaleChunkError(error)) {
        const reloaded = attemptStaleChunkReload({
          url: options.url,
          now: options.now?.(),
          storage: options.storage,
          reload: options.reload
        });
        if (reloaded) {
          return new Promise<never>(() => undefined);
        }
      }
      throw error;
    }
  });
}
