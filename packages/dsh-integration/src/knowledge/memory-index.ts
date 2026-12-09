import { readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { MemoryConsolidationRole } from './memory-documents.js';

/** Host-maintained on-demand Markdown catalog at the formal memory root. */
export const MEMORY_INDEX_FILENAME = '_index.md';

/** Maximum UTF-16 length of `_index.md` pre-injected into Dreaming consolidation input. */
export const DREAMING_INDEX_PREVIEW_LIMIT = 4000;

const MAX_DESCRIPTION_LENGTH = 120;
const FRONTMATTER_MAX_LINES = 30;
const SIGNALS_PATH = 'knowledge/proactivity-signals.md';

interface PageCatalogMeta {
  aliases: string[];
  description: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeInlineText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

/** Extract frontmatter aliases/description or H1/first-line fallback from a memory Markdown page.
 *
 * Args:
 *   content: UTF-8 Markdown content of one memory page.
 *
 * Returns:
 *   Normalized alias list and concise single-line description (<= 120 chars).
 */
export function parsePageCatalogMeta(content: string): PageCatalogMeta {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let bodyStart = 0;
  const aliases: string[] = [];
  let description = '';

  if (lines[0]?.trim() === '---') {
    const scanLimit = Math.min(lines.length, FRONTMATTER_MAX_LINES + 1);
    let endLine = -1;
    for (let i = 1; i < scanLimit; i++) {
      if (lines[i]?.trim() === '---') {
        endLine = i;
        break;
      }
    }
    if (endLine > 0) {
      bodyStart = endLine + 1;
      let readingAliasesList = false;
      for (let i = 1; i < endLine; i++) {
        const rawLine = lines[i]!;
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (readingAliasesList && /^\s*-\s+/.test(rawLine)) {
          const item = unquote(rawLine.replace(/^\s*-\s+/, ''));
          if (item) aliases.push(item);
          continue;
        }
        readingAliasesList = false;
        const match = rawLine.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
        if (!match) continue;
        const key = match[1]!.toLowerCase();
        const rest = match[2]!.trim();
        if (key === 'description') {
          const val = unquote(rest);
          if (val) description = normalizeInlineText(val);
        } else if (key === 'aliases') {
          if (!rest) {
            readingAliasesList = true;
          } else if (rest.startsWith('[') && rest.endsWith(']')) {
            for (const part of rest.slice(1, -1).split(',')) {
              const item = unquote(part);
              if (item) aliases.push(item);
            }
          } else {
            const item = unquote(rest);
            if (item) aliases.push(item);
          }
        }
      }
    }
  }

  if (!description) {
    let firstParagraph = '';
    for (let i = bodyStart; i < lines.length; i++) {
      const trimmed = lines[i]!.trim();
      if (!trimmed || trimmed.startsWith('<!--') || trimmed === '---') continue;
      if (trimmed.startsWith('# ')) {
        description = normalizeInlineText(trimmed.slice(2));
        break;
      }
      if (!firstParagraph && !trimmed.startsWith('#')) {
        firstParagraph = normalizeInlineText(trimmed.replace(/^[-*+]\s+/, ''));
      }
    }
    if (!description) description = firstParagraph;
  }

  return {
    aliases: [...new Set(aliases)],
    description: description ? truncateText(description, MAX_DESCRIPTION_LENGTH) : '',
  };
}

function catalogDirectoriesForRole(role: MemoryConsolidationRole): readonly { dir: string; title: string }[] {
  return role === 'personal'
    ? [
        { dir: 'entities', title: 'Entities' },
        { dir: 'knowledge', title: 'Knowledge' },
        { dir: 'workstreams', title: 'Workstreams' },
      ]
    : [
        { dir: 'entities', title: 'Entities' },
        { dir: 'knowledge', title: 'Knowledge' },
        { dir: 'projects', title: 'Projects' },
      ];
}

async function collectCatalogMarkdown(root: string, topDirs: readonly string[]): Promise<string[]> {
  const results: string[] = [];
  const walk = async (directory: string) => {
    let entries;
    try {
      entries = await readdir(join(root, directory), { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const item of entries) {
      if (item.name.startsWith('.')) continue;
      const rel = `${directory}/${item.name}`;
      if (rel === SIGNALS_PATH) continue;
      const abs = join(root, rel);
      if (item.isDirectory()) {
        await walk(rel);
      } else if (item.isFile() && rel.endsWith('.md')) {
        const isReal = await realpath(abs).then(real => real === abs, () => false);
        if (isReal) results.push(rel);
      }
    }
  };
  for (const top of topDirs) {
    await walk(top);
  }
  return results.sort((a, b) => a.localeCompare(b));
}

/** Check whether a memory repository contains any secondary catalog-eligible pages.
 *
 * Args:
 *   root: Formal memory root directory.
 *   role: Agent consolidation role.
 *
 * Returns:
 *   True when at least one non-excluded secondary page exists.
 */
export async function hasSecondaryCatalogPages(root: string, role: MemoryConsolidationRole): Promise<boolean> {
  const dirs = catalogDirectoriesForRole(role).map(entry => entry.dir);
  const paths = await collectCatalogMarkdown(root, dirs);
  return paths.length > 0;
}

/** Build the deterministic 0-LLM `_index.md` catalog for a formal memory repository.
 *
 * Excludes `MEMORY.md`, `_index.md`, `timeline/**`, `work-history/**`, and
 * `knowledge/proactivity-signals.md`, and groups concluded workstreams/projects
 * under a dedicated `## Completed` section.
 *
 * Args:
 *   root: Formal memory root directory.
 *   role: Agent consolidation role (`personal` | `global_expert` | `single_thread_expert`).
 *
 * Returns:
 *   Deterministic Markdown text for `_index.md`.
 */
export async function buildMemoryIndex(root: string, role: MemoryConsolidationRole): Promise<string> {
  const sections = catalogDirectoriesForRole(role);
  const completedPrefix = role === 'personal' ? 'workstreams/completed/' : 'projects/completed/';
  const paths = await collectCatalogMarkdown(root, sections.map(entry => entry.dir));

  const lines: string[] = [
    '<!-- Auto-generated by host from memory repository metadata. Do not edit manually. -->',
    '# Memory Index',
    '',
  ];

  if (!paths.length) {
    lines.push('_No secondary memory pages yet._', '');
    return lines.join('\n');
  }

  const byGroup = new Map<string, string[]>();
  for (const section of sections) byGroup.set(section.dir, []);
  const completed: string[] = [];

  for (const relPath of paths) {
    const content = await readFile(join(root, relPath), 'utf8');
    const meta = parsePageCatalogMeta(content);
    const segments = [`- [${relPath}](${relPath})`];
    if (meta.aliases.length) segments.push(`aliases: ${meta.aliases.join(', ')}`);
    if (meta.description) segments.push(meta.description);
    const rendered = segments.join(' | ');
    if (relPath.startsWith(completedPrefix)) {
      completed.push(rendered);
    } else {
      const top = relPath.split('/')[0]!;
      byGroup.get(top)?.push(rendered);
    }
  }

  for (const section of sections) {
    const items = byGroup.get(section.dir) ?? [];
    if (!items.length) continue;
    lines.push(`## ${section.title}`, '', ...items, '');
  }
  if (completed.length) {
    lines.push('## Completed', '', ...completed, '');
  }
  return lines.join('\n');
}

/** Bound `_index.md` text for Dreaming first-turn pre-injection without splitting lines.
 *
 * Args:
 *   indexContent: Full generated or on-disk `_index.md` text.
 *   root: Formal memory root directory (used in the truncation pointer).
 *   limit: Maximum UTF-16 length (default 4,000).
 *
 * Returns:
 *   Full or line-boundary-truncated catalog text strictly <= `limit`.
 */
export function boundMemoryIndexPreview(
  indexContent: string,
  root: string,
  limit = DREAMING_INDEX_PREVIEW_LIMIT,
): string {
  if (indexContent.length <= limit) return indexContent;
  const footer = `\n... truncated; read full catalog at ${join(root, MEMORY_INDEX_FILENAME)}`;
  const budget = Math.max(0, limit - footer.length);
  if (budget === 0) return footer.slice(0, limit);
  const candidate = indexContent.slice(0, budget);
  const lastNewline = candidate.lastIndexOf('\n');
  const clipped = lastNewline > 0 ? candidate.slice(0, lastNewline) : candidate;
  return `${clipped}${footer}`;
}
