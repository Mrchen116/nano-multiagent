import { TrajectoryValueDecoder } from "@nano/product-contracts/trajectory-wire";
import type { AgentHealthSummary, WorkJournalEvent, WorkProgress } from "@nano/product-contracts";
import type { WorkItem, WorkTurnPage, WorkView } from "@nano/product-contracts/im-work-http";
import { desktopWorkSocketPath } from "./desktop-api";

export type LocalWorkStreamEvent =
  | { kind: "journal"; events: WorkJournalEvent[] }
  | {
      kind: "stream";
      session_id: string;
      turn?: number;
      phase: "start" | "text_delta" | "reasoning_delta" | "end";
      text?: string;
    }
  | { kind: "progress"; progress: WorkProgress | null }
  | { kind: "health"; health: AgentHealthSummary }
  | { kind: "revoked"; reason: "deleted" | "access_lost" };

export interface DesktopLocalWorkStreamOptions {
  ticket: string;
  agentId: string;
  onReady(snapshot: WorkView): void;
  onEvent(event: LocalWorkStreamEvent): void;
  onError(code: string, message: string): void;
  onClose(code: number, reason: string): void;
}

export interface DesktopLocalWorkStreamHandle {
  requestTurns(params: { sessionId: string; beforeTurn?: string; beforeSeq?: number; limit?: number }): Promise<WorkTurnPage>;
  requestItem(params: { sessionId: string; turnId: string; itemId: string }): Promise<WorkItem>;
  close(): void;
}

/** Open a read-only loopback WebSocket directly to the Desktop host's local Node Work bridge. */
export function openDesktopLocalWorkStream(
  options: DesktopLocalWorkStreamOptions,
): DesktopLocalWorkStreamHandle {
  const path = desktopWorkSocketPath({ ticket: options.ticket, agent_id: options.agentId });
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  const decoder = new TrajectoryValueDecoder();
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let requestSeq = 0;
  let closed = false;

  const socket = new WebSocket(url);

  const rejectAllPending = (message: string) => {
    for (const entry of pending.values()) {
      entry.reject(new Error(message));
    }
    pending.clear();
  };

  const handleFrame = (frame: Record<string, unknown>) => {
    const type = frame.type;
    if (type === "work_ready") {
      options.onReady(frame.snapshot as WorkView);
      return;
    }
    if (type === "work_event") {
      options.onEvent(frame.event as LocalWorkStreamEvent);
      return;
    }
    if (type === "work_result") {
      const reqId = typeof frame.requestId === "string" ? frame.requestId : "";
      const waiter = pending.get(reqId);
      if (waiter) {
        pending.delete(reqId);
        waiter.resolve(frame.value);
      }
      return;
    }
    if (type === "work_error") {
      const reqId = typeof frame.requestId === "string" ? frame.requestId : "";
      const code = typeof frame.code === "string" ? frame.code : "work_error";
      const message = typeof frame.message === "string" ? frame.message : "本机工作记录读取失败";
      if (reqId && pending.has(reqId)) {
        const waiter = pending.get(reqId)!;
        pending.delete(reqId);
        waiter.reject(new Error(message));
        return;
      }
      options.onError(code, message);
    }
  };

  socket.onmessage = (event) => {
    if (closed) return;
    try {
      const raw = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (raw.type === "trajectory-fragment") {
        const assembled = decoder.push(raw as never) as Record<string, unknown> | undefined;
        if (assembled) handleFrame(assembled);
        return;
      }
      handleFrame(raw);
    } catch {
      // Ignore malformed transport frames.
    }
  };

  socket.onerror = () => {
    if (closed) return;
    options.onError("socket_error", "本机直连通道异常");
  };

  socket.onclose = (event) => {
    if (closed) return;
    closed = true;
    rejectAllPending(event.reason || "本机直连已断开");
    options.onClose(event.code, event.reason);
  };

  const sendRequest = <T,>(payload: Record<string, unknown>): Promise<T> => {
    if (closed || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("本机直连通道未就绪"));
    }
    const requestId = `lw-${++requestSeq}`;
    return new Promise<T>((resolve, reject) => {
      pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject });
      try {
        socket.send(JSON.stringify({ ...payload, requestId }));
      } catch (err) {
        pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  return {
    requestTurns: (params) =>
      sendRequest<WorkTurnPage>({
        action: "turns",
        sessionId: params.sessionId,
        ...(params.beforeSeq !== undefined ? { beforeSeq: params.beforeSeq } : {}),
        ...(params.beforeTurn ? { beforeTurn: params.beforeTurn } : {}),
        ...(typeof params.limit === "number" ? { limit: params.limit } : {}),
      }),
    requestItem: (params) =>
      sendRequest<WorkItem>({
        action: "item",
        sessionId: params.sessionId,
        turnId: params.turnId,
        itemId: params.itemId,
      }),
    close: () => {
      if (closed) return;
      closed = true;
      rejectAllPending("closed");
      try {
        socket.close();
      } catch {
        // Ignore close errors.
      }
    },
  };
}
