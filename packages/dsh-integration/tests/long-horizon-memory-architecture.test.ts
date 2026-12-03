import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  buildMemoryIndex,
  DREAMING_INDEX_PREVIEW_LIMIT,
  MEMORY_INDEX_FILENAME,
} from '../src/knowledge/memory-index.js';
import { extractHardAnchors } from '../src/knowledge/memory-anchors.js';
import { isInitialSeedMemory } from '../src/knowledge/dreaming.js';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const tempDirs: string[] = [];
const openDocs: MemoryDocuments[] = [];
const openClients: RuntimeClient[] = [];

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
  while (openClients.length) {
    const client = openClients.pop()!;
    await client.shutdown().catch(async () => {
      client.process.kill('SIGKILL');
      await client.exited;
    });
  }
  while (openDocs.length) {
    await openDocs.pop()!.close();
  }
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('M2 long-horizon memory architecture, _index.md, hard anchors, and modular MEMORY.md', () => {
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

    // Anti-deadlock: moving apollo.md to completed/ (so old _index.md has stale link to workstreams/apollo.md)
    // plus dirtying _index.md in working tree must NOT cause repositoryIssues or consolidationIssues deadlock!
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

  it('pre-injects bounded _index.md in Dreaming, blocks _index.md writes, refreshes _index.md post-validation, and renders 3-role foreground context without _index.md', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-m2-runtime-'));
    tempDirs.push(home);
    const wsPersonal = join(home, 'ws-pa');
    const wsGlobalExpert = join(home, 'ws-global-expert');
    const wsSingle = join(home, 'ws-single');
    await mkdir(wsPersonal, { recursive: true });
    await mkdir(wsGlobalExpert, { recursive: true });
    await mkdir(wsSingle, { recursive: true });

    await writeFile(
      join(home, 'probe.mjs'),
      `import { appendFileSync } from 'node:fs';
export const name = 'm2-probe';
export const inject = ['llm'];
export function apply(ctx) {
  const steps = new Map();
  ctx.on('llm/stream', async function* (o) {
    const sid = String(o.sessionId || '');
    appendFileSync(process.env.DSH_HOME + '/calls.jsonl', JSON.stringify({ sessionId: sid, system: o.system, messages: o.messages }) + '\\n');
    const step = steps.get(sid) || 0;
    steps.set(sid, step + 1);
    if (sid.startsWith('dreaming-')) {
      const all = (o.messages || []).map(m => (m.content || []).filter(b => b.type === 'text').map(b => b.text).join('')).join('\\n');
      const stage = all.match(/<memory_repository>\\n([^\\n]+)\\n<\\/memory_repository>/)[1];
      const calls = [
        // Attempt forbidden write to _index.md (must be denied by pre-execute)
        ['write', { file_path: stage + '/_index.md', content: '# Forbidden manual edit\\n' }],
        ['write', { file_path: stage + '/entities/alice.md', content: '---\\nid: alice\\ntype: person\\naliases: [Alice Chen, Product Manager]\\ndescription: Owns roadmap\\n---\\n\\n# Alice Chen\\n\\nEmail: alice@acme.io\\n' }],
        ['write', { file_path: stage + '/MEMORY.md', content: '# Personal memory\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n\\n## 当前重点事项\\n\\n- 与 [Alice](entities/alice.md) 对齐路线图\\n' }],
        ['bash', { description: 'Commit consolidated pages', command: 'git add -- MEMORY.md entities && git -c user.name=Nano -c user.email=memory@localhost commit -m m2-dream' }],
      ];
      const call = calls[step];
      if (call) {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'dr-' + step, name: call[0], arguments: JSON.stringify(call[1]) } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Consolidated.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    const lastUser = (o.messages || []).findLast(m => m.role === 'user' && m.source?.actorId === 'owner');
    if (lastUser?.content?.some(b => b.type === 'text' && b.text === 'remember alice') && !(o.messages || []).some(m => m.role === 'tool' && m.toolCallId === 'run-m2')) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'run-m2', name: 'memory_maintenance', arguments: JSON.stringify({ action: 'run', request_ref: 'req-alice' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
`,
    );

    const paHome = join(home, 'pa-home');
    const expertHome = join(home, 'expert-home');
    await mkdir(paHome, { recursive: true });
    await mkdir(expertHome, { recursive: true });
    const probeCode = await readFile(join(home, 'probe.mjs'), 'utf8');
    await writeFile(join(paHome, 'probe.mjs'), probeCode);
    await writeFile(join(expertHome, 'probe.mjs'), probeCode);

    await prepareProfile(paHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test', contextWindow: 128000 }] } } } },
      { insert: [{ id: 'm2-probe', name: join(paHome, 'probe.mjs') }] },
    ]);
    await prepareProfile(expertHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test', contextWindow: 128000 }] } } } },
      { insert: [{ id: 'm2-probe', name: join(expertHome, 'probe.mjs') }] },
    ]);

    let logs = '';
    const paClient = new RuntimeClient({
      home: paHome,
      cwd: paHome,
      env: { NANO_TEST_KEY: 'fixture' },
      onLog: text => { logs += text; },
    });
    const expertClient = new RuntimeClient({
      home: expertHome,
      cwd: expertHome,
      env: { NANO_TEST_KEY: 'fixture' },
      onLog: text => { logs += text; },
    });
    openClients.push(paClient, expertClient);
    registerNoopTaskHosts(paClient);
    registerNoopTaskHosts(expertClient);
    paClient.rpc.handle('product.call', async value => {
      const call = value as { method: string };
      if (call.method === 'memory.sources.refresh') {
        await paClient.rpc.request('knowledge.sources.sync', {
          agentId: 'pa',
          snapshot: { revision: '1', allowed: ['dm-owner'], excluded: [] },
        });
        return { synchronized: true };
      }
      return {};
    });

    const paBinding = { agentId: 'pa', sessionId: 'pa-root', conversationId: 'dm-owner', ownerId: 'owner', cwd: wsPersonal, revision: '1' };
    const globalBinding = { agentId: 'gexp', sessionId: 'gexp-root', conversationId: 'c-gexp', ownerId: 'owner', cwd: wsGlobalExpert, revision: '1' };
    const singleBinding = { agentId: 'single', sessionId: 'single-root', conversationId: 'c-single', ownerId: 'owner', cwd: wsSingle, revision: '1' };

    await paClient.rpc.request('initialize', {
      protocol: 1,
      agents: [
        {
          agentId: 'pa',
          revision: '1',
          mode: 'global',
          workspace: wsPersonal,
          provider: 'fixture',
          model: 'test',
          personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
          features: { dreaming: false, intelligent_ui: false, task_graph: false, cron_scheduling: false, heartbeat: false },
          toolAllowlist: ['read', 'write', 'edit', 'memory_maintenance'],
          knowledge: { enabled: true, memoryMode: 'document', dreaming: { minSourceTokens: 2000, quietMs: 0 } },
        },
      ],
      bindings: [paBinding],
    });
    await paClient.rpc.request('session.ensure', paBinding);

    await expertClient.rpc.request('initialize', {
      protocol: 1,
      agents: [
        {
          agentId: 'gexp',
          revision: '1',
          mode: 'global',
          workspace: wsGlobalExpert,
          provider: 'fixture',
          model: 'test',
          features: { dreaming: false, intelligent_ui: false, task_graph: false, cron_scheduling: false, heartbeat: false },
          knowledge: { enabled: true, memoryMode: 'document' },
        },
        {
          agentId: 'single',
          revision: '1',
          mode: 'single_thread',
          workspace: wsSingle,
          provider: 'fixture',
          model: 'test',
          features: { dreaming: false, intelligent_ui: false, task_graph: false, cron_scheduling: false, heartbeat: false },
          knowledge: { enabled: true, memoryMode: 'document' },
        },
      ],
      bindings: [globalBinding, singleBinding],
    });
    await expertClient.rpc.request('session.ensure', globalBinding);
    await expertClient.rpc.request('session.ensure', singleBinding);

    const submitAndWait = async (targetClient: RuntimeClient, sessionId: string, inputId: string, text: string) => {
      await targetClient.rpc.request('session.submit', {
        sessionId,
        inputId,
        mode: 'followup',
        content: [{ type: 'text', text }],
        source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: inputId },
      });
      await expect.poll(
        async () => (await targetClient.rpc.request('session.lookup', { sessionId, inputId }) as { terminal?: unknown }).terminal,
        { timeout: 15000 },
      ).toBeTruthy();
    };

    try {
      await submitAndWait(expertClient, 'single-root', 'single-1', 'hello single expert');
      await submitAndWait(expertClient, 'gexp-root', 'gexp-1', 'hello global expert');
      await submitAndWait(paClient, 'pa-root', 'exp-alice', 'Alice Chen (alice@acme.io) is our Product Manager owning the Q2 roadmap.');
      await submitAndWait(paClient, 'pa-root', 'req-alice', 'remember alice');
      const facts = await paClient.rpc.request('knowledge.facts', {}) as { reviews: Array<{ kind: string; status: string; summary?: string }> };
      expect(facts.reviews).toEqual([expect.objectContaining({ kind: 'dreaming', status: 'completed' })]);
      await submitAndWait(paClient, 'pa-root', 'pa-turn-2', 'follow up question');

      const readCalls = async (dir: string) =>
        (await readFile(join(dir, 'calls.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .map(line => JSON.parse(line));
      const paAllCalls = await readCalls(paHome);
      const expertAllCalls = await readCalls(expertHome);
      const paCalls = paAllCalls.filter(c => c.sessionId === 'pa-root');
      const gexpCalls = expertAllCalls.filter(c => c.sessionId === 'gexp-root');
      const singleCalls = expertAllCalls.filter(c => c.sessionId === 'single-root');
      const dreamCalls = paAllCalls.filter(c => c.sessionId.startsWith('dreaming-'));

      // Prompt cache prefix invariance across PA turns in same window (both system prompt and runtime-context snapshot)
      expect(paCalls.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(paCalls[0]!.system)).toBe(JSON.stringify(paCalls.at(-1)!.system));
      expect(JSON.stringify(paCalls[0]!.messages[0])).toBe(JSON.stringify(paCalls.at(-1)!.messages[0]));
      expect(JSON.stringify(paCalls[0]!.messages[1])).toBe(JSON.stringify(paCalls.at(-1)!.messages[1]));

      const snapshotOf = (call: { messages: Array<{ source?: { kind?: string } }> }) =>
        JSON.stringify(call.messages.find(m => m.source?.kind === 'runtime-context') ?? call.messages[1]);

      // Foreground 3-role separation + 3A/3B calibration + _index.md NOT injected into always-loaded context
      const paSnapshot = snapshotOf(paCalls[0]!);
      expect(paSnapshot).toContain('when the user gives an explicit request in the current turn');
      expect(paSnapshot).toContain('workstreams/completed/');
      expect(paSnapshot).toContain('timeline/daily/');
      expect(paSnapshot).toContain('_index.md (on-demand full catalog');
      expect(paSnapshot).toContain('proactivity-signals.md');
      expect(paSnapshot).not.toContain('projects/completed/');
      expect(paSnapshot).not.toContain('<memory_index>');

      const gexpSnapshot = snapshotOf(gexpCalls[0]!);
      expect(gexpSnapshot).toContain('projects/completed/');
      expect(gexpSnapshot).toContain('work-history/');
      expect(gexpSnapshot).toContain('proactivity-signals.md');
      expect(gexpSnapshot).not.toContain('workstreams/completed/');

      const singleSnapshot = snapshotOf(singleCalls[0]!);
      expect(singleSnapshot).toContain('projects/completed/');
      expect(singleSnapshot).toContain('work-history/');
      expect(singleSnapshot).not.toContain('proactivity-signals.md');
      expect(singleSnapshot).not.toContain('workstreams/completed/');

      // Dreaming first turn had <memory_index> pre-injected (via in-memory fallback when missing on disk)
      const dreamFirstUser = JSON.stringify(dreamCalls[0]!.messages);
      expect(dreamFirstUser).toContain('<memory_index>');
      // Dreaming attempt to write _index.md was denied by tools/pre-execute
      const dreamSecond = JSON.stringify(dreamCalls[1]!.messages);
      expect(dreamSecond).toContain('_index.md is host-managed');

      // Host deterministically generated and committed _index.md after validation
      const generatedIndex = await readFile(join(wsPersonal, '.nanoassistant/memory/_index.md'), 'utf8');
      expect(generatedIndex).toContain('entities/alice.md');
      expect(generatedIndex).toContain('aliases: Alice Chen, Product Manager');
      const lastCommitMsg = execFileSync('git', ['log', '-1', '--format=%s'], {
        cwd: join(wsPersonal, '.nanoassistant/memory'),
        encoding: 'utf8',
      }).trim();
      expect(lastCommitMsg).toBe('chore(memory): refresh _index.md');
    } catch (error) {
      throw new Error(`${String(error)}\n${logs}`, { cause: error });
    }
  }, 30000);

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
