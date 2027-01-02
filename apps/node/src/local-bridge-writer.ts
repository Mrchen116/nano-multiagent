import { Buffer } from 'node:buffer';
import type { Duplex } from 'node:stream';
import { encodeTrajectoryValue } from '@nano/product-contracts';

export const DEFAULT_BRIDGE_MAX_PENDING_FRAMES = 512;
export const DEFAULT_BRIDGE_MAX_PENDING_BYTES = 4 * 1024 * 1024;

export interface LocalBridgeBackpressureOptions {
  /** Hard upper bound on queued + in-flight logical frames per IPC connection before disconnecting a slow consumer. */
  maxPendingFrames?: number;
  /** Hard upper bound on queued + in-flight bytes (including socket write buffer) per IPC connection. */
  maxPendingBytes?: number;
  /** Soft frame watermark at which replaceable transient frames (stream/progress) are skipped. */
  softPendingFrames?: number;
  /** Soft byte watermark at which replaceable transient frames (stream/progress) are skipped. */
  softPendingBytes?: number;
}

interface QueuedFrame {
  parts: string[];
  totalBytes: number;
  resolve: () => void;
}

export interface BridgeFrameWriter {
  sendFrame(frame: unknown): Promise<void>;
  sendChunked(frame: unknown): Promise<void>;
  isBackpressured(): boolean;
  pendingFrames(): number;
  pendingBytes(): number;
  clear(): void;
}

/**
 * Create a bounded FIFO frame writer for a single local IPC connection.
 *
 * Enqueues all fragments of `sendChunked` atomically to prevent `trajectory-fragment`
 * interleaving across concurrent callers, tracks pending frames/bytes (including
 * `socket.writableLength`), and triggers `onOverflow` + `socket.destroy()` when a
 * slow consumer exceeds hard limits.
 *
 * Args:
 *   socket: Connected local IPC `Duplex` stream (`net.Socket` or test double).
 *   options: Optional soft/hard watermark overrides and synchronous overflow callback.
 *
 * Returns:
 *   A `BridgeFrameWriter` controlling writes, backpressure queries, and queue cleanup.
 */
export function createBridgeFrameWriter(
  socket: Duplex,
  options: LocalBridgeBackpressureOptions & { onOverflow?: () => void } = {},
): BridgeFrameWriter {
  const maxPendingFrames = Math.max(1, Math.floor(options.maxPendingFrames ?? DEFAULT_BRIDGE_MAX_PENDING_FRAMES));
  const maxPendingBytes = Math.max(1, Math.floor(options.maxPendingBytes ?? DEFAULT_BRIDGE_MAX_PENDING_BYTES));
  const softPendingFrames = Math.max(
    1,
    Math.min(maxPendingFrames, Math.floor(options.softPendingFrames ?? Math.max(1, Math.floor(maxPendingFrames / 2)))),
  );
  const softPendingBytes = Math.max(
    1,
    Math.min(maxPendingBytes, Math.floor(options.softPendingBytes ?? Math.max(1, Math.floor(maxPendingBytes / 2)))),
  );

  const queue: QueuedFrame[] = [];
  let queueHead = 0;
  let queuedBytes = 0;
  let activeFrame: QueuedFrame | null = null;
  let activePartIndex = 0;
  let activeRemainingBytes = 0;
  let inFlightWrite = false;
  let inFlightChunkBytes = 0;
  let draining = false;
  let closed = false;

  const queuedCount = () => queue.length - queueHead;
  const pendingFrames = () => queuedCount() + (activeFrame ? 1 : 0);
  const pendingBytes = () =>
    queuedBytes + activeRemainingBytes + Math.max(inFlightChunkBytes, socket.writableLength);

  const clear = () => {
    closed = true;
    const toResolve: QueuedFrame[] = [];
    if (activeFrame) {
      toResolve.push(activeFrame);
      activeFrame = null;
    }
    for (let i = queueHead; i < queue.length; i++) {
      const entry = queue[i];
      if (entry) toResolve.push(entry);
    }
    queue.length = 0;
    queueHead = 0;
    queuedBytes = 0;
    activePartIndex = 0;
    activeRemainingBytes = 0;
    inFlightWrite = false;
    inFlightChunkBytes = 0;
    for (const entry of toResolve) {
      entry.parts.length = 0;
      entry.resolve();
    }
  };

  const drain = () => {
    if (draining || closed) return;
    draining = true;
    try {
      while (!closed && !inFlightWrite) {
        if (!activeFrame) {
          if (queueHead >= queue.length) {
            queue.length = 0;
            queueHead = 0;
            return;
          }
          const next = queue[queueHead]!;
          queue[queueHead] = undefined as unknown as QueuedFrame;
          queueHead += 1;
          if (queueHead > 64 && queueHead * 2 >= queue.length) {
            queue.splice(0, queueHead);
            queueHead = 0;
          }
          queuedBytes -= next.totalBytes;
          activeFrame = next;
          activePartIndex = 0;
          activeRemainingBytes = next.totalBytes;
        }
        if (socket.destroyed || !socket.writable) {
          clear();
          return;
        }
        const line = activeFrame.parts[activePartIndex]!;
        activeFrame.parts[activePartIndex] = '';
        activePartIndex += 1;
        const chunkBytes = Buffer.byteLength(line, 'utf8');
        activeRemainingBytes -= chunkBytes;
        inFlightWrite = true;
        inFlightChunkBytes = chunkBytes;

        let syncDone = false;
        let asyncCallback = false;
        const onWritten = (error?: Error | null) => {
          inFlightWrite = false;
          inFlightChunkBytes = 0;
          if (closed) return;
          if (error) {
            clear();
            return;
          }
          if (activeFrame && activePartIndex >= activeFrame.parts.length) {
            const done = activeFrame;
            activeFrame = null;
            activePartIndex = 0;
            activeRemainingBytes = 0;
            done.resolve();
          }
          if (asyncCallback) {
            drain();
          } else {
            syncDone = true;
          }
        };

        try {
          socket.write(line, onWritten);
        } catch {
          inFlightWrite = false;
          inFlightChunkBytes = 0;
          clear();
          return;
        }
        if (!syncDone) {
          asyncCallback = true;
          return;
        }
      }
    } finally {
      draining = false;
    }
  };

  const enqueue = (parts: string[], totalBytes: number): Promise<void> => {
    if (closed || socket.destroyed || !socket.writable || parts.length === 0) {
      return Promise.resolve();
    }
    const curFrames = pendingFrames();
    const curBytes = pendingBytes();
    // Allow a single large RPC/trajectory response to start on an idle connection while
    // strictly bounding any backlog once frames or socket buffers accumulate.
    const hasBacklog = curFrames > 0 || socket.writableLength > 0;
    if (hasBacklog && (curFrames + 1 > maxPendingFrames || curBytes + totalBytes > maxPendingBytes)) {
      clear();
      try {
        options.onOverflow?.();
      } finally {
        if (!socket.destroyed) socket.destroy();
      }
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      queue.push({ parts, totalBytes, resolve });
      queuedBytes += totalBytes;
      drain();
    });
  };

  return {
    sendFrame(frame: unknown): Promise<void> {
      if (closed || socket.destroyed || !socket.writable) return Promise.resolve();
      const line = JSON.stringify(frame) + '\n';
      return enqueue([line], Buffer.byteLength(line, 'utf8'));
    },
    sendChunked(frame: unknown): Promise<void> {
      if (closed || socket.destroyed || !socket.writable) return Promise.resolve();
      const parts: string[] = [];
      let totalBytes = 0;
      for (const part of encodeTrajectoryValue(frame)) {
        const line = JSON.stringify(part) + '\n';
        parts.push(line);
        totalBytes += Buffer.byteLength(line, 'utf8');
      }
      return enqueue(parts, totalBytes);
    },
    isBackpressured(): boolean {
      return pendingFrames() >= softPendingFrames || pendingBytes() >= softPendingBytes;
    },
    pendingFrames,
    pendingBytes,
    clear,
  };
}
