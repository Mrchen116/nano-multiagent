import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isProtectedCredentialTarget } from '../src/credentials/guard.js';
import { workspaceFileAllowed } from '../src/policy/file-approval.js';
import { approvalDefaults } from '../../product-contracts/src/approval.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function toWindowsShortPath(fullPath: string): string {
  return execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${fullPath}") do @echo %~sI`], {
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: true,
  }).trim();
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Windows 8.3 short-path hardening for CredentialGuard and CC file approval', () => {
  it.runIf(process.platform === 'win32')(
    'blocks 8.3 short paths targeting protected credential files and non-existent siblings',
    async () => {
      const root = await makeTempDir('nano-win83-cred-');
      const dshHome = join(root, '.nanoassistant');
      const workspace = join(root, 'workspace-long-name');
      await Promise.all([
        mkdir(dshHome, { recursive: true }),
        mkdir(workspace, { recursive: true }),
      ]);

      const credFile = join(dshHome, '.credentials.yaml');
      const channelKey = join(root, 'channel-credentials-v1.pem');
      const acpSecrets = join(root, 'acp-worker-secrets.json');
      const ordinaryFile = join(workspace, 'notes-long-name.txt');
      await Promise.all([
        writeFile(credFile, 'anthropic: {}\n', 'utf8'),
        writeFile(channelKey, 'key\n', 'utf8'),
        writeFile(acpSecrets, '{"version":1,"workers":{}}\n', 'utf8'),
        writeFile(ordinaryFile, 'hello\n', 'utf8'),
      ]);

      const shortCred = toWindowsShortPath(credFile);
      const shortDshHome = toWindowsShortPath(dshHome);
      const shortChannelKey = toWindowsShortPath(channelKey);
      const shortAcpSecrets = toWindowsShortPath(acpSecrets);
      const shortOrdinary = toWindowsShortPath(ordinaryFile);

      expect(existsSync(shortCred)).toBe(true);
      expect(shortCred.toLowerCase()).not.toBe(credFile.toLowerCase());

      const guardOpts = {
        nodeDshHome: dshHome,
        channelKeyPath: channelKey,
        acpWorkerSecretsPath: acpSecrets,
      };
      expect(isProtectedCredentialTarget(shortCred, workspace, guardOpts)).toMatch(/\.credentials\.yaml/);
      expect(
        isProtectedCredentialTarget(join(shortDshHome, '.credentials.yaml.tmp'), workspace, guardOpts),
      ).toMatch(/\.credentials\.yaml/);
      expect(isProtectedCredentialTarget(shortChannelKey, workspace, guardOpts)).toMatch(
        /channel-credentials-v1\.pem/,
      );
      expect(isProtectedCredentialTarget(shortAcpSecrets, workspace, guardOpts)).toMatch(
        /acp-worker-secrets\.json/,
      );
      expect(isProtectedCredentialTarget(shortOrdinary, workspace, guardOpts)).toBeUndefined();
    },
  );

  it.runIf(process.platform === 'win32')(
    'blocks 8.3 short paths targeting protected dotfiles and directories in CC workspaceFileAllowed',
    async () => {
      const root = await makeTempDir('nano-win83-cc-');
      const workspace = join(root, 'workspace-long-name');
      const vscodeDir = join(workspace, '.vscode');
      const srcDir = join(workspace, 'src');
      await Promise.all([
        mkdir(vscodeDir, { recursive: true }),
        mkdir(srcDir, { recursive: true }),
      ]);

      const gitconfig = join(workspace, '.gitconfig');
      const agentsBackup = join(workspace, 'AGENTS.md.bak');
      const claudeMd = join(workspace, 'CLAUDE.md');
      const vscodeSettings = join(vscodeDir, 'settings.json');
      const ordinaryFile = join(srcDir, 'index.ts');
      await Promise.all([
        writeFile(gitconfig, '[core]\n', 'utf8'),
        writeFile(agentsBackup, 'rules\n', 'utf8'),
        writeFile(claudeMd, 'rules\n', 'utf8'),
        writeFile(vscodeSettings, '{}\n', 'utf8'),
        writeFile(ordinaryFile, 'export const ok = true;\n', 'utf8'),
      ]);

      const shortWorkspace = toWindowsShortPath(workspace);
      const shortGitconfig = toWindowsShortPath(gitconfig);
      const shortAgentsBackup = toWindowsShortPath(agentsBackup);
      const shortVscodeDir = toWindowsShortPath(vscodeDir);

      expect(existsSync(shortGitconfig)).toBe(true);
      expect(shortGitconfig.toLowerCase()).not.toBe(gitconfig.toLowerCase());

      const ccPolicy = { ...approvalDefaults, rules: 'cc' as const, enabled: true, globalRoot: root };
      expect(
        await workspaceFileAllowed(workspace, 'edit', { file_path: basename(shortGitconfig) }, ccPolicy),
      ).toBe(false);
      expect(
        await workspaceFileAllowed(workspace, 'write', { file_path: basename(shortAgentsBackup) }, ccPolicy),
      ).toBe(false);
      expect(
        await workspaceFileAllowed(
          workspace,
          'write',
          { file_path: join(basename(shortVscodeDir), 'settings.json') },
          ccPolicy,
        ),
      ).toBe(false);
      expect(
        await workspaceFileAllowed(shortWorkspace, 'edit', { file_path: 'CLAUDE.md' }, ccPolicy),
      ).toBe(false);
      expect(
        await workspaceFileAllowed(shortWorkspace, 'write', { file_path: shortGitconfig }, ccPolicy),
      ).toBe(false);

      // Ordinary files remain allowed under both long and 8.3 workspace spellings.
      expect(await workspaceFileAllowed(workspace, 'edit', { file_path: 'src\\index.ts' }, ccPolicy)).toBe(true);
      expect(await workspaceFileAllowed(shortWorkspace, 'edit', { file_path: 'src\\index.ts' }, ccPolicy)).toBe(true);
    },
  );
});
