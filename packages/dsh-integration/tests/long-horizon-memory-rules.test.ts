import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local';
import { afterEach, describe, expect, it } from 'vitest';
import {
  dynamicFocusSectionLimit,
  historyPageLimit,
  MemoryDocuments,
  memoryInitialSeedMarker,
  proactiveEntrySectionLimit,
  topicPageLimit,
  type MemoryConsolidationRole,
} from '../src/knowledge/memory-documents.js';
import {
  boundMemoryIndexPreview,
  buildCompactDreamingIndexPreview,
  buildMemoryIndex,
  DREAMING_INDEX_PREVIEW_LIMIT,
  MAX_CATALOG_ALIASES,
  MAX_CATALOG_ALIAS_ITEM_LENGTH,
  MAX_CATALOG_ALIASES_LENGTH,
  MEMORY_INDEX_FILENAME,
  parsePageCatalogMeta,
} from '../src/knowledge/memory-index.js';
import { extractHardAnchors } from '../src/knowledge/memory-anchors.js';
import { isInitialSeedMemory } from '../src/knowledge/dreaming.js';

const tempDirs: string[] = [];
const openDocs: MemoryDocuments[] = [];

function createLocalFs(sandboxMode?: 'read-only' | 'workspace-write') {
  const fs = new LocalFileSystem(new Context(), { cwd: process.cwd(), diffBasisMaxBytes: 10485760 });
  if (sandboxMode) {
    Object.defineProperty(fs, 'sandboxMode', { value: sandboxMode, configurable: true });
  }
  return fs;
}

async function openTempMemory(
  role: MemoryConsolidationRole,
  sandboxMode?: 'read-only' | 'workspace-write',
  existingWorkspace?: string,
) {
  const workspace = existingWorkspace ?? await mkdtemp(join(tmpdir(), `nano-m2-${role}-`));
  if (!existingWorkspace) tempDirs.push(workspace);
  const documents = await MemoryDocuments.open(workspace, role, createLocalFs(sandboxMode));
  openDocs.push(documents);
  return { workspace, root: documents.root, documents };
}

function gitCommitAll(cwd: string, message: string) {
  execFileSync('git', ['add', '-A'], { cwd });
  execFileSync('git', ['-c', 'user.name=Nano Memory', '-c', 'user.email=memory@localhost', 'commit', '-qm', message], { cwd });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
}

afterEach(async () => {
  while (openDocs.length) {
    await openDocs.pop()!.close();
  }
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('M2 long-horizon memory repository rules, _index.md, and hard anchors', () => {
  it('seeds all three roles without legacy ## Topics and validates dynamic focus <= 2500 + completed/ 32K caps', async () => {
    for (const role of ['personal', 'global_expert', 'single_thread_expert'] as const) {
      const { root, documents } = await openTempMemory(role);
      const seed = await readFile(join(root, 'MEMORY.md'), 'utf8');
      expect(seed).not.toContain('## Topics');
      expect(seed).not.toContain('No topics saved yet.');
      expect(seed).toContain(memoryInitialSeedMarker);
      expect(await documents.consolidationIssues()).toEqual([]);
    }

    const { root, documents } = await openTempMemory('personal');
    // Untouched legacy MEMORY.md with ## Topics does not block unrelated consolidations
    const legacyEntry = '# Personal memory\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## Topics\n\n- Legacy item\n';
    await writeFile(join(root, 'MEMORY.md'), legacyEntry);
    gitCommitAll(root, 'legacy-entry');
    await documents.refresh();
    const beforeLegacy = await documents.versions();
    expect(await documents.consolidationIssues(beforeLegacy)).toEqual([]);

    // Touching MEMORY.md while keeping ## Topics is rejected
    await writeFile(join(root, 'MEMORY.md'), `${legacyEntry}- Added item\n`);
    await documents.refresh();
    const touchedTopicsIssues = await documents.consolidationIssues(beforeLegacy);
    expect(touchedTopicsIssues).toContainEqual(
      expect.objectContaining({
        path: 'MEMORY.md',
        reason: expect.stringContaining('Legacy "## Topics"'),
      }),
    );

    // Dynamic focus section > 2,500 is rejected; <= 2,500 passes
    const oversizedDynamic = `# Personal memory\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 当前重点事项\n\n- ${'事'.repeat(dynamicFocusSectionLimit)}\n`;
    await writeFile(join(root, 'MEMORY.md'), oversizedDynamic);
    await documents.refresh();
    expect(await documents.consolidationIssues(beforeLegacy)).toContainEqual(
      expect.objectContaining({
        path: 'MEMORY.md',
        reason: expect.stringContaining(`limit is ${dynamicFocusSectionLimit}`),
      }),
    );

    // Proactive section > 2,000 error message no longer cites Topics
    const oversizedProactive = `# Personal memory\n\n## 主动性与介入偏好\n\n### 积极盯紧与提前备料\n- ${'规'.repeat(proactiveEntrySectionLimit)}\n\n## 当前重点事项\n\n- 推进发布\n`;
    await writeFile(join(root, 'MEMORY.md'), oversizedProactive);
    await documents.refresh();
    const proactiveErr = (await documents.consolidationIssues(beforeLegacy)).find(
      issue => issue.path === 'MEMORY.md' && issue.reason.includes(`limit is ${proactiveEntrySectionLimit}`),
    );
    expect(proactiveErr?.reason).toBeTruthy();
    expect(proactiveErr?.reason).not.toContain('Topics');

    // Completed workstream accepts 20,000 chars (<= 32,000), while active workstream rejects > 16,000 with subpage/completed guidance
    await writeFile(
      join(root, 'MEMORY.md'),
      '# Personal memory\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 当前重点事项\n\n- 推进发布\n',
    );
    await mkdir(join(root, 'workstreams/completed'), { recursive: true });
    await writeFile(join(root, 'workstreams/completed/2026-q1-launch.md'), `# Q1 Launch\n\n${'x'.repeat(20000)}\n`);
    await writeFile(join(root, 'workstreams/active-large.md'), `# Active Large\n\n${'y'.repeat(topicPageLimit + 100)}\n`);
    await documents.refresh();
    const capIssues = await documents.consolidationIssues(beforeLegacy);
    expect(capIssues.some(issue => issue.path === 'workstreams/completed/2026-q1-launch.md')).toBe(false);
    const activeErr = capIssues.find(issue => issue.path === 'workstreams/active-large.md');
    expect(activeErr?.reason).toContain('Split large active topics into focused subpages');
    expect(activeErr?.reason).toContain('workstreams/completed/');
    expect(activeErr?.reason).toContain('rather than dumping topic overflow into timeline/daily/');

    // Completed page exceeding 32,000 is rejected
    await rm(join(root, 'workstreams/active-large.md'));
    await writeFile(join(root, 'workstreams/completed/2026-q1-launch.md'), `# Q1 Launch\n\n${'x'.repeat(historyPageLimit + 100)}\n`);
    await documents.refresh();
    expect(await documents.consolidationIssues(beforeLegacy)).toContainEqual(
      expect.objectContaining({
        path: 'workstreams/completed/2026-q1-launch.md',
        reason: expect.stringContaining(`limit is ${historyPageLimit}`),
      }),
    );
  });

  it('builds deterministic _index.md excluding signals/history, prevents move/delete deadlocks, and guards lazy open() backfill', async () => {
    const { workspace, root, documents } = await openTempMemory('personal');
    // Compare the generated bytes after checkout, independent of the user's Git defaults.
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: root });
    await mkdir(join(root, 'entities'), { recursive: true });
    await mkdir(join(root, 'knowledge'), { recursive: true });
    await mkdir(join(root, 'workstreams/completed'), { recursive: true });
    await mkdir(join(root, 'timeline/daily'), { recursive: true });

    await writeFile(
      join(root, 'entities/jordan.md'),
      '---\nid: jordan\ntype: person\naliases: [Jordan Lee, Design Lead, 设计师]\ndescription: Leads product design system\n---\n\n# Jordan Lee\n\nEmail: jordan@acme.io\n',
    );
    await writeFile(join(root, 'knowledge/travel.md'), '# Travel Policy\n\nPrefer aisle seats.\n');
    await writeFile(join(root, 'knowledge/proactivity-signals.md'), '# Signals\n\n- private observation\n');
    await writeFile(join(root, 'workstreams/apollo.md'), '# Apollo Rollout\n\nActive Q2 initiative.\n');
    await writeFile(join(root, 'workstreams/completed/legacy-site.md'), '# Legacy Site Migration\n\nFinished in Q1.\n');
    await writeFile(join(root, 'timeline/daily/2026-04-01.md'), '# 2026-04-01\n\nDaily summary.\n');
    gitCommitAll(root, 'seed-pages');

    const indexText = await buildMemoryIndex(root, 'personal');
    expect(indexText).toContain('entities/jordan.md');
    expect(indexText).toContain('aliases: Jordan Lee, Design Lead, 设计师');
    expect(indexText).toContain('Leads product design system');
    expect(indexText).toContain('knowledge/travel.md');
    expect(indexText).toContain('Travel Policy');
    expect(indexText).toContain('## Completed');
    expect(indexText).toContain('workstreams/completed/legacy-site.md');
    expect(indexText).not.toContain('proactivity-signals.md');
    expect(indexText).not.toContain('timeline/daily/');
    expect(indexText).not.toContain('MEMORY.md');

    // Bounded preview truncates cleanly at line boundaries <= 4,000 chars
    const hugeIndex = Array.from({ length: 120 }, (_, i) => `- [entities/person-${i}.md](entities/person-${i}.md) | Long description ${'a'.repeat(40)}`).join('\n');
    const preview = boundMemoryIndexPreview(hugeIndex, root, DREAMING_INDEX_PREVIEW_LIMIT);
    expect(preview.length).toBeLessThanOrEqual(DREAMING_INDEX_PREVIEW_LIMIT);
    expect(preview).toContain('... truncated; read full catalog at');

    // Host commits _index.md cleanly
    const sync1 = await documents.syncMemoryIndex();
    expect(sync1.changed).toBe(true);
    expect(await readFile(join(root, MEMORY_INDEX_FILENAME), 'utf8')).toBe(indexText);
    expect((await documents.syncMemoryIndex()).changed).toBe(false);

    // Anti-deadlock: moving apollo.md to completed/ plus dirtying _index.md must NOT deadlock validation
    const beforeMove = await documents.versions();
    const startHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    await writeFile(join(root, 'workstreams/completed/apollo.md'), '# Apollo Rollout\n\nCompleted.\n');
    await rm(join(root, 'workstreams/apollo.md'));
    await writeFile(join(root, MEMORY_INDEX_FILENAME), '# tampered by model\n');
    execFileSync('git', ['add', '--', 'workstreams'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Nano', '-c', 'user.email=memory@localhost', 'commit', '-qm', 'archive-apollo'], { cwd: root });

    await documents.discardIndexWorkingTreeChanges();
    expect(await readFile(join(root, MEMORY_INDEX_FILENAME), 'utf8')).toBe(indexText);
    await documents.refresh();
    expect(await documents.repositoryIssues()).toEqual([]);
    expect(await documents.consolidationIssues(beforeMove, undefined, startHead)).toEqual([]);

    // After validation passes, syncMemoryIndex refreshes _index.md cleanly
    const sync2 = await documents.syncMemoryIndex();
    expect(sync2.changed).toBe(true);
    const refreshedIndex = await readFile(join(root, MEMORY_INDEX_FILENAME), 'utf8');
    expect(refreshedIndex).toContain('workstreams/completed/apollo.md');
    expect(refreshedIndex).not.toContain('[workstreams/apollo.md]');

    // Lazy open() backfill: skipped in read-only mode, skipped on dirty repo, succeeds on clean writable legacy repo
    await rm(join(root, MEMORY_INDEX_FILENAME));
    gitCommitAll(root, 'remove-index-to-simulate-legacy');
    const ro = await openTempMemory('personal', 'read-only', workspace);
    expect(await readFile(join(ro.root, MEMORY_INDEX_FILENAME), 'utf8').catch(() => null)).toBeNull();
    await writeFile(join(root, 'knowledge/uncommitted.md'), '# dirty\n');
    const dirtyOpen = await openTempMemory('personal', 'workspace-write', workspace);
    expect(await readFile(join(dirtyOpen.root, MEMORY_INDEX_FILENAME), 'utf8').catch(() => null)).toBeNull();
    await rm(join(root, 'knowledge/uncommitted.md'));
    const rw = await openTempMemory('personal', 'workspace-write', workspace);
    expect(await readFile(join(rw.root, MEMORY_INDEX_FILENAME), 'utf8')).toContain('workstreams/completed/apollo.md');
  });

  it('bounds per-page _index.md aliases and fits 45-page multi-section repos in compact 4,000-char Dreaming previews', async () => {
    const parsed = parsePageCatalogMeta([
      '---',
      'id: rules',
      'aliases: [Alpha | Beta, alpha / beta, "  Gamma   Delta  ", VeryLongAliasNameExceedingThirtyTwoCharactersHere, Term4, Term5, Term6, Term7, Term8]',
      'description: Core operating rules for external vendors and approvals',
      '---',
      '# Rules',
    ].join('\n'));
    expect(parsed.aliases.length).toBeLessThanOrEqual(MAX_CATALOG_ALIASES);
    expect(parsed.aliases.every(item => item.length <= MAX_CATALOG_ALIAS_ITEM_LENGTH)).toBe(true);
    expect(parsed.aliases.every(item => !item.includes('|'))).toBe(true);
    expect(parsed.aliases.join(', ').length).toBeLessThanOrEqual(MAX_CATALOG_ALIASES_LENGTH);
    expect(parsed.aliases[0]).toBe('Alpha / Beta');
    expect(parsed.aliases[1]).toBe('Gamma Delta');

    const { root } = await openTempMemory('personal');
    await mkdir(join(root, 'entities'), { recursive: true });
    await mkdir(join(root, 'knowledge'), { recursive: true });
    await mkdir(join(root, 'workstreams/completed'), { recursive: true });
    await writeFile(join(root, 'knowledge/proactivity-signals.md'), '# Private signals\n- signal\n');

    const bloatedAliases = Array.from({ length: 20 }, (_, i) => `Long Phrase Alias Number ${i}`).join(', ');
    for (let i = 1; i <= 8; i++) {
      await writeFile(
        join(root, `entities/person-${String(i).padStart(2, '0')}.md`),
        `---\nid: p${i}\naliases: [${bloatedAliases}]\ndescription: Key collaborator profile and historical communication preferences for person ${i}\n---\n# Person ${i}\n`,
      );
    }
    for (let i = 1; i <= 8; i++) {
      await writeFile(
        join(root, `knowledge/rule-${String(i).padStart(2, '0')}.md`),
        `---\nid: k${i}\naliases: [${bloatedAliases}]\ndescription: Standing verification and operational workflow policy number ${i}\n---\n# Rule ${i}\n`,
      );
    }
    for (let i = 1; i <= 26; i++) {
      await writeFile(
        join(root, `workstreams/project-mercury-stream-${String(i).padStart(2, '0')}.md`),
        `---\nid: w${i}\naliases: [${bloatedAliases}]\ndescription: Active Mercury release stream ${i} readiness, customer feedback, and launch gates\n---\n# Stream ${i}\n`,
      );
    }
    await writeFile(
      join(root, 'workstreams/completed/legacy-billing-2023.md'),
      `---\nid: c1\naliases: [${bloatedAliases}]\ndescription: Completed billing integration archived after rollout\n---\n# Legacy Billing\n`,
    );

    const diskIndex = await buildMemoryIndex(root, 'personal');
    for (const line of diskIndex.split('\n').filter(l => l.startsWith('- ['))) {
      const aliasPart = line.split(' | ').find(seg => seg.startsWith('aliases: '));
      if (aliasPart) {
        expect(aliasPart.slice('aliases: '.length).length).toBeLessThanOrEqual(MAX_CATALOG_ALIASES_LENGTH);
      }
    }

    const compact = await buildCompactDreamingIndexPreview(root, 'personal', DREAMING_INDEX_PREVIEW_LIMIT);
    expect(compact.length).toBeLessThanOrEqual(DREAMING_INDEX_PREVIEW_LIMIT);
    expect(compact).not.toContain('... truncated');
    expect(compact).not.toContain('aliases:');
    expect(compact).not.toContain('proactivity-signals.md');
    expect(compact).toContain('## Entities');
    expect(compact).toContain('## Knowledge');
    expect(compact).toContain('## Workstreams');
    expect(compact).toContain('workstreams/project-mercury-stream-26.md');
    expect(compact).toContain('## Completed');
    expect(compact).toContain('workstreams/completed/legacy-billing-2023.md');

    // Huge repo truncates cleanly at line boundaries with full catalog pointer
    for (let i = 27; i <= 90; i++) {
      await writeFile(
        join(root, `workstreams/extra-stream-${String(i).padStart(2, '0')}.md`),
        `---\ndescription: Extra active workstream number ${i} for truncation verification\n---\n# Extra ${i}\n`,
      );
    }
    const truncated = await buildCompactDreamingIndexPreview(root, 'personal', DREAMING_INDEX_PREVIEW_LIMIT);
    expect(truncated.length).toBeLessThanOrEqual(DREAMING_INDEX_PREVIEW_LIMIT);
    expect(truncated).toContain(`... truncated; read full catalog at ${join(root, MEMORY_INDEX_FILENAME)}`);
  });

  it('enforces full-repo hard-anchor survival while allowing cross-page deduplication, migration, and explicit retractions', async () => {
    const { root, documents } = await openTempMemory('personal');
    await mkdir(join(root, 'entities'), { recursive: true });
    await mkdir(join(root, 'workstreams/completed'), { recursive: true });
    await writeFile(join(root, 'entities/jordan.md'), '# Jordan\n\nEmail: jordan@acme.io\nRef: /chat/c_1?message_id=msg_shared_1\n');
    await writeFile(
      join(root, 'workstreams/alpha.md'),
      '# Alpha\n\nOwner contact: jordan@acme.io and vendor@partner.org\nEvidence: /chat/c_1?message_id=msg_shared_1 and message_id=msg_unique_99\n',
    );
    const startHead = gitCommitAll(root, 'seed-anchors');
    await documents.refresh();
    const before = await documents.versions();

    const parsed = extractHardAnchors('Contact Bob@Example.com, /chat/c1?message_id=m_abc and msg=m_def');
    expect([...parsed.emails]).toEqual(['bob@example.com']);
    expect([...parsed.messageRefs].sort()).toEqual(['m_abc', 'm_def']);

    // 1. Deduplicating jordan@acme.io and msg_shared_1 out of workstreams/alpha.md (while both survive in UNTOUCHED entities/jordan.md) PASSES!
    await writeFile(
      join(root, 'workstreams/alpha.md'),
      '# Alpha\n\nSee [Jordan](../entities/jordan.md). Vendor: vendor@partner.org (message_id=msg_unique_99).\n',
    );
    gitCommitAll(root, 'dedupe-into-untouched-entity');
    await documents.refresh();
    expect(await documents.consolidationIssues(before, undefined, startHead)).toEqual([]);

    // 2. Silently dropping vendor@partner.org and msg_unique_99 FAILS!
    await writeFile(join(root, 'workstreams/alpha.md'), '# Alpha\n\nShortened summary without contact or pointer.\n');
    gitCommitAll(root, 'tighten-prose');
    await documents.refresh();
    const dropped = await documents.consolidationIssues(before, undefined, startHead);
    expect(dropped).toContainEqual(
      expect.objectContaining({
        path: 'workstreams/alpha.md',
        reason: expect.stringContaining('vendor@partner.org'),
      }),
    );
    expect(dropped[0]?.reason).toContain('msg_unique_99');

    // 3. Moving those anchors to workstreams/completed/alpha.md PASSES!
    await writeFile(
      join(root, 'workstreams/completed/alpha.md'),
      '# Alpha (Completed)\n\nVendor: vendor@partner.org; message_id=msg_unique_99.\n',
    );
    await rm(join(root, 'workstreams/alpha.md'));
    gitCommitAll(root, 'complete-alpha');
    await documents.refresh();
    expect(await documents.consolidationIssues(before, undefined, startHead)).toEqual([]);

    // 4. Deleting an anchor WITH explicit retraction/correction rationale in commit message PASSES!
    const startHead2 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const before2 = await documents.versions();
    await writeFile(join(root, 'entities/jordan.md'), '# Jordan\n\nLeft company; old email removed.\n');
    gitCommitAll(root, 'retract outdated email per user correction');
    await documents.refresh();
    expect(await documents.consolidationIssues(before2, undefined, startHead2)).toEqual([]);
  });

  it('recognizes new and legacy initial seeds even when _index.md exists, and surfaces host syncMemoryIndex failures directly', async () => {
    const { root, documents } = await openTempMemory('personal');
    // New initial seed with _index.md present still counts as initial seed
    await writeFile(join(root, MEMORY_INDEX_FILENAME), '<!-- auto -->\n# Memory Index\n\n_No secondary memory pages yet._\n');
    await documents.refresh();
    expect(await isInitialSeedMemory(documents)).toBe(true);

    // Legacy initial seed with _index.md present still counts as initial seed
    await writeFile(join(root, 'MEMORY.md'), '# Personal memory\n\n## Topics\n\nNo topics saved yet.\n');
    await documents.refresh();
    expect(await isInitialSeedMemory(documents)).toBe(true);

    // Adding a real secondary page ends initial seed state
    await mkdir(join(root, 'entities'), { recursive: true });
    await writeFile(join(root, 'entities/sam.md'), '# Sam\n\nEngineer.\n');
    await documents.refresh();
    expect(await isInitialSeedMemory(documents)).toBe(false);

    // Host Git infrastructure failure in syncMemoryIndex throws directly instead of returning repairable issues
    await rm(join(root, '.git'), { recursive: true, force: true });
    await expect(documents.syncMemoryIndex()).rejects.toThrow();
  });
});
