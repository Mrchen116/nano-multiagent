/** A failed send whose delivery status tells the durable owner whether reconciliation is needed. */
export class RelayDeliveryError extends Error {
  constructor(
    message: string,
    readonly delivery: 'not-sent' | 'unknown' | 'rejected',
    readonly code?: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'RelayDeliveryError';
  }
}
