import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CUA_DRIVER_VERSION,
  desktopStatus,
  ensureDesktopDriverRunning,
  evaluateWindowsDoctorOutput,
  extractBundledCuaDriverIfSeedPresent,
  resolveCuaDriverApp,
  setDesktopDriverHooksForTest,
} from '../src/computer/desktop-status.js';
import { DesktopBackend } from '../src/computer/desktop.js';
import { openMcp } from '../src/computer/mcp.js';

vi.mock('../src/computer/mcp.js', () => ({ openMcp: vi.fn() }));

const signal = new AbortController().signal;
const VALID_DOCTOR_JSON = JSON.stringify({
  ok: true,
  session_id: 1,
  probes: [
    { label: 'binary', status: 'ok', message: 'cua-driver 0.87.0 (x86_64-windows)' },
    { label: 'daemon', status: 'warn', message: 'daemon not running' },
    { label: 'uia', status: 'pass', message: 'uia helper ready' },
  ],
});

describe('bugfix-1244: Windows CUA fail-closed doctor, bundled fallback, and repair extraction', () => {
  const tempDirs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'CREWDEN_CUA_DRIVER_APP',
    'NANO_CUA_DRIVER_APP',
    'CREWDEN_CUA_DRIVER_PATH',
    'CREWDEN_SYSTEM_CUA_DRIVER_EXE',
    'CREWDEN_DESKTOP_HELPERS_DIR',
    'CREWDEN_DESKTOP_HOME',
    'CREWDEN_DESKTOP_SEED_ARCHIVES_DIR',
    'LOCALAPPDATA',
    'USERPROFILE',
  ];

  function captureEnv() {
    for (const key of envKeys) {
      if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    }
    delete process.env.CREWDEN_CUA_DRIVER_APP;
    delete process.env.NANO_CUA_DRIVER_APP;
    delete process.env.CREWDEN_CUA_DRIVER_PATH;
  }

  function makeTmp() {
    const dir = mkdtempSync(join(tmpdir(), 'bugfix-1244-cua-'));
    tempDirs.push(dir);
    return dir;
  }

  function writeCompleteDriver(dir: string, driverBytes = 'MZ-driver', uiaBytes = 'MZ-uia') {
    mkdirSync(dir, { recursive: true });
    const exe = join(dir, 'cua-driver.exe');
    const uia = join(dir, 'cua-driver-uia.exe');
    writeFileSync(exe, driverBytes);
    writeFileSync(uia, uiaBytes);
    return { exe, uia };
  }

  function createWindowsSeed(dir: string, driverBytes = 'MZ-good-087', uiaBytes = 'MZ-good-uia') {
    const srcDir = join(dir, 'src', 'cua-driver-rs-0.87.0-windows-x86_64-cli');
    writeCompleteDriver(srcDir, driverBytes, uiaBytes);
    const seedDir = join(dir, 'seed-archives');
    mkdirSync(seedDir, { recursive: true });
    const zipPath = join(seedDir, 'desktop-cua-driver-win32-x64.zip');
    const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pythonBin, [
      '-c',
      "import sys, zipfile, pathlib; root=pathlib.Path(sys.argv[1]); out=sys.argv[2]; z=zipfile.ZipFile(out,'w'); [z.write(p, p.relative_to(root).as_posix()) for p in root.rglob('*') if p.is_file()]; z.close()",
      join(dir, 'src'),
      zipPath,
    ]);
    const sha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
    writeFileSync(
      join(seedDir, 'desktop-cua-driver-win32-x64.json'),
      JSON.stringify({
        version: CUA_DRIVER_VERSION,
        archive: 'desktop-cua-driver-win32-x64.zip',
        sha256: sha,
        size: 128,
        app_name: 'Cua Driver',
      }),
    );
    return { seedDir, sha };
  }

  function unpackZipHook(file: string, args: readonly string[]) {
    if (process.platform === 'win32') {
      execFileSync(file, [...args]);
    } else {
      execFileSync('python3', ['-m', 'zipfile', '-e', args[1]!, args[3]!]);
    }
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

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

  it('fails closed on empty, invalid, non-JSON, empty-probe, warn-only, or ok:false doctor outputs', () => {
    const invalidOutputs = [
      '',
      '   ',
      '{}',
      JSON.stringify({ probes: [] }),
      JSON.stringify({ ok: false, probes: [] }),
      JSON.stringify({ ok: false, probes: [{ label: 'uia', status: 'ok' }] }),
      JSON.stringify({ probes: [{ label: 'daemon', status: 'warn', message: 'not running' }] }),
      '{"broken": ',
      'fatal: unhandled exception in cua-driver',
    ];
    for (const raw of invalidOutputs) {
      const status = evaluateWindowsDoctorOutput(raw, 'bundled', 'Cua Driver');
      expect(status.available, `expected fail-closed for: ${raw}`).toBe(false);
      expect(status.state, `expected start_failed for: ${raw}`).toBe('start_failed');
    }

    const valid = evaluateWindowsDoctorOutput(VALID_DOCTOR_JSON, 'bundled', 'Cua Driver');
    expect(valid).toMatchObject({ platform: 'win32', available: true, state: 'ready', install_source: 'bundled' });

    const s0Json = evaluateWindowsDoctorOutput(
      JSON.stringify({ session_id: 0, probes: [{ label: 'uia', status: 'ok' }] }),
      'system',
      'Cua Driver',
    );
    expect(s0Json.available).toBe(false);
    expect(s0Json.state).toBe('start_failed');
    expect(s0Json.message).toMatch(/session 0/i);

    const s0Text = evaluateWindowsDoctorOutput('error: running in Session 0', 'system', 'Cua Driver');
    expect(s0Text.available).toBe(false);
    expect(s0Text.state).toBe('start_failed');
    expect(s0Text.message).toMatch(/session 0/i);
  });

  it('ignores incomplete system driver without cua-driver-uia.exe and falls back to bundled', () => {
    captureEnv();
    const dir = makeTmp();
    const sysExe = join(dir, 'sys', 'cua-driver.exe');
    mkdirSync(join(dir, 'sys'), { recursive: true });
    writeFileSync(sysExe, 'MZ-old');
    const helpersDir = join(dir, 'helpers');
    const bundled = writeCompleteDriver(join(helpersDir, 'cua-driver'));

    process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = sysExe;
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;
    setDesktopDriverHooksForTest({ platform: 'win32' });

    const resolved = resolveCuaDriverApp();
    expect(resolved.installSource).toBe('bundled');
    expect(resolved.binaryPath).toBe(bundled.exe);
  });

  it('falls back from old system 0.38.0 to bundled 0.87.0 and spawns the verified bundled binary', async () => {
    captureEnv();
    const dir = makeTmp();
    const sys = writeCompleteDriver(join(dir, 'sys'), 'MZ-old-038', 'MZ-old-uia');
    const helpersDir = join(dir, 'helpers');
    const bundled = writeCompleteDriver(join(helpersDir, 'cua-driver'), 'MZ-087', 'MZ-087-uia');

    process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = sys.exe;
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;

    const probedCalls: Array<{ file: string; args: readonly string[] }> = [];
    setDesktopDriverHooksForTest({
      platform: 'win32',
      execFile: async (file, args) => {
        probedCalls.push({ file, args });
        if (file === sys.exe) {
          if (args[0] === '--version') return { stdout: 'cua-driver 0.38.0\n', stderr: '' };
          throw new Error("error: unexpected argument 'doctor' found");
        }
        if (file === bundled.exe && args[0] === 'doctor') {
          return { stdout: VALID_DOCTOR_JSON, stderr: '' };
        }
        throw new Error(`unexpected command: ${file} ${args.join(' ')}`);
      },
    });

    const status = await desktopStatus(signal);
    expect(status).toMatchObject({ platform: 'win32', available: true, state: 'ready', install_source: 'bundled' });
    // Must NEVER run --version shortcut to mark old system binary ready.
    expect(probedCalls.some((c) => c.args.includes('--version'))).toBe(false);

    vi.mocked(openMcp).mockResolvedValue({
      tools: new Set(['list_apps']),
      call: vi.fn(),
      callStructured: vi.fn(async () => ({ apps: [] })),
      callWithStructured: vi.fn(),
      close: vi.fn(async () => {}),
    } as Awaited<ReturnType<typeof openMcp>>);

    const backend = new DesktopBackend(undefined, { platform: 'win32' });
    const prepared = await backend.prepare('list_apps', {}, signal);
    await prepared.run(signal);
    expect(openMcp).toHaveBeenCalledWith(
      bundled.exe,
      ['mcp', '--legacy-mcp'],
      undefined,
      undefined,
      expect.objectContaining({ onClose: expect.any(Function) }),
    );
  });

  it('extracts bundled 0.87.0 on ensure when old system binary fails doctor, while preserving Session 0 errors', async () => {
    captureEnv();
    const dir = makeTmp();
    const sys = writeCompleteDriver(join(dir, 'sys'), 'MZ-old-038', 'MZ-old-uia');
    const helpersDir = join(dir, 'helpers');
    const { seedDir } = createWindowsSeed(dir);

    process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = sys.exe;
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;
    process.env.CREWDEN_DESKTOP_SEED_ARCHIVES_DIR = seedDir;

    let sessionZeroMode = false;
    setDesktopDriverHooksForTest({
      platform: 'win32',
      execFile: async (file, args) => {
        if (args[0] === '-xf') {
          unpackZipHook(file, args);
          return { stdout: '', stderr: '' };
        }
        if (file === sys.exe) {
          if (sessionZeroMode) {
            return {
              stdout: JSON.stringify({
                ok: true,
                probes: [
                  { label: 'binary', status: 'ok' },
                  { label: 'interactive session', status: 'warn', message: 'running in Session 0 (services)' },
                ],
              }),
              stderr: '',
            };
          }
          throw new Error("error: unexpected argument 'doctor' found");
        }
        return { stdout: VALID_DOCTOR_JSON, stderr: '' };
      },
    });

    // Session 0 on system must NOT be masked by falling back to bundled.
    sessionZeroMode = true;
    const s0 = await ensureDesktopDriverRunning(signal);
    expect(s0.recovered).toBe(false);
    expect(s0.status.available).toBe(false);
    expect(s0.status.install_source).toBe('system');
    expect(s0.status.message).toMatch(/session 0/i);

    // Non-Session-0 incompatibility on system -> extracts bundled 0.87.0 and recovers.
    sessionZeroMode = false;
    const recovered = await ensureDesktopDriverRunning(signal);
    expect(recovered.recovered).toBe(true);
    expect(recovered.status).toMatchObject({ platform: 'win32', available: true, state: 'ready', install_source: 'bundled' });
  });

  it('respects explicit CREWDEN_CUA_DRIVER_APP override instead of silently falling back to bundled', async () => {
    captureEnv();
    const dir = makeTmp();
    const pinned = writeCompleteDriver(join(dir, 'pinned'), 'MZ-pinned', 'MZ-pinned-uia');
    const helpersDir = join(dir, 'helpers');
    writeCompleteDriver(join(helpersDir, 'cua-driver'), 'MZ-087', 'MZ-087-uia');

    process.env.CREWDEN_CUA_DRIVER_APP = pinned.exe;
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;

    setDesktopDriverHooksForTest({
      platform: 'win32',
      execFile: async (file) => {
        if (file === pinned.exe) throw new Error("error: unexpected argument 'doctor' found");
        return { stdout: VALID_DOCTOR_JSON, stderr: '' };
      },
    });

    const status = await desktopStatus(signal);
    expect(status.available).toBe(false);
    expect(status.state).toBe('start_failed');
  });

  it('forces atomic re-extraction on repair when bundled cua-driver.exe is corrupted under matching archive sha', async () => {
    captureEnv();
    const dir = makeTmp();
    const helpersDir = join(dir, 'helpers');
    const { seedDir, sha } = createWindowsSeed(dir, 'MZ-healthy-087', 'MZ-healthy-uia');

    process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = join(dir, 'missing', 'cua-driver.exe');
    process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;
    process.env.CREWDEN_DESKTOP_SEED_ARCHIVES_DIR = seedDir;

    let extractCalls = 0;
    const bundledExe = join(helpersDir, 'cua-driver', 'cua-driver.exe');
    setDesktopDriverHooksForTest({
      platform: 'win32',
      execFile: async (file, args) => {
        if (args[0] === '-xf') {
          extractCalls += 1;
          unpackZipHook(file, args);
          return { stdout: '', stderr: '' };
        }
        const bytes = readFileSync(file, 'utf8');
        if (bytes !== 'MZ-healthy-087') {
          throw new Error('corrupted executable cannot start');
        }
        return { stdout: VALID_DOCTOR_JSON, stderr: '' };
      },
    });

    // Initial extraction populates per-file SHA-256 digests.
    const first = await extractBundledCuaDriverIfSeedPresent(signal);
    expect(first?.binaryPath).toBe(bundledExe);
    expect(extractCalls).toBe(1);
    const marker1 = JSON.parse(readFileSync(join(helpersDir, '.cua-driver-ready.json'), 'utf8'));
    expect(marker1.sha256).toBe(sha);
    expect(marker1.files['cua-driver.exe']).toBe(createHash('sha256').update('MZ-healthy-087').digest('hex'));
    expect(marker1.files['cua-driver-uia.exe']).toBe(createHash('sha256').update('MZ-healthy-uia').digest('hex'));

    // Intact files hit fast shortcut when force is false.
    await extractBundledCuaDriverIfSeedPresent(signal);
    expect(extractCalls).toBe(1);

    // Corrupt extracted binary while keeping matching archive sha marker.
    writeFileSync(bundledExe, 'CORRUPTED-GARBAGE');
    expect((await desktopStatus(signal)).state).toBe('start_failed');

    // Repair forces atomic re-extraction, restores bytes, rewrites marker, and probes ready.
    const repaired = await ensureDesktopDriverRunning(signal, { repair: true });
    expect(repaired.recovered).toBe(true);
    expect(repaired.status).toMatchObject({ platform: 'win32', available: true, state: 'ready', install_source: 'bundled' });
    expect(readFileSync(bundledExe, 'utf8')).toBe('MZ-healthy-087');
    expect(extractCalls).toBe(2);

    // Even without force, corruption is detected via per-file SHA-256 verification.
    writeFileSync(bundledExe, 'CORRUPTED-AGAIN');
    await extractBundledCuaDriverIfSeedPresent(signal);
    expect(readFileSync(bundledExe, 'utf8')).toBe('MZ-healthy-087');
    expect(extractCalls).toBe(3);
  });
});
