import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './context.js';

type Pending = {
  stage: () => () => void;
  reject: (error: unknown) => void;
};

const MAX_BYTES = 512 * 1024;
const MAX_WRITES = 64;
const WINDOW_MS = 6;

/** Bound the number of independent writers sharing one WAL sync. Never await inside the transaction. */
export class ChatCommits {
  private queue: Pending[] = [];
  private bytes = 0;
  private burstUntil = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private db: DatabaseSync) {}

  /** An HTTP request can join a pending stream batch without delaying idle chats. */
  get pending(): boolean {
    return this.queue.length > 0;
  }

  /** Keep a busy stream's next window open across the gap between socket callbacks. */
  get batching(): boolean {
    return this.pending || performance.now() < this.burstUntil;
  }

  /** Leave in-flight HTTP handlers on their immediate path during server shutdown. */
  shutdown(): void {
    this.flush();
    this.burstUntil = 0;
  }

  /** Stage a synchronous, savepoint-safe write that returns its post-commit publication. */
  enqueue<T>(bytes: number, write: () => () => T): Promise<T> {
    if (this.bytes + bytes > MAX_BYTES) this.flush();
    return new Promise((resolve, reject) => {
      const stage = () => {
        const publish = write();
        return () => resolve(publish());
      };
      this.queue.push({ stage, reject });
      this.bytes += bytes;
      if (this.queue.length >= MAX_WRITES || this.bytes >= MAX_BYTES) this.flush();
      else this.timer ??= setTimeout(() => this.flush(), WINDOW_MS);
    });
  }

  /** Drain before a stream terminal, unrelated node operation or shutdown. */
  flush(): void {
    if (!this.queue.length) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.bytes = 0;
    const pending = this.queue;
    this.queue = [];
    const committed: Array<() => void> = [];
    try {
      transaction(this.db, () => {
        for (const item of pending) {
          // Reject one writer independently unless SQLite invalidated the outer transaction.
          this.db.exec('SAVEPOINT chat_write');
          try {
            const publish = item.stage();
            committed.push(() => {
              try {
                publish();
              } catch (error) {
                item.reject(error);
              }
            });
          } catch (error) {
            this.db.exec('ROLLBACK TO chat_write');
            item.reject(error);
          }
          this.db.exec('RELEASE chat_write');
        }
      });
    } catch (error) {
      for (const item of pending) item.reject(error);
      return;
    }
    for (const publish of committed) publish();
    if (pending.length >= 4) this.burstUntil = performance.now() + WINDOW_MS;
  }
}
