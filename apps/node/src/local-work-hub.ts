import type { AgentHealthSummary, WorkJournalEvent, WorkProgress } from '@nano/product-contracts';

export type LocalWorkEventPayload =
  | { kind: 'journal'; events: WorkJournalEvent[] }
  | {
      kind: 'stream';
      session_id: string;
      turn?: number;
      phase: 'start' | 'text_delta' | 'reasoning_delta' | 'end';
      text?: string;
    }
  | { kind: 'progress'; progress: WorkProgress | null }
  | { kind: 'health'; health: AgentHealthSummary }
  | { kind: 'revoked'; reason: 'deleted' | 'access_lost' };

interface ObserverEntry {
  observerId: string;
  agentId: string;
  send: (event: LocalWorkEventPayload) => void;
}

interface PendingStreamBuffer {
  agentId: string;
  sessionId: string;
  turn?: number;
  phase: 'text_delta' | 'reasoning_delta';
  text: string;
  timer: NodeJS.Timeout;
}

interface RawStreamFrame {
  type?: string;
  turn?: number;
  chunk?: { type?: string; text?: string };
}

const STREAM_COALESCE_MS = 50;

/** Process-local pub/sub hub bridging durable journal appends, live stream deltas, progress, and revocations to Desktop IPC observers. */
export class LocalWorkHub {
  private readonly observers = new Map<string, ObserverEntry>();
  private readonly observersByAgent = new Map<string, Set<string>>();
  private readonly latestProgressByAgent = new Map<string, WorkProgress>();
  private readonly streamBuffers = new Map<string, PendingStreamBuffer>();

  subscribe(
    observerId: string,
    agentId: string,
    send: (event: LocalWorkEventPayload) => void,
  ): () => void {
    this.unsubscribe(observerId);
    this.observers.set(observerId, { observerId, agentId, send });
    let set = this.observersByAgent.get(agentId);
    if (!set) {
      set = new Set();
      this.observersByAgent.set(agentId, set);
    }
    set.add(observerId);
    return () => this.unsubscribe(observerId);
  }

  unsubscribe(observerId: string): void {
    const existing = this.observers.get(observerId);
    if (!existing) return;
    this.observers.delete(observerId);
    const set = this.observersByAgent.get(existing.agentId);
    if (set) {
      set.delete(observerId);
      if (set.size === 0) {
        this.observersByAgent.delete(existing.agentId);
        this.clearAgentStreamBuffers(existing.agentId);
      }
    }
  }

  hasSubscribers(agentId: string): boolean {
    return (this.observersByAgent.get(agentId)?.size ?? 0) > 0;
  }

  latestProgress(agentId: string): WorkProgress | undefined {
    return this.latestProgressByAgent.get(agentId);
  }

  publishJournalEvent(event: WorkJournalEvent): void {
    if (!this.hasSubscribers(event.root_agent_id)) return;
    if (event.type === 'message' || event.type === 'turn_end' || event.type === 'run_completed' || event.type === 'run_failed' || event.type === 'run_cancelled') {
      this.flushStreamBuffer(event.root_agent_id, event.session_id);
    }
    this.broadcast(event.root_agent_id, { kind: 'journal', events: [event] });
  }

  publishProgress(agentId: string, progress?: WorkProgress | null): void {
    if (progress) this.latestProgressByAgent.set(agentId, progress);
    else this.latestProgressByAgent.delete(agentId);
    if (!this.hasSubscribers(agentId)) return;
    this.broadcast(agentId, { kind: 'progress', progress: progress ?? null });
  }

  publishHealth(agentId: string, health: AgentHealthSummary): void {
    if (!this.hasSubscribers(agentId)) return;
    this.broadcast(agentId, { kind: 'health', health });
  }

  publishStreamFrame(agentId: string, sessionId: string, rawFrame: unknown): void {
    if (!this.hasSubscribers(agentId)) return;
    const frame = rawFrame as RawStreamFrame | null | undefined;
    if (!frame || typeof frame !== 'object') return;
    if (frame.type === 'start') {
      this.flushStreamBuffer(agentId, sessionId);
      this.broadcast(agentId, {
        kind: 'stream',
        session_id: sessionId,
        ...(typeof frame.turn === 'number' ? { turn: frame.turn } : {}),
        phase: 'start',
      });
      return;
    }
    if (frame.type === 'end') {
      this.flushStreamBuffer(agentId, sessionId);
      this.broadcast(agentId, {
        kind: 'stream',
        session_id: sessionId,
        ...(typeof frame.turn === 'number' ? { turn: frame.turn } : {}),
        phase: 'end',
      });
      return;
    }
    if (frame.type === 'chunk' && frame.chunk && typeof frame.chunk.text === 'string' && frame.chunk.text.length > 0) {
      const phase =
        frame.chunk.type === 'text-delta'
          ? 'text_delta'
          : frame.chunk.type === 'reasoning-delta'
            ? 'reasoning_delta'
            : null;
      if (!phase) return;
      const key = `${agentId}::${sessionId}`;
      const existing = this.streamBuffers.get(key);
      if (existing && existing.phase !== phase) {
        this.flushStreamBuffer(agentId, sessionId);
      }
      const active = this.streamBuffers.get(key);
      if (active) {
        active.text += frame.chunk.text;
        return;
      }
      const timer = setTimeout(() => {
        this.flushStreamBuffer(agentId, sessionId);
      }, STREAM_COALESCE_MS);
      timer.unref();
      this.streamBuffers.set(key, {
        agentId,
        sessionId,
        ...(typeof frame.turn === 'number' ? { turn: frame.turn } : {}),
        phase,
        text: frame.chunk.text,
        timer,
      });
    }
  }

  revokeAgent(agentId: string, reason: 'deleted' | 'access_lost'): void {
    this.latestProgressByAgent.delete(agentId);
    this.clearAgentStreamBuffers(agentId);
    const ids = [...(this.observersByAgent.get(agentId) ?? [])];
    if (ids.length === 0) return;
    this.broadcast(agentId, { kind: 'revoked', reason });
    for (const id of ids) {
      this.unsubscribe(id);
    }
  }

  close(): void {
    for (const buf of this.streamBuffers.values()) clearTimeout(buf.timer);
    this.streamBuffers.clear();
    this.observers.clear();
    this.observersByAgent.clear();
    this.latestProgressByAgent.clear();
  }

  private flushStreamBuffer(agentId: string, sessionId: string): void {
    const key = `${agentId}::${sessionId}`;
    const buf = this.streamBuffers.get(key);
    if (!buf) return;
    clearTimeout(buf.timer);
    this.streamBuffers.delete(key);
    if (!buf.text) return;
    this.broadcast(agentId, {
      kind: 'stream',
      session_id: buf.sessionId,
      ...(buf.turn !== undefined ? { turn: buf.turn } : {}),
      phase: buf.phase,
      text: buf.text,
    });
  }

  private clearAgentStreamBuffers(agentId: string): void {
    for (const [key, buf] of this.streamBuffers) {
      if (buf.agentId === agentId) {
        clearTimeout(buf.timer);
        this.streamBuffers.delete(key);
      }
    }
  }

  private broadcast(agentId: string, event: LocalWorkEventPayload): void {
    const ids = this.observersByAgent.get(agentId);
    if (!ids) return;
    for (const id of [...ids]) {
      const entry = this.observers.get(id);
      if (!entry) continue;
      try {
        entry.send(event);
      } catch {
        // Ignore broken observer writes; socket cleanup will unsubscribe.
      }
    }
  }
}
