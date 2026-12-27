/**
 * Short-window batcher for high-frequency streaming `message.delta` events.
 *
 * Coalesces bursts of incoming deltas into a single flush per animation frame
 * (or ~50ms when `requestAnimationFrame` is unavailable / tab is hidden), while
 * allowing callers to `flush()` synchronously before any ordering-sensitive
 * lifecycle event (`message.completed`, `message.discarded`, `message.created`,
 * `turn.end`, etc.) so zero deltas are lost or reordered.
 */
export interface DeltaBatcher<T> {
  enqueue(item: T): void;
  flush(): void;
  clear(): void;
  pendingCount(): number;
}

export function createDeltaBatcher<T>(
  onFlush: (batch: T[]) => void,
  options?: { maxDelayMs?: number },
): DeltaBatcher<T> {
  const maxDelayMs = options?.maxDelayMs ?? 50;
  let queue: T[] = [];
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  function cancelScheduled() {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = null;
  }

  function flush() {
    cancelScheduled();
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    onFlush(batch);
  }

  function enqueue(item: T) {
    queue.push(item);
    if (rafId !== null || timerId !== null) return;
    const canUseRaf =
      typeof requestAnimationFrame === "function" &&
      (typeof document === "undefined" || document.visibilityState !== "hidden");
    if (canUseRaf) {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        flush();
      });
    }
    // Always arm a bounded fallback timer so background tabs never stall delta delivery.
    timerId = setTimeout(() => {
      timerId = null;
      flush();
    }, maxDelayMs);
  }

  function clear() {
    cancelScheduled();
    queue = [];
  }

  function pendingCount() {
    return queue.length;
  }

  return { enqueue, flush, clear, pendingCount };
}
