import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliDreamingRunner,
  CliMainRuntime,
  MemoryDocuments,
  createNodeDocumentFileSystem,
  resolveRoleFile,
  sameCanonicalPath,
  toMemoryRelativePath,
} from '../src/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function makeFakeSubdirDreamCodex(dir: string): string {
  const scriptPath = join(dir, 'fake-subdir-dream-codex.mjs');
  const script = `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
let cwd = process.cwd();
let turn = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    cwd = msg.params.cwd || cwd;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: 'dream-win' }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    const text = msg.params.input?.[0]?.text ?? '';
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 'dream-win', turn: { id: turnId } } }) + '\\n');
    let answer = 'done';
    if (text.includes('<recent-transcript>')) {
      answer = JSON.stringify({ rollout_summary: 'Alice moved to Windows platform engineering.', rollout_slug: 'alice-win' });
    } else {
      mkdirSync(join(cwd, 'entities'), { recursive: true });
      writeFileSync(
        join(cwd, 'MEMORY.md'),
        '# Personal memory\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n\\n## 当前重点事项\\n\\n- [Alice](entities/alice.md) & [Bob](entities/bob.md)\\n',
        'utf8',
      );
      writeFileSync(join(cwd, 'entities', 'alice.md'), '# Alice\\n\\nUpdated Windows platform engineering lead.\\n', 'utf8');
      answer = 'consolidated subdirectory page';
    }
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: { threadId: 'dream-win', turn: { id: turnId, status: 'completed', items: [{ id: 'm1', type: 'agentMessage', phase: 'final_answer', text: answer }] } },
    }) + '\\n');
  }
});
`;
  writeFileSync(scriptPath, script, 'utf8');
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

describe('Windows MemoryDocuments POSIX path normalization and canonical realpath equality', () => {
  it('normalizes Windows backslash relative paths to POSIX / and rejects hidden segments', async () => {
    expect(toMemoryRelativePath('entities\\alice.md', 'win32')).toBe('entities/alice.md');
    expect(toMemoryRelativePath('.git\\HEAD', 'win32')).toBe('.git/HEAD');
    expect(toMemoryRelativePath('entities/alice.md', 'darwin')).toBe('entities/alice.md');

    const root = await mkdtemp(join(tmpdir(), 'nano-win-mem-doc-'));
    tempDirs.push(root);
    const fs = createNodeDocumentFileSystem();
    const docs = await MemoryDocuments.open(root, 'personal', fs);
    try {
      await mkdir(join(docs.root, 'entities'), { recursive: true });
      const content = '# Alice\n\nProduct partner.\n';
      const applyRes = await docs.apply({
        operationId: 'op-1',
        path: 'entities/alice.md',
        beforeHash: null,
        content,
      });
      expect(applyRes.saved).toBe(true);

      const versions = await docs.versions();
      expect(Object.keys(versions)).toContain('entities/alice.md');
      expect(Object.keys(versions).some(key => key.includes('\\'))).toBe(false);

      const issues = await docs.repositoryIssues();
      expect(issues).toEqual([]);

      await expect(docs.path('entities/.hidden/secret.md')).rejects.toThrow();
    } finally {
      await docs.close();
    }
  });

  it('updates and preserves subdirectory memory pages during CliDreamingRunner writeback even when versions carry Windows backslashes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-win-dream-'));
    tempDirs.push(root);
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });

    const fs = createNodeDocumentFileSystem();
    const seedDocs = await MemoryDocuments.open(agentHome, 'personal', fs);
    await seedDocs.apply({
      operationId: 'seed-alice',
      path: 'entities/alice.md',
      beforeHash: null,
      content: '# Alice\n\nInitial profile.\n',
    });
    await seedDocs.apply({
      operationId: 'seed-bob',
      path: 'entities/bob.md',
      beforeHash: null,
      content: '# Bob\n\nUntouched colleague page.\n',
    });
    await seedDocs.syncMemoryIndex();
    await seedDocs.close();

    const fakeCodex = makeFakeSubdirDreamCodex(root);
    const cfg: AgentConfiguration = {
      agentId: 'pa-win',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'global',
      revision: 'rev-1',
      personal: { bindingId: 'pa-win', ownerId: 'owner-1', conversationId: 'dm', epoch: 1 },
    };

    const runtime = new CliMainRuntime({ agents: [cfg] });
    try {
      const ctx = (await runtime.dreamingContext(cfg.agentId))!;
      await runtime.request('knowledge.sources.sync', {
        agentId: cfg.agentId,
        snapshot: { revision: '1', allowed: ['dm'], excluded: [] },
      });
      ctx.ledger.ensureSession({
        sessionId: 's-win',
        agentId: cfg.agentId,
        mainRuntime: 'codex',
        revision: 'rev-1',
        cwd: workspace,
        ownerId: 'owner-1',
      });
      ctx.ledger.appendEvent('s-win', 1, 'tool/call', {
        name: 'inbox',
        callId: 'i1',
        arguments: JSON.stringify({ action: 'read', target: 'dm' }),
      });
      ctx.ledger.appendEvent('s-win', 1, 'tool/result', {
        message: {
          toolCallId: 'i1',
          isError: false,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                target: 'dm',
                delivery: 'participant',
                messages: [{ id: 'm1', sender: { type: 'user', is_owner: true }, content: 'Alice moved to Windows platform.' }],
              }),
            },
          ],
        },
      });

      // Simulate legacy Windows backslash keys in beforeVersions to prove both updated and untouched subdirectory pages survive
      const origVersions = ctx.documents.versions.bind(ctx.documents);
      ctx.documents.versions = async () => {
        const v = await origVersions();
        return Object.fromEntries(Object.entries(v).map(([k, hash]) => [k.replace(/\//g, '\\'), hash]));
      };

      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        executableOverrides: { codex: fakeCodex },
      });

      const outcome = await runner.run('pa-win');
      expect(outcome.status, JSON.stringify(outcome)).toBe('completed');
      expect(outcome.changedPaths).toEqual(expect.arrayContaining(['MEMORY.md', 'entities/alice.md']));
      expect(outcome.changedPaths).not.toContain('entities/bob.md');
      expect(await readFile(join(agentHome, 'memory', 'entities', 'alice.md'), 'utf8')).toContain('Updated Windows platform');
      expect(existsSync(join(agentHome, 'memory', 'entities', 'bob.md'))).toBe(true);
      expect(await readFile(join(agentHome, 'memory', 'entities', 'bob.md'), 'utf8')).toContain('Untouched colleague page.');
    } finally {
      await runtime.shutdown();
    }
  });

  it('compares Windows drive-letter and directory casing case-insensitively while rejecting distinct symlink targets', async () => {
    expect(sameCanonicalPath('C:\\Users\\Alice\\.nano\\ROLE.md', 'c:\\users\\alice\\.nano\\ROLE.md', 'win32')).toBe(true);
    expect(sameCanonicalPath('C:\\Users\\Alice\\ws\\', 'c:\\Users\\Alice\\ws', 'win32')).toBe(true);
    expect(sameCanonicalPath('C:\\Other\\Target\\ROLE.md', 'c:\\users\\alice\\.nano\\ROLE.md', 'win32')).toBe(false);
    expect(sameCanonicalPath('/Users/Alice/ROLE.md', '/users/alice/ROLE.md', 'linux')).toBe(false);

    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      let call = 0;
      const validResolved = await resolveRoleFile(
        {
          resolve: async () => 'C:\\Users\\Alice\\agent-1\\ROLE.md',
          processPath: p => p,
          lstat: async () => (call++ === 0 ? { type: 'directory' as const } : { type: 'file' as const }),
          stat: async () => undefined,
          readText: async () => '',
          writeText: async () => ({ after: '', version: '1' }),
          contains: () => true,
        },
        'c:\\Users\\alice\\agent-1',
      );
      expect(validResolved).toBe('C:\\Users\\Alice\\agent-1\\ROLE.md');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });
});
