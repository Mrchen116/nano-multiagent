// Leave capacity on the desktop WebView's HTTP/1 connection pool for interactive
// reads. Hold each slot through the body read, including thumbnail downloads.
const maxActive = 3;
let active = 0;
const waiting = new Set<() => void>();

/** Schedule an auxiliary chat read and discard queued work when its view closes. */
export function backgroundRead<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    function cancel() {
      waiting.delete(start);
      reject(signal.reason);
    }
    async function start() {
      waiting.delete(start);
      signal.removeEventListener("abort", cancel);
      active++;
      try {
        resolve(await read());
      } catch (error) {
        reject(error);
      } finally {
        active--;
        waiting.values().next().value?.();
      }
    }
    if (signal.aborted) cancel();
    else if (active < maxActive) void start();
    else {
      waiting.add(start);
      signal.addEventListener("abort", cancel, {once: true});
    }
  });
}
