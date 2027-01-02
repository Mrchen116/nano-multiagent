const TERMINAL_MCP_ERROR_CODES = new Set<string | number>([
  'NOT_CONNECTED',
  'CONNECTION_CLOSED',
  'SEND_FAILED',
  -32000,
  'EPIPE',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END',
  'ECONNRESET',
]);

const TERMINAL_MCP_ERROR_PATTERNS = [
  /\b(?:NotConnected|ConnectionClosed|NOT_CONNECTED|CONNECTION_CLOSED)\b/i,
  /\b(?:not connected|connection closed|transport(?:\s+is)?\s+closed|stdio\s+transport\s+closed|broken pipe|write EPIPE|stream was destroyed)\b/i,
];

/**
 * Determine whether an error indicates a dead/closed MCP transport rather than a per-call tool refusal or abort.
 *
 * Args:
 *   error: Thrown value from an MCP SDK request or transport operation.
 * Returns:
 *   True when the underlying MCP transport is closed and can no longer serve calls.
 */
export function isMcpTransportClosedError(error: unknown, depth = 0): boolean {
  if (!error || depth > 3) return false;
  if (typeof error === 'string') {
    return TERMINAL_MCP_ERROR_PATTERNS.some((pattern) => pattern.test(error));
  }
  if (typeof error !== 'object') return false;

  const record = error as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
  if (
    (typeof record.code === 'string' || typeof record.code === 'number') &&
    TERMINAL_MCP_ERROR_CODES.has(record.code)
  ) {
    return true;
  }
  if (typeof record.name === 'string' && TERMINAL_MCP_ERROR_PATTERNS.some((pattern) => pattern.test(record.name as string))) {
    return true;
  }
  if (
    typeof record.message === 'string' &&
    TERMINAL_MCP_ERROR_PATTERNS.some((pattern) => pattern.test(record.message as string))
  ) {
    return true;
  }
  return record.cause !== undefined && isMcpTransportClosedError(record.cause, depth + 1);
}

/**
 * Safely check whether an MCP client handle (or partial test mock) reports a closed transport.
 *
 * Args:
 *   client: MCP client handle or test mock.
 * Returns:
 *   True only when the client implements `isClosed()` and returns true.
 */
export function isMcpClientClosed(client: { isClosed?: () => boolean } | undefined): boolean {
  return typeof client?.isClosed === 'function' && client.isClosed();
}
