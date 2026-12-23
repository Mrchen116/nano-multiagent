/** One non-blocking wait per recovery generation. Only the delay is capped. */
export class RecoveryRetry {
  private timer?: ReturnType<typeof setTimeout>;
  private delayMs = 1_000;

  /** Keep the original deadline if the same generation is already waiting. */
  schedule(run: () => void): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      run();
    }, this.delayMs);
    this.timer.unref();
    this.delayMs = Math.min(this.delayMs * 2, 30_000);
  }

  /** Cancel the pending wait. The owner fences and drains work already in flight. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
