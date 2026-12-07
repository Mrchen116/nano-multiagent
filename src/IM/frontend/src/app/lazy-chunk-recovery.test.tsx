import { render, screen } from "@testing-library/react";
import { Component, Suspense, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  attemptStaleChunkReload,
  CHUNK_RELOAD_STORAGE_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  clearStaleChunkReloadMark,
  installVitePreloadErrorRecovery,
  isStaleChunkError,
  lazyWithChunkRecovery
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

describe("lazy-chunk-recovery", () => {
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

  it("reloads once per URL within the guard window and clears on demand", () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();

    expect(attemptStaleChunkReload({ url: "/chat?tab=1#top", now: 1_000, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Second attempt on the same URL within 30s must be suppressed to prevent a reload loop.
    expect(attemptStaleChunkReload({ url: "/chat?tab=1#top", now: 10_000, storage, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // Navigating to a different route/query/hash gets its own fresh attempt.
    expect(attemptStaleChunkReload({ url: "/tasks", now: 10_500, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);

    // After the guard window expires, reload is allowed again.
    expect(
      attemptStaleChunkReload({
        url: "/tasks",
        now: 10_500 + CHUNK_RELOAD_WINDOW_MS + 1,
        storage,
        reload
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(3);

    // Clearing the mark allows immediate recovery on a subsequent deployment.
    clearStaleChunkReloadMark({ url: "/tasks", storage });
    expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBeNull();
    expect(
      attemptStaleChunkReload({
        url: "/tasks",
        now: 10_500 + CHUNK_RELOAD_WINDOW_MS + 2,
        storage,
        reload
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(4);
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

  it("handles vite:preloadError once, prevents default on reload, and stops cleanly on cleanup", () => {
    const target = new EventTarget();
    const storage = createMemoryStorage();
    const reload = vi.fn();
    let now = 5_000;

    const cleanup = installVitePreloadErrorRecovery({
      target,
      getUrl: () => "/chat/conv-1",
      now: () => now,
      storage,
      reload
    });

    const first = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
      payload: new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js")
    });
    target.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Second event within guard window must not reload or suppress bubbling to error fallback.
    now += 2_000;
    const second = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
      payload: new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js")
    });
    target.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // Unrelated payload is ignored.
    now += CHUNK_RELOAD_WINDOW_MS + 1;
    const unrelated = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
      payload: new Error("Some other error")
    });
    target.dispatchEvent(unrelated);
    expect(unrelated.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    cleanup();
    const afterCleanup = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
      payload: new TypeError("Failed to fetch dynamically imported module: /assets/chat-old.js")
    });
    target.dispatchEvent(afterCleanup);
    expect(afterCleanup.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("lazyWithChunkRecovery reloads once on stale chunk failure and surfaces fallback on second failure", async () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const FirstLazy = lazyWithChunkRecovery(
      () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/stale.js")),
      { url: "/chat", now: () => 1_000, storage, reload }
    );

    const view1 = render(
      <TestErrorBoundary>
        <Suspense fallback={<div>loading</div>}>
          <FirstLazy />
        </Suspense>
      </TestErrorBoundary>
    );

    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    view1.unmount();

    // Second failure within the guard window must surface the error to the boundary instead of looping.
    const SecondLazy = lazyWithChunkRecovery(
      () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/stale.js")),
      { url: "/chat", now: () => 5_000, storage, reload }
    );

    render(
      <TestErrorBoundary>
        <Suspense fallback={<div>loading</div>}>
          <SecondLazy />
        </Suspense>
      </TestErrorBoundary>
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch dynamically imported module");
    expect(reload).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it("lazyWithChunkRecovery clears the reload guard after a successful load and never reloads on non-chunk errors", async () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, JSON.stringify({ url: "/chat", at: 1_000 }));
    const HealthyLazy = lazyWithChunkRecovery(
      () => Promise.resolve({ default: () => <div>Loaded ok</div> }),
      { url: "/chat", now: () => 2_000, storage, reload }
    );

    const view = render(
      <Suspense fallback={null}>
        <HealthyLazy />
      </Suspense>
    );
    expect(await screen.findByText("Loaded ok")).toBeVisible();
    expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBeNull();
    view.unmount();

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
