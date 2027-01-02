import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { DESKTOP_SHELL_PROTOCOL, type ReleaseManifest } from '@nano/product-contracts';
import {
  canonicalizePathForComparison,
  extractTarGz,
  isDirectEntrypoint,
  prepareDesktopUpdate,
  resolveWindowsSystemBinary,
} from '../src/update-worker.js';
import { windowsStopTimeoutMs } from '../src/windows-platform.js';
import { renderWindowsInstallerArguments } from '../../../scripts/render-windows-host-contract.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function createDesktopFixture() {
  const home = await mkdtemp(join(tmpdir(), 'desktop-integrity-'));
  const cache = join(home, 'cache');
  await mkdir(cache, { recursive: true });
  onTestFinished(async () => {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v2.1.0/';
  const meta = {
    version: '2.1.0',
    source_commit: 'd'.repeat(40),
    updater_protocol: 1,
    data_epoch: 1,
    shell_protocol: DESKTOP_SHELL_PROTOCOL['desktop-win32-x64'],
  } as const;
  async function archive(name: string, files: Record<string, string>) {
    const dir = join(home, name);
    for (const [rel, data] of Object.entries(files)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), data);
    }
    const tarFile = join(home, `${name}.tgz`);
    execFileSync('tar', ['-czf', tarFile, '-C', dir, '.']);
    const bytes = await readFile(tarFile);
    const sha256 = digest(bytes);
    const archiveName = `${name}.tgz`;
    await writeFile(join(cache, `${sha256}-${archiveName}`), bytes);
    return { name: archiveName, sha256, size: bytes.length, download_url: base + archiveName };
  }

  const layout = await readFile(new URL('../../../packaging/desktop/layout.mjs', import.meta.url), 'utf8');
  const runtime = await archive('runtime', {
    'layout.mjs': layout,
    'dependencies.json': '{}',
  });
  const app = await archive('app', {
    '.nano-release.json': JSON.stringify(meta),
    'workspaces.json': JSON.stringify({ 'node_modules/@nano/dsh-integration': 'packages/dsh-integration' }),
    // Match the shipped package boundary so a missing client cannot resolve via pnpm's NODE_PATH.
    'packages/dsh-integration/package.json': JSON.stringify({type: 'module', exports: {'./client': './lib/client.js'}}),
    'node_modules/@nano/channels/index.js': '',
    'packages/dsh-integration/lib/client.js': 'export const healthy = true;\n',
    'node_modules/@nano/personal-assistant/index.js': '',
    'node_modules/@deepseek-ai/dsh/package.json': '{}',
    'node_modules/@deepseek-ai/dsh-base/package.json': '{}',
    'node_modules/fastify/index.js': 'module.exports = {};',
    'node_modules/sharp/index.js': 'module.exports = () => ({ png: () => ({ toBuffer: async () => Buffer.alloc(8) }) });',
    'packages/cli-runtime/lib/WindowsJobRunner.exe': 'MZ',
    'ui/frontend/index.html': 'ok',
  });
  const bytes = Buffer.from(JSON.stringify({ ...meta, runtime, app }));
  const platform = 'desktop-win32-x64';
  const target: ReleaseManifest = {
    ...meta,
    platform,
    sha256: digest(bytes),
    size: bytes.length,
    package: `${platform}.json`,
    download_url: `${base}${platform}.json`,
    node_major: 24,
    pnpm_version: '11.7.0',
    installer: { size: 16, sha256: 'e'.repeat(64), download_url: `${base}Crewden-Desktop-Setup-x64.exe` },
  };
  await writeFile(join(cache, `descriptor-${target.sha256}.json`), bytes);
  return {
    home,
    versionRoot: join(home, 'versions', target.sha256),
    runtimeRoot: join(home, 'runtimes', runtime.sha256),
    oldEntry: join(home, 'versions/old/apps/node/lib/cli.js'),
    target,
  };
}

describe('update-worker Windows system binary, path canonicalization, and stop timeout', () => {
  it('resolves curl/tar via %SystemRoot% / %WINDIR% instead of hardcoded C:\\Windows', () => {
    expect(
      resolveWindowsSystemBinary('curl', {
        platform: 'win32',
        env: { SYSTEMROOT: 'D:\\WinOS' },
        exists: p => p === 'D:\\WinOS\\System32\\curl.exe',
      }),
    ).toBe('D:\\WinOS\\System32\\curl.exe');

    expect(
      resolveWindowsSystemBinary('tar', {
        platform: 'win32',
        env: { windir: 'E:\\Windows' },
        exists: p => p === 'E:\\Windows\\System32\\tar.exe',
      }),
    ).toBe('E:\\Windows\\System32\\tar.exe');

    expect(
      resolveWindowsSystemBinary('curl', {
        platform: 'win32',
        env: { SystemRoot: 'D:\\WinOS' },
        exists: () => false,
      }),
    ).toBe('curl.exe');

    expect(resolveWindowsSystemBinary('tar', { platform: 'darwin' })).toBe('tar');
  });

  it('canonicalizes Windows verbatim prefixes, case differences, and 8.3 short paths for entrypoint and config checks', () => {
    const canon = (raw: string) =>
      canonicalizePathForComparison(raw, {
        platform: 'win32',
        realpathFn: p =>
          p.includes('PROGRA~1')
            ? '\\\\?\\C:\\Program Files\\Crewden\\apps\\node\\lib\\update-worker.js'
            : p,
      });
    expect(canon('c:/PROGRA~1/Crewden/apps/node/lib/update-worker.js')).toBe(
      'c:\\program files\\crewden\\apps\\node\\lib\\update-worker.js',
    );
    expect(canon('\\\\?\\UNC\\Server\\Share\\config.yaml')).toBe('\\\\server\\share\\config.yaml');

    expect(
      isDirectEntrypoint(
        'file:///C:/Program%20Files/Crewden/apps/node/lib/update-worker.js',
        'c:\\PROGRA~1\\Crewden\\apps\\node\\lib\\update-worker.js',
        {
          platform: 'win32',
          realpathFn: p =>
            p.includes('PROGRA~1')
              ? 'C:\\Program Files\\Crewden\\apps\\node\\lib\\update-worker.js'
              : 'c:\\Program Files\\Crewden\\apps\\node\\lib\\update-worker.js',
        },
      ),
    ).toBe(true);
  });

  it('scales Windows host stop timeout above configured shutdown grace seconds', () => {
    expect(windowsStopTimeoutMs(2)).toBe(30_000);
    expect(windowsStopTimeoutMs(15)).toBe(40_000);
    expect(windowsStopTimeoutMs(60)).toBe(85_000);
    expect(windowsStopTimeoutMs(Number.NaN)).toBe(40_000);
  });

  it('generates Inno Setup host argument helpers with CommandLineToArgvW trailing-backslash escaping', () => {
    const iss = renderWindowsInstallerArguments();
    expect(iss).toContain('function QuoteWindowsHostArg(value: String): String;');
    expect(iss).toContain("Result := 'prepare-install' + ' ' + QuoteWindowsHostArg(directory);");
    expect(iss).toContain("Result := 'uninstall' + ' ' + QuoteWindowsHostArg(app) + ' ' + QuoteWindowsHostArg(desktopHome);");
  });
});

describe('prepareDesktopUpdate damaged .ready slot and runtime recovery', () => {
  it('detects and repairs a version slot whose .ready marker exists despite deleted assets or corrupted digest', async () => {
    const { versionRoot, target, oldEntry } = await createDesktopFixture();
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});

    // Case 1: required package file deleted while .ready still exists.
    const clientFile = join(versionRoot, 'packages/dsh-integration/lib/client.js');
    await rm(clientFile);
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    await access(clientFile);
    expect(await readFile(join(versionRoot, '.ready'), 'utf8')).toBe(`${target.sha256}\n`);

    // Case 2: .ready file truncated/corrupted.
    await writeFile(join(versionRoot, '.ready'), '0'.repeat(64));
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    expect(await readFile(join(versionRoot, '.ready'), 'utf8')).toBe(`${target.sha256}\n`);

    // Case 3: conflicting .release-manifest.json with .ready must still fail closed.
    await writeFile(
      join(versionRoot, '.release-manifest.json'),
      JSON.stringify({ ...target, sha256: 'f'.repeat(64) }),
    );
    await expect(prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {})).rejects.toThrow(
      'does not match the selected target',
    );
  }, 30_000);

  it('recovers an unready partial runtime directory, a dangling runtime symlink, and a damaged ready runtime', async () => {
    const { home, versionRoot, runtimeRoot, target, oldEntry } = await createDesktopFixture();

    // Case 1: partial unready runtime directory already occupies runtimeRoot.
    await mkdir(runtimeRoot, { recursive: true });
    await writeFile(join(runtimeRoot, 'partial.tmp'), 'leftover');
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    await access(join(runtimeRoot, '.ready'));
    await access(join(runtimeRoot, 'layout.mjs'));
    await expect(access(join(runtimeRoot, 'partial.tmp'))).rejects.toMatchObject({ code: 'ENOENT' });

    // Case 2: runtime slot marked .ready but layout.mjs was deleted, and version slot removed.
    await rm(versionRoot, { recursive: true, force: true });
    await rm(join(runtimeRoot, 'layout.mjs'));
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    await access(join(runtimeRoot, 'layout.mjs'));

    // Case 3: runtimeRoot is a dangling symlink (e.g. broken Windows junction).
    await rm(versionRoot, { recursive: true, force: true });
    await rm(runtimeRoot, { recursive: true, force: true });
    await symlink(join(home, 'nonexistent-backing-dir'), runtimeRoot, process.platform === 'win32' ? 'junction' : 'dir');
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    await access(join(runtimeRoot, '.ready'));
    await access(join(versionRoot, '.ready'));

    // Case 4: versionRoot is a dangling symlink (must be retired rather than failing publishDirectory).
    await rm(versionRoot, { recursive: true, force: true });
    await symlink(join(home, 'nonexistent-version-target'), versionRoot, process.platform === 'win32' ? 'junction' : 'dir');
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    await access(join(versionRoot, '.ready'));

    // Case 5: unready versionRoot with truncated/corrupt .release-manifest.json recovers cleanly.
    await rm(versionRoot, { recursive: true, force: true });
    await mkdir(versionRoot, { recursive: true });
    await writeFile(join(versionRoot, '.release-manifest.json'), '{truncated');
    await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
    await access(join(versionRoot, '.ready'));
    expect(await readFile(join(versionRoot, '.ready'), 'utf8')).toBe(`${target.sha256}\n`);
  }, 30_000);

  it('extractTarGz extracts archives with spaces and Chinese characters in both archive and destination paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tar-unicode-'));
    onTestFinished(async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const src = join(root, 'src');
    const archiveDir = join(root, '归档 目录 空间');
    const destDir = join(root, '解压 目标 目录 中文');
    await mkdir(join(src, 'sub'), { recursive: true });
    await mkdir(archiveDir, { recursive: true });
    await mkdir(destDir, { recursive: true });
    await writeFile(join(src, 'sub/hello.txt'), '你好 Crewden');

    // Pack using stdin/stdout streaming with ASCII cwd so fixture creation itself is Unicode-safe.
    const tgzBytes = execFileSync(resolveWindowsSystemBinary('tar'), ['-czf', '-', '.'], {
      cwd: src,
      windowsHide: true,
    });
    const archivePath = join(archiveDir, '更新 包 空间.tar.gz');
    await writeFile(archivePath, tgzBytes);

    await extractTarGz(archivePath, destDir);
    expect(await readFile(join(destDir, 'sub/hello.txt'), 'utf8')).toBe('你好 Crewden');
  }, 30_000);

  it('commits .desktop-active.json only after verify() succeeds during desktop OTA switch', async () => {
    const source = await readFile(new URL('../src/update-worker.ts', import.meta.url), 'utf8');
    const startIdx = source.indexOf("await cli(targetProcess, 'start');");
    const verifyIdx = source.indexOf('await verify(target, old.pid);');
    const commitIdx = source.indexOf("managed_by: 'crewden-desktop',\n            sha256: target.sha256");
    expect(startIdx).toBeGreaterThan(-1);
    expect(verifyIdx).toBeGreaterThan(startIdx);
    expect(commitIdx).toBeGreaterThan(verifyIdx);
  });
});
