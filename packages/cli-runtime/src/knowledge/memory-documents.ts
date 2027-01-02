import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { watch, type FSWatcher } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { atomicWrite, type DocumentFileSystem } from './atomic-write.js';
import { findMissingHardAnchors } from './memory-anchors.js';
import {
  buildMemoryIndex,
  hasSecondaryCatalogPages,
  MEMORY_INDEX_FILENAME,
} from './memory-index.js';
import { sameCanonicalPath } from './role-document.js';
import { buildIsolatedGitEnv, privateGitConfigArgs, resolvePrivateGitBinary } from './private-git.js';

/** Normalize a memory-repository relative path to canonical POSIX `/` separators on Windows. */
export function toMemoryRelativePath(rawRel: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? rawRel.replace(/\\/g, '/') : rawRel;
}

export const memoryEntryLimit = 8000;
export const proactiveEntrySectionLimit = 2000;
export const dynamicFocusSectionLimit = 2500;
export const proactivitySignalsLimit = 4000;
export const proactivitySignalsMaxItems = 20;
export const proactivityPolicyLimit = 6000;
export const topicPageLimit = 16000;
export const historyPageLimit = 32000;
export const memoryInitialSeedMarker = '暂无已整理的长期记忆。';
export const legacyInitialSeedMarker = 'No topics saved yet.';
export type MemoryConsolidationRole = 'personal' | 'global_expert' | 'single_thread_expert';

const personalTopDirectories = new Set(['entities', 'knowledge', 'workstreams', 'timeline']);
const expertTopDirectories = new Set(['entities', 'knowledge', 'projects', 'work-history']);
const proactiveSectionTitles = new Set(['主动性与介入偏好', 'Proactive & Intervention Preferences']);
const personalDynamicFocusTitles = new Set(['当前重点事项', 'Current Focus', 'Active Workstreams']);
const expertDynamicFocusTitles = new Set(['当前项目焦点', 'Current Project Focus', 'Active Projects']);
const canonicalProactiveBucketKey: Record<string, string> = {
  '积极盯紧与提前备料': 'follow_through',
  'Proactive Follow-Through & Preparation': 'follow_through',
  '低打扰挂卡与静默跟进': 'low_intrusion',
  'Low-Intrusion Proposals & Silent Tracking': 'low_intrusion',
  '免打扰禁区': 'no_intrusion',
  'No-Intrusion Boundaries': 'no_intrusion',
  '触达时机与汇总方式': 'timing_cadence',
  'Timing & Delivery Cadence': 'timing_cadence',
};

function astText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const record = node as { value?: unknown; children?: unknown[] };
  if (typeof record.value === 'string') return record.value;
  if (Array.isArray(record.children)) return record.children.map(astText).join('');
  return '';
}

function collectAstLinks(node: unknown, urls: string[] = []): string[] {
  if (!node || typeof node !== 'object') return urls;
  const record = node as { type?: unknown; url?: unknown; children?: unknown[] };
  if (record.type === 'link' && typeof record.url === 'string') urls.push(record.url);
  if (Array.isArray(record.children)) for (const child of record.children) collectAstLinks(child, urls);
  return urls;
}
export type DocumentVersions = Record<string, string>;
export interface DocumentGitChange { path: string; status: string; supported: boolean }
export interface DocumentBatchStart {
  head: string;
  untracked: string[];
  dirty?: string[];
  /** Pre-batch working-tree blob SHAs (or null when deleted) keyed by repo-relative path. */
  dirtySnapshot?: Record<string, string | null>;
}
export interface SourceEligibility { revision: string; allowed: string[]; excluded: string[] }
export interface DocumentOperation { operationId: string; path: string; beforeHash: string | null; content: string }
export interface DocumentReceipt {
  operationId: string; path: string; beforeHash: string | null; afterHash: string | null;
  saved: boolean; versionRecorded: boolean; commit?: string; error?: string;
}
interface DocumentState {
  generation: number; sources?: SourceEligibility;
  receipts: Record<string, DocumentReceipt>;
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const splitNul = (text: string) => text.split('\0').filter(Boolean);

function memoryEntryPreview(text: string): string {
  let end = 0;
  for (const block of fromMarkdown(text).children) {
    for (const part of block.type === 'list' ? block.children : [block]) {
      const offset = part.position?.end.offset;
      if (offset === undefined || offset > memoryEntryLimit) return text.slice(0, end);
      // A heading belongs with the content it introduces.
      if (part.type !== 'heading') end = offset;
    }
  }
  return text.slice(0, end);
}

/** Pin repo-local Git line-ending settings so Windows global/env core.autocrlf=true never mutates bytes. */
async function pinExactLineEndings(root: string, gitDir: string): Promise<void> {
  await command(root, ['config', '--local', 'core.autocrlf', 'false']);
  const infoDir = join(gitDir, 'info');
  const attributesPath = join(infoDir, 'attributes');
  const existing = await readFile(attributesPath, 'utf8').catch(() => '');
  if (!/^\*\s+-text\b/m.test(existing)) {
    await mkdir(infoDir, { recursive: true });
    const next = existing && !existing.endsWith('\n') ? `${existing}\n* -text\n` : `${existing}* -text\n`;
    await writeFile(attributesPath, next, 'utf8');
  }
}

function commandBuffer(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((accept, reject) => {
    let resolved: ReturnType<typeof resolvePrivateGitBinary>;
    try {
      resolved = resolvePrivateGitBinary();
    } catch (error) {
      reject(error);
      return;
    }
    const env = buildIsolatedGitEnv({
      extraEnv,
      execPathDir: resolved.execPathDir,
      source: resolved.source,
    });
    const fullArgs = [...privateGitConfigArgs(), ...args];
    const child = spawn(resolved.binary, fullArgs, { cwd, env, stdio: 'pipe', windowsHide: true, signal });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { chunks.push(chunk); });
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    child.stdin.on('error', reject);
    child.once('error', reject);
    child.once('close', code => code === 0 ? accept(Buffer.concat(chunks)) : reject(new Error(stderr.trim() || `git exited ${code}`)));
    child.stdin.end();
  });
}

function command(cwd: string, args: string[], input?: string | Buffer, extraEnv?: Record<string, string>,
  {raw = false, signal}: {raw?: boolean; signal?: AbortSignal} = {}): Promise<string> {
  return new Promise((accept, reject) => {
    let resolved: ReturnType<typeof resolvePrivateGitBinary>;
    try {
      resolved = resolvePrivateGitBinary();
    } catch (error) {
      reject(error);
      return;
    }
    const env = buildIsolatedGitEnv({
      extraEnv,
      execPathDir: resolved.execPathDir,
      source: resolved.source,
    });
    const fullArgs = [...privateGitConfigArgs(), ...args];
    const child = spawn(resolved.binary, fullArgs, { cwd, env, stdio: 'pipe', windowsHide: true, signal });
    let stdout = ''; let stderr = '';
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    child.stdin.on('error', reject);
    child.once('error', reject);
    child.once('close', code => code === 0 ? accept(raw ? stdout : stdout.trim()) : reject(new Error(stderr.trim() || `git exited ${code}`)));
    child.stdin.end(input);
  });
}

/** Owns one business Agent's current Markdown, freshness and durable file receipts. */
export class MemoryDocuments {
  readonly root: string;
  readonly backupRoot: string;
  private readonly statePath: string;
  private state: DocumentState = { generation: 0, receipts: {} };
  private hashes: DocumentVersions = {};
  private dirty = new Set<string>();
  private rescan = true;
  private watcher?: FSWatcher;
  private tail: Promise<unknown> = Promise.resolve();
  private sourcesPending = false;
  private constructor(readonly agentHome: string, readonly role: MemoryConsolidationRole, private readonly fs: DocumentFileSystem<any>) {
    this.root = join(agentHome, 'memory');
    this.backupRoot = join(agentHome, 'memory-backups');
    this.statePath = join(agentHome, 'maintenance/documents.json');
  }
  /** Back-compat alias pointing to the Agent Home root that owns this memory library. */
  get workspace(): string { return this.agentHome; }
  /** Open the configured Agent Home, never the executing child's cwd or user code repository.
   *
   * Args:
   *   agentHome: Trusted Agent Home root (e.g. ~/.nanoassistant/agents/<agentId>).
   *   role: Trusted three-state consolidation role (legacy 'expert' maps to 'single_thread_expert').
   *   fs: Native filesystem provider used for atomic publication.
   */
  static async open(agentHome: string, role: MemoryConsolidationRole | 'expert', fs: DocumentFileSystem<any>): Promise<MemoryDocuments> {
    const normalizedRole: MemoryConsolidationRole = role === 'expert' ? 'single_thread_expert' : role;
    await mkdir(agentHome, { recursive: true });
    const owner = new MemoryDocuments(await realpath(agentHome), normalizedRole, fs);
    await mkdir(owner.root, { recursive: true });
    if (!sameCanonicalPath(await realpath(owner.root), owner.root)) throw new Error('Memory root must not be a symbolic link.');
    try {
      const {generation, sources, receipts} = JSON.parse(await readFile(owner.statePath, 'utf8')) as DocumentState;
      owner.state = {generation, sources, receipts};
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const entry = await fs.resolve(join(owner.root, 'MEMORY.md'));
    if (!await fs.stat(entry)) {
      const seed = normalizedRole === 'personal'
        ? `# Personal memory\n\nDurable understanding of the owner, their relationships, preferences and workstreams.\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 当前重点事项\n\n${memoryInitialSeedMarker}\n`
        : normalizedRole === 'global_expert'
          ? `# Expert memory\n\nDomain knowledge, environments, collaboration by audience, and verified work experience. No requester is implicitly the owner.\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 当前项目焦点\n\n${memoryInitialSeedMarker}\n`
          : `# Expert memory\n\nDomain knowledge, environments, collaboration by audience, and verified work experience. No requester is implicitly the owner.\n\n## 当前项目焦点\n\n${memoryInitialSeedMarker}\n`;
      await fs.writeText(entry, seed, { kind: 'createIfAbsent' }, undefined, owner.writePolicy());
    }
    const git = join(owner.root, '.git');
    let gitReady = true;
    try {
      await readFile(join(git, 'HEAD'));
      // Migrate existing repos so agent-issued `git add`/`git commit` also preserve exact line endings.
      if (fs.sandboxMode !== 'read-only') {
        await pinExactLineEndings(owner.root, git).catch(() => {});
      }
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const content = await readFile(join(owner.root, 'MEMORY.md'), 'utf8');
      try {
        await command(owner.root, ['init', '--quiet', '--template=']);
        await pinExactLineEndings(owner.root, git);
        await owner.recordVersion('MEMORY.md', content);
      } catch (error) {
        gitReady = false;
        owner.state.receipts.initial_entry = { operationId: 'initial_entry', path: 'MEMORY.md', beforeHash: null,
          afterHash: digest(content), saved: true, versionRecorded: false, error: String(error) };
        await owner.save();
      }
    }
    // Fail-soft lazy backfill of host-managed _index.md for legacy clean writable repos.
    if (gitReady && fs.sandboxMode !== 'read-only') {
      try {
        const indexMissing = await lstat(join(owner.root, MEMORY_INDEX_FILENAME))
          .then(() => false, err => (err as NodeJS.ErrnoException).code === 'ENOENT');
        if (
          indexMissing
          && (await owner.gitChanges()).length === 0
          && await hasSecondaryCatalogPages(owner.root, normalizedRole)
        ) {
          await owner.syncMemoryIndex();
        }
      } catch { /* Never block foreground open on lazy index backfill. */ }
    }
    await owner.refresh();
    try {
      owner.watcher = watch(owner.root, { recursive: true, persistent: false }, (_event, name) => {
        if (!name) { owner.rescan = true; return; }
        const path = toMemoryRelativePath(String(name)); if (path === '.git' || path.startsWith('.git/')) return;
        if (path.endsWith('.md')) owner.dirty.add(path); else owner.rescan = true;
      });
      owner.watcher.on('error', () => { owner.rescan = true; owner.watcher?.close(); owner.watcher = undefined; });
    } catch { owner.rescan = true; }
    return owner;
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.tail.then(action); this.tail = task.catch(() => {}); return task;
  }
  private save() { return atomicWrite(this.statePath, JSON.stringify(this.state)); }
  private writePolicy() {
    // Publication belongs to the configured Agent Home, not the runtime process cwd or user workspace.
    // Preserve the backend mode, including read-only, when selecting that root.
    return this.fs.sandboxMode ? { mode: this.fs.sandboxMode, workspaceRoot: this.agentHome } : undefined;
  }
  /** Resolve a document without allowing aliases to escape its owner library. */
  async path(path: string): Promise<string> {
    const normalizedInput = toMemoryRelativePath(path);
    const absolute = resolve(this.root, normalizedInput);
    const rawRel = relative(this.root, absolute);
    const rel = toMemoryRelativePath(rawRel);
    if (
      !rel ||
      rel.startsWith('..') ||
      isAbsolute(rawRel) ||
      !rel.endsWith('.md') ||
      rel.split('/').some(part => !part || part === '..' || part.startsWith('.'))
    ) {
      throw new Error('Expected a Markdown document inside this memory library.');
    }
    const target = await this.fs.resolve(absolute); const root = await this.fs.resolve(this.root);
    if (!this.fs.contains(root, target)) throw new Error('Memory path escapes its library.');
    return rel;
  }
  /** Mark tool writes synchronously; watcher notifications also cover manual edits. */
  async invalidate(path: string): Promise<void> { this.dirty.add(await this.path(path)); }
  /** Reconcile disk versions on startup, recovery or a watcher error. */
  async refresh(): Promise<void> {
    const paths: string[] = [];
    const walk = async (directory: string) => {
      for (const item of await readdir(join(this.root, directory), { withFileTypes: true })) {
        if (item.name.startsWith('.')) continue;
        const path = directory ? `${directory}/${item.name}` : item.name;
        if (item.isDirectory()) await walk(path);
        else if (item.isFile() && path.endsWith('.md')) paths.push(path);
      }
    };
    await walk(''); const hashes: DocumentVersions = {};
    for (const path of paths.sort()) hashes[path] = digest(await readFile(join(this.root, path), 'utf8'));
    this.hashes = hashes; this.dirty.clear(); this.rescan = false;
  }
  /** Return current hashes, updating dirty paths without hashing every unchanged page. */
  async versions(): Promise<DocumentVersions> {
    if (this.rescan || !this.watcher) await this.refresh();
    // The small entry is always read at model assembly, independent of watcher latency.
    this.dirty.add('MEMORY.md');
    for (const path of [...this.dirty]) {
      this.dirty.delete(path);
      try {
        const absolute = join(this.root, path);
        if (!(await lstat(absolute)).isFile()) { delete this.hashes[path]; continue; }
        await this.path(path); this.hashes[path] = digest(await readFile(absolute, 'utf8'));
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') delete this.hashes[path];
        else { this.dirty.add(path); throw error; }
      }
    }
    return Object.fromEntries(Object.entries(this.hashes).sort(([a], [b]) => a.localeCompare(b)));
  }
  /** Read current saved memory; background verification does not hide foreground knowledge.
   *
   * Args:
   *   options: Request a complete-block prefix of an oversized entry for the main Agent.
   */
  async context({ includePreview = false } = {}) {
    const versions = await this.versions();
    const entry = await readFile(join(this.root, 'MEMORY.md'), 'utf8');
    const fits = entry.length <= memoryEntryLimit;
    return { role: this.role, root: this.root, versions, entry: fits ? entry : undefined,
      entryPreview: includePreview && !fits ? memoryEntryPreview(entry) : undefined,
      backupRoot: this.backupRoot };
  }
  /** A reconnect must establish current policy before reusing source-derived summaries. */
  markSourcesPending() { this.sourcesPending = true; }
  /** Synchronize a complete authoritative set; same revision with membership changes matters. */
  syncSources(snapshot: SourceEligibility) {
    return this.serial(async () => {
      const normalized = { revision: snapshot.revision, allowed: [...new Set(snapshot.allowed)].sort(), excluded: [...new Set(snapshot.excluded)].sort() };
      if (!same(normalized, this.state.sources)) {
        const eligibilityChanged = !same(normalized.allowed, this.state.sources?.allowed) || !same(normalized.excluded, this.state.sources?.excluded);
        this.state.sources = normalized;
        if (eligibilityChanged) this.state.generation++;
        await this.save();
      }
      this.sourcesPending = false;
      return this.status();
    });
  }
  async status() { return { generation: this.state.generation, sourcesPending: this.sourcesPending, ...(this.state.sources ? { sources: this.state.sources } : {}), receipts: Object.values(this.state.receipts), backupRoot: this.backupRoot }; }
  /** Return the formal repository's staged, unstaged and untracked changes. */
  async gitChanges(): Promise<DocumentGitChange[]> {
    if (!(await lstat(join(this.root, '.git'))).isDirectory()) throw new Error('The memory Git directory is unavailable.');
    const result = await command(this.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
      undefined, this.gitEnvironment(), {raw: true});
    const changes = splitNul(result).map(row => ({status:row.slice(0, 2), path:row.slice(3)}));
    return Promise.all(changes.map(async ({status, path}) => {
      let supported = false;
      if (status === '??' || /^[ AMD]{2}$/.test(status)) {
        try {
          const absolute = join(this.root, path);
          const info = await lstat(absolute).catch(error => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
          });
          supported = await this.path(path) === path && (info
            ? info.isFile() && sameCanonicalPath(await realpath(absolute), absolute)
            : status.includes('D'));
        } catch { /* Unsupported changes are reported without modifying them. */ }
      }
      return {path, status, supported};
    }));
  }
  /** Identify a missing or invalid root entry without following symbolic links. */
  async entryIssue(): Promise<string | undefined> {
    try {
      if (!(await lstat(join(this.root, 'MEMORY.md'))).isFile()) return 'MEMORY.md must be a regular file';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return 'MEMORY.md is missing from the repository root';
    }
  }
  /** Discard any unauthorized working-tree or staged edits to host-managed `_index.md`. */
  async discardIndexWorkingTreeChanges(): Promise<void> {
    const changes = await this.gitChanges();
    if (!changes.some(change => change.path === MEMORY_INDEX_FILENAME)) return;
    const env = this.gitEnvironment();
    const inHead = await command(this.root, ['cat-file', '-e', `HEAD:${MEMORY_INDEX_FILENAME}`], undefined, env)
      .then(() => true, () => false);
    await command(this.root, ['reset', 'HEAD', '--', MEMORY_INDEX_FILENAME], undefined, env).catch(() => {});
    if (inHead) {
      await command(this.root, ['checkout', 'HEAD', '--', MEMORY_INDEX_FILENAME], undefined, env);
    } else {
      await rm(join(this.root, MEMORY_INDEX_FILENAME), { force: true });
    }
    this.dirty.add(MEMORY_INDEX_FILENAME);
  }

  /** Deterministically regenerate and commit host-managed `_index.md` without LLM tokens.
   *
   * Throws directly on I/O or Git infrastructure failures so callers never bounce a
   * forbidden-file repair request back to Dreaming.
   */
  syncMemoryIndex(): Promise<{ changed: boolean; commit?: string }> {
    return this.serial(async () => {
      const indexAbs = join(this.root, MEMORY_INDEX_FILENAME);
      const existingOnDisk = await readFile(indexAbs, 'utf8').catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      const hasSecondary = await hasSecondaryCatalogPages(this.root, this.role);
      if (!hasSecondary && existingOnDisk === null) {
        return { changed: false };
      }
      const nextContent = await buildMemoryIndex(this.root, this.role);
      const env = this.gitEnvironment();
      const headContent = await command(this.root, ['show', `HEAD:${MEMORY_INDEX_FILENAME}`], undefined, env, { raw: true })
        .catch(() => null);
      if (existingOnDisk === nextContent && headContent === nextContent) {
        return { changed: false };
      }
      await atomicWrite(indexAbs, nextContent);
      const commit = await this.recordVersion(MEMORY_INDEX_FILENAME, nextContent, 'chore(memory): refresh _index.md\n');
      this.dirty.add(MEMORY_INDEX_FILENAME);
      await this.refresh();
      return { changed: true, commit };
    });
  }

  /** Report repository issues that the current Dreaming Agent can repair.
   *
   * Args:
   *   options.allowUncommitted: Skip reporting supported working-tree Markdown edits as
   *     `'Uncommitted change'` when the host will commit validated edits atomically.
   */
  async repositoryIssues(options: { allowUncommitted?: boolean } = {}): Promise<Array<{path: string; reason: string; status?: string}>> {
    // Host-managed _index.md is refreshed deterministically after validation; exempt it to prevent deadlocks.
    const issues: Array<{path: string; reason: string; status?: string}> = options.allowUncommitted
      ? []
      : (await this.gitChanges())
          .filter(({path}) => path !== MEMORY_INDEX_FILENAME)
          .map(({path,status}) => ({path,status,reason:'Uncommitted change'}));
    // Porcelain status omits ignored files, even when they are formal memory pages.
    const ignored = splitNul(await command(this.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      undefined, this.gitEnvironment(), {raw:true}));
    for (const path of ignored) {
      if (path !== MEMORY_INDEX_FILENAME && path.endsWith('.md')) issues.push({path,reason:'Ignored Markdown file is not recorded in Git'});
    }
    const entryIssue = await this.entryIssue();
    if (entryIssue) issues.push({path:'MEMORY.md',reason:entryIssue});
    else {
      const length = (await readFile(join(this.root, 'MEMORY.md'), 'utf8')).length;
      if (length > memoryEntryLimit) issues.push({path:'MEMORY.md',reason:`MEMORY.md has ${length} UTF-16 code units; limit is ${memoryEntryLimit}`});
    }
    const walk = async (directory: string) => {
      for (const item of await readdir(join(this.root, directory), {withFileTypes:true})) {
        if (!directory && (item.name === '.git' || item.name === 'MEMORY.md' || item.name === MEMORY_INDEX_FILENAME)) continue;
        const path = directory ? `${directory}/${item.name}` : item.name;
        if (item.name.startsWith('.')) issues.push({path,reason:'Expected a regular Markdown file'});
        else if (item.isDirectory()) await walk(path);
        else if (!item.isFile() || !path.endsWith('.md')) issues.push({path,reason:'Expected a regular Markdown file'});
      }
    };
    await walk('');
    return issues;
  }

  /** Validate structure, proactive/dynamic quotas, touched-page caps, hard anchors, and relative Markdown links.
   *
   * Args:
   *   beforeVersions: Optional pre-batch file hashes so untouched legacy pages do not block unrelated consolidations.
   *   initialDirtyPaths: Optional paths already uncommitted at batch start that must also satisfy page caps if committed.
   *   startHead: Optional starting Git commit SHA for full-repo hard-anchor survival diff checks.
   */
  async consolidationIssues(
    beforeVersions?: DocumentVersions,
    initialDirtyPaths?: ReadonlySet<string>,
    startHead?: string,
    options: { extraCommitMessages?: string } = {},
  ): Promise<Array<{ path: string; reason: string }>> {
    const issues: Array<{ path: string; reason: string }> = [];
    const allowedTop = this.role === 'personal' ? personalTopDirectories : expertTopDirectories;
    const completedPrefix = this.role === 'personal' ? 'workstreams/completed/' : 'projects/completed/';
    const dynamicFocusTitles = this.role === 'personal' ? personalDynamicFocusTitles : expertDynamicFocusTitles;
    for (const item of await readdir(this.root, { withFileTypes: true })) {
      if (item.name === '.git') continue;
      if (item.isDirectory() && !allowedTop.has(item.name)) {
        issues.push({
          path: item.name,
          reason: `Top-level directory "${item.name}" is outside the allowed ${this.role === 'personal' ? 'personal' : 'expert'} layout (${[...allowedTop].join(', ')})`,
        });
      }
    }

    const regularMarkdownPaths: string[] = [];
    const collectMarkdown = async (directory: string) => {
      for (const item of await readdir(join(this.root, directory), { withFileTypes: true })) {
        if (item.name.startsWith('.')) continue;
        const rel = directory ? `${directory}/${item.name}` : item.name;
        if (rel === MEMORY_INDEX_FILENAME) continue;
        const abs = join(this.root, rel);
        if (item.isDirectory()) {
          await collectMarkdown(rel);
        } else if (item.isFile() && rel.endsWith('.md')) {
          const isReal = await realpath(abs).then(real => sameCanonicalPath(real, abs), () => false);
          if (isReal) regularMarkdownPaths.push(rel);
        }
      }
    };
    await collectMarkdown('');

    const contentByPath = new Map<string, string>();
    for (const relPath of regularMarkdownPaths.sort()) {
      contentByPath.set(relPath, await readFile(join(this.root, relPath), 'utf8'));
    }

    let entryForbidsSignalsReported = false;
    const supportsProactiveCalibration = this.role === 'personal' || this.role === 'global_expert';
    const hasValidEntry = !await this.entryIssue();
    if (hasValidEntry) {
      const entryText = contentByPath.get('MEMORY.md') ?? await readFile(join(this.root, 'MEMORY.md'), 'utf8');
      const entryTree = fromMarkdown(entryText);
      const entryTouched = beforeVersions === undefined
        || beforeVersions['MEMORY.md'] !== digest(entryText)
        || Boolean(initialDirtyPaths?.has('MEMORY.md'));

      if (entryTouched) {
        for (let i = 0; i < entryTree.children.length; i++) {
          const node = entryTree.children[i]!;
          if (node.type !== 'heading' || node.depth !== 2) continue;
          const title = astText(node).trim();
          if (title.toLowerCase() === 'topics') {
            issues.push({
              path: 'MEMORY.md',
              reason: `Legacy "## ${title}" heading is retired on touched MEMORY.md; organize entries into modular H2 sections (stable profile/preferences, ${this.role === 'personal' ? '## 当前重点事项' : '## 当前项目焦点'} <= ${dynamicFocusSectionLimit} code units, and core index links)`,
            });
            continue;
          }
          if (dynamicFocusTitles.has(title)) {
            let endIdx = entryTree.children.length;
            for (let j = i + 1; j < entryTree.children.length; j++) {
              const child = entryTree.children[j]!;
              if (child.type === 'heading' && child.depth <= 2) {
                endIdx = j;
                break;
              }
            }
            const sectionStart = node.position?.start.offset ?? 0;
            const sectionEnd = endIdx < entryTree.children.length
              ? (entryTree.children[endIdx]!.position?.start.offset ?? entryText.length)
              : entryText.length;
            const sectionLength = entryText.slice(sectionStart, sectionEnd).trimEnd().length;
            if (sectionLength > dynamicFocusSectionLimit) {
              issues.push({
                path: 'MEMORY.md',
                reason: `MEMORY.md dynamic focus section "## ${title}" has ${sectionLength} UTF-16 code units; limit is ${dynamicFocusSectionLimit}. Move detailed progress into ${this.role === 'personal' ? 'workstreams/' : 'projects/'} and keep only top active pointers here`,
              });
            }
          }
        }
      }

      if (supportsProactiveCalibration) {
        if (entryText.includes('proactivity-signals.md')) {
          entryForbidsSignalsReported = true;
          issues.push({ path: 'MEMORY.md', reason: 'MEMORY.md must never link to or reference knowledge/proactivity-signals.md' });
        }
        const matchingDepthOther = entryTree.children.filter(node => node.type === 'heading' && node.depth !== 2 && proactiveSectionTitles.has(astText(node).trim()));
        const matchingH2Indices = entryTree.children.flatMap((node, index) =>
          node.type === 'heading' && node.depth === 2 && proactiveSectionTitles.has(astText(node).trim()) ? [index] : []);
        if (matchingDepthOther.length > 0 && matchingH2Indices.length === 0) {
          issues.push({ path: 'MEMORY.md', reason: 'The proactive calibration section in MEMORY.md must be an H2 ("## 主动性与介入偏好") heading' });
        } else if (matchingH2Indices.length === 0) {
          issues.push({ path: 'MEMORY.md', reason: `${this.role === 'personal' ? 'Personal' : 'Global expert'} MEMORY.md must include the "## 主动性与介入偏好" (or "## Proactive & Intervention Preferences") section` });
        } else if (matchingH2Indices.length > 1) {
          issues.push({ path: 'MEMORY.md', reason: `${this.role === 'personal' ? 'Personal' : 'Global expert'} MEMORY.md must contain only one "## 主动性与介入偏好" section` });
        } else {
          const startIdx = matchingH2Indices[0]!;
          let endIdx = entryTree.children.length;
          for (let i = startIdx + 1; i < entryTree.children.length; i++) {
            const child = entryTree.children[i]!;
            if (child.type === 'heading' && child.depth <= 2) {
              endIdx = i;
              break;
            }
          }
          const sectionStart = entryTree.children[startIdx]!.position?.start.offset ?? 0;
          const sectionEnd = endIdx < entryTree.children.length
            ? (entryTree.children[endIdx]!.position?.start.offset ?? entryText.length)
            : entryText.length;
          const sectionLength = entryText.slice(sectionStart, sectionEnd).trimEnd().length;
          if (sectionLength > proactiveEntrySectionLimit) {
            issues.push({
              path: 'MEMORY.md',
              reason: `MEMORY.md proactive section "## ${astText(entryTree.children[startIdx]!).trim()}" has ${sectionLength} UTF-16 code units; limit is ${proactiveEntrySectionLimit}. Keep only concise trigger-level boundaries and quiet hours here, move detailed proactive playbooks to knowledge/proactivity-policy.md, and place passive task/reply SOPs under ${this.role === 'personal' ? 'workstreams/' : 'projects/'}, knowledge/, or entities/`,
            });
          }
          const seenBuckets = new Set<string>();
          for (let i = startIdx + 1; i < endIdx; i++) {
            const sub = entryTree.children[i]!;
            if (sub.type !== 'heading') continue;
            const title = astText(sub).trim();
            if (sub.depth !== 3) {
              issues.push({ path: 'MEMORY.md', reason: `Proactive section only allows H3 ("###") bucket headings; found H${sub.depth} "${title}"` });
            } else if (!(title in canonicalProactiveBucketKey)) {
              issues.push({
                path: 'MEMORY.md',
                reason: `Unsupported proactive H3 bucket "${title}"; use only 积极盯紧与提前备料, 低打扰挂卡与静默跟进, 免打扰禁区, 触达时机与汇总方式`,
              });
            } else {
              const bucketKey = canonicalProactiveBucketKey[title]!;
              if (seenBuckets.has(bucketKey)) {
                issues.push({ path: 'MEMORY.md', reason: `Duplicate proactive H3 bucket "${title}" in MEMORY.md` });
              }
              seenBuckets.add(bucketKey);
            }
          }
        }
      }
    }

    if (regularMarkdownPaths.includes('knowledge/proactivity-signals.md')) {
      const signalsRel = 'knowledge/proactivity-signals.md';
      if (!supportsProactiveCalibration) {
        issues.push({ path: signalsRel, reason: 'knowledge/proactivity-signals.md is only supported for personal assistant and global expert memory repositories' });
      } else {
        const signalsText = contentByPath.get(signalsRel)!;
        if (signalsText.length > proactivitySignalsLimit) {
          issues.push({
            path: signalsRel,
            reason: `knowledge/proactivity-signals.md has ${signalsText.length} UTF-16 code units; limit is ${proactivitySignalsLimit}`,
          });
        }
        const signalsTree = fromMarkdown(signalsText);
        let listItems = 0;
        let paragraphs = 0;
        let seenList = false;
        let proseViolation = false;
        for (const block of signalsTree.children) {
          if (block.type === 'heading') {
            if (block.depth >= 3) {
              issues.push({ path: signalsRel, reason: 'knowledge/proactivity-signals.md must record observations as top-level list items without H3+ subheadings' });
            }
          } else if (block.type === 'list') {
            seenList = true;
            listItems += block.children.length;
          } else if (block.type === 'html' || block.type === 'thematicBreak') {
            continue;
          } else if (block.type === 'paragraph') {
            paragraphs++;
            const pText = astText(block).trim();
            if (paragraphs > 1 || seenList || pText.length > 120 || pText.includes('\n')) {
              proseViolation = true;
            }
          } else {
            proseViolation = true;
          }
        }
        if (proseViolation) {
          issues.push({
            path: signalsRel,
            reason: 'knowledge/proactivity-signals.md must express observations as top-level list items (with at most one brief header/empty-state line), not prose or code blocks',
          });
        }
        if (listItems > proactivitySignalsMaxItems) {
          issues.push({
            path: signalsRel,
            reason: `knowledge/proactivity-signals.md has ${listItems} top-level list items; limit is ${proactivitySignalsMaxItems}`,
          });
        }
      }
    }

    if (regularMarkdownPaths.includes('knowledge/proactivity-policy.md')) {
      const policyRel = 'knowledge/proactivity-policy.md';
      if (!supportsProactiveCalibration) {
        issues.push({
          path: policyRel,
          reason: 'knowledge/proactivity-policy.md is only supported for personal assistant and global expert memory repositories',
        });
      } else {
        const policyText = contentByPath.get(policyRel)!;
        if (policyText.length > proactivityPolicyLimit) {
          issues.push({
            path: policyRel,
            reason: `knowledge/proactivity-policy.md has ${policyText.length} UTF-16 code units; limit is ${proactivityPolicyLimit}`,
          });
        }
      }
    }

    for (const relPath of regularMarkdownPaths.sort()) {
      const content = contentByPath.get(relPath)!;
      if (
        relPath !== 'MEMORY.md'
        && relPath !== 'knowledge/proactivity-signals.md'
        && relPath !== 'knowledge/proactivity-policy.md'
      ) {
        const touched = beforeVersions === undefined
          || beforeVersions[relPath] !== digest(content)
          || Boolean(initialDirtyPaths?.has(relPath));
        if (touched) {
          const topDir = relPath.split('/')[0]!;
          const isCompletedPage = relPath.startsWith(completedPrefix);
          if (topDir === 'timeline' || topDir === 'work-history' || isCompletedPage) {
            if (content.length > historyPageLimit) {
              issues.push({
                path: relPath,
                reason: `${relPath} has ${content.length} UTF-16 code units; ${isCompletedPage ? 'completed archive' : 'history'} page limit is ${historyPageLimit}. Condense or split historical records while retaining verifiable pointers`,
              });
            }
          } else if (allowedTop.has(topDir) && content.length > topicPageLimit) {
            issues.push({
              path: relPath,
              reason: `${relPath} has ${content.length} UTF-16 code units; topic page limit is ${topicPageLimit}. Split large active topics into focused subpages in place under ${topDir}/ and move concluded matters to ${completedPrefix}, rather than dumping topic overflow into ${this.role === 'personal' ? 'timeline/daily/' : 'work-history/'}`,
            });
          }
        }
      }
      const links = collectAstLinks(fromMarkdown(content));
      for (const rawLink of links) {
        const rawUrl = rawLink.trim();
        if (!rawUrl || rawUrl.startsWith('#')) continue;
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)) continue;
        if (rawUrl === '/tasks' || rawUrl.startsWith('/tasks/') || rawUrl === '/im/v1' || rawUrl.startsWith('/im/v1/')) continue;
        const cleanPart = rawUrl.split('#')[0]!.split('?')[0]!;
        if (!cleanPart) continue;
        if (cleanPart.startsWith('/')) {
          issues.push({ path: relPath, reason: `Unsupported root-relative link "${rawUrl}"; use relative Markdown paths inside the memory repository` });
          continue;
        }
        let decoded: string;
        try {
          decoded = decodeURIComponent(cleanPart);
        } catch {
          issues.push({ path: relPath, reason: `Malformed percent-encoded link "${rawUrl}"` });
          continue;
        }
        const targetAbs = resolve(dirname(join(this.root, relPath)), decoded);
        const targetRel = relative(this.root, targetAbs).split('\\').join('/');
        if (!targetRel || targetRel.startsWith('..') || isAbsolute(targetRel) || targetRel.split('/').some(part => part.startsWith('.'))) {
          issues.push({ path: relPath, reason: `Link "${rawUrl}" escapes the formal memory repository` });
          continue;
        }
        if (!targetRel.endsWith('.md')) {
          issues.push({ path: relPath, reason: `Relative memory link "${rawUrl}" must point to a .md document` });
          continue;
        }
        if (relPath === 'MEMORY.md' && targetRel === 'knowledge/proactivity-signals.md') {
          if (!entryForbidsSignalsReported) {
            entryForbidsSignalsReported = true;
            issues.push({ path: 'MEMORY.md', reason: 'MEMORY.md must never link to or reference knowledge/proactivity-signals.md' });
          }
          continue;
        }
        const exists = await lstat(targetAbs).then(info => info.isFile() && realpath(targetAbs).then(real => sameCanonicalPath(real, targetAbs)), () => false);
        if (!exists) {
          issues.push({ path: relPath, reason: `Broken relative link "${rawUrl}" -> missing "${targetRel}"` });
        }
      }
    }

    // Full-repo hard-anchor survival diff check against startHead for touched pre-existing active topic pages.
    if (startHead) {
      const env = this.gitEnvironment();
      const isSurvivingPage = (rel: string): boolean => {
        if (rel === 'knowledge/proactivity-signals.md') return false;
        const top = rel.split('/')[0]!;
        return this.role === 'personal'
          ? (top === 'entities' || top === 'knowledge' || top === 'workstreams')
          : (top === 'entities' || top === 'knowledge' || top === 'projects');
      };
      const isActiveTopicPage = (rel: string): boolean => isSurvivingPage(rel) && !rel.startsWith(completedPrefix);
      const startPaths = splitNul(
        await command(this.root, ['ls-tree', '-r', '--name-only', '-z', startHead], undefined, env, { raw: true }).catch(() => ''),
      );
      const touchedBeforeContents = new Map<string, string>();
      for (const rel of startPaths) {
        if (!rel.endsWith('.md') || !isActiveTopicPage(rel)) continue;
        const currentText = contentByPath.get(rel);
        const potentiallyChanged = currentText === undefined
          || beforeVersions === undefined
          || beforeVersions[rel] !== digest(currentText)
          || Boolean(initialDirtyPaths?.has(rel));
        if (!potentiallyChanged) continue;
        const beforeText = await command(this.root, ['show', `${startHead}:${rel}`], undefined, env, { raw: true }).catch(() => undefined);
        if (beforeText !== undefined && (currentText === undefined || beforeText !== currentText)) {
          touchedBeforeContents.set(rel, beforeText);
        }
      }
      if (touchedBeforeContents.size > 0) {
        const currentSurvivingContents = new Map<string, string>();
        for (const [rel, text] of contentByPath) {
          if (isSurvivingPage(rel)) currentSurvivingContents.set(rel, text);
        }
        const gitLogMessages = await command(this.root, ['log', '--format=%B', `${startHead}..HEAD`], undefined, env).catch(() => '');
        const batchCommitMessages = [gitLogMessages, options.extraCommitMessages ?? ''].filter(Boolean).join('\n');
        issues.push(...findMissingHardAnchors({
          touchedBeforeContents,
          currentSurvivingContents,
          batchCommitMessages,
          currentByPath: contentByPath,
        }));
      }
    }

    return issues;
  }
  private gitHead(): Promise<string> {
    return command(this.root, ['rev-parse', '--verify', 'HEAD'], undefined, this.gitEnvironment());
  }
  private async untrackedPaths(): Promise<string[]> {
    // Include ignored paths so newly created scratch files can be cleaned too.
    return splitNul(await command(this.root, ['ls-files', '--others', '-z'], undefined, this.gitEnvironment(), {raw:true}));
  }
  /** Capture the starting commit, untracked paths, and exact pre-batch dirty file blobs. */
  batchStart(): Promise<DocumentBatchStart> {
    return this.serial(async () => {
      const env = this.gitEnvironment();
      const head = await this.gitHead();
      const staged = splitNul(await command(this.root,
        ['diff', '--cached', '--name-only', '--diff-filter=A', '--no-renames', '-z', head, '--'],
        undefined, env, { raw: true }));
      const changes = await this.gitChanges();
      const dirty = changes.map(change => change.path);
      const dirtySnapshot: Record<string, string | null> = {};
      for (const change of changes) {
        if (change.path === MEMORY_INDEX_FILENAME || change.path in dirtySnapshot) continue;
        const abs = join(this.root, change.path);
        const rel = relative(this.root, abs);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
        const info = await lstat(abs).catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        });
        if (!info) {
          if (change.status !== '??') dirtySnapshot[change.path] = null;
          continue;
        }
        if (info.isFile() && sameCanonicalPath(await realpath(abs).catch(() => ''), abs)) {
          const rawBytes = await readFile(abs);
          dirtySnapshot[change.path] = await command(this.root, ['hash-object', '-w', '--no-filters', '--stdin'], rawBytes, env);
        }
      }
      return {
        head,
        untracked: [...await this.untrackedPaths(), ...staged],
        dirty,
        ...(Object.keys(dirtySnapshot).length > 0 ? { dirtySnapshot } : {}),
      };
    });
  }
  /** Restore this batch's pre-batch state (HEAD + pre-existing dirty edits) and remove batch-created untracked paths. */
  rollbackBatch(start: DocumentBatchStart): Promise<string[]> {
    return this.serial(async () => {
      const env = this.gitEnvironment();
      // A mixed reset keeps preexisting untracked files even if the Agent staged or committed them.
      await command(this.root, ['reset', '--mixed', start.head], undefined, env);
      const existing = new Set(start.untracked);
      const added = async () => (await this.untrackedPaths()).filter(path => !existing.has(path));
      const removed = await added();
      if (removed.length) await command(this.root, ['--literal-pathspecs', 'clean', '-ffdx', '--', ...removed], undefined, env);
      await command(this.root, ['checkout-index', '--all', '--force'], undefined, env);
      const snapshot = start.dirtySnapshot ?? {};
      for (const [relPath, blob] of Object.entries(snapshot)) {
        if (!relPath || isAbsolute(relPath) || relPath.split(/[\\/]/).includes('..')) {
          throw new Error(`Invalid rollback snapshot path: ${relPath}`);
        }
        const abs = resolve(this.root, relPath);
        const rel = relative(this.root, abs);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
          throw new Error(`Rollback snapshot path escapes memory root: ${relPath}`);
        }
        if (blob === null) {
          await rm(abs, { force: true });
        } else {
          const rawBytes = await commandBuffer(this.root, ['cat-file', 'blob', blob], env);
          await mkdir(dirname(abs), { recursive: true });
          await writeFile(abs, rawBytes);
        }
      }
      await this.refresh();
      const head = await this.gitHead();
      const tracked = (await this.gitChanges()).filter(change => change.status !== '??' && !(change.path in snapshot));
      const remaining = await added();
      const snapshotMismatches: string[] = [];
      for (const [relPath, blob] of Object.entries(snapshot)) {
        const abs = resolve(this.root, relPath);
        const info = await lstat(abs).catch(error => ((error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(error)));
        if (blob === null) {
          if (info) snapshotMismatches.push(relPath);
        } else if (!info || !info.isFile()) {
          snapshotMismatches.push(relPath);
        } else {
          const currentBlob = await command(this.root, ['hash-object', '--no-filters', '--stdin'], await readFile(abs), env);
          if (currentBlob !== blob) snapshotMismatches.push(relPath);
        }
      }
      if (head !== start.head || tracked.length || remaining.length || snapshotMismatches.length) {
        throw new Error(`HEAD=${head}; tracked changes=${JSON.stringify(tracked)}; new untracked paths=${JSON.stringify(remaining)}; snapshot mismatches=${JSON.stringify(snapshotMismatches)}`);
      }
      return removed;
    });
  }
  private async headSnapshot(paths: ReadonlySet<string>) {
    const env = this.gitEnvironment();
    const head = await command(this.root, ['rev-parse', '--verify', 'HEAD'], undefined, env);
    const rows = splitNul(await command(this.root, ['ls-tree', '-r', '-z', head], undefined, env, {raw:true}));
    const versions: DocumentVersions = {};
    const unsupported = new Set<string>();
    for (const row of rows) {
      const path = row.slice(row.indexOf('\t') + 1);
      if (!paths.has(path)) continue;
      if (!/^100(644|755) blob /.test(row)) unsupported.add(path);
      else versions[path] = digest(await command(this.root, ['show', `${head}:${path}`], undefined, env, {raw:true}));
    }
    return {head, versions, unsupported};
  }
  /** Observe settled native edits, including failures, for Work receipts.
   *
   * Args:
   *   before: Document hashes captured before this run edited the formal library.
   *   runId: Durable identity for this run's per-path receipts.
   *   requireVersion: Keep the observation provisional until every changed page matches Git.
   */
  observeBatch(before: DocumentVersions, runId: string, requireVersion = false): Promise<{versions: DocumentVersions; receipts: DocumentReceipt[]}> {
    return this.serial(async () => {
      await this.refresh();
      const versions = await this.versions();
      const changed = [...new Set([...Object.keys(before), ...Object.keys(versions)])]
        .filter(path => path !== MEMORY_INDEX_FILENAME && before[path] !== versions[path])
        .sort();
      const receiptPaths = new Set([...changed,...Object.values(this.state.receipts)
        .filter(receipt => receipt.saved && !receipt.versionRecorded && (versions[receipt.path] ?? null) === receipt.afterHash)
        .map(receipt => receipt.path)]);
      let snapshot: Awaited<ReturnType<MemoryDocuments['headSnapshot']>> | undefined;
      let gitError: string | undefined;
      try { if (receiptPaths.size) snapshot = await this.headSnapshot(receiptPaths); } catch (error) { gitError = String(error); }
      const receipts: DocumentReceipt[] = [];
      for (const path of changed) {
        const beforeHash = before[path] ?? null; const afterHash = versions[path] ?? null;
        // An unsupported replacement (for example a symlink) is not a saved deletion.
        const saved = afterHash !== null || await lstat(join(this.root, path)).then(() => false, error => {
          if (error.code === 'ENOENT') return true;
          throw error;
        });
        const versionRecorded = saved && !!snapshot && !snapshot.unsupported.has(path) && (snapshot.versions[path] ?? null) === afterHash;
        const receipt: DocumentReceipt = {operationId:`${runId}:${path}`, path, beforeHash, afterHash, saved, versionRecorded,
          ...(versionRecorded ? {commit:snapshot!.head} : {}), ...(gitError ? {error:gitError} : {})};
        receipts.push(receipt);
      }
      if (requireVersion && receipts.some(receipt => !receipt.versionRecorded)) return {versions, receipts};
      // A later batch may commit unchanged files left by an interrupted run.
      for (const receipt of Object.values(this.state.receipts)) {
        if (receipt.saved && !receipt.versionRecorded && snapshot && !snapshot.unsupported.has(receipt.path) &&
            (versions[receipt.path] ?? null) === receipt.afterHash && (snapshot.versions[receipt.path] ?? null) === receipt.afterHash) {
          receipt.versionRecorded = true; receipt.commit = snapshot.head; delete receipt.error;
        }
      }
      for (const receipt of receipts) this.state.receipts[receipt.operationId] = receipt;
      await this.save();
      return {versions, receipts};
    });
  }
  /** Atomically apply a frozen plan; recovery accepts its after hash but never a third version. */
  apply(operation: DocumentOperation, generation?: number, signal?: AbortSignal, options: {recordVersion?: boolean} = {}): Promise<DocumentReceipt> {
    return this.serial(async () => {
      const path = await this.path(operation.path); const afterHash = digest(operation.content);
      const old = this.state.receipts[operation.operationId];
      if (old && (old.path !== path || old.afterHash !== afterHash)) throw new Error('Operation identity was reused with another plan.');
      if (old?.saved && old.versionRecorded) return old;
      const receipt: DocumentReceipt = old ?? { operationId: operation.operationId, path, beforeHash: operation.beforeHash, afterHash, saved: false, versionRecorded: false };
      this.state.receipts[operation.operationId] = receipt; await this.save();
      try {
        signal?.throwIfAborted();
        if (generation !== undefined && (this.sourcesPending || generation !== this.state.generation)) throw new Error('Source generation changed before application.');
        const target = await this.fs.resolve(join(this.root, path)); const info = await this.fs.stat(target);
        const current = info ? await this.fs.readText(target) : null;
        const currentHash = current === null ? null : digest(current);
        if (currentHash !== afterHash) {
          if (currentHash !== operation.beforeHash || receipt.saved) throw new Error('Document changed; planned write conflicts with the current version.');
          await this.fs.writeText(target, operation.content, info ? { kind: 'replaceIfVersion', version: info.version } : { kind: 'createIfAbsent' }, signal, this.writePolicy());
        }
        receipt.saved = true; this.dirty.add(path); await this.save();
        if (options.recordVersion !== false) {
          receipt.commit = await this.recordVersion(path, operation.content); receipt.versionRecorded = true;
        }
        delete receipt.error;
      } catch (error) { receipt.error = String(error); }
      await this.save(); return { ...receipt };
    });
  }
  /** Atomically delete a document if its current hash matches `beforeHash` and record the removal in Git. */
  remove(operation: { operationId: string; path: string; beforeHash: string }, generation?: number, signal?: AbortSignal): Promise<DocumentReceipt> {
    return this.serial(async () => {
      const path = await this.path(operation.path);
      const receipt: DocumentReceipt = {
        operationId: operation.operationId,
        path,
        beforeHash: operation.beforeHash,
        afterHash: null,
        saved: false,
        versionRecorded: false,
      };
      try {
        const target = join(this.root, path);
        const current = await readFile(target, 'utf8').catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        });
        if (current !== null) {
          if (digest(current) !== operation.beforeHash) {
            throw new Error('Document changed; planned deletion conflicts with the current version.');
          }
          signal?.throwIfAborted();
          if (generation !== undefined && (this.sourcesPending || generation !== this.state.generation)) throw new Error('Source generation changed before deletion.');
          await rm(target, { force: true });
        }
        receipt.saved = true;
        this.dirty.add(path);
        receipt.commit = await this.recordDeletion(path);
        receipt.versionRecorded = true;
      } catch (error) {
        receipt.error = String(error);
      }
      this.state.receipts[operation.operationId] = receipt;
      await this.save();
      return { ...receipt };
    });
  }
  /** Record a settled ordinary tool write without replaying the mutation. */
  record(operation: DocumentOperation): Promise<DocumentReceipt> {
    return this.serial(async () => {
      const path = await this.path(operation.path);
      const afterHash = digest(operation.content);
      const receipt: DocumentReceipt = { operationId: operation.operationId, path, beforeHash: operation.beforeHash, afterHash, saved: false, versionRecorded: false };
      try {
        if (digest(await readFile(join(this.root, path), 'utf8')) !== afterHash) throw new Error('Document changed after the tool result; version recording deferred.');
        receipt.saved = true; this.dirty.add(path);
        receipt.commit = await this.recordVersion(path, operation.content); receipt.versionRecorded = true;
      } catch (error) { receipt.error = String(error); }
      this.state.receipts[operation.operationId] = receipt; await this.save(); return receipt;
    });
  }
  /** Atomically commit all validated working-tree changes (excluding host-managed `_index.md`).
   *
   * Uses disk truth on an isolated temporary index (`hash-object -w --no-filters --stdin`) so
   * raw bytes match the working tree without CRLF conversion. Skips empty commits when the
   * resulting tree matches `HEAD^{tree}`, resets `.git/index` without touching the working tree,
   * and throws directly on Git/I/O infrastructure failures.
   *
   * Args:
   *   options.message: Commit summary text passed via stdin to `git commit-tree`.
   */
  commitPendingChanges(options: { message?: string } = {}): Promise<{ changed: boolean; commit?: string; paths: string[] }> {
    return this.serial(async () => {
      const changes = (await this.gitChanges()).filter(change => change.path !== MEMORY_INDEX_FILENAME);
      if (!changes.length) return { changed: false, paths: [] };
      const uniquePaths = [...new Set(changes.map(change => change.path))].sort();
      const index = join(this.root, '.git', `nano-index-${randomUUID()}`);
      const env = this.gitEnvironment(index);
      const liveIndexEnv = this.gitEnvironment(join(this.root, '.git/index'));
      try {
        const parent = await command(this.root, ['rev-parse', '--verify', 'HEAD'], undefined, env).catch(() => undefined);
        await command(this.root, parent ? ['read-tree', parent] : ['read-tree', '--empty'], undefined, env);
        for (const relPath of uniquePaths) {
          const abs = join(this.root, relPath);
          const info = await lstat(abs).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
          });
          if (!info) {
            await command(this.root, ['update-index', '--force-remove', '--', relPath], undefined, env).catch(() => {});
            continue;
          }
          if (await this.path(relPath) !== relPath || !info.isFile() || !sameCanonicalPath(await realpath(abs), abs)) {
            throw new Error(`Refusing to commit unsupported memory path: ${relPath}`);
          }
          const rawBytes = await readFile(abs);
          const blob = await command(this.root, ['hash-object', '-w', '--no-filters', '--stdin'], rawBytes, env);
          await command(this.root, ['update-index', '--add', '--cacheinfo', '100644', blob, relPath], undefined, env);
        }
        const tree = await command(this.root, ['write-tree'], undefined, env);
        if (parent) {
          const parentTree = await command(this.root, ['rev-parse', '--verify', `${parent}^{tree}`], undefined, env).catch(() => undefined);
          if (parentTree === tree) {
            await command(this.root, ['read-tree', '--reset', parent], undefined, liveIndexEnv);
            await this.refresh();
            return { changed: false, paths: [] };
          }
        }
        const trimmed = (options.message ?? '').trim();
        const commitMessage = `${trimmed || 'chore(memory): consolidate memory batch'}\n`;
        const commit = await command(this.root, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], commitMessage, env);
        await command(this.root, ['update-ref', 'HEAD', commit, parent ?? '0'.repeat(40)], undefined, env);
        await command(this.root, ['read-tree', '--reset', commit], undefined, liveIndexEnv);
        for (const relPath of uniquePaths) this.dirty.add(relPath);
        await this.refresh();
        return { changed: true, commit, paths: uniquePaths };
      } finally {
        await rm(index, { force: true });
      }
    });
  }
  private gitEnvironment(index = join(this.root, '.git/index')) {
    return { GIT_DIR: join(this.root, '.git'), GIT_WORK_TREE: this.root, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'Nano Memory', GIT_AUTHOR_EMAIL: 'memory@localhost', GIT_COMMITTER_NAME: 'Nano Memory', GIT_COMMITTER_EMAIL: 'memory@localhost' };
  }
  private async recordVersion(path: string, content: string, message = `Record ${path}\n`): Promise<string> {
    const index = join(this.root, '.git', `nano-index-${randomUUID()}`);
    const env = this.gitEnvironment(index);
    try {
      const parent = await command(this.root, ['rev-parse', '--verify', 'HEAD'], undefined, env).catch(() => undefined);
      await command(this.root, parent ? ['read-tree', parent] : ['read-tree', '--empty'], undefined, env);
      const blob = await command(this.root, ['hash-object', '-w', '--no-filters', '--stdin'], Buffer.from(content, 'utf8'), env);
      await command(this.root, ['update-index', '--add', '--cacheinfo', '100644', blob, path], undefined, env);
      const tree = await command(this.root, ['write-tree'], undefined, env);
      const commit = await command(this.root, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], message, env);
      await command(this.root, ['update-ref', 'HEAD', commit, parent ?? '0'.repeat(40)], undefined, env);
      // Update only this path in the ordinary index; unrelated manual files stay untracked.
      await command(this.root, ['update-index', '--add', '--cacheinfo', '100644', blob, path], undefined, { ...env, GIT_INDEX_FILE: join(this.root, '.git/index') });
      return commit;
    } finally { await rm(index, { force: true }); }
  }
  private async recordDeletion(path: string, message = `Delete ${path}\n`): Promise<string> {
    const index = join(this.root, '.git', `nano-index-${randomUUID()}`);
    const env = this.gitEnvironment(index);
    try {
      const parent = await command(this.root, ['rev-parse', '--verify', 'HEAD'], undefined, env).catch(() => undefined);
      await command(this.root, parent ? ['read-tree', parent] : ['read-tree', '--empty'], undefined, env);
      await command(this.root, ['update-index', '--force-remove', '--', path], undefined, env).catch(() => {});
      const tree = await command(this.root, ['write-tree'], undefined, env);
      const commit = await command(this.root, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], message, env);
      await command(this.root, ['update-ref', 'HEAD', commit, parent ?? '0'.repeat(40)], undefined, env);
      await command(this.root, ['update-index', '--force-remove', '--', path], undefined, { ...env, GIT_INDEX_FILE: join(this.root, '.git/index') }).catch(() => {});
      return commit;
    } finally { await rm(index, { force: true }); }
  }
  async close() {
    const watcher = this.watcher;
    this.watcher = undefined;
    if (watcher) {
      await new Promise<void>(resolve => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 250);
        timer.unref();
        watcher.once('close', done);
        try {
          watcher.close();
        } catch {
          done();
        }
      });
      if (process.platform === 'win32') {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 25);
          timer.unref();
        });
      }
    }
    await this.tail;
  }
}
