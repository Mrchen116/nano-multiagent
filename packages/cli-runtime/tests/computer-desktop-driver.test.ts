import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  desktopStatus,
  ensureDesktopDriverRunning,
  extractBundledCuaDriverIfSeedPresent,
  resolveCuaDriverApp,
  setDesktopDriverHooksForTest,
} from '../src/computer/desktop-status.js';

const describeDarwin = process.platform === 'darwin' ? describe : describe.skip;

describeDarwin('desktop-status bundled CuaDriver resolution & auto-start', () => {
  const tempDirs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'CREWDEN_CUA_DRIVER_APP',
    'NANO_CUA_DRIVER_APP',
    'CREWDEN_SYSTEM_CUA_DRIVER_APP',
    'CREWDEN_DESKTOP_HELPERS_DIR',
    'CREWDEN_DESKTOP_HOME',
    'CREWDEN_DESKTOP_SEED_ARCHIVES_DIR',
  ];

  function captureEnv() {
    for (const key of envKeys) {
      if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    }
  }

  function makeTmp() {
    const dir = mkdtempSync(join(tmpdir(), 'cua-driver-test-'));
    tempDirs.push(dir);
    return dir;
  }

  function createFakeApp(baseDir: string): string {
    const appDir = join(baseDir, 'CuaDriver.app');
    const macosDir = join(appDir, 'Contents/MacOS');
    mkdirSync(macosDir, { recursive: true });
    writeFileSync(join(macosDir, 'cua-driver'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
    return appDir;
  }

  afterEach(() => {
    setDesktopDriverHooksForTest();
    for (const key of envKeys) {
      if (key in savedEnv) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
        delete savedEnv[key];
      }
    }
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('prefers existing system /Applications/CuaDriver.app over bundled helper', () => {
    captureEnv();
    const dir = makeTmp();
    const sysApp = createFakeApp(join(dir, 'system'));
    const helpersDir = join(dir, 'helpers');
    createFakeApp(helpersDir);
    delete process.env.CREWDEN_CUA_DRIVER_APP;
    delete process.env.NANO_CUA_DRIVER_APP;
    process.env.CREWDEN_SYSTEM_CUA_DRIVER_APP = sysApp;
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;

    const resolved = resolveCuaDriverApp();
    expect(resolved.installSource).toBe('system');
    expect(resolved.appPath).toBe(sysApp);
  });

  it('extracts bundled seed archive on clean Mac and clears missing state', async () => {
    captureEnv();
    const dir = makeTmp();
    const srcDir = join(dir, 'src');
    createFakeApp(srcDir);
    const seedDir = join(dir, 'seed-archives');
    mkdirSync(seedDir, { recursive: true });
    const archivePath = join(seedDir, 'desktop-cua-driver-darwin-arm64.tar.gz');
    execFileSync('/usr/bin/tar', ['-czf', archivePath, '-C', srcDir, 'CuaDriver.app']);
    const sha = createHash('sha256').update(execFileSync('/bin/cat', [archivePath])).digest('hex');
    writeFileSync(
      join(seedDir, 'desktop-cua-driver-darwin-arm64.json'),
      JSON.stringify({
        version: '0.38.0',
        archive: 'desktop-cua-driver-darwin-arm64.tar.gz',
        sha256: sha,
        size: 100,
        bundle_id: 'com.trycua.driver',
        app_name: 'Cua Driver',
      }),
    );

    const helpersDir = join(dir, 'helpers');
    delete process.env.CREWDEN_CUA_DRIVER_APP;
    delete process.env.NANO_CUA_DRIVER_APP;
    process.env.CREWDEN_SYSTEM_CUA_DRIVER_APP = join(dir, 'missing-sys.app');
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;
    process.env.CREWDEN_DESKTOP_SEED_ARCHIVES_DIR = seedDir;

    expect(resolveCuaDriverApp().installSource).toBe('missing');
    const extracted = await extractBundledCuaDriverIfSeedPresent(AbortSignal.timeout(10_000));
    expect(extracted?.installSource).toBe('bundled');
    expect(existsSync(join(helpersDir, 'CuaDriver.app/Contents/MacOS/cua-driver'))).toBe(true);
    expect(resolveCuaDriverApp().installSource).toBe('bundled');
  });

  it('silently starts bundled driver and transitions from stopped to needs_permissions / ready', async () => {
    captureEnv();
    const dir = makeTmp();
    const helpersDir = join(dir, 'helpers');
    createFakeApp(helpersDir);
    delete process.env.CREWDEN_CUA_DRIVER_APP;
    delete process.env.NANO_CUA_DRIVER_APP;
    process.env.CREWDEN_SYSTEM_CUA_DRIVER_APP = join(dir, 'missing-sys.app');
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;

    let running = false;
    let launchCalls = 0;
    let stopCalls = 0;
    setDesktopDriverHooksForTest({
      execFile: async (_file, args) => {
        if (args[0] === 'stop') {
          stopCalls += 1;
          running = false;
          return { stdout: '', stderr: '' };
        }
        return {
          stdout: JSON.stringify(
            running
              ? { daemon_running: true, accessibility: true, screen_recording: false }
              : { daemon_running: false, status: 'unknown' },
          ),
          stderr: '',
        };
      },
      launchSilent: async () => {
        launchCalls += 1;
        running = true;
      },
      sleep: async () => {},
    });

    const before = await desktopStatus(AbortSignal.timeout(2000));
    expect(before.state).toBe('start_failed');
    expect(before.install_source).toBe('bundled');

    const ensured = await ensureDesktopDriverRunning(AbortSignal.timeout(2000));
    expect(launchCalls).toBe(1);
    expect(stopCalls).toBe(0);
    expect(ensured.recovered).toBe(true);
    expect(ensured.status.state).toBe('needs_permissions');
    expect(ensured.status.accessibility).toBe(true);
    expect(ensured.status.screen_recording).toBe(false);
    expect(ensured.status.app_name).toBe('Cua Driver');

    // Repair path calls `stop` before relaunching so LaunchServices applies `--args serve`.
    const repaired = await ensureDesktopDriverRunning(AbortSignal.timeout(2000), { repair: true });
    expect(stopCalls).toBe(1);
    expect(launchCalls).toBe(2);
    expect(repaired.recovered).toBe(true);
  });
});
