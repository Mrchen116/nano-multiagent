import type { DatabaseSync } from 'node:sqlite';
import type { ChatStreamReceipt } from '@nano/product-contracts';
import { transaction } from './context.js';
import type { MessageEventFrame } from './message-records.js';

type Pending = {
  write: () => MessageEventFrame | undefined;
  resolve: (result: ChatStreamReceipt) => void;
  reject: (error: unknown) => void;
  receipt: ChatStreamReceipt;
};

const MAX_BYTES = 512 * 1024;
const MAX_FRAMES = 64;
const WINDOW_MS = 6;

/** Group only concurrent text appends. No transaction remains open across an event-loop turn. */
export class DeltaCommits {
  private queue: Pending[] = [];
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private db: DatabaseSync, private publish: (frame: MessageEventFrame) => void) {}

  /** Queue work, including its authority check, until the next durable commit. */
  enqueue(bytes: number, write: Pending['write'], receipt: ChatStreamReceipt): Promise<ChatStreamReceipt> {
    if (this.bytes + bytes > MAX_BYTES) this.flush();
    return new Promise((resolve, reject) => {
      this.queue.push({write, resolve, reject, receipt});
      this.bytes += bytes;
      if (this.queue.length >= MAX_FRAMES || this.bytes >= MAX_BYTES) this.flush();
      else this.timer ??= setTimeout(() => this.flush(), WINDOW_MS);
    });
  }

  /** Drain before non-delta operations, including completion and shutdown. */
  flush(): void {
    if (!this.queue.length) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.bytes = 0;
    const pending = this.queue;
    this.queue = [];
    const committed: {item: Pending; frame?: MessageEventFrame}[] = [];
    try {
      transaction(this.db, () => {
        for (const item of pending) {
          // One invalid sender must not discard another node's accepted work.
          this.db.exec('SAVEPOINT append_delta');
          try {
            committed.push({item, frame: item.write()});
          } catch (error) {
            this.db.exec('ROLLBACK TO append_delta');
            item.reject(error);
          }
          this.db.exec('RELEASE append_delta');
        }
      });
    } catch (error) {
      for (const item of pending) item.reject(error);
      return;
    }
    for (const {item, frame} of committed) {
      try {
        if (frame) this.publish(frame);
        item.resolve(item.receipt);
      } catch (error) {
        item.reject(error);
      }
    }
  }
}
