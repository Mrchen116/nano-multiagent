import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HostComputerGateExecutor } from '../src/computer/computer-gate-executor.js';
import {
  CUA_DRIVER_VERSION,
  desktopStatus,
  ensureDesktopDriverRunning,
  extractBundledCuaDriverIfSeedPresent,
  resolveCuaDriverApp,
  setDesktopDriverHooksForTest,
} from '../src/computer/desktop-status.js';
import {
  assistantAskedForegroundConsent,
  isForegroundComputerCall,
  permitsForegroundTakeover,
} from '../src/computer/scope.js';
import { HostToolSecurityGate } from '../src/mcp/security-gate.js';

const signal = new AbortController().signal;

describe('feat-1218: desktop 0.87.0 protocol, Windows support, and foreground security gates', () => {
  const tempDirs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'CREWDEN_CUA_DRIVER_APP',
    'NANO_CUA_DRIVER_APP',
    'CREWDEN_SYSTEM_CUA_DRIVER_APP',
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
  }

  function makeTmp() {
    const dir = mkdtempSync(join(tmpdir(), 'feat-1218-test-'));
    tempDirs.push(dir);
    return dir;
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

  describe('Windows desktop-status resolution, doctor probe, and zip extraction', () => {
    it('resolves official 0.87.0 install.ps1 path and legacy trycua path before bundled helpers', () => {
      captureEnv();
      const dir = makeTmp();
      const localAppData = join(dir, 'LocalAppData');
      const officialExe = join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe');
      mkdirSync(join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin'), { recursive: true });
      writeFileSync(officialExe, 'MZ');
      writeFileSync(join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver-uia.exe'), 'MZ-uia');

      delete process.env.CREWDEN_CUA_DRIVER_APP;
      delete process.env.NANO_CUA_DRIVER_APP;
      delete process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE;
      process.env.LOCALAPPDATA = localAppData;
      process.env.USERPROFILE = join(dir, 'UserProfile');
      process.env.CREWDEN_DESKTOP_HELPERS_DIR = join(dir, 'helpers');

      setDesktopDriverHooksForTest({ platform: 'win32' });
      const resolved = resolveCuaDriverApp();
      expect(resolved.installSource).toBe('system');
      expect(resolved.binaryPath).toBe(officialExe);

      // Remove 0.87.0 path and verify legacy install.ps1 path is still discovered when complete.
      rmSync(officialExe);
      const legacyExe = join(localAppData, 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe');
      mkdirSync(join(localAppData, 'Programs', 'trycua', 'cua-driver-rs', 'bin'), { recursive: true });
      writeFileSync(legacyExe, 'MZ');
      writeFileSync(join(localAppData, 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver-uia.exe'), 'MZ-uia');
      const legacyResolved = resolveCuaDriverApp();
      expect(legacyResolved.installSource).toBe('system');
      expect(legacyResolved.binaryPath).toBe(legacyExe);
    });

    it('probes Windows readiness via doctor --json, ignoring non-fatal warn probes and rejecting Session 0 / fatal error probes', async () => {
      captureEnv();
      const dir = makeTmp();
      const sysExe = join(dir, 'sys', 'cua-driver.exe');
      mkdirSync(join(dir, 'sys'), { recursive: true });
      writeFileSync(sysExe, 'MZ');
      writeFileSync(join(dir, 'sys', 'cua-driver-uia.exe'), 'MZ-uia');

      delete process.env.CREWDEN_CUA_DRIVER_APP;
      delete process.env.NANO_CUA_DRIVER_APP;
      process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = sysExe;

      const execCalls: Array<{ file: string; args: readonly string[] }> = [];
      let doctorOutput = JSON.stringify({
        session_id: 1,
        probes: [
          { name: 'daemon', status: 'warn', message: 'daemon not running' },
          { name: 'path', status: 'warn', message: 'not on PATH' },
          { name: 'uia', status: 'ok' },
        ],
      });
      let launchCalls = 0;

      setDesktopDriverHooksForTest({
        platform: 'win32',
        execFile: async (file, args) => {
          execCalls.push({ file, args });
          return { stdout: doctorOutput, stderr: '' };
        },
        launchSilent: async () => {
          launchCalls += 1;
        },
      });

      const ready = await desktopStatus(signal);
      expect(ready).toMatchObject({
        platform: 'win32',
        available: true,
        state: 'ready',
        install_source: 'system',
      });
      expect(ready.accessibility).toBeUndefined();
      expect(ready.screen_recording).toBeUndefined();
      expect(execCalls[0]?.args).toEqual(['doctor', '--json']);

      // Ensure never spawns blocking `serve` on Windows.
      const ensured = await ensureDesktopDriverRunning(signal, { repair: true });
      expect(ensured.status.state).toBe('ready');
      expect(launchCalls).toBe(0);
      expect(execCalls.some((c) => c.args.includes('serve'))).toBe(false);

      // Session 0 must fail closed as start_failed even when real cua-driver 0.87.0 marks it status:"warn" with ok:true.
      doctorOutput = JSON.stringify({
        ok: true,
        probes: [
          { label: 'binary', status: 'ok', message: 'cua-driver 0.87.0 (x86_64-windows)' },
          {
            label: 'interactive session',
            status: 'warn',
            message: 'running in Session 0 (services); window-driving tools will return empty results',
          },
        ],
      });
      const s0 = await desktopStatus(signal);
      expect(s0.available).toBe(false);
      expect(s0.state).toBe('start_failed');
      expect(s0.message).toMatch(/session 0/i);
    });

    it('extracts bundled Windows zip verifying both cua-driver.exe and cua-driver-uia.exe with 0.87.0 marker', async () => {
      captureEnv();
      const dir = makeTmp();
      const srcDir = join(dir, 'src', 'cua-driver-rs-0.87.0-windows-x86_64-cli');
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(join(srcDir, 'cua-driver.exe'), 'MZ-driver');
      writeFileSync(join(srcDir, 'cua-driver-uia.exe'), 'MZ-uia');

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
          size: 100,
          app_name: 'Cua Driver',
        }),
      );

      const helpersDir = join(dir, 'helpers');
      delete process.env.CREWDEN_CUA_DRIVER_APP;
      delete process.env.NANO_CUA_DRIVER_APP;
      process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = join(dir, 'missing', 'cua-driver.exe');
      process.env.CREWDEN_DESKTOP_HELPERS_DIR = helpersDir;
      process.env.CREWDEN_DESKTOP_SEED_ARCHIVES_DIR = seedDir;

      setDesktopDriverHooksForTest({
        platform: 'win32',
        execFile: async (file, args) => {
          // On Windows invoke the real System32 tar.exe passed by desktop-status; on POSIX (GNU tar on Linux
          // cannot extract zip archives) validate the exact bsdtar arguments and unpack with python3 zipfile.
          if (process.platform === 'win32') {
            execFileSync(file, [...args]);
          } else {
            expect(args[0]).toBe('-xf');
            expect(args[2]).toBe('-C');
            execFileSync('python3', ['-m', 'zipfile', '-e', args[1]!, args[3]!]);
          }
          return { stdout: '', stderr: '' };
        },
      });

      const extracted = await extractBundledCuaDriverIfSeedPresent(signal);
      expect(extracted?.installSource).toBe('bundled');
      expect(existsSync(join(helpersDir, 'cua-driver', 'cua-driver.exe'))).toBe(true);
      expect(existsSync(join(helpersDir, 'cua-driver', 'cua-driver-uia.exe'))).toBe(true);
      const marker = JSON.parse(readFileSync(join(helpersDir, '.cua-driver-ready.json'), 'utf8'));
      expect(marker.version).toBe(CUA_DRIVER_VERSION);
      expect(marker.sha256).toBe(sha);
    });
  });

  describe('Foreground takeover gate across zero-LLM-API, LLM Gate, and owner consent matching', () => {
    it('recognizes explicit owner foreground consent, rejects questions/refusals, and supports short replies only after assistant asked', () => {
      expect(permitsForegroundTakeover('帮我整理一下记事本')).toBe(false);
      expect(permitsForegroundTakeover('可以，临时切到前台点一下')).toBe(true);
      expect(permitsForegroundTakeover('Yes, please bring the window to the front for this click.')).toBe(true);
      expect(permitsForegroundTakeover('可以切前台\n算了，不要切前台')).toBe(false);
      expect(permitsForegroundTakeover('allow foreground\nActually, do not bring it to front.')).toBe(false);

      // Must NOT false-positive on refusals, pre-consent warnings, or questions mentioning foreground!
      expect(
        permitsForegroundTakeover('不要私自切换 foreground。如果宿主提示需要切前台，请立即停下来征求我的同意。'),
      ).toBe(false);
      expect(permitsForegroundTakeover('为什么需要切前台？')).toBe(false);
      expect(permitsForegroundTakeover('Why did it ask for foreground delivery?')).toBe(false);
      expect(permitsForegroundTakeover('I prefer background, not foreground')).toBe(false);

      // Short natural confirmations ("可以" / "Yes, go ahead") require prior assistant foreground consent question.
      expect(permitsForegroundTakeover('帮我点一下计算器\n可以')).toBe(false);
      expect(permitsForegroundTakeover('帮我点一下计算器\n可以', { assistantAskedForeground: true })).toBe(true);
      expect(permitsForegroundTakeover('Click calculator\nYes, go ahead', { assistantAskedForeground: true })).toBe(true);
      expect(permitsForegroundTakeover('不要切前台\n可以', { assistantAskedForeground: true })).toBe(true);
      expect(permitsForegroundTakeover('可以\n不要切前台', { assistantAskedForeground: true })).toBe(false);

      expect(assistantAskedForegroundConsent('后台点击被拒绝，是否同意我临时切到前台完成这一步？')).toBe(true);
      expect(assistantAskedForegroundConsent('Background click failed. May I briefly bring the window to the front?')).toBe(true);
      expect(assistantAskedForegroundConsent('已在后台完成记事本输入，未切换前台。')).toBe(false);
    });

    it('detects foreground calls at top level and inside run_steps', () => {
      expect(isForegroundComputerCall('click', { delivery_mode: 'foreground' })).toBe(true);
      expect(isForegroundComputerCall('click', { delivery_mode: 'background' })).toBe(false);
      expect(
        isForegroundComputerCall('run_steps', {
          steps: [{ action: 'click', x: 1, y: 2, delivery_mode: 'foreground' }],
        }),
      ).toBe(true);
    });

    it('blocks foreground takeover on unattended turns even with unattendedFallback=allow and never flattens on zero-LLM-API nodes', async () => {
      const gate = new HostToolSecurityGate({
        isToolAllowed: () => true,
        requestHumanApproval: async () => 'allowed-once',
      });
      const unattendedAllow = {
        turnId: 't1',
        sessionId: 's1',
        conversationId: 'c1',
        inputSource: 'schedule' as const,
        route: 'unattended' as const,
        interactive: false,
        isExternalEvent: false,
        hasDirectOwnerRequest: false,
        unattendedFallback: 'allow' as const,
        ownerRequestRefs: new Set<string>(),
      };
      const decision = gate.evaluate(
        'computer_use',
        { surface: 'desktop', action: 'click', input: { x: 10, y: 20, delivery_mode: 'foreground' } },
        unattendedAllow,
      );
      expect(decision.allow).toBe(false);

      // Zero-LLM-API HostComputerGateExecutor must NOT flatten access:'foreground'.
      let executed = 0;
      const executorNoPrompt = new HostComputerGateExecutor({
        computer: {
          prepare: async () => ({
            access: 'foreground',
            evidence: '{"foreground_takeover":true}',
            run: async () => {
              executed += 1;
              return [{ type: 'text', text: 'ran' }];
            },
          }),
          execute: async () => [],
        },
        isToolAllowed: () => true,
        isGuardrailEnabled: () => false,
      });
      const interactiveTurn = {
        ...unattendedAllow,
        inputSource: 'im' as const,
        route: 'interactive' as const,
        interactive: true,
        hasDirectOwnerRequest: true,
      };
      await expect(
        executorNoPrompt.execute(
          { surface: 'desktop', action: 'click', input: { x: 10, y: 20, delivery_mode: 'foreground' } },
          { agentId: 'a1', sessionId: 's1', mode: 'global', personal: false, turn: interactiveTurn, isWorker: false },
          signal,
        ),
      ).rejects.toThrow(/foreground takeover requires explicit owner confirmation/i);
      expect(executed).toBe(0);

      // With explicit human approval callback, zero-LLM-API runs only when approved.
      const approvalCalls: string[] = [];
      const executorWithPrompt = new HostComputerGateExecutor({
        computer: {
          prepare: async () => ({
            access: 'foreground',
            evidence: '{"foreground_takeover":true}',
            run: async () => {
              executed += 1;
              return [{ type: 'text', text: 'ran' }];
            },
          }),
          execute: async () => [],
        },
        isToolAllowed: () => true,
        isGuardrailEnabled: () => false,
        requestHumanApproval: async (req) => {
          approvalCalls.push(req.summary);
          expect(req.requestReason).toMatch(/foreground/i);
          expect(req.input).toMatchObject({ surface: 'desktop', action: 'click', delivery_mode: 'foreground' });
          return { outcome: 'allowed-once' };
        },
      });
      const result = await executorWithPrompt.execute(
        { surface: 'desktop', action: 'click', input: { x: 10, y: 20, delivery_mode: 'foreground' } },
        { agentId: 'a1', sessionId: 's1', mode: 'single_thread', personal: false, turn: interactiveTurn, isWorker: false },
        signal,
      );
      expect(approvalCalls).toHaveLength(1);
      expect(executed).toBe(1);
      expect(result).toEqual([{ type: 'text', text: 'ran' }]);

      // Structured timeout and rejection with reason from feat-1208 also propagate cleanly on foreground takeover.
      const executorTimeout = new HostComputerGateExecutor({
        computer: {
          prepare: async () => ({
            access: 'foreground',
            evidence: '{"foreground_takeover":true}',
            run: async () => {
              executed += 1;
              return [{ type: 'text', text: 'ran' }];
            },
          }),
          execute: async () => [],
        },
        isToolAllowed: () => true,
        isGuardrailEnabled: () => false,
        requestHumanApproval: async () => ({ outcome: 'timed-out' }),
      });
      await expect(
        executorTimeout.execute(
          { surface: 'desktop', action: 'click', input: { x: 10, y: 20, delivery_mode: 'foreground' } },
          { agentId: 'a1', sessionId: 's1', mode: 'single_thread', personal: false, turn: interactiveTurn, isWorker: false },
          signal,
        ),
      ).rejects.toThrow(/\[host-security-gate:timed_out\]/);
      expect(executed).toBe(1);
    });
  });
});
