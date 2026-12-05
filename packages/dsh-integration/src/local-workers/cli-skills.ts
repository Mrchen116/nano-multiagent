import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from 'js-yaml';
import type { WorkerRuntime } from '@nano/product-contracts';
import type { AgentConfiguration } from '../index.js';

const MAX_SKILL_CATALOG_BYTES = 8192;
const MAX_DESCRIPTION_CHARS = 160;

export interface CliSkillEntry {
  name: string;
  description: string;
  path: string;
  source: string;
}

export interface CliSkillContext {
  instructionsSuffix: string;
  addDirs: string[];
}

function parseFrontmatter(content: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return {};
  try {
    const parsed = load(match[1]!) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      name: typeof parsed.name === 'string' ? parsed.name.trim() : undefined,
      description: typeof parsed.description === 'string' ? parsed.description.trim() : undefined,
    };
  } catch {
    return {};
  }
}

function clipDescription(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_DESCRIPTION_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`;
}

function isSkillAllowed(config: AgentConfiguration | undefined, name: string): boolean {
  if (name === 'skill-creator') return false;
  const selection = config?.skillSelection;
  if (!selection) return true;
  if (selection.mode === 'explicit_denylist') return !selection.names.includes(name);
  if (selection.mode === 'explicit_allowlist') return selection.names.includes(name);
  return true;
}

async function scanRoot(rootPath: string, source: string): Promise<CliSkillEntry[]> {
  if (!existsSync(rootPath)) return [];
  let entries;
  try {
    entries = await readdir(rootPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: CliSkillEntry[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillFile = join(rootPath, entry.name, 'SKILL.md');
    if (!existsSync(skillFile)) continue;
    try {
      const content = await readFile(skillFile, 'utf8');
      const meta = parseFrontmatter(content);
      const name = meta.name || entry.name;
      const description = clipDescription(meta.description || 'Reusable skill instructions.');
      found.push({ name, description, path: skillFile, source });
    } catch {
      /* Ignore unreadable skill files during catalog projection. */
    }
  }
  return found;
}

/**
 * Build external-CLI Skill context (`--add-dir` list for Claude + bounded single-line Skill catalog
 * and optional `explicit_denylist` notice for all external CLIs), excluding `root_only` builtin skills.
 *
 * Args:
 *   config: Live root Agent configuration.
 *   runtime: Target external CLI runtime (`codex`, `claude`, or `antigravity`).
 * Returns:
 *   Instruction suffix (bounded to 8 KiB) and existing directory paths for Claude `--add-dir`.
 */
export async function buildCliSkillContext(
  config: AgentConfiguration | undefined,
  runtime: Exclude<WorkerRuntime, 'dsh'>,
): Promise<CliSkillContext> {
  const roots = (config?.skillRoots ?? []).filter(root => root.audience !== 'root_only');
  const addDirs: string[] = [];
  if (runtime === 'claude') {
    const seenDirs = new Set<string>();
    for (const root of roots) {
      if (!['project', 'global', 'builtin', 'workspace'].includes(root.source)) continue;
      if (!root.path || seenDirs.has(root.path) || !existsSync(root.path)) continue;
      seenDirs.add(root.path);
      addDirs.push(root.path);
    }
  }

  // Resolve in configured priority order so project/global skills shadow builtin copies cleanly.
  const resolved = new Map<string, CliSkillEntry>();
  for (const root of roots) {
    const entries = await scanRoot(root.path, root.source);
    for (const entry of entries) {
      if (!isSkillAllowed(config, entry.name)) continue;
      if (!resolved.has(entry.name)) resolved.set(entry.name, entry);
    }
  }

  // Codex and Antigravity natively discover project/global `.agents/skills/`; inject shared builtin skills.
  // Claude relies on `--add-dir` plus this index for both `.agents/skills/` and shared builtin skills.
  const catalogEntries = [...resolved.values()]
    .filter(entry => runtime === 'claude' || entry.source === 'builtin')
    .sort((a, b) => a.name.localeCompare(b.name));

  const sections: string[] = [];
  if (catalogEntries.length > 0) {
    const header =
      runtime === 'claude'
        ? 'Available Skills (read the referenced SKILL.md when a task matches):'
        : 'Additional shared builtin Skills (read the referenced SKILL.md when a task matches):';
    const lines: string[] = [header];
    let usedBytes = Buffer.byteLength(header, 'utf8');
    const overflowDirs = new Set<string>();
    let omitted = 0;

    // Reserve headroom for a possible truncation footer + denylist notice.
    const lineBudget = MAX_SKILL_CATALOG_BYTES - 512;
    for (const entry of catalogEntries) {
      const line = `- ${entry.name}: ${entry.description} (${entry.path})`;
      const lineBytes = Buffer.byteLength(`\n${line}`, 'utf8');
      if (usedBytes + lineBytes > lineBudget) {
        omitted++;
        overflowDirs.add(entry.path.replace(/[\\/][^\\/]+[\\/]SKILL\.md$/, ''));
        continue;
      }
      lines.push(line);
      usedBytes += lineBytes;
    }
    if (omitted > 0) {
      lines.push(`(+${omitted} more skills available under: ${[...overflowDirs].sort().join(', ')})`);
    }
    sections.push(lines.join('\n'));
  }

  if (config?.skillSelection?.mode === 'explicit_denylist' && config.skillSelection.names.length > 0) {
    const denied = [...new Set(config.skillSelection.names)].sort().join(', ');
    sections.push(`Disabled Skills (do NOT load or follow these even if discovered locally): ${denied}`);
  }

  let instructionsSuffix = sections.length ? `\n\n${sections.join('\n\n')}` : '';
  if (Buffer.byteLength(instructionsSuffix, 'utf8') > MAX_SKILL_CATALOG_BYTES) {
    const buf = Buffer.from(instructionsSuffix, 'utf8');
    instructionsSuffix = `${buf.subarray(0, MAX_SKILL_CATALOG_BYTES - 16).toString('utf8')}\n…`;
  }
  return { instructionsSuffix, addDirs };
}
