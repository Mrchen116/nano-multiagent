import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeDocumentFileSystem } from '../src/knowledge/atomic-write.js';
import { MemoryDocuments } from '../src/knowledge/memory-documents.js';
import {
  buildIsolatedGitEnv,
  gitNullDevice,
  privateGitConfigArgs,
  resolvePrivateGitBinary,
} from '../src/knowledge/private-git.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('private-git resolution and environment isolation', () => {
  it('resolves explicit NANO_MEMORY_GIT_PATH and fails closed when missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pgit-env-'));
    tempDirs.push(dir);
    const fakeGit = join(dir, 'custom-git');
    await writeFile(fakeGit, '#!/bin/sh\n', 'utf8');

    expect(
      resolvePrivateGitBinary({ platform: 'darwin', env: { NANO_MEMORY_GIT_PATH: fakeGit } }),
    ).toEqual({ binary: fakeGit, source: 'env' });

    expect(() =>
      resolvePrivateGitBinary({
        platform: 'darwin',
        env: { NANO_MEMORY_GIT_PATH: join(dir, 'missing-git') },
      }),
    ).toThrow(/NANO_MEMORY_GIT_PATH/);
  });

  it('resolves bundled runtime private Git on macOS and Windows and fails closed only when declared', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pgit-bundled-'));
    tempDirs.push(dir);

    // macOS packaged layout: <version>/runtime/bin/node -> <version>/runtime/git/bin/git
    const macVersion = join(dir, 'mac-ver');
    await mkdir(join(macVersion, 'runtime/bin'), { recursive: true });
    await mkdir(join(macVersion, 'runtime/git/bin'), { recursive: true });
    await writeFile(join(macVersion, '.nano-release.json'), JSON.stringify({ bundled_private_git: true }));
    const macGit = join(macVersion, 'runtime/git/bin/git');
    await writeFile(macGit, 'binary');
    const macResolved = resolvePrivateGitBinary({
      platform: 'darwin',
      execPath: join(macVersion, 'runtime/bin/node'),
      env: {},
      moduleUrl: 'file:///nonexistent/packages/cli-runtime/lib/knowledge/private-git.js',
    });
    expect(macResolved).toEqual({ binary: macGit, execPathDir: join(macVersion, 'runtime/git/bin'), source: 'bundled' });

    // Remove macOS bundled git while bundled_private_git: true -> must fail closed!
    await rm(macGit);
    expect(() =>
      resolvePrivateGitBinary({
        platform: 'darwin',
        execPath: join(macVersion, 'runtime/bin/node'),
        env: {},
        moduleUrl: 'file:///nonexistent/packages/cli-runtime/lib/knowledge/private-git.js',
      }),
    ).toThrow(/Bundled private Git is required/);

    // Headless / online release without bundled_private_git flag -> falls back to system git!
    await writeFile(join(macVersion, '.nano-release.json'), JSON.stringify({ version: '1.0.0' }));
    expect(
      resolvePrivateGitBinary({
        platform: 'darwin',
        execPath: join(macVersion, 'runtime/bin/node'),
        env: {},
        moduleUrl: 'file:///nonexistent/packages/cli-runtime/lib/knowledge/private-git.js',
      }),
    ).toEqual({ binary: 'git', source: 'system' });

    // Windows packaged layout: <version>/runtime/node.exe -> <version>/runtime/git/git.exe
    const winVersion = join(dir, 'win-ver');
    await mkdir(join(winVersion, 'runtime/git'), { recursive: true });
    await writeFile(join(winVersion, '.nano-release.json'), JSON.stringify({ bundled_private_git: true }));
    const winGit = join(winVersion, 'runtime/git/git.exe');
    await writeFile(winGit, 'MZ');
    expect(
      resolvePrivateGitBinary({
        platform: 'win32',
        execPath: join(winVersion, 'runtime/node.exe'),
        env: {},
        moduleUrl: 'file:///nonexistent/packages/cli-runtime/lib/knowledge/private-git.js',
      }),
    ).toEqual({ binary: winGit, execPathDir: join(winVersion, 'runtime/git'), source: 'bundled' });
  });

  it('builds isolated Git environment and config args without leaking GIT_EXEC_PATH to system git', () => {
    expect(gitNullDevice('win32')).toBe('NUL');
    expect(gitNullDevice('darwin')).toBe('/dev/null');
    expect(privateGitConfigArgs('win32')).toContain('core.hooksPath=NUL');
    expect(privateGitConfigArgs('darwin')).toContain('core.hooksPath=/dev/null');

    const baseEnv = {
      PATH: '/usr/bin',
      GIT_DIR: '/evil',
      git_config_global: '/evil/config',
      GIT_EXEC_PATH: '/evil/exec',
    };
    const bundledEnv = buildIsolatedGitEnv({
      baseEnv,
      platform: 'darwin',
      source: 'bundled',
      execPathDir: '/opt/nano/runtime/git/bin',
    });
    expect(bundledEnv.PATH).toBe('/usr/bin');
    expect(bundledEnv.GIT_DIR).toBeUndefined();
    expect(bundledEnv.git_config_global).toBeUndefined();
    expect(bundledEnv.GIT_CONFIG_NOSYSTEM).toBe('1');
    expect(bundledEnv.GIT_ATTR_NOSYSTEM).toBe('1');
    expect(bundledEnv.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(bundledEnv.GIT_TERMINAL_PROMPT).toBe('0');
    expect(bundledEnv.GIT_EXEC_PATH).toBe('/opt/nano/runtime/git/bin');

    const systemEnv = buildIsolatedGitEnv({
      baseEnv,
      platform: 'win32',
      source: 'system',
      execPathDir: '/should-not-be-set',
    });
    expect(systemEnv.GIT_CONFIG_GLOBAL).toBe('NUL');
    expect(systemEnv.GIT_EXEC_PATH).toBeUndefined();
  });
});

describe('MemoryDocuments host-managed atomic commit and isolation', () => {
  it('commits raw bytes atomically despite hostile global git config and hooks, skips no-op commits, and accepts assistant retraction rationale', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-host-commit-'));
    tempDirs.push(dir);
    const hostileConfig = join(dir, 'hostile.gitconfig');
    await writeFile(
      hostileConfig,
      '[commit]\n\tgpgsign = true\n[core]\n\tautocrlf = true\n\thooksPath = /nonexistent-hooks\n[user]\n\tname =\n\temail =\n',
      'utf8',
    );
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = hostileConfig;
    try {
      const home = join(dir, 'agent-home');
      const docs = await MemoryDocuments.open(home, 'personal', createNodeDocumentFileSystem(home));
      try {
        // Install a failing local pre-commit hook that must never execute.
        if (process.platform !== 'win32') {
          const hookPath = join(docs.root, '.git/hooks/pre-commit');
          await mkdir(join(docs.root, '.git/hooks'), { recursive: true });
          await writeFile(hookPath, '#!/bin/sh\necho SHOULD_NOT_RUN >&2\nexit 1\n', 'utf8');
          await chmod(hookPath, 0o755);
        }

        // Write a CRLF page + hard anchor email and commit via host.
        await mkdir(join(docs.root, 'entities'), { recursive: true });
        await writeFile(join(docs.root, 'entities/alice.md'), '# Alice\r\n\r\nEmail: alice@example.com\r\n', 'utf8');
        await writeFile(
          join(docs.root, 'MEMORY.md'),
          '# Personal memory\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 当前重点事项\n\n- [Alice](entities/alice.md)\n',
          'utf8',
        );

        expect(await docs.repositoryIssues({ allowUncommitted: true })).toEqual([]);
        const before = await docs.versions();
        const committed = await docs.commitPendingChanges({ message: 'Consolidate Alice profile' });
        expect(committed.changed).toBe(true);
        expect(committed.paths).toEqual(['MEMORY.md', 'entities/alice.md']);
        expect(await docs.gitChanges()).toEqual([]);

        // Verify raw CRLF bytes survived untouched in Git object store.
        const storedBytes = execFileSync('git', ['show', 'HEAD:entities/alice.md'], {
          cwd: docs.root,
          encoding: 'utf8',
        });
        expect(storedBytes).toBe('# Alice\r\n\r\nEmail: alice@example.com\r\n');

        // Staged then reverted back to HEAD -> no empty commit created and index cleaned.
        const startHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: docs.root, encoding: 'utf8' }).trim();
        await writeFile(join(docs.root, 'entities/alice.md'), '# Temp edit\n', 'utf8');
        execFileSync('git', ['add', 'entities/alice.md'], { cwd: docs.root });
        await writeFile(join(docs.root, 'entities/alice.md'), '# Alice\r\n\r\nEmail: alice@example.com\r\n', 'utf8');
        const noop = await docs.commitPendingChanges({ message: 'Should not create empty commit' });
        expect(noop).toEqual({ changed: false, paths: [] });
        expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: docs.root, encoding: 'utf8' }).trim()).toBe(startHead);
        expect(await docs.gitChanges()).toEqual([]);

        // Hard-anchor removal fails without rationale, passes when extraCommitMessages supplies retraction rationale.
        await writeFile(join(docs.root, 'entities/alice.md'), '# Alice\n\nContact updated.\n', 'utf8');
        const withoutRationale = await docs.consolidationIssues(before, new Set(), startHead);
        expect(withoutRationale.some(issue => issue.path === 'entities/alice.md')).toBe(true);
        const withRationale = await docs.consolidationIssues(before, new Set(), startHead, {
          extraCommitMessages: '用户要求删除旧邮箱 alice@example.com（已停用）。',
        });
        expect(withRationale).toEqual([]);

        // Deleting a previously committed unsupported file (.gitignore) commits cleanly.
        await writeFile(join(docs.root, '.gitignore'), 'scratch.txt\n', 'utf8');
        execFileSync('git', ['add', '.gitignore'], { cwd: docs.root });
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-qm', 'seed unsupported'], { cwd: docs.root });
        await rm(join(docs.root, '.gitignore'));
        const cleanup = await docs.commitPendingChanges({ message: 'Remove unsupported file' });
        expect(cleanup.changed).toBe(true);
        expect(cleanup.paths).toContain('.gitignore');
        expect(await docs.gitChanges()).toEqual([]);
        expect(await readFile(join(docs.root, 'entities/alice.md'), 'utf8')).toContain('Contact updated.');
      } finally {
        await docs.close();
      }
    } finally {
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    }
  });
});
