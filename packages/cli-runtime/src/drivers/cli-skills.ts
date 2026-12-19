import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { isCustomAcpWorkerRuntime, normalizeSkillDenylist, type AgentConfiguration, type WorkerRuntime } from '@nano/product-contracts';
import { definitionsForRole, isComputerUseSkillActive } from '@nano/product-contracts/capabilities';

export type CliSkillConfig = Partial<
  Pick<
    AgentConfiguration,
    'mainRuntime' | 'features' | 'toolAllowlist' | 'skillSelection' | 'mode' | 'personal' | 'skillRoots'
  >
>;

function allowsComputerUseSkill(config: CliSkillConfig | undefined): boolean {
  if (!config) return false;
  return isComputerUseSkillActive(
    {
      main_runtime: config.mainRuntime,
      features: config.features,
      tool_allowlist: config.toolAllowlist,
      skills: config.skillSelection?.names,
      skills_selection_mode: config.skillSelection?.mode,
      work_mode: config.mode,
      personal_agent: config.personal,
    },
    definitionsForRole(Boolean(config.personal), undefined, config.mode === 'global' ? 'global' : 'single_thread', config.mainRuntime ?? 'dsh'),
  );
}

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

function isSkillAllowed(
  config: CliSkillConfig | undefined,
  name: string,
  source: string,
  deniedNames: readonly string[],
  includeRootOnly: boolean,
): boolean {
  if (name === 'skill-creator') return false;
  if (name === 'nano-plugin-development' && config?.mainRuntime && config.mainRuntime !== 'dsh') return false;
  if (name === 'nano-ecosystem') {
    return source === 'builtin' && config?.mode === 'global' && includeRootOnly && !deniedNames.includes('nano-ecosystem');
  }
  if (name === 'conversation-skill-distiller' && config?.mode === 'global') return false;
  if (name === 'nano-computer-use') return source === 'builtin' && allowsComputerUseSkill(config);
  if (name === 'nano-interactive-ui' && config?.features?.intelligent_ui === false) return false;
  return !deniedNames.includes(name);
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

/** Truncate a UTF-8 string cleanly on character boundaries so multi-byte sequences never split into U+FFFD. */
function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // Walk back past any trailing UTF-8 continuation bytes (10xxxxxx).
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  // If the byte at `end` is a multi-byte lead byte whose sequence extends past `maxBytes`, drop it too.
  if (end > 0) {
    const lead = buf[end]!;
    const expectedLen = lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : 4;
    if (end + expectedLen <= maxBytes) end += expectedLen;
  }
  return buf.subarray(0, end).toString('utf8');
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
  config: CliSkillConfig | undefined,
  runtime: Exclude<WorkerRuntime, 'dsh'>,
  options: { includeRootOnly?: boolean } = {},
): Promise<CliSkillContext> {
  const computerSkillAllowed = allowsComputerUseSkill(config);
  const roots = (config?.skillRoots ?? []).filter(
    root =>
      (options.includeRootOnly === true || root.audience !== 'root_only') &&
      (root.audience !== 'computer_use' || computerSkillAllowed),
  );
  const addDirs: string[] = [];
  if (runtime === 'claude') {
    const seenDirs = new Set<string>();
    for (const root of roots) {
      if (!['project', 'agent', 'global', 'builtin', 'workspace'].includes(root.source)) continue;
      if (!root.path || seenDirs.has(root.path) || !existsSync(root.path)) continue;
      seenDirs.add(root.path);
      addDirs.push(root.path);
    }
  }

  const normalizedDenied = normalizeSkillDenylist(config?.skillSelection?.names ?? []);
  // Resolve in configured priority order so project/agent/global skills shadow builtin copies cleanly.
  const resolved = new Map<string, CliSkillEntry>();
  for (const root of roots) {
    const entries = await scanRoot(root.path, root.source);
    for (const entry of entries) {
      if (!isSkillAllowed(config, entry.name, entry.source, normalizedDenied, options.includeRootOnly === true)) continue;
      if (!resolved.has(entry.name)) resolved.set(entry.name, entry);
    }
  }

  // Build Disabled Skills directive first so it is never truncated by catalog overflow.
  let disabledSection = '';
  if (config?.skillSelection?.mode === 'explicit_denylist' && normalizedDenied.length > 0) {
    // Exclude Feature-gated `nano-computer-use` when computer_use is off: its managed `computer/` root
    // is physically excluded from `roots` and Claude `--add-dir`, so mentioning it adds prompt noise.
    const deniedNames = [...new Set(normalizedDenied)]
      .filter(name => computerSkillAllowed || name !== 'nano-computer-use')
      .sort();
    if (deniedNames.length > 0) {
      disabledSection = `Disabled Skills (do NOT load or follow these even if discovered locally): ${deniedNames.join(', ')}`;
      const maxDisabledBytes = MAX_SKILL_CATALOG_BYTES - 8;
      if (Buffer.byteLength(disabledSection, 'utf8') > maxDisabledBytes) {
        disabledSection = `${truncateUtf8Bytes(disabledSection, maxDisabledBytes - 4)}…`;
      }
    }
  }

  // Codex and Antigravity natively discover project/global `.agents/skills/`; inject shared builtin skills.
  // Claude and local custom ACP agents receive the full allowed index (project/global/workspace + builtin)
  // within the bounded 8 KiB budget because niche ACP agents typically do not scan `.agents/skills/` natively.
  // Prioritize active Feature-gated core skills (nano-computer-use, nano-interactive-ui) ahead of bulk lark-* bundles so they are never truncated.
  const includeFullIndex = runtime === 'claude' || isCustomAcpWorkerRuntime(runtime);
  const interactiveUiEnabled = config?.features?.intelligent_ui !== false;
  const priority = (name: string) =>
    name === 'nano-computer-use' || (interactiveUiEnabled && name === 'nano-interactive-ui')
      ? 0
      : name.startsWith('lark-')
        ? 2
        : 1;
  const catalogEntries = [...resolved.values()]
    .filter(entry => includeFullIndex || entry.source === 'builtin' || entry.source === 'agent')
    .sort((a, b) => priority(a.name) - priority(b.name) || a.name.localeCompare(b.name));

  const disabledOverhead = disabledSection ? Buffer.byteLength(`\n\n${disabledSection}`, 'utf8') : 0;
  // Reserve exact byte budget for leading `\n\n`, disabledSection, and an overflow footer.
  const catalogBudget = Math.max(0, MAX_SKILL_CATALOG_BYTES - 2 - disabledOverhead);
  const footerHeadroom = 256;

  let catalogSection = '';
  if (catalogEntries.length > 0 && catalogBudget > 64) {
    const header =
      includeFullIndex
        ? 'Available Skills (read the referenced SKILL.md when a task matches):'
        : 'Additional Agent-installed and shared builtin Skills (read the referenced SKILL.md when a task matches):';
    const lines: string[] = [header];
    let usedBytes = Buffer.byteLength(header, 'utf8');
    const overflowDirs = new Set<string>();
    let omitted = 0;

    const lineBudget = Math.max(usedBytes, catalogBudget - footerHeadroom);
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
      const footer = `(+${omitted} more skills available under: ${[...overflowDirs].sort().join(', ')})`;
      const remaining = catalogBudget - usedBytes - 1;
      if (remaining >= Buffer.byteLength(footer, 'utf8')) {
        lines.push(footer);
      } else if (remaining > 16) {
        lines.push(`${truncateUtf8Bytes(footer, remaining - 4)}…)`);
      }
    }
    catalogSection = lines.join('\n');
    if (Buffer.byteLength(catalogSection, 'utf8') > catalogBudget) {
      catalogSection = `${truncateUtf8Bytes(catalogSection, Math.max(0, catalogBudget - 5))}\n…`;
    }
  }

  const sections = [catalogSection, disabledSection].filter(Boolean);
  const instructionsSuffix = sections.length ? `\n\n${sections.join('\n\n')}` : '';
  return { instructionsSuffix, addDirs };
}
