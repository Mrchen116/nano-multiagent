/** Format an IM server startup failure with ISO timestamp, SQLite/Node error codes, message, and stack trace. */
export function formatStartupError(error: unknown, timestamp = new Date().toISOString()): string {
  if (error instanceof Error) {
    const ext = error as Error & { code?: unknown; errcode?: unknown; errstr?: unknown };
    const tags: string[] = [];
    if (ext.code !== undefined && ext.code !== null && String(ext.code)) {
      tags.push(`code=${String(ext.code)}`);
    }
    if (ext.errcode !== undefined && ext.errcode !== null) {
      tags.push(`errcode=${String(ext.errcode)}`);
    }
    if (typeof ext.errstr === "string" && ext.errstr) {
      tags.push(`errstr=${ext.errstr}`);
    }
    const tagStr = tags.length > 0 ? ` [${tags.join(" ")}]` : "";
    const header = `[${timestamp}] IM server startup failed${tagStr}: ${error.message}`;
    return error.stack ? `${header}\n${error.stack}` : header;
  }
  return `[${timestamp}] IM server startup failed: ${String(error)}`;
}
