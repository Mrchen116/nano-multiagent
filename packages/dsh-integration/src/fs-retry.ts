import { rename } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const RETRYABLE_WIN32_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** Shared retry options for recursive `rm()` cleanup under Windows Defender / delayed handle release. */
export const WINDOWS_RM_RETRY_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 8,
  retryDelay: 80,
} as const;

/**
 * Rename a file or directory with bounded retries on transient Windows file-lock errors.
 *
 * Args:
 *   source: Temporary or source path.
 *   target: Destination path to replace or create.
 *   options: Optional retry count and base delay for tests.
 */
export async function renameWithRetry(
  source: string,
  target: string,
  options: { maxAttempts?: number; baseDelayMs?: number } = {},
): Promise<void> {
  const maxAttempts = options.maxAttempts ?? 8;
  const customBaseDelay = options.baseDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(source, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= maxAttempts || !code || !RETRYABLE_WIN32_FS_CODES.has(code)) {
        throw error;
      }
      const delayMs =
        customBaseDelay !== undefined
          ? customBaseDelay * attempt
          : Math.min(1600, 25 * 2 ** (attempt - 1));
      await sleep(delayMs);
    }
  }
}
