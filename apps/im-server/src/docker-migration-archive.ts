import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, link, lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import {
  createWindowsPrivate,
  unlinkWithRetry,
  type WindowsPrivateKind,
} from "./windows-private.js";

/** Security notice returned when a Windows export falls back to a non-NTFS / non-ACL volume. */
export const NON_NTFS_SECURITY_NOTICE =
  "已导出到目标目录；该存储位置不支持 NTFS 私有权限隔离，迁移包内含完整历史数据与会话密钥，部署完成后请及时删除。";

const STAGING_FALLBACK_CODES = new Set([
  "EACLUNSUPPORTED",
  "EROFS",
  "EACCES",
  "EPERM",
]);

const WINDOWS_HARDLINK_FALLBACK_CODES = new Set([
  "EXDEV",
  "EPERM",
  "ENOTSUP",
  "ENOSYS",
  "EINVAL",
  "EACCES",
  "ENOLINK",
]);

const SHARED_TEMP_STALE_MS = 2 * 60 * 60 * 1000;

/** Injectable low-level filesystem primitives used by unit tests to cover Windows/POSIX publish tiers deterministically. */
export interface ArchivePlatformOps {
  platform?: NodeJS.Platform;
  createWindowsPrivate?: (path: string, kind: WindowsPrivateKind) => void;
  link?: (existingPath: string, newPath: string) => Promise<void>;
  rename?: (oldPath: string, newPath: string) => Promise<void>;
  unlink?: (path: string) => Promise<void>;
  mkdir?: (path: string, options: { recursive: boolean; mode?: number }) => Promise<string | undefined>;
  streamCopy?: (sourcePath: string, destinationPath: string, flags: "r+" | "wx") => Promise<void>;
  tempRoot?: string;
}

export interface PublishArchiveOutcome {
  storageAclProtected: boolean;
  securityNotice?: string;
}

function isInsideOrEqual(parentDir: string, candidateDir: string, platform: NodeJS.Platform): boolean {
  const normalizedParent = resolve(parentDir);
  const normalizedCandidate = resolve(candidateDir);
  const rel =
    platform === "win32"
      ? relative(normalizedParent.toLowerCase(), normalizedCandidate.toLowerCase())
      : relative(normalizedParent, normalizedCandidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isEnospcError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const text = error instanceof Error ? error.message : String(error);
  return (
    code === "ENOSPC" ||
    /ENOSPC|database or disk is full|no space left on device/i.test(text)
  );
}

/** Sweep legacy or stale `.staging-*` directories; when `minAgeMs` is provided, in-flight concurrent runs are spared. */
export async function cleanupStaleStagingDirs(
  dir: string,
  options?: { minAgeMs?: number; nowMs?: number },
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const nowMs = options?.nowMs ?? Date.now();
  const minAgeMs = options?.minAgeMs ?? 0;
  for (const entry of entries) {
    if (!entry.name.startsWith(".staging-")) continue;
    const target = join(dir, entry.name);
    if (minAgeMs > 0) {
      const info = await lstat(target).catch(() => undefined);
      if (!info || nowMs - info.mtimeMs < minAgeMs) continue;
    }
    await rm(target, { recursive: true, force: true }).catch(() => {});
  }
}

async function resolveSafeUserTempStagingRoot(
  platform: NodeJS.Platform,
  baseTempDir: string,
): Promise<{ root: string; isDedicated: boolean }> {
  if (platform === "win32") {
    return { root: join(baseTempDir, "crewden-migration-staging"), isDedicated: false };
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const candidate = join(
    baseTempDir,
    uid !== undefined ? `crewden-migration-staging-${uid}` : "crewden-migration-staging",
  );
  try {
    await mkdir(candidate, { recursive: true, mode: 0o700 });
    const info = await lstat(candidate);
    if (
      info.isSymbolicLink() ||
      !info.isDirectory() ||
      (uid !== undefined && info.uid !== uid)
    ) {
      const fresh = await mkdtemp(join(baseTempDir, "crewden-migration-"));
      await chmod(fresh, 0o700).catch(() => {});
      return { root: fresh, isDedicated: true };
    }
    await chmod(candidate, 0o700).catch(() => {});
    return { root: candidate, isDedicated: false };
  } catch {
    const fresh = await mkdtemp(join(baseTempDir, "crewden-migration-"));
    await chmod(fresh, 0o700).catch(() => {});
    return { root: fresh, isDedicated: true };
  }
}

/**
 * Prepare a local private staging directory strictly outside `resolvedOutputDir`.
 * On Windows, enforces NTFS private ACL via `createWindowsPrivate(..., "export")` and falls back to
 * the local user temp volume if `sourceDbDir` is read-only, overlaps `outputDir`, or lives on non-NTFS.
 */
export async function preparePrivateStagingDir(params: {
  sourceDbDir: string;
  resolvedOutputDir: string;
  ops?: ArchivePlatformOps;
}): Promise<{ stagingDir: string; archiveTempPath: string; cleanupParentDir?: string }> {
  const platform = params.ops?.platform ?? process.platform;
  const winPrivate = params.ops?.createWindowsPrivate ?? createWindowsPrivate;
  const mkdirFn = params.ops?.mkdir ?? mkdir;
  const baseTemp = params.ops?.tempRoot ?? tmpdir();

  const sourceCandidate = join(resolve(params.sourceDbDir), ".migration-staging");
  const candidates: Array<{ kind: "source" | "temp"; root?: string }> = [];
  if (!isInsideOrEqual(params.resolvedOutputDir, sourceCandidate, platform)) {
    candidates.push({ kind: "source", root: sourceCandidate });
  }
  if (!isInsideOrEqual(params.resolvedOutputDir, baseTemp, platform)) {
    candidates.push({ kind: "temp" });
  }

  let lastError: unknown;
  for (const candidate of candidates) {
    let parentRoot: string;
    let dedicatedParent: string | undefined;
    try {
      if (candidate.kind === "source") {
        parentRoot = candidate.root!;
        await mkdirFn(parentRoot, { recursive: true, mode: 0o700 });
        if (platform !== "win32") {
          await chmod(parentRoot, 0o700).catch(() => {});
        }
        await cleanupStaleStagingDirs(parentRoot, { minAgeMs: SHARED_TEMP_STALE_MS }).catch(() => {});
      } else {
        const resolved = await resolveSafeUserTempStagingRoot(platform, baseTemp);
        parentRoot = resolved.root;
        if (resolved.isDedicated) dedicatedParent = parentRoot;
        if (isInsideOrEqual(params.resolvedOutputDir, parentRoot, platform)) {
          if (dedicatedParent) {
            await rm(dedicatedParent, { recursive: true, force: true }).catch(() => {});
          }
          continue;
        }
        if (platform === "win32") {
          await mkdirFn(parentRoot, { recursive: true, mode: 0o700 });
        }
        if (!resolved.isDedicated) {
          await cleanupStaleStagingDirs(parentRoot, { minAgeMs: SHARED_TEMP_STALE_MS }).catch(() => {});
        }
      }

      const stagingDir = join(parentRoot, `.staging-${randomUUID()}`);
      if (platform === "win32") {
        winPrivate(stagingDir, "export");
      } else {
        await mkdirFn(stagingDir, { recursive: true, mode: 0o700 });
        await chmod(stagingDir, 0o700).catch(() => {});
      }
      return {
        stagingDir,
        archiveTempPath: join(stagingDir, "archive.tmp"),
        cleanupParentDir: dedicatedParent,
      };
    } catch (error) {
      if (dedicatedParent) {
        await rm(dedicatedParent, { recursive: true, force: true }).catch(() => {});
      }
      if (isEnospcError(error)) {
        throw error;
      }
      const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "";
      if (STAGING_FALLBACK_CODES.has(code)) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to create a private local staging directory for migration export");
}

function writeOctalField(buf: Buffer, offset: number, length: number, value: number): void {
  const digits = length - 1;
  const octal = Math.max(0, Math.floor(value)).toString(8).padStart(digits, "0");
  if (octal.length > digits) {
    throw new Error(`Tar header value ${value} overflows ${length}-byte octal field`);
  }
  buf.write(octal, offset, digits, "ascii");
  buf[offset + digits] = 0;
}

function splitUstarNameAndPrefix(entryPath: string): {
  name: string;
  prefix: string;
  needsPax: boolean;
} {
  const hasNonAscii = /[^\x20-\x7e]/.test(entryPath);
  const totalBytes = Buffer.byteLength(entryPath, "utf8");
  if (!hasNonAscii && totalBytes <= 100) {
    return { name: entryPath, prefix: "", needsPax: false };
  }
  if (!hasNonAscii && totalBytes <= 255) {
    for (let idx = entryPath.length - 1; idx > 0; idx--) {
      if (entryPath[idx] !== "/") continue;
      const prefix = entryPath.slice(0, idx);
      const name = entryPath.slice(idx + 1);
      if (
        name.length > 0 &&
        Buffer.byteLength(name, "utf8") <= 100 &&
        Buffer.byteLength(prefix, "utf8") <= 155
      ) {
        return { name, prefix, needsPax: false };
      }
    }
  }
  const asciiFallback = entryPath.replace(/[^\x20-\x7e]/g, "_");
  return {
    name: asciiFallback.slice(-100),
    prefix: "",
    needsPax: true,
  };
}

function formatPaxRecord(key: string, value: string): Buffer {
  const tail = ` ${key}=${value}\n`;
  const tailBytes = Buffer.byteLength(tail, "utf8");
  let digits = String(tailBytes + 1).length;
  while (String(tailBytes + digits).length !== digits) {
    digits = String(tailBytes + digits).length;
  }
  return Buffer.from(`${tailBytes + digits}${tail}`, "utf8");
}

function buildUstarHeader(params: {
  name: string;
  prefix?: string;
  mode: number;
  uid: number;
  gid: number;
  size: number;
  mtime: number;
  typeflag: "0" | "5" | "x";
}): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(params.name, 0, Math.min(100, Buffer.byteLength(params.name, "ascii")), "ascii");
  writeOctalField(header, 100, 8, params.mode);
  writeOctalField(header, 108, 8, params.uid);
  writeOctalField(header, 116, 8, params.gid);
  writeOctalField(header, 124, 12, params.size);
  writeOctalField(header, 136, 12, params.mtime);
  header.fill(0x20, 148, 156);
  header[156] = params.typeflag.charCodeAt(0);
  header.write("ustar", 257, 5, "ascii");
  header[262] = 0;
  header.write("00", 263, 2, "ascii");
  header.write("node", 265, 4, "ascii");
  header.write("node", 297, 4, "ascii");
  writeOctalField(header, 329, 8, 0);
  writeOctalField(header, 337, 8, 0);
  if (params.prefix) {
    header.write(params.prefix, 345, Math.min(155, Buffer.byteLength(params.prefix, "ascii")), "ascii");
  }
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i]!;
  const chkOctal = checksum.toString(8).padStart(6, "0");
  header.write(chkOctal, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

interface TarEntrySpec {
  archivePath: string;
  fsPath: string;
  isDirectory: boolean;
  mode: number;
  size: number;
}

async function collectTarEntries(
  fsDir: string,
  archivePrefix: string,
  out: TarEntrySpec[],
): Promise<void> {
  out.push({
    archivePath: `${archivePrefix}/`,
    fsPath: fsDir,
    isDirectory: true,
    mode: 0o700,
    size: 0,
  });
  const names = (await readdir(fsDir)).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const childFs = join(fsDir, name);
    const childArc = `${archivePrefix}/${name}`;
    const info = await lstat(childFs);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      await collectTarEntries(childFs, childArc, out);
    } else if (info.isFile()) {
      out.push({
        archivePath: childArc,
        fsPath: childFs,
        isDirectory: false,
        mode: 0o600,
        size: info.size,
      });
    }
  }
}

/**
 * Publish a completed `.tar.gz` from private local staging to `destinationTarGzPath` using a 3-tier strategy:
 * - Windows Tier 1: same-volume hard link (O(1), preserves private NTFS ACL).
 * - Windows Tier 2: cross-volume private NTFS `CreateNew` + stream (`r+`, preserves private NTFS ACL).
 * - Windows Tier 3: non-NTFS/SMB fallback (`flags: "wx"`) only on `EACLUNSUPPORTED`, returning `securityNotice`.
 * - POSIX: atomic `rename` with cross-mount `EXDEV` temp-copy fallback.
 */
export async function publishArchiveFile(
  tempPath: string,
  destinationTarGzPath: string,
  ops?: ArchivePlatformOps,
): Promise<PublishArchiveOutcome> {
  const platform = ops?.platform ?? process.platform;
  const winPrivate = ops?.createWindowsPrivate ?? createWindowsPrivate;
  const linkFn = ops?.link ?? link;
  const renameFn = ops?.rename ?? rename;
  const safeUnlink = (target: string) =>
    ops?.unlink
      ? ops.unlink(target).catch(() => {})
      : unlinkWithRetry(target, { platform }).catch(() => {});
  const streamCopy =
    ops?.streamCopy ??
    (async (src: string, dst: string, flags: "r+" | "wx") => {
      await pipeline(
        createReadStream(src),
        createWriteStream(dst, flags === "wx" ? { flags, mode: 0o600 } : { flags }),
      );
    });

  if (platform === "win32") {
    // Tier 1: Same-volume NTFS hard link (O(1), atomic non-overwrite, keeps private ACL).
    try {
      await linkFn(tempPath, destinationTarGzPath);
      return { storageAclProtected: true };
    } catch (linkErr) {
      const code = (linkErr as NodeJS.ErrnoException | undefined)?.code ?? "";
      if (!WINDOWS_HARDLINK_FALLBACK_CODES.has(code)) {
        throw linkErr;
      }
    }

    // Tier 2: Cross-volume NTFS — create target file with private ACL and stream into it.
    let createdPrivateTarget = false;
    try {
      winPrivate(destinationTarGzPath, "archive");
      createdPrivateTarget = true;
      await streamCopy(tempPath, destinationTarGzPath, "r+");
      return { storageAclProtected: true };
    } catch (aclOrStreamErr) {
      if (createdPrivateTarget) {
        await safeUnlink(destinationTarGzPath);
        throw aclOrStreamErr;
      }
      const code = (aclOrStreamErr as NodeJS.ErrnoException | undefined)?.code ?? "";
      if (code !== "EACLUNSUPPORTED") {
        // Real EEXIST, ENOSPC, or local NTFS EACCES — never delete existing target and never degrade.
        throw aclOrStreamErr;
      }
    }

    // Tier 3: Non-NTFS / SMB volume without NTFS ACL support — exclusive non-overwrite stream.
    try {
      await streamCopy(tempPath, destinationTarGzPath, "wx");
      return {
        storageAclProtected: false,
        securityNotice: NON_NTFS_SECURITY_NOTICE,
      };
    } catch (streamErr) {
      if ((streamErr as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") {
        await safeUnlink(destinationTarGzPath);
      }
      throw streamErr;
    }
  }

  // POSIX fast path: chmod 0600 + atomic rename; fall back to exclusive temp copy on cross-mount EXDEV.
  await chmod(tempPath, 0o600).catch(() => {});
  try {
    await renameFn(tempPath, destinationTarGzPath);
    return { storageAclProtected: true };
  } catch (renameErr) {
    if ((renameErr as NodeJS.ErrnoException | undefined)?.code !== "EXDEV") {
      throw renameErr;
    }
    const crossMountTmp = join(
      dirname(destinationTarGzPath),
      `.${basename(destinationTarGzPath)}.${randomUUID()}.tmp`,
    );
    try {
      await pipeline(
        createReadStream(tempPath),
        createWriteStream(crossMountTmp, { flags: "wx", mode: 0o600 }),
      );
      await chmod(crossMountTmp, 0o600).catch(() => {});
      await renameFn(crossMountTmp, destinationTarGzPath);
      return { storageAclProtected: true };
    } catch (copyErr) {
      if ((copyErr as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") {
        await safeUnlink(crossMountTmp);
      }
      throw copyErr;
    }
  }
}

/** Package `sourceBundleDir` into a uid/gid=1000 ustar/PAX `.tar.gz` inside private staging and publish it safely. */
export async function writeTarGzArchive(
  sourceBundleDir: string,
  bundleFolderName: string,
  tempPath: string,
  destinationTarGzPath: string,
  ops?: ArchivePlatformOps,
): Promise<PublishArchiveOutcome> {
  const platform = ops?.platform ?? process.platform;
  const entries: TarEntrySpec[] = [];
  await collectTarEntries(sourceBundleDir, bundleFolderName, entries);
  const mtime = Math.floor(Date.now() / 1000);
  const gzip = createGzip({ level: 6 });
  // On Windows, `createWindowsPrivate(..., "export")` pre-created `archive.tmp` with a private ACL;
  // opening with `r+` preserves that descriptor from the first byte written.
  const outStream = createWriteStream(tempPath, {
    flags: platform === "win32" ? "r+" : "w",
    mode: 0o600,
  });
  const pipeDone = pipeline(gzip, outStream);

  const writeChunk = async (chunk: Buffer): Promise<void> => {
    if (!gzip.write(chunk)) {
      await new Promise<void>((resolveDrain, rejectDrain) => {
        const onDrain = () => {
          gzip.off("error", onError);
          resolveDrain();
        };
        const onError = (err: Error) => {
          gzip.off("drain", onDrain);
          rejectDrain(err);
        };
        gzip.once("drain", onDrain);
        gzip.once("error", onError);
      });
    }
  };

  try {
    let paxCounter = 0;
    for (const entry of entries) {
      const split = splitUstarNameAndPrefix(entry.archivePath);
      if (split.needsPax) {
        const paxPayload = formatPaxRecord("path", entry.archivePath);
        const paxHeader = buildUstarHeader({
          name: `PaxHeaders.0/entry-${++paxCounter}`,
          mode: 0o600,
          uid: 1000,
          gid: 1000,
          size: paxPayload.length,
          mtime,
          typeflag: "x",
        });
        await writeChunk(paxHeader);
        await writeChunk(paxPayload);
        const paxRemainder = paxPayload.length % 512;
        if (paxRemainder !== 0) {
          await writeChunk(Buffer.alloc(512 - paxRemainder, 0));
        }
      }

      const header = buildUstarHeader({
        name: split.name,
        prefix: split.prefix,
        mode: entry.mode,
        uid: 1000,
        gid: 1000,
        size: entry.isDirectory ? 0 : entry.size,
        mtime,
        typeflag: entry.isDirectory ? "5" : "0",
      });
      await writeChunk(header);

      if (!entry.isDirectory && entry.size > 0) {
        let written = 0;
        for await (const chunk of createReadStream(entry.fsPath)) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          written += buf.length;
          await writeChunk(buf);
        }
        if (written !== entry.size) {
          throw new Error(`Size changed while archiving ${basename(entry.fsPath)}`);
        }
        const remainder = written % 512;
        if (remainder !== 0) {
          await writeChunk(Buffer.alloc(512 - remainder, 0));
        }
      }
    }

    await writeChunk(Buffer.alloc(1024, 0));
    gzip.end();
    await pipeDone;
    return await publishArchiveFile(tempPath, destinationTarGzPath, ops);
  } catch (error) {
    gzip.destroy();
    outStream.destroy();
    await pipeDone.catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}
