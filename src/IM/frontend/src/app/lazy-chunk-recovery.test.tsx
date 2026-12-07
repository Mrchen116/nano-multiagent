import { render, screen } from "@testing-library/react";
import { Component, Suspense, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  attemptStaleChunkReload,
  CHUNK_RELOAD_STORAGE_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  installVitePreloadErrorRecovery,
  isStaleChunkError,
  lazyWithChunkRecovery,
  recordStaleChunkReloadMark,
  resetStaleChunkReloadStateForTests
} from "./lazy-chunk-recovery";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    }
  };
}

class TestErrorBoundary extends Component<
  { children: ReactNode; onError?: (err: Error) => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.onError?.(error);
  }

  render() {
    if (this.state.error) {
      return <div role="alert">{this.state.error.message}</div>;
    }
    return this.props.children;
  }
}

/**
 * Emulate Vite 7's compiled `__vitePreload` helper so tests verify exact interaction between
 * `vite:preloadError`, chained `.then((m) => ({ default: m.Export }))`, and `lazyWithChunkRecovery`.
 */
function simulateVite7Preload<T>(
  target: EventTarget,
  cssPromises: Promise<unknown>[],
  baseModule: () => Promise<T>
): Promise<T> {
  const handlePreloadError = (err: unknown): never | undefined => {
    const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
      payload: err
    });
    target.dispatchEvent(event);
    if (!event.defaultPrevented) {
      throw err;
    }
    return undefined;
  };
  return Promise.allSettled(cssPromises).then((results) => {
    for (const res of results) {
      if (res.status === "rejected") {
        handlePreloadError(res.reason);
      }
    }
    return baseModule().catch(handlePreloadError) as Promise<T>;
  });
}

describe("lazy-chunk-recovery", () => {
  afterEach(() => {
    resetStaleChunkReloadStateForTests();
  });

  it("recognizes stale chunk and preload errors across browsers while excluding unrelated errors", () => {
    expect(
      isStaleChunkError(
        new TypeError("Failed to fetch dynamically imported module: https://im.nanoim.win/assets/chat-workspace-page-C3E8Ube-.js")
      )
    ).toBe(true);
    expect(isStaleChunkError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleChunkError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isStaleChunkError(new Error("Unable to preload CSS for assets/chat-workspace-page-abc.css"))).toBe(true);
    const chunkErr = new Error("Loading chunk 42 failed.");
    chunkErr.name = "ChunkLoadError";
    expect(isStaleChunkError(chunkErr)).toBe(true);

    expect(isStaleChunkError(new Error("Unexpected chat failure"))).toBe(false);
    expect(isStaleChunkError(new SyntaxError("Invalid regular expression: invalid group specifier name"))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
  });

  it("reloads once per URL within the guard window and refreshes the guard on manual retry", () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();

    expect(attemptStaleChunkReload({ url: "/chat?tab=1#top", now: 1_000, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Concurrent attempt in the same document reuses in-flight reload without firing reload() twice.
    expect(attemptStaleChunkReload({ url: "/chat?tab=1#top", now: 1_050, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Simulate new document after reload within the 30s guard window: suppressed to prevent loop.
    resetStaleChunkReloadStateForTests();
    expect(attemptStaleChunkReload({ url: "/chat?tab=1#top", now: 10_000, storage, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // Navigating to a different route/query/hash gets its own fresh attempt.
    expect(attemptStaleChunkReload({ url: "/tasks", now: 10_500, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);

    // After the guard window expires in a new document, reload is allowed again.
    resetStaleChunkReloadStateForTests();
    expect(
      attemptStaleChunkReload({
        url: "/tasks",
        now: 10_500 + CHUNK_RELOAD_WINDOW_MS + 1,
        storage,
        reload
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(3);

    // Manual reload refreshes the guard timestamp so persistent failure after reload does not double-reload.
    resetStaleChunkReloadStateForTests();
    const manualAt = 10_500 + CHUNK_RELOAD_WINDOW_MS + 5_000;
    recordStaleChunkReloadMark({ url: "/tasks", now: manualAt, storage });
    expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe(JSON.stringify({ url: "/tasks", at: manualAt }));
    expect(attemptStaleChunkReload({ url: "/tasks", now: manualAt + 1_000, storage, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("fails closed without reloading when sessionStorage is unavailable or throws", () => {
    const reload = vi.fn();
    expect(attemptStaleChunkReload({ url: "/chat", now: 1_000, storage: null, reload })).toBe(false);

    const brokenStorage = {
      ...createMemoryStorage(),
      setItem() {
        throw new DOMException("Storage disabled", "SecurityError");
      }
    };
    expect(attemptStaleChunkReload({ url: "/chat", now: 1_000, storage: brokenStorage, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("integrates with Vite 7 __vitePreload (JS 404 and CSS 404) without TypeError flashes or duplicate reloads", async () => {
    const target = new EventTarget();
    const storage = createMemoryStorage();
    const reload = vi.fn();
    let now = 5_000;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const cleanup = installVitePreloadErrorRecovery({
      target,
      getUrl: () => "/chat/conv-1",
      now: () => now,
      storage,
      reload
    });

    // Path A: JS chunk 404 chained with `.then((m) => ({ default: m.ChatWorkspacePage }))`
    const LazyJsFail = lazyWithChunkRecovery(
      () =>
        simulateVite7Preload<{ ChatWorkspacePage: () => ReactNode }>(
          target,
          [],
          () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js"))
        ).then((m) => ({ default: m.ChatWorkspacePage })),
      { url: "/chat/conv-1", now: () => now, storage, reload }
    );

    const viewA = render(
      <TestErrorBoundary>
        <Suspense fallback={<div>loading</div>}>
          <LazyJsFail />
        </Suspense>
      </TestErrorBoundary>
    );

    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    // Must stay pending (no TypeError: Cannot read properties of undefined, no error fallback flash).
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    viewA.unmount();

    // Path B: New document after TTL expires, CSS preload fails first -> must abort JS fetch and stay pending.
    resetStaleChunkReloadStateForTests();
    now += CHUNK_RELOAD_WINDOW_MS + 100;
    const jsFetchSpy = vi.fn(() =>
      Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js"))
    );
    const LazyCssFail = lazyWithChunkRecovery(
      () =>
        simulateVite7Preload<{ ChatWorkspacePage: () => ReactNode }>(
          target,
          [Promise.reject(new Error("Unable to preload CSS for assets/chat-old.css"))],
          jsFetchSpy
        ).then((m) => ({ default: m.ChatWorkspacePage })),
      { url: "/chat/conv-1", now: () => now, storage, reload }
    );

    const viewB = render(
      <TestErrorBoundary>
        <Suspense fallback={<div>loading</div>}>
          <LazyCssFail />
        </Suspense>
      </TestErrorBoundary>
    );

    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(2);
    });
    expect(jsFetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    viewB.unmount();

    // Simulate post-reload document still failing within 30s -> surfaces original chunk error to fallback.
    resetStaleChunkReloadStateForTests();
    now += 2_000;
    const LazySecondFail = lazyWithChunkRecovery(
      () =>
        simulateVite7Preload<{ ChatWorkspacePage: () => ReactNode }>(
          target,
          [],
          () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js"))
        ).then((m) => ({ default: m.ChatWorkspacePage })),
      { url: "/chat/conv-1", now: () => now, storage, reload }
    );

    render(
      <TestErrorBoundary>
        <Suspense fallback={<div>loading</div>}>
          <LazySecondFail />
        </Suspense>
      </TestErrorBoundary>
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch dynamically imported module");
    expect(reload).toHaveBeenCalledTimes(2);

    cleanup();
    errSpy.mockRestore();
  });

  it("prevents reload loops when an outer lazy route succeeds and a nested lazy chunk keeps failing", async () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();
    let now = 1_000;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const renderNested = () => {
      const InnerCard = lazyWithChunkRecovery(
        () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/interactive-card-old.js")),
        { url: "/chat/conv-1", now: () => now, storage, reload }
      );
      const OuterPage = lazyWithChunkRecovery(
        async () => ({
          default: function Outer() {
            return (
              <div>
                <span>Chat ready</span>
                <Suspense fallback={null}>
                  <InnerCard />
                </Suspense>
              </div>
            );
          }
        }),
        { url: "/chat/conv-1", now: () => now, storage, reload }
      );
      return render(
        <TestErrorBoundary>
          <Suspense fallback={null}>
            <OuterPage />
          </Suspense>
        </TestErrorBoundary>
      );
    };

    // Document 1: outer succeeds, inner fails -> triggers 1 reload and writes guard.
    const doc1 = renderNested();
    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    doc1.unmount();

    // Document 2 (after reload, 2s later): outer succeeds again, must NOT clear guard;
    // inner fails again -> must stop reloading and render error boundary.
    resetStaleChunkReloadStateForTests();
    now += 2_000;
    renderNested();

    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch dynamically imported module");
    expect(reload).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it("never reloads on non-chunk errors", async () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const BrokenNonChunk = lazyWithChunkRecovery(
      () => Promise.reject(new Error("Module runtime bug")),
      { url: "/chat", now: () => 3_000, storage, reload }
    );
    render(
      <TestErrorBoundary>
        <Suspense fallback={null}>
          <BrokenNonChunk />
        </Suspense>
      </TestErrorBoundary>
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Module runtime bug");
    expect(reload).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
