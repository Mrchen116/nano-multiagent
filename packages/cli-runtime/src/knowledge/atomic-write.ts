import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalAgentPath } from '../agent-home.js';

export interface DocumentFsStat {
  version: string;
}

export interface DocumentFsLstat {
  type: 'file' | 'directory' | 'symlink' | 'other';
}

export type DocumentWriteGuard =
  | { kind: 'createIfAbsent' }
  | { kind: 'replaceIfVersion'; version: string };

export interface DocumentWriteResult {
  after: string;
  version: string;
}

/**
 * Minimal structural filesystem contract shared by `MemoryDocuments` and `roleDocument`.
 *
 * Satisfied directly by DSH's `@deepseek-ai/dsh-fs` `FileSystem` and by
 * `createNodeDocumentFileSystem()` in zero-DSH `@nano/cli-runtime` environments.
 */
export interface DocumentFileSystem<TPath = unknown> {
  readonly sandboxMode?: string;
  resolve(path: string): Promise<TPath>;
  contains(root: TPath, target: TPath): boolean;
  processPath(target: TPath): string;
  stat(target: TPath): Promise<DocumentFsStat | undefined>;
  lstat(path: string): Promise<DocumentFsLstat | undefined>;
  readText(target: TPath): Promise<string>;
  writeText(
    target: TPath,
    content: string,
    guard?: DocumentWriteGuard,
    signal?: AbortSignal,
    policy?: { mode?: string; workspaceRoot?: string },
  ): Promise<DocumentWriteResult>;
}

/**
 * Error with DSH-compatible stale-version error codes for optimistic concurrency control.
 */
export class DocumentFsError extends Error {
  constructor(
    readonly code: 'FS_STALE_VERSION' | 'FS_NOT_OBSERVED',
    message: string,
  ) {
    super(message);
    this.name = 'DocumentFsError';
  }
}

/**
 * Read a UTF-8 text file, returning empty string when the file does not exist.
 *
 * Args:
 *   path: File path to read.
 * Returns:
 *   UTF-8 file contents or empty string on ENOENT.
 */
export async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

const WINDOWS_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Atomically write text via a same-filesystem temp file and rename.
 *
 * Args:
 *   path: Destination file path.
 *   text: UTF-8 contents to persist.
 *   signal: Optional abort signal checked before commit rename.
 */
export async function atomicWrite(path: string, text: string, signal?: AbortSignal): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text);
    signal?.throwIfAborted();
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (process.platform !== 'win32' || attempt >= 6 || !WINDOWS_LOCK_CODES.has(code)) throw error;
        await delay(25 * 2 ** attempt);
      }
    }
  } finally {
    await rm(temporary, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
  }
}

function contentVersion(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Create a pure Node.js `DocumentFileSystem` with zero DSH dependencies.
 *
 * Returns:
 *   DocumentFileSystem implementation backed by `node:fs/promises`.
 */
export function createNodeDocumentFileSystem(): DocumentFileSystem<string> {
  return {
    async resolve(path: string): Promise<string> {
      return canonicalAgentPath(path);
    },
    contains(root: string, target: string): boolean {
      const rel = relative(resolve(root), resolve(target));
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    },
    processPath(target: string): string {
      return target;
    },
    async stat(target: string): Promise<DocumentFsStat | undefined> {
      try {
        const info = await stat(target);
        if (!info.isFile()) return undefined;
        const text = await readFile(target, 'utf8');
        return { version: contentVersion(text) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async lstat(path: string): Promise<DocumentFsLstat | undefined> {
      try {
        const info = await lstat(path);
        if (info.isSymbolicLink()) return { type: 'symlink' };
        if (info.isDirectory()) return { type: 'directory' };
        if (info.isFile()) return { type: 'file' };
        return { type: 'other' };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async readText(target: string): Promise<string> {
      return readFile(target, 'utf8');
    },
    async writeText(
      target: string,
      content: string,
      guard?: DocumentWriteGuard,
      signal?: AbortSignal,
    ): Promise<DocumentWriteResult> {
      signal?.throwIfAborted();
      let existing: string | undefined;
      try {
        existing = await readFile(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (guard?.kind === 'createIfAbsent' && existing !== undefined) {
        throw new DocumentFsError('FS_STALE_VERSION', `File already exists: ${target}`);
      }
      if (guard?.kind === 'replaceIfVersion') {
        if (existing === undefined || contentVersion(existing) !== guard.version) {
          throw new DocumentFsError('FS_STALE_VERSION', `Stale file version for ${target}`);
        }
      }
      await atomicWrite(target, content, signal);
      return { after: content, version: contentVersion(content) };
    },
  };
}
