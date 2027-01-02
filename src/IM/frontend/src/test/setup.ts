import "@testing-library/jest-dom/vitest";
import { beforeEach, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

import { resetComposerStores } from "../features/chat/components/composer-draft-store";

// jsdom 27 + node 25 expose `localStorage` as a plain object missing the Storage API
// (no getItem/setItem/clear), so install an in-memory polyfill before tests touch it.
function installStoragePolyfill(target: { localStorage?: unknown; sessionStorage?: unknown }) {
  const make = () => {
    const data = new Map<string, string>();
    return {
      get length() {
        return data.size;
      },
      clear() {
        data.clear();
      },
      getItem(key: string): string | null {
        return data.has(key) ? data.get(key)! : null;
      },
      setItem(key: string, value: string) {
        data.set(key, String(value));
      },
      removeItem(key: string) {
        data.delete(key);
      },
      key(index: number): string | null {
        return Array.from(data.keys())[index] ?? null;
      }
    };
  };
  if (typeof (target.localStorage as { getItem?: unknown })?.getItem !== "function") {
    Object.defineProperty(target, "localStorage", { configurable: true, writable: true, value: make() });
  }
  if (typeof (target.sessionStorage as { getItem?: unknown })?.getItem !== "function") {
    Object.defineProperty(target, "sessionStorage", { configurable: true, writable: true, value: make() });
  }
}

if (typeof window !== "undefined") {
  installStoragePolyfill(window as unknown as { localStorage?: unknown; sessionStorage?: unknown });
}
installStoragePolyfill(globalThis as unknown as { localStorage?: unknown; sessionStorage?: unknown });

if (typeof window !== "undefined") {
  Object.defineProperty(window, "AbortController", {
    configurable: true,
    writable: true,
    value: globalThis.AbortController
  });
  Object.defineProperty(window, "AbortSignal", {
    configurable: true,
    writable: true,
    value: globalThis.AbortSignal
  });
}

const NativeRequest = globalThis.Request;

if (typeof NativeRequest === "function") {
  class RequestWithNormalizedSignal extends NativeRequest {
    constructor(input: ConstructorParameters<typeof Request>[0], init?: ConstructorParameters<typeof Request>[1]) {
      const nextInit = init && "signal" in init ? { ...init, signal: undefined } : init;
      super(input, nextInit);
    }
  }

  Object.defineProperty(globalThis, "Request", {
    configurable: true,
    writable: true,
    value: RequestWithNormalizedSignal
  });
}

if (typeof window !== "undefined" && typeof globalThis.Request === "function") {
  Object.defineProperty(window, "Request", {
    configurable: true,
    writable: true,
    value: globalThis.Request
  });
}

beforeEach(() => {
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
  resetComposerStores();
});

// jsdom has no Web Locks; implement per-name exclusive locks with standard 2-arg and 3-arg overloads.
if (typeof window !== "undefined") {
  const heldLocks = new Map<string, Array<{
    callback: (lock: { name: string } | null) => Promise<unknown> | unknown;
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
    cleanup?: () => void;
  }>>();
  const activeLocks = new Set<string>();

  const pumpLock = (name: string) => {
    if (activeLocks.has(name)) return;
    const queue = heldLocks.get(name);
    const next = queue?.shift();
    if (!next) {
      heldLocks.delete(name);
      return;
    }
    next.cleanup?.();
    activeLocks.add(name);
    Promise.resolve()
      .then(() => next.callback({ name }))
      .then(
        (value) => {
          activeLocks.delete(name);
          next.resolve(value);
          pumpLock(name);
        },
        (error) => {
          activeLocks.delete(name);
          next.reject(error);
          pumpLock(name);
        },
      );
  };

  Object.defineProperty(window.navigator, "locks", { configurable: true, value: {
    request(
      name: string,
      optionsOrCallback:
        | { ifAvailable?: boolean; signal?: AbortSignal }
        | ((lock: { name: string } | null) => Promise<unknown> | unknown),
      maybeCallback?: (lock: { name: string } | null) => Promise<unknown> | unknown,
    ) {
      const options = typeof optionsOrCallback === "function" ? {} : (optionsOrCallback ?? {});
      const callback = typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback;
      if (typeof callback !== "function") {
        return Promise.reject(new TypeError("navigator.locks.request requires a callback"));
      }
      if (options.signal?.aborted) {
        return Promise.reject(options.signal.reason ?? new DOMException("The lock request is aborted.", "AbortError"));
      }
      if (options.ifAvailable && activeLocks.has(name)) {
        return Promise.resolve().then(() => callback(null));
      }
      return new Promise((resolve, reject) => {
        const queue = heldLocks.get(name) ?? [];
        heldLocks.set(name, queue);
        const entry: {
          callback: (lock: { name: string } | null) => Promise<unknown> | unknown;
          resolve: (value: unknown) => void;
          reject: (reason?: unknown) => void;
          cleanup?: () => void;
        } = { callback, resolve, reject };
        if (options.signal) {
          const onAbort = () => {
            const idx = queue.indexOf(entry);
            if (idx !== -1) {
              queue.splice(idx, 1);
              if (queue.length === 0) heldLocks.delete(name);
              reject(options.signal?.reason ?? new DOMException("The lock request is aborted.", "AbortError"));
            }
          };
          options.signal.addEventListener("abort", onAbort, { once: true });
          entry.cleanup = () => options.signal?.removeEventListener("abort", onAbort);
        }
        queue.push(entry);
        pumpLock(name);
      });
    }
  } });
}
class TestBroadcastChannel {
  static channels = new Set<TestBroadcastChannel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) { TestBroadcastChannel.channels.add(this); }
  postMessage(data: unknown) {
    for (const channel of TestBroadcastChannel.channels) {
      if (channel !== this && channel.name === this.name) channel.onmessage?.({ data });
    }
  }
  close() { TestBroadcastChannel.channels.delete(this); }
}
Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: TestBroadcastChannel });

// jsdom has no object URL implementation for local clipboard previews.
URL.createObjectURL = vi.fn(() => `blob:preview-${crypto.randomUUID()}`);
URL.revokeObjectURL = vi.fn();

// jsdom has no scrolling or pointer capture; Radix Select uses both when opening.
if (typeof Element !== "undefined") {
  Element.prototype.scrollIntoView = vi.fn();
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = vi.fn(() => false);
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = vi.fn();
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = vi.fn();
  if (!Element.prototype.getClientRects) {
    Element.prototype.getClientRects = (() => ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    })) as unknown as typeof Element.prototype.getClientRects;
  }
}

// jsdom omits Range layout APIs and document.elementFromPoint required by ProseMirror/Tiptap.
if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = (() => ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    })) as unknown as typeof Range.prototype.getClientRects;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
}
if (typeof document !== "undefined" && typeof document.elementFromPoint !== "function") {
  document.elementFromPoint = () => null;
}
