import {viewerRequest} from '@nano/product-contracts/window-bridge';
import {trajectoryHttp} from '@nano/product-contracts/im-trajectory-http';
import type {PartitionRuntime} from './runtime-partitions.js';
import WebSocket from 'ws';
import http from 'node:http';
import https from 'node:https';
import { TRAJECTORY_MAX_BYTES, encodeTrajectoryValue, type TrajectoryRequest, type TrajectoryScope } from '@nano/product-contracts';

/** Owns outbound readers independently of the device's business ACK queue. */
export class NodeTrajectory {
  private readonly sockets = new Map<string, WebSocket>();
  constructor(private readonly options: { direct?: boolean; imUrl: string; runtime: Pick<PartitionRuntime, 'request'>; valid: (scope: TrajectoryScope) => boolean }) {}

  /** Pair a short-lived observer with the configured IM, never a supplied destination. */
  prepare(scope: TrajectoryScope, ticket: string): void {
    this.close(scope.observerId);
    if (!this.options.valid(scope)) return;
    const url = trajectoryHttp.node.socketUrl(this.options.imUrl, {ticket});
    // Match the control relay: ws supplies createConnection and otherwise
    // bypasses the global agent that owns this node's configured proxy.
    const socket = new WebSocket(url, {agent:this.options.direct ? false : url.protocol === 'wss:' ? https.globalAgent : http.globalAgent, handshakeTimeout: 12_000});
    this.sockets.set(scope.observerId, socket);
    let initialized = false;
    const active = () => this.sockets.get(scope.observerId) === socket && this.options.valid(scope);
    const write = async (value: unknown) => {
      try {
        for (const part of encodeTrajectoryValue(value)) {
          const text = JSON.stringify(part), size = Buffer.byteLength(text);
          if (!active() || socket.readyState !== WebSocket.OPEN) return;
          if (size > TRAJECTORY_MAX_BYTES || socket.bufferedAmount + size > TRAJECTORY_MAX_BYTES) { this.close(scope.observerId); return; }
          // Drain each fragment before sending the next on this dedicated observer socket.
          await new Promise<void>((resolve, reject) => socket.send(text, error => error ? reject(error) : resolve()));
        }
      } catch { this.close(scope.observerId); }
    };
    socket.once('open', () => {
      void this.options.runtime.request('trajectory.prepare', scope).then(value => {
        initialized = true;
        if (!active()) { void this.options.runtime.request('trajectory.close', { observerId: scope.observerId }).catch(() => {}); return; }
        void write({ type: 'ready', observerId: scope.observerId, ...value as object });
      }).catch(error => { void write({ type: 'failed', observerId: scope.observerId, message: String(error) }).finally(() => socket.close(1011)); });
    });
    socket.on('message', raw => {
      const bytes = Array.isArray(raw) ? raw.reduce((size, item) => size + item.byteLength, 0) : raw.byteLength;
      if (!active() || !initialized || bytes > TRAJECTORY_MAX_BYTES) { this.close(scope.observerId); return; }
      let request: TrajectoryRequest, attachmentAuthorized: boolean;
      try {
        const frame = JSON.parse(raw.toString());
        request = viewerRequest.parse(frame);
        attachmentAuthorized = frame.attachmentAuthorized === true;
      } catch { this.close(scope.observerId); return; }
      // A long next must not delay abort or another reader.
      void this.options.runtime.request(`trajectory.${request.type}`, {
        observerId: scope.observerId, method: request.method, params: request.params, streamId: request.streamId,
        ...(request.type === 'open' && request.initialBatch === true ? { initialBatch: true } : {}),
        ...(attachmentAuthorized ? { attachmentAuthorized: true } : {}),
      }).then(value => write({ type: 'result', observerId: scope.observerId, requestId: request.requestId, value }))
        .catch(error => write({ type: 'error', observerId: scope.observerId, requestId: request.requestId,
          code: String(error).includes('generation_changed') ? 'generation_changed' : 'trajectory_read_failed', message: error instanceof Error ? error.message : String(error) }));
    });
    socket.on('error', () => this.close(scope.observerId));
    socket.once('close', () => {
      if (this.sockets.get(scope.observerId) === socket) this.sockets.delete(scope.observerId);
      if (initialized) void this.options.runtime.request('trajectory.close', { observerId: scope.observerId }).catch(() => {});
    });
  }

  close(observerId: string): void {
    const socket = this.sockets.get(observerId);
    this.sockets.delete(observerId);
    socket?.terminate();
  }
  closeAll(): void { for (const id of this.sockets.keys()) this.close(id); }
}
