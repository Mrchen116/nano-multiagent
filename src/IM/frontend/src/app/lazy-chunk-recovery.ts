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
 * Attempt a single loop-guarded full-page reload to fetch the latest app entry and chunks.
 *
 * Args:
 *   options: Optional overrides for URL, clock, storage, and reload callback.
 * Returns:
 *   True if a reload was triggered; false if suppressed to prevent a reload loop or if
 *   sessionStorage is unavailable.
 */
export function attemptStaleChunkReload(options: ChunkReloadOptions = {}): boolean {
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

  reload();
  return true;
}

/**
 * Clear any recorded single-shot stale-chunk reload guard so future deployments can recover.
 *
 * Args:
 *   options: Optional overrides for URL and storage.
 */
export function clearStaleChunkReloadMark(
  options: Pick<ChunkReloadOptions, "url" | "storage"> = {}
): void {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  if (!storage) return;
  try {
    if (options.url) {
      const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { url?: unknown };
      if (parsed.url !== options.url) return;
    }
    storage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
  } catch {
    // Ignore storage cleanup failures in restricted browsing modes.
  }
}

/**
 * Register a global listener for Vite's `vite:preloadError` event that reloads once on stale chunks.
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
    const reloaded = attemptStaleChunkReload({
      url: options.getUrl?.(),
      now: options.now?.(),
      storage: options.storage,
      reload: options.reload
    });
    if (reloaded) {
      event.preventDefault();
    }
  };

  target.addEventListener("vite:preloadError", handler);
  return () => target.removeEventListener("vite:preloadError", handler);
}

/**
 * Wrap `React.lazy` with loop-guarded automatic reload when a stale deployment chunk fails to load.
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
      const mod = await loader();
      clearStaleChunkReloadMark({ url: options.url, storage: options.storage });
      return mod;
    } catch (error) {
      if (isStaleChunkError(error)) {
        const reloaded = attemptStaleChunkReload({
          url: options.url,
          now: options.now?.(),
          storage: options.storage,
          reload: options.reload
        });
        if (reloaded) {
          // Keep Suspense pending while the browser navigates to the fresh document.
          return new Promise<never>(() => undefined);
        }
      }
      throw error;
    }
  });
}
