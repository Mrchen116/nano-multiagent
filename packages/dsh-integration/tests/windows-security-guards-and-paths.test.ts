import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { approvalDefaults } from '@nano/product-contracts';
import { assertCliInvocationMatchesBinding, assertSafeCliBinding } from '@nano/cli-runtime';
import { canonicalizeGuardPath } from '../src/credentials/guard.js';
import { evaluationEndpoint } from '../src/evaluation/control.js';
import { apply as applyHaloRuntime } from '../src/evaluation/halo-runtime.js';
import { NanoApproval } from '../src/policy/approval.js';
import { isOrdinaryWorkspaceFile } from '../src/policy/file-approval.js';
import { DocumentMemory } from '../src/knowledge/document-memory.js';
import { KnowledgeFiles } from '../src/knowledge/files.js';
import { renameWithRetry } from '../src/fs-retry.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Unit 4: Windows security guards, interpreter bindings, skill boundaries, and DSH path safety', () => {
  it('anchors Windows drive-relative paths to baseDir drive in canonicalizeGuardPath', () => {
    const resolved = canonicalizeGuardPath('/.nanoassistant/.credentials.yaml', 'D:\\Work\\Project', {
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
    });
    expect(resolved).toBe('d:\\.nanoassistant\\.credentials.yaml');

    const driveQualified = canonicalizeGuardPath('C:\\Users\\Alice\\.credentials.yaml', 'D:\\Work\\Project', {
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
    });
    expect(driveQualified).toBe('c:\\users\\alice\\.credentials.yaml');
  });

  it('blocks Windows .exe interpreters, glued /C & /K flags, mshta.exe, preserves POSIX /c|/k paths, and supports node.exe Ctrip migration', () => {
    for (const cmd of ['bash.exe', 'sh.exe', 'py.exe', 'pythonw.exe', 'wscript.exe', 'cscript.exe']) {
      expect(() => assertSafeCliBinding({ kind: 'cli', command: cmd, args_prefix: [] })).toThrow(
        /Refusing bare shell\/interpreter/,
      );
    }
    for (const cmd of ['mshta', 'mshta.exe']) {
      expect(() =>
        assertSafeCliBinding({ kind: 'cli', command: cmd, args_prefix: ['javascript:alert(1)'] }),
      ).toThrow(/Refusing prohibited trampoline command/);
    }
    for (const badArg of ['/Cecho', '/Kdir', '/c"whoami"', '/c', '/k', '-cwhoami']) {
      expect(() =>
        assertSafeCliBinding({ kind: 'cli', command: 'C:\\Windows\\System32\\cmd.exe', args_prefix: [badArg] }),
      ).toThrow(/Refusing inline-execution|must lock a concrete non-flag/);
    }

    // Legitimate POSIX absolute paths starting with /c, /C, /k, /K must remain allowed for non-cmd interpreters.
    expect(() => assertSafeCliBinding({ kind: 'cli', command: 'node', args_prefix: ['/custom/script.mjs'] })).not.toThrow();
    expect(() => assertSafeCliBinding({ kind: 'cli', command: 'python3', args_prefix: ['/kit/run.py'] })).not.toThrow();
    expect(() => assertSafeCliBinding({ kind: 'cli', command: 'node', args_prefix: ['/app/run.js', '/config/prod.json'] })).not.toThrow();
    expect(() => assertSafeCliBinding({ kind: 'cli', command: 'bash', args_prefix: ['/Code/deploy.sh'] })).not.toThrow();

    expect(() =>
      assertCliInvocationMatchesBinding(
        {
          kind: 'cli',
          command: 'C:\\Program Files\\nodejs\\node.exe',
          args_prefix: ['C:\\Users\\Alice\\.nano\\builtin-skills\\personal\\nano-pa-ecosystem\\scripts\\ctrip-query.mjs'],
        },
        'C:\\Program Files\\nodejs\\node.exe',
        ['c:\\users\\alice\\.nano\\builtin-skills\\root\\nano-ecosystem\\scripts\\ctrip-query.mjs', '--date', '2026-12-27'],
      ),
    ).not.toThrow();
  });

  it('enforces case-insensitive protected dotfiles/directories under CC file approval on Windows', () => {
    const root = '/tmp/workspace-root';
    expect(isOrdinaryWorkspaceFile(root, join(root, '.GIT', 'config'), false, 'win32')).toBe(false);
    expect(isOrdinaryWorkspaceFile(root, join(root, 'Agents.md'), false, 'win32')).toBe(false);
    expect(isOrdinaryWorkspaceFile(root, join(root, '.Vscode', 'settings.json'), false, 'win32')).toBe(false);
    expect(isOrdinaryWorkspaceFile(root, join(root, 'src', 'index.ts'), false, 'win32')).toBe(true);
  });

  it('blocks backslash traversal and cross-skill escape in KnowledgeFiles.skill() and preserves CRLF legacy memory entries', async () => {
    const workspace = await makeTempDir('nano-knowledge-win-');
    const files = new KnowledgeFiles(workspace);
    const skillBody = '---\nname: alpha-skill\ndescription: Alpha skill\n---\n\nDo alpha.\n';
    await files.skill({ action: 'create', name: 'alpha-skill', content: skillBody }, 'F1');
    await files.skill(
      {
        action: 'create',
        name: 'beta-skill',
        content: '---\nname: beta-skill\ndescription: Beta skill\n---\n\nDo beta.\n',
      },
      'F1',
    );

    // Legitimate Windows backslash support-file paths normalize cleanly within the target skill.
    await files.skill(
      {
        action: 'write_file',
        name: 'alpha-skill',
        file_path: 'references\\sub\\guide.md',
        file_content: 'windows guide',
      },
      'F1',
    );
    expect(await readFile(join(files.skillRoot, 'alpha-skill', 'references', 'sub', 'guide.md'), 'utf8')).toBe('windows guide');

    await expect(
      files.skill(
        {
          action: 'write_file',
          name: 'alpha-skill',
          file_path: 'references\\..\\..\\beta-skill\\SKILL.md',
          file_content: 'pwned',
        },
        'F1',
      ),
    ).rejects.toThrow(/Invalid Skill support-file path/);

    await expect(
      files.skill(
        {
          action: 'write_file',
          name: 'alpha-skill',
          file_path: 'references/..\\..\\beta-skill\\SKILL.md',
          file_content: 'pwned',
        },
        'F1',
      ),
    ).rejects.toThrow(/Invalid Skill support-file path/);

    await expect(
      files.skill(
        {
          action: 'write_file',
          name: 'alpha-skill',
          file_path: 'references/../../beta-skill/SKILL.md',
          file_content: 'pwned',
        },
        'F1',
      ),
    ).rejects.toThrow(/Invalid Skill support-file path|Path leaves the controlled root/);

    await expect(
      files.skill(
        {
          action: 'write_file',
          name: 'alpha-skill',
          file_path: 'references\\C:\\evil.md',
          file_content: 'pwned',
        },
        'F1',
      ),
    ).rejects.toThrow(/Invalid Skill support-file path/);

    // Verify CRLF legacy memory entries split cleanly on replace/remove.
    await mkdir(files.memoryRoot, { recursive: true });
    const memoryPath = join(files.memoryRoot, 'MEMORY.md');
    await writeFile(
      memoryPath,
      'First note\r\n<!-- source: {"session_id":"s1","timestamp":1} -->\r\n§\r\nSecond note\r\n<!-- source: {"session_id":"s2","timestamp":2} -->',
      'utf8',
    );
    await files.memory({ action: 'replace', target: 'memory', old_text: 'Second note', content: 'Updated second note' }, 's3');
    const updated = await readFile(memoryPath, 'utf8');
    expect(updated).toContain('First note');
    expect(updated).toContain('Updated second note');
    expect(updated).not.toContain('Second note');
  });

  it('uses package export specifier for HALO runtime plugin and supports renameWithRetry', async () => {
    const haloSource = await readFile(join(process.cwd(), 'packages/dsh-integration/src/evaluation/halo.ts'), 'utf8');
    expect(haloSource).toContain("'@nano/dsh-integration/evaluation/halo-runtime'");
    expect(haloSource).not.toContain("fileURLToPath(new URL('./halo-runtime.js'");

    const dir = await makeTempDir('nano-rename-retry-');
    const src = join(dir, 'a.tmp');
    const dst = join(dir, 'a.json');
    await writeFile(src, '{"ok":true}', 'utf8');
    await renameWithRetry(src, dst);
    expect(await readFile(dst, 'utf8')).toBe('{"ok":true}');
  });

  it('denies HALO glob traversal patterns even when path is omitted and blocks pwsh reads of PROACTIVITY-SIGNALS.md', async () => {
    const root = await makeTempDir('nano-halo-guard-');
    const workspace = join(root, 'workspace');
    const audit = join(root, 'audit');
    const skills = join(root, 'skills');
    await Promise.all([
      mkdir(workspace, { recursive: true }),
      mkdir(audit, { recursive: true }),
      mkdir(skills, { recursive: true }),
    ]);

    let haloGuard: ((exec: { name: string; arguments: Record<string, unknown>; agent?: { id: string } }) => string | undefined) | undefined;
    const disposers: Array<() => void | Promise<void>> = [];
    const mockHaloCtx = {
      on: () => {},
      effect: (fn: () => void | (() => void | Promise<void>)) => {
        const dispose = fn();
        if (typeof dispose === 'function') disposers.push(dispose);
      },
      tools: {
        guard: (fn: typeof haloGuard) => { haloGuard = fn; },
        register: () => () => {},
        hide: () => {},
      },
      sessions: { get: () => undefined, flush: async () => {} },
      agents: { get: () => undefined },
      sessionPersistence: { stat: async () => undefined },
      nanoKnowledge: { dreaming: { whenIdle: async () => {} } },
      nanoSessions: {},
      tokenMeter: {},
      fs: {},
    };
    const endpoint = evaluationEndpoint(root);
    const prevPipeToken = process.env.NANO_EVAL_PIPE_TOKEN;
    if (endpoint.token) process.env.NANO_EVAL_PIPE_TOKEN = endpoint.token;
    try {
      await applyHaloRuntime(mockHaloCtx as never, {
        socket: endpoint.path,
        workspace,
        agentId: 'agent-1',
        ownerId: 'owner-1',
        rootSessionId: 'session-1',
        stage: 'lifecycle',
        audit,
        limits: { maxModelCalls: 10, timeoutMs: 30_000 },
        builtinSkillsRoot: skills,
      });
      expect(haloGuard).toBeTypeOf('function');
      for (const pattern of ['..\\..\\secret\\*', '../../etc/*', 'C:\\Windows\\*']) {
        expect(haloGuard!({ name: 'glob', arguments: { pattern }, agent: { id: 'session-1' } })).toMatch(
          /Glob pattern must stay inside/,
        );
      }
      expect(haloGuard!({ name: 'glob', arguments: { pattern: '*.md' }, agent: { id: 'session-1' } })).toBeUndefined();
    } finally {
      if (prevPipeToken === undefined) delete process.env.NANO_EVAL_PIPE_TOKEN;
      else process.env.NANO_EVAL_PIPE_TOKEN = prevPipeToken;
      for (const dispose of disposers) await dispose();
    }

    // Verify DocumentMemory blocks Windows `pwsh` shell access to PROACTIVITY-SIGNALS.md (case-insensitive).
    let toolExecuteHook:
      | ((exec: { name: string; arguments: Record<string, unknown>; agent?: { id: string } }, next: () => Promise<unknown>) => Promise<unknown>)
      | undefined;
    const mockDocCtx = {
      plugin: () => {},
      effect: () => {},
      systemPrompt: { context: () => {} },
      on: (event: string, fn: unknown) => {
        if (event === 'tools/execute') toolExecuteHook = fn as typeof toolExecuteHook;
      },
      get: () => undefined,
      fs: {},
    };
    new DocumentMemory(mockDocCtx as never, {
      isWorkWorker: () => false,
      configOf: () => ({ agentId: 'pa-1', personal: { ownerId: 'owner-1' }, mode: 'global', knowledge: {} }) as never,
      configs: new Map(),
      bindings: new Map(),
    });
    expect(toolExecuteHook).toBeTypeOf('function');
    await expect(
      toolExecuteHook!(
        {
          name: 'pwsh',
          arguments: { command: 'Get-Content .nanoassistant\\memory\\knowledge\\PROACTIVITY-SIGNALS.md' },
          agent: { id: 'fg-session-1' },
        },
        async () => 'allowed',
      ),
    ).rejects.toThrow(/proactivity-signals\.md/);
  });

  it('never fast-allows Windows shell tool pwsh via alwaysAllowTools in NanoApproval', async () => {
    const ctx = new Context();
    const rows = new Map<string, unknown>();
    ctx.provide('tools' as never, { get: () => undefined });
    ctx.provide('approval' as never, {});
    ctx.provide('permissionPresets' as never, { registerAuto: () => {} });
    ctx.provide('llm' as never, {});
    ctx.provide('agents' as never, {});
    ctx.provide('workingDirectory' as never, { get: () => tmpdir() });
    ctx.provide('ccApproval' as never, { review: async () => ({ outcome: 'deny' }) });
    ctx.provide('codexApproval' as never, { review: async () => ({ outcome: 'deny' }), release: () => {} });
    ctx.provide('nanoProduct' as never, { call: async () => ({}) });
    ctx.provide('storageDomain' as never, {
      open: async () => ({
        table: (name: string) => ({
          get: (k: string) => rows.get(`${name}:${k}`),
          put: async (k: string, v: unknown) => { rows.set(`${name}:${k}`, v); },
          update: async (k: string, fn: (cur: unknown[]) => unknown[]) => {
            rows.set(`${name}:${k}`, fn((rows.get(`${name}:${k}`) as unknown[]) ?? []));
          },
          delete: async (k: string) => { rows.delete(`${name}:${k}`); },
          entries: () => rows.entries(),
        }),
        close: async () => {},
      }),
    });
    let preExecuteHook:
      | ((exec: Record<string, unknown>, next: () => Promise<{ kind: string }>) => Promise<{ kind: string; reason?: string }>)
      | undefined;
    const origOn = ctx.on.bind(ctx);
    ctx.on = ((event: string, listener: unknown, options?: unknown) => {
      if (event === 'tools/pre-execute') preExecuteHook = listener as typeof preExecuteHook;
      return origOn(event as never, listener as never, options as never);
    }) as typeof ctx.on;
    const fiber = ctx.plugin(NanoApproval, () => ({
      agentId: 'agent-win',
      revision: '1',
      workspace: tmpdir(),
      mode: 'single_thread',
      provider: 'fixture',
      model: 'fixture',
      approval: { ...approvalDefaults, enabled: false, rules: 'codex', alwaysAllowTools: ['pwsh', 'write'], globalRoot: tmpdir() },
    }) as never);
    try {
      await fiber.await();
      expect(preExecuteHook).toBeTypeOf('function');
      const agent = {
        id: 'agent-win',
        session: {
          id: 'sess-win',
          header: { origin: 'user', cwd: tmpdir() },
          snapshotEvents: () => [
            { seq: 1, type: 'turn/start', data: { turn: 1 } },
            { seq: 2, type: 'user/message', data: { source: { kind: 'user', actorId: 'owner-1', channel: 'web', messageId: 'm1' } } },
          ],
        },
      };
      const allowNext = async () => ({ kind: 'allow' as const });
      const pwshDecision = await preExecuteHook!(
        { agent, callId: 'c1', signal: new AbortController().signal, name: 'pwsh', arguments: { command: 'whoami' } },
        allowNext,
      );
      expect(pwshDecision.kind).toBe('ask');
      expect(pwshDecision.reason).toContain('pwsh');
      const writeDecision = await preExecuteHook!(
        { agent, callId: 'c2', signal: new AbortController().signal, name: 'write', arguments: { file_path: 'a.txt', content: 'ok' } },
        allowNext,
      );
      expect(writeDecision.kind).toBe('allow');
    } finally {
      await fiber.dispose();
    }
  });
});
