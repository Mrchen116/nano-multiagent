import { cp, mkdir, readFile, writeFile, rm, lstat, realpath } from 'node:fs/promises';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { load } from 'js-yaml';
import type { ReviewFiles } from './review-files.js';
import { isSkillName } from '@deepseek-ai/dsh-skill';
import { canonicalAgentPath } from '../agent-home.js';
import { renameWithRetry, WINDOWS_RM_RETRY_OPTIONS } from '../fs-retry.js';
import { sameCanonicalPath } from './role-document.js';

export interface MemoryChange { action: 'add' | 'replace' | 'remove'; target: 'memory' | 'user'; content?: string; old_text?: string }
export interface SkillChange { action: 'create' | 'edit' | 'patch' | 'write_file' | 'remove_file'; name: string; scope?: 'project' | 'agent' | 'global'; content?: string; old_string?: string; new_string?: string; file_path?: string; file_content?: string }
interface UsageStatistics { since: string; use_count: number; last_used_at: string; days: Record<string, number> }
export interface Usage { source: string; state: string; use_count: number; uses_since_last_B: number; created_at: string; last_used_at: string | null; archived_at: string | null; recent_call_keys: string[]; session_refs: { agent_id?: string; session_id: string; tool_call_id: string; timestamp: string; location: string }[]; archive_error?: string | null; statistics?: Record<string, UsageStatistics> }
export interface SkillReviewGuard { reads: ReviewFiles; check(): void; target?: { root: string; name: string } }
const memoryLimits = { memory: 2200, user: 1375 };
const delimiter = '\n§\n';
const auto = new Set(['F3', 'F4']);
const emptyUsage = (source: string, now: string): Usage => ({ source, state: 'active', use_count: 0, uses_since_last_B: 0, created_at: now, last_used_at: null, archived_at: null, recent_call_keys: [], session_refs: [] });

export async function readText(path: string): Promise<string> {
  try { return await readFile(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
}
async function readJson<T>(path: string, initial: T): Promise<T> { const text = await readText(path); return text ? JSON.parse(text) as T : initial; }
/** Same-filesystem rename commits complete assets; cancellation precedes the commit. */
export async function atomicWrite(path: string, text: string, signal?: AbortSignal) {
  await mkdir(dirname(path), { recursive: true }); const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, text); signal?.throwIfAborted(); await renameWithRetry(temporary, path); }
  finally { await rm(temporary, { force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {}); }
}
async function locked<T>(root: string, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  await mkdir(root, { recursive: true });
  const release = await lockfile.lock(root, { retries: { retries: 30, minTimeout: 20, maxTimeout: 200, factor: 1.2 } });
  try { signal?.throwIfAborted(); return await action(); } finally { await release(); }
}
async function safePath(root: string, path: string) {
  const rel = relative(resolve(root), resolve(path));
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Path leaves the controlled root');
  let current = resolve(root);
  for (const part of ['', ...rel.split(/[\\/]/)]) {
    current = join(current, part);
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Knowledge writes cannot follow symlinks'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

/** Deterministic state key for one canonical Skill root directory. */
export async function skillStateKey(root: string): Promise<string> {
  const canonical = await canonicalAgentPath(root).catch(() => resolve(root));
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

/** Existing memory and Skill assets remain authoritative; runtime metadata stays outside Skill directories. */
export class KnowledgeFiles {
  readonly agentHome: string;
  readonly memoryRoot: string;
  readonly skillRoot: string;
  readonly skillStateRoot: string;
  constructor(readonly workspace: string, readonly globalSkillRoot?: string, memoryDirectory = 'memory', agentHome?: string) {
    this.agentHome = agentHome ?? join(workspace, '.nanoassistant');
    this.memoryRoot = join(this.agentHome, memoryDirectory);
    this.skillRoot = join(workspace, '.agents', 'skills');
    this.skillStateRoot = join(this.agentHome, 'maintenance', 'skill-state');
  }
  /** Return the externalized usage state file path for a Skill root under `maintenance/skill-state/`. */
  async usagePath(root: string): Promise<string> {
    return join(this.skillStateRoot, `${await skillStateKey(root)}.usage.json`);
  }
  private async curatorStatePath(root: string): Promise<string> {
    return join(this.skillStateRoot, `${await skillStateKey(root)}.curator.json`);
  }
  memoryText(target: 'memory' | 'user') { return readText(join(this.memoryRoot, target === 'memory' ? 'MEMORY.md' : 'USER.md')); }
  async memory(change: MemoryChange, sessionId: string, signal?: AbortSignal) {
    if (!(change.target in memoryLimits)) throw new Error('Unknown memory target');
    await safePath(this.agentHome, this.memoryRoot);
    return locked(this.memoryRoot, async () => {
      const entries = (await this.memoryText(change.target)).split(/\r?\n§\r?\n/).map(value => value.trim()).filter(Boolean);
      const content = change.content?.trim();
      if (change.action !== 'remove' && !content) throw new Error('Memory content is required');
      const entry = `${content}\n<!-- source: ${JSON.stringify({ session_id: sessionId, timestamp: Date.now() / 1000 })} -->`;
      if (change.action === 'add') entries.push(entry);
      else if (change.action === 'replace' || change.action === 'remove') {
        const index = change.old_text ? entries.findIndex(value => value.split('<!-- source:')[0]!.includes(change.old_text!)) : -1;
        if (index < 0) throw new Error('Memory entry not found');
        if (change.action === 'replace') entries[index] = entry; else entries.splice(index, 1);
      } else throw new Error('Unknown memory action');
      const text = entries.join(delimiter);
      if ([...text].length > memoryLimits[change.target]) throw new Error('Memory character limit exceeded; compact existing entries first');
      const path = join(this.memoryRoot, change.target === 'memory' ? 'MEMORY.md' : 'USER.md'); await safePath(this.memoryRoot, path);
      await atomicWrite(path, text, signal); return { success: true, target: change.target, action: change.action, path };
    }, signal);
  }
  async skill(change: SkillChange, source: string, signal?: AbortSignal, review?: SkillReviewGuard) {
    if (!isSkillName(change.name) || change.name.length > 64) throw new Error('Invalid native Skill name');
    const normalizedScope: 'project' | 'global' = change.scope === 'global' ? 'global' : 'project';
    const root = normalizedScope === 'global' ? this.globalSkillRoot : this.skillRoot;
    if (!root) throw new Error('Global Skill root is unavailable');
    await safePath(normalizedScope === 'global' ? root : this.workspace, root);
    return locked(this.skillStateRoot, async () => {
      review?.check();
      const usageFile = await this.usagePath(root);
      if (review?.target) {
        const sameRoot = sameCanonicalPath(await realpath(root), await realpath(review.target.root));
        if (change.action !== 'patch' || !sameRoot || change.name !== review.target.name) throw new Error('F4 may only patch its bound target.');
        const usage = await readJson<Record<string, Usage>>(usageFile, {});
        if (!auto.has(usage[change.name]?.source ?? '')) throw new Error('F4 cannot change manual or unknown-source Skills.');
      }
      const directory = join(root, change.name); const main = join(directory, 'SKILL.md'); await safePath(root, main);
      const existing = await readText(main); let path = main; let content = change.content;
      if (change.action === 'create' && existing) throw new Error('Skill already exists');
      if (change.action !== 'create' && !existing) throw new Error('Skill does not exist in the selected writable scope');
      if (review && change.action !== 'create' && change.action !== 'write_file' && change.action !== 'remove_file') review.reads.require(main, existing);
      if (change.action === 'patch') {
        if (!change.old_string || !existing.includes(change.old_string) || existing.indexOf(change.old_string) !== existing.lastIndexOf(change.old_string)) throw new Error('Skill patch must match exactly once');
        content = existing.replace(change.old_string, () => change.new_string ?? '');
      }
      if (change.action === 'write_file' || change.action === 'remove_file') {
        const normalizedPath = change.file_path?.replace(/\\/g, '/');
        const segments = normalizedPath?.split('/') ?? [];
        if (
          !normalizedPath
          || normalizedPath.includes(':')
          || !/^(references|templates|scripts|assets)\//.test(normalizedPath)
          || segments.some(segment => !segment || segment === '.' || segment === '..')
        ) throw new Error('Invalid Skill support-file path');
        path = join(directory, ...segments); await safePath(directory, path); content = change.file_content;
        if (review) {
          let previous: string | undefined;
          try { previous = await readFile(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          if (previous !== undefined) review.reads.require(path, previous);
        }
        if (change.action === 'remove_file') { signal?.throwIfAborted(); review?.check(); await rm(path); review?.reads.committed(path, undefined); }
      } else {
        if (!content || [...content].length > 100_000) throw new Error('Skill content is missing or exceeds its limit');
        const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)([\s\S]*)$/.exec(content);
        const metadata = match && load(match[1]!) as { name?: unknown; description?: unknown } | null;
        if (!match?.[2]?.trim() || metadata?.name !== change.name || typeof metadata?.description !== 'string' || !metadata.description.trim() || metadata.description.length > 1024) throw new Error('Skill needs matching name, description and instructions');
      }
      if (change.action !== 'remove_file') {
        if (content === undefined || [...content].length > 100_000) throw new Error('Skill content is missing or exceeds its limit');
        review?.check();
        await atomicWrite(path, content, signal);
        review?.reads.committed(path, content);
      }
      if (change.action === 'create') {
        const usage = await readJson<Record<string, Usage>>(usageFile, {});
        usage[change.name] ??= emptyUsage(source, new Date().toISOString());
        // Keep Skill directories 100% clean; persist runtime tracking inside agentHome/maintenance/skill-state.
        await atomicWrite(usageFile, JSON.stringify(usage, null, 2));
      }
      return { success: true, action: change.action, name: change.name, scope: normalizedScope, skill_root: root, path, source };
    }, signal);
  }
  async use(root: string, name: string, agentId: string, sessionId: string, callId: string, location: string, now = new Date().toISOString()) {
    return locked(this.skillStateRoot, async () => {
      const usageFile = await this.usagePath(root);
      const usage = await readJson<Record<string, Usage>>(usageFile, {}); const record = usage[name] ??= emptyUsage('F1', now);
      const key = `${sessionId}:${callId}`;
      if (record.recent_call_keys.includes(key)) return { counted: false, batch: false, record };
      record.use_count++; record.uses_since_last_B++; record.last_used_at = now;
      if (record.state === 'stale') record.state = 'active';
      record.recent_call_keys = [...record.recent_call_keys, key].slice(-200);
      record.session_refs = [...record.session_refs, { agent_id: agentId, session_id: sessionId, tool_call_id: callId, timestamp: now, location }].slice(-60);
      const statistics = (record.statistics ??= {})[agentId] ??= { since: now, use_count: 0, last_used_at: now, days: {} };
      statistics.use_count++; statistics.last_used_at = now;
      const day = new Date(now).toISOString().slice(0, 10);
      statistics.days[day] = (statistics.days[day] ?? 0) + 1;
      const start = new Date(Date.parse(day) - 29 * 86400000).toISOString().slice(0, 10);
      for (const date of Object.keys(statistics.days)) if (date < start) delete statistics.days[date];
      await atomicWrite(usageFile, JSON.stringify(usage, null, 2));
      return { counted: true, batch: auto.has(record.source) && record.uses_since_last_B >= 20, record };
    });
  }
  async usage(roots: string[], agentId: string) {
    const skills = []; const heatmap_data = Array.from({ length: 30 }, () => 0);
    const health = { created_auto_total: 0, active_auto_total: 0, used_auto_total: 0 };
    const today = Math.floor(Date.now() / 86400000);
    const period_start = new Date((today - 29) * 86400000).toISOString().slice(0, 10);
    const period_end = new Date(today * 86400000).toISOString().slice(0, 10);
    const canonicalSkillRoot = await realpath(this.skillRoot).catch(() => resolve(this.skillRoot));
    for (const root of [...new Set(roots)]) {
      const records = await readJson<Record<string, Usage>>(await this.usagePath(root), {});
      const canonicalRoot = await realpath(root).catch(() => resolve(root));
      for (const [name, raw] of Object.entries(records)) {
        const { statistics, ...record } = raw;
        const own = statistics?.[agentId];
        if (!sameCanonicalPath(canonicalRoot, canonicalSkillRoot) && !own) continue;
        const refs = (raw.session_refs ?? []).filter(ref => ref.agent_id === agentId);
        record.use_count = own?.use_count ?? 0; record.last_used_at = own?.last_used_at ?? null;
        const trend_buckets = Array.from({ length: 30 }, () => 0);
        for (const [date, count] of Object.entries(own?.days ?? {})) {
          const day = today - Math.floor(Date.parse(date) / 86400000);
          if (day >= 0 && day < 30) { trend_buckets[29 - day]! += count; heatmap_data[29 - day]! += count; }
        }
        if (auto.has(record.source)) { health.created_auto_total++; if (record.state !== 'archived') health.active_auto_total++; if (record.use_count > 0) health.used_auto_total++; }
        skills.push({ ...record, skill_id: name, name, statistics_since: own?.since ?? null,
          session_refs: refs, recent_call_keys: refs.map(ref => `${ref.session_id}:${ref.tool_call_id}`), trend_buckets });
      }
    }
    const statistics_since = skills.map(skill => skill.statistics_since).filter((value): value is string => value !== null).sort()[0] ?? null;
    return { skills, heatmap_data, health, statistics_since, period_start, period_end };
  }
  async references(sessionId: string, roots: string[]) {
    const found = new Map<string, { name: string; location: string }>();
    for (const root of roots) {
      const usage = await readJson<Record<string, Usage>>(await this.usagePath(root), {});
      for (const [name, record] of Object.entries(usage)) {
        const ref = record.session_refs?.findLast(value => value.session_id === sessionId);
        if (ref && !found.has(name)) found.set(name, { name, location: ref.location });
      }
    }
    return [...found.values()];
  }
  /** Consume only the use count frozen when this F4 run was accepted. */
  async batchAccepted(root: string, name: string, count: number) {
    await locked(this.skillStateRoot, async () => {
      const usageFile = await this.usagePath(root);
      const usage = await readJson<Record<string, Usage>>(usageFile, {});
      if (usage[name]) usage[name].uses_since_last_B = Math.max(0, usage[name].uses_since_last_B - count);
      await atomicWrite(usageFile, JSON.stringify(usage, null, 2));
    });
  }
  /** Freeze an eligible target and its evidence references under the state lock. */
  async batchCandidate(root: string, name: string) {
    if (!isSkillName(name)) return;
    const allowed = await Promise.all([this.skillRoot, this.globalSkillRoot].filter(Boolean).map(path => realpath(path!).catch(() => resolve(path!))));
    const candidateRoot = await realpath(root).catch(() => resolve(root));
    if (!allowed.some(entry => sameCanonicalPath(entry, candidateRoot))) return;
    return locked(this.skillStateRoot, async () => {
      await safePath(root, join(root, name, 'SKILL.md'));
      const record = (await readJson<Record<string, Usage>>(await this.usagePath(root), {}))[name];
      if (!record || !auto.has(record.source) || record.uses_since_last_B < 20 || !await readText(join(root, name, 'SKILL.md'))) return;
      const state = await readJson<{ reviewed_session_ids?: string[] }>(await this.curatorStatePath(root), {});
      return { count: record.uses_since_last_B, refs: record.session_refs, reviewed: state.reviewed_session_ids ?? [] };
    });
  }
  /** Mark completed evidence, preserving deterministic curator state. */
  async batchReviewed(root: string, ids: string[]) {
    await locked(this.skillStateRoot, async () => {
      const path = await this.curatorStatePath(root);
      const state = await readJson<{ last_scan_at?: string; reviewed_session_ids?: string[] }>(path, {});
      await atomicWrite(path, JSON.stringify({ ...state, reviewed_session_ids: [...new Set([...(state.reviewed_session_ids ?? []), ...ids])].slice(-200) }, null, 2));
    });
  }
  async curate(root: string, now = new Date().toISOString()) {
    return locked(this.skillStateRoot, async () => {
      const statePath = await this.curatorStatePath(root);
      const state = await readJson<{ last_scan_at?: string; reviewed_session_ids?: string[] }>(statePath, {});
      if (state.last_scan_at && Date.parse(now) - Date.parse(state.last_scan_at) < 7 * 86400_000) return;
      const usageFile = await this.usagePath(root);
      const usage = await readJson<Record<string, Usage>>(usageFile, {});
      const archiveRoot = join(this.skillStateRoot, 'archive', await skillStateKey(root));
      for (const [name, record] of Object.entries(usage)) {
        if (!auto.has(record.source) || record.state === 'archived' || !isSkillName(name)) continue;
        const days = (Date.parse(now) - Date.parse(record.last_used_at ?? record.created_at)) / 86400_000;
        if (days >= 90) {
          const sourceDir = join(root, name);
          const archiveDir = join(archiveRoot, name);
          try {
            await mkdir(archiveRoot, { recursive: true });
            try {
              await renameWithRetry(sourceDir, archiveDir);
            } catch (renameErr) {
              if ((renameErr as NodeJS.ErrnoException).code !== 'EXDEV') throw renameErr;
              await rm(archiveDir, WINDOWS_RM_RETRY_OPTIONS).catch(() => {});
              await cp(sourceDir, archiveDir, { recursive: true, verbatimSymlinks: true });
              await rm(sourceDir, WINDOWS_RM_RETRY_OPTIONS);
            }
            record.state = 'archived'; record.archived_at = now; record.archive_error = null;
          }
          catch (error) { record.archive_error = String(error); }
        } else record.state = days >= 30 ? 'stale' : 'active';
      }
      await atomicWrite(usageFile, JSON.stringify(usage, null, 2));
      await atomicWrite(statePath, JSON.stringify({ ...state, last_scan_at: now }, null, 2));
    });
  }
}
