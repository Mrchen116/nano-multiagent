import { createHash, randomUUID } from 'node:crypto';
import { chmod, cp, lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { EventDeliveryMode, EventSourcePluginRuntime } from '@nano/product-contracts';
import { runPollOnce } from './event-plugin-poll.js';

export const MAX_STAGE_SCRIPT_BYTES = 64 * 1024;
export const STAGE_TTL_MS = 24 * 60 * 60_000;
export const ARTIFACT_GC_AGE_MS = 24 * 60 * 60_000;
export const DRY_RUN_DEADLINE_MS = 10_000;

const DIGEST_RE = /^[0-9a-f]{64}$/;
const SAFE_STAGE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const SENSITIVE_ENV_KEY_RE = /(token|secret|key|password|passwd|auth|cookie|credential|bearer|private)/i;
const SAFE_ENV_WHITELIST = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT'];

export interface StageLocalEventPluginInput {
  agentHome: string;
  agentId: string;
  script_content: string;
  entry_filename?: string;
  runtime?: EventSourcePluginRuntime;
  poll_interval_seconds?: number;
  sample_cursor?: string | null;
  sample_env?: Record<string, string>;
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  nowMs?: number;
}

export interface StageLocalEventPluginResult {
  ok: boolean;
  artifact_ref?: string;
  artifact_digest?: string;
  runtime: EventSourcePluginRuntime;
  entry_filename: string;
  poll_interval_seconds: number;
  dry_run_ok: boolean;
  sample_events: {
    external_event_id: string;
    delivery: EventDeliveryMode;
    title: string;
    summary?: string;
  }[];
  next_cursor: string | null;
  coverage_complete: boolean;
  error?: string;
}

/** Root directory for managed immutable event-plugin packages inside Agent Home (never user workspace). */
export function eventPluginsRoot(agentHome: string): string {
  return join(resolve(agentHome), 'event-plugins');
}

/** Validate a safe single-segment script entry filename (no path separators, traversal, or hidden dotfiles). */
export function assertSafeEntryFilename(filename: string): string {
  const trimmed = filename.trim();
  if (
    !trimmed
    || trimmed.length > 128
    || trimmed.startsWith('.')
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || trimmed.includes('..')
    || trimmed.includes('\0')
    || basename(trimmed) !== trimmed
  ) {
    throw new Error('invalid_entry_filename: entry_filename must be a safe basename without path separators');
  }
  return trimmed;
}

/** Verify that a path stays strictly inside rootDir and contains zero symlinks along every segment. */
export async function assertContainedNoSymlinks(rootDir: string, targetPath: string): Promise<string> {
  const resolvedRoot = resolve(rootDir);
  const resolvedTarget = resolve(targetPath);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || rel === '' && resolvedTarget !== resolvedRoot) {
    throw new Error('artifact_path_escape: path escapes managed plugin root');
  }
  const segments = rel ? rel.split(sep).filter(Boolean) : [];
  let cursor = resolvedRoot;
  for (const seg of segments) {
    cursor = join(cursor, seg);
    const info = await lstat(cursor);
    if (info.isSymbolicLink()) {
      throw new Error('artifact_path_escape: symbolic links are forbidden in managed event plugins');
    }
  }
  const realRoot = await realpath(resolvedRoot);
  const realTarget = await realpath(resolvedTarget);
  const realRel = relative(realRoot, realTarget);
  if (realRel.startsWith('..')) {
    throw new Error('artifact_path_escape: resolved path escapes managed plugin root');
  }
  return realTarget;
}

/** Compute deterministic SHA-256 content digest across all files in a managed plugin directory (rejecting symlinks). */
export async function computePluginDirectoryDigest(dirPath: string): Promise<string> {
  const root = resolve(dirPath);
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('artifact_path_escape: plugin package root must be a regular directory');
  }
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(current, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) {
        throw new Error('artifact_path_escape: symbolic links are forbidden in managed event plugins');
      }
      if (info.isDirectory()) {
        await walk(full);
      } else if (info.isFile()) {
        files.push(full);
      }
    }
  }
  await walk(root);
  files.sort((a, b) => relative(root, a).localeCompare(relative(root, b)));

  const hash = createHash('sha256');
  for (const file of files) {
    const relPosix = relative(root, file).split(sep).join('/');
    const content = await readFile(file);
    hash.update(relPosix);
    hash.update('\0');
    hash.update(String(content.byteLength));
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function buildIsolatedDryRunEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  sampleEnv: Record<string, string> | undefined,
  dryRunHome: string,
  dryRunStateDir: string,
): NodeJS.ProcessEnv {
  if (sampleEnv) {
    for (const key of Object.keys(sampleEnv)) {
      if (SENSITIVE_ENV_KEY_RE.test(key)) {
        throw new Error(`forbidden_sample_env_key: sample_env cannot contain sensitive key "${key}"`);
      }
    }
  }
  const src = baseEnv ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_WHITELIST) {
    if (src[key] !== undefined) env[key] = src[key];
  }
  env.HOME = dryRunHome;
  env.USERPROFILE = dryRunHome;
  env.TMPDIR = dryRunHome;
  env.TEMP = dryRunHome;
  env.NANO_EVENT_DRY_RUN = '1';
  env.NANO_EVENT_STATE_DIR = dryRunStateDir;
  if (sampleEnv) {
    for (const [k, v] of Object.entries(sampleEnv)) {
      if (typeof v === 'string') env[k] = v;
    }
  }
  return env;
}

/**
 * Write a candidate poll script to Agent Home `.staging/<stage_id>/`, compute its SHA-256 digest,
 * and execute a zero-credential isolated sample dry-run (10s timeout) to verify NDJSON + checkpoint protocol.
 */
export async function stageLocalEventPlugin(input: StageLocalEventPluginInput): Promise<StageLocalEventPluginResult> {
  const runtime: EventSourcePluginRuntime = input.runtime === 'python3' ? 'python3' : 'node';
  const defaultEntry = runtime === 'python3' ? 'poll.py' : 'poll.mjs';
  const entryFilename = assertSafeEntryFilename(input.entry_filename ?? defaultEntry);
  const pollInterval = Math.max(15, Math.min(3600, Math.floor(input.poll_interval_seconds ?? 60)));

  if (typeof input.script_content !== 'string' || !input.script_content.trim()) {
    return {
      ok: false,
      runtime,
      entry_filename: entryFilename,
      poll_interval_seconds: pollInterval,
      dry_run_ok: false,
      sample_events: [],
      next_cursor: null,
      coverage_complete: false,
      error: 'script_content is required',
    };
  }
  const bytes = Buffer.byteLength(input.script_content, 'utf8');
  if (bytes > MAX_STAGE_SCRIPT_BYTES) {
    return {
      ok: false,
      runtime,
      entry_filename: entryFilename,
      poll_interval_seconds: pollInterval,
      dry_run_ok: false,
      sample_events: [],
      next_cursor: null,
      coverage_complete: false,
      error: `script_content exceeds ${MAX_STAGE_SCRIPT_BYTES} bytes limit`,
    };
  }

  const root = eventPluginsRoot(input.agentHome);
  const stagingRoot = join(root, '.staging');
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  await gcStagingDirectories(stagingRoot, input.nowMs ?? Date.now()).catch(() => {});

  const stageId = `stg_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const stageDir = join(stagingRoot, stageId);
  await mkdir(stageDir, { recursive: true, mode: 0o700 });
  const entryPath = join(stageDir, entryFilename);
  await writeFile(entryPath, input.script_content, { encoding: 'utf8', mode: 0o600 });

  const artifactDigest = await computePluginDirectoryDigest(stageDir);
  const dryRunRoot = join(tmpdir(), `nano-stage-dryrun-${stageId}`);
  const dryRunStateDir = join(dryRunRoot, 'state');
  await mkdir(dryRunStateDir, { recursive: true, mode: 0o700 });

  try {
    const dryEnv = buildIsolatedDryRunEnv(input.baseEnv, input.sample_env, dryRunRoot, dryRunStateDir);
    const command = runtime === 'node' ? process.execPath : 'python3';
    const run = await runPollOnce({
      command,
      args: [entryPath],
      cwd: dryRunStateDir,
      env: dryEnv,
      sourceId: `dryrun_${stageId}`,
      scopeGeneration: 1,
      cursor: input.sample_cursor ?? null,
      deadlineMs: DRY_RUN_DEADLINE_MS,
      platform: input.platform,
    });
    if (!run.ok) {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
      return {
        ok: false,
        runtime,
        entry_filename: entryFilename,
        poll_interval_seconds: pollInterval,
        dry_run_ok: false,
        sample_events: [],
        next_cursor: null,
        coverage_complete: false,
        error: `${run.errorCode ?? 'dry_run_failed'}: ${run.errorMessage ?? 'poll dry-run failed'}`,
      };
    }

    return {
      ok: true,
      artifact_ref: `stage:${stageId}`,
      artifact_digest: artifactDigest,
      runtime,
      entry_filename: entryFilename,
      poll_interval_seconds: pollInterval,
      dry_run_ok: true,
      sample_events: run.events.slice(0, 5).map(ev => ({
        external_event_id: ev.external_event_id,
        delivery: ev.delivery,
        title: ev.title,
        ...(ev.summary ? { summary: ev.summary.slice(0, 200) } : {}),
      })),
      next_cursor: run.checkpoint?.cursor ?? null,
      coverage_complete: run.checkpoint?.coverage_complete ?? true,
    };
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      runtime,
      entry_filename: entryFilename,
      poll_interval_seconds: pollInterval,
      dry_run_ok: false,
      sample_events: [],
      next_cursor: null,
      coverage_complete: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await rm(dryRunRoot, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Promote a staged plugin package into the immutable digest-addressed store and verify its SHA-256 digest.
 * Rejects tampered staging files, path traversal, or symlinks.
 */
export async function resolveAndVerifyManagedArtifact(input: {
  agentHome: string;
  artifactDigest: string;
  entryFilename: string;
  artifactRef?: string;
}): Promise<{ packageDir: string; entryPath: string; digest: string }> {
  const digest = input.artifactDigest.trim().toLowerCase();
  if (!DIGEST_RE.test(digest)) {
    throw new Error('artifact_digest_mismatch: invalid SHA-256 artifact_digest');
  }
  const entryFilename = assertSafeEntryFilename(input.entryFilename);
  const root = eventPluginsRoot(input.agentHome);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const targetDir = join(root, digest);

  const targetExists = await stat(targetDir).then(s => s.isDirectory()).catch(() => false);
  if (!targetExists) {
    if (!input.artifactRef || !input.artifactRef.startsWith('stage:')) {
      throw new Error(`artifact_missing: managed package ${digest} not found`);
    }
    const stageId = input.artifactRef.slice('stage:'.length);
    if (!SAFE_STAGE_ID_RE.test(stageId)) {
      throw new Error('artifact_path_escape: invalid staging reference');
    }
    const stagingRoot = join(root, '.staging');
    const stageDir = join(stagingRoot, stageId);
    const stageExists = await stat(stageDir).then(s => s.isDirectory()).catch(() => false);
    if (!stageExists) {
      throw new Error(`artifact_missing: staged package ${stageId} expired or missing`);
    }
    await assertContainedNoSymlinks(stagingRoot, stageDir);
    const actualDigest = await computePluginDirectoryDigest(stageDir);
    if (actualDigest !== digest) {
      throw new Error(`artifact_digest_mismatch: staged package digest ${actualDigest} does not match approved ${digest}`);
    }
    const tempPromote = join(root, `.promote-${digest}-${randomUUID().slice(0, 8)}`);
    await cp(stageDir, tempPromote, { recursive: true, dereference: false });
    try {
      await mkdir(targetDir, { recursive: false, mode: 0o700 }).catch(() => {});
      await rm(targetDir, { recursive: true, force: true });
      await cp(tempPromote, targetDir, { recursive: true, dereference: false });
      await chmod(join(targetDir, entryFilename), 0o400).catch(() => {});
    } finally {
      await rm(tempPromote, { recursive: true, force: true }).catch(() => {});
    }
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }

  await assertContainedNoSymlinks(root, targetDir);
  const verifiedDigest = await computePluginDirectoryDigest(targetDir);
  if (verifiedDigest !== digest) {
    throw new Error(`artifact_digest_mismatch: managed package ${digest} failed integrity check`);
  }
  const entryPath = await assertContainedNoSymlinks(targetDir, join(targetDir, entryFilename));
  return { packageDir: targetDir, entryPath, digest };
}

/** Remove expired `.staging/*` directories older than TTL (default 24h). */
export async function gcStagingDirectories(stagingRoot: string, nowMs = Date.now(), ttlMs = STAGE_TTL_MS): Promise<number> {
  const entries = await readdir(stagingRoot, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    const full = join(stagingRoot, entry.name);
    const info = await lstat(full).catch(() => null);
    if (!info) continue;
    if (nowMs - info.mtimeMs >= ttlMs) {
      await rm(full, { recursive: true, force: true }).catch(() => {});
      removed += 1;
    }
  }
  return removed;
}

/** Adapt raw `events(action="stage")` tool arguments into a zero-credential staging run inside Agent Home. */
export async function stageLocalPluginFromToolArgs(
  agentHome: string,
  agentId: string,
  args: Record<string, unknown>,
  baseEnv: NodeJS.ProcessEnv,
): Promise<Record<string, unknown>> {
  const staged = await stageLocalEventPlugin({
    agentHome,
    agentId,
    script_content: typeof args.script_content === 'string' ? args.script_content : '',
    entry_filename: typeof args.entry_filename === 'string' ? args.entry_filename : undefined,
    runtime: args.runtime === 'python3' ? 'python3' : 'node',
    poll_interval_seconds: typeof args.poll_interval_seconds === 'number' ? args.poll_interval_seconds : undefined,
    sample_cursor: typeof args.sample_cursor === 'string' ? args.sample_cursor : null,
    sample_env:
      args.sample_env && typeof args.sample_env === 'object' && !Array.isArray(args.sample_env)
        ? (args.sample_env as Record<string, string>)
        : undefined,
    baseEnv,
  });
  return { ...staged };
}

/** Build a `stageLocalPlugin` callback bound to the node's live agent homes and environment. */
export function bindStageLocalPlugin(
  resolveAgentHome: (agentId: string) => string,
  baseEnv: NodeJS.ProcessEnv,
): (agentId: string, args: Record<string, unknown>) => Promise<Record<string, unknown>> {
  return (agentId, args) => stageLocalPluginFromToolArgs(resolveAgentHome(agentId), agentId, args, baseEnv);
}

/** Garbage-collect expired staging folders and unreferenced digest packages older than maxAgeMs. */
export async function gcManagedArtifacts(
  agentHome: string,
  activeDigests: ReadonlySet<string>,
  nowMs = Date.now(),
  maxAgeMs = ARTIFACT_GC_AGE_MS,
): Promise<{ removedStaging: number; removedPackages: number }> {
  const root = eventPluginsRoot(agentHome);
  const removedStaging = await gcStagingDirectories(join(root, '.staging'), nowMs, maxAgeMs);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  let removedPackages = 0;
  for (const entry of entries) {
    if (!DIGEST_RE.test(entry.name) || activeDigests.has(entry.name)) continue;
    const full = join(root, entry.name);
    const info = await lstat(full).catch(() => null);
    if (!info) continue;
    if (nowMs - info.mtimeMs >= maxAgeMs) {
      await chmod(full, 0o700).catch(() => {});
      await rm(full, { recursive: true, force: true }).catch(() => {});
      removedPackages += 1;
    }
  }
  return { removedStaging, removedPackages };
}
