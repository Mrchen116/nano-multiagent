import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkMacDesktopNameRole,
  checkWindowsDesktopRole,
  setDesktopDriverHooksForTest,
} from '../src/computer/desktop-status.js';
import { DesktopBackend, validateSafeDesktopKey } from '../src/computer/desktop.js';
import { openMcp } from '../src/computer/mcp.js';

vi.mock('../src/computer/mcp.js', () => ({ openMcp: vi.fn() }));

const signal = new AbortController().signal;

describe('feat-1218: DesktopBackend 0.87.0 extended actions, safety boundaries, and Windows UWP/Electron handling', () => {
  const tempDirs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = ['CREWDEN_SYSTEM_CUA_DRIVER_EXE'];
  const call = vi.fn();
  const structured = vi.fn();
  const callWithStructured = vi.fn();
  const close = vi.fn(async () => {});

  function captureEnv() {
    for (const key of envKeys) {
      if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    }
  }

  function makeTmp() {
    const dir = mkdtempSync(join(tmpdir(), 'feat-1218-proto-'));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    callWithStructured.mockImplementation(async (tool: string, args: Record<string, unknown>, sig: AbortSignal) => {
      if (tool === 'get_window_state' && args.include_screenshot === true) {
        const image = { type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' };
        const st = args.include_accessibility_tree
          ? {
              snapshot_id: 's00000002b',
              since_status: 'no_change',
              elements: [],
            }
          : undefined;
        return { content: [image], structured: st };
      }
      const res = await structured(tool, args, sig);
      return { content: [{ type: 'text', text: JSON.stringify(res) }], structured: res };
    });
    vi.mocked(openMcp).mockResolvedValue({
      tools: new Set(['hover', 'run_steps', 'list_apps', 'list_windows', 'get_window_state', 'click', 'type_text', 'set_value', 'press_key']),
      call,
      callStructured: structured,
      callWithStructured,
      close,
    } as Awaited<ReturnType<typeof openMcp>>);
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

  it('enforces safe keys and rejects combined strings and OS hotkeys', () => {
    expect(validateSafeDesktopKey('enter')).toEqual({ key: 'return', modifiers: [], isNavigation: false });
    expect(validateSafeDesktopKey('c', ['ctrl'])).toEqual({ key: 'c', modifiers: ['ctrl'], isNavigation: false });
    expect(validateSafeDesktopKey('tab', ['shift'])).toEqual({ key: 'tab', modifiers: ['shift'], isNavigation: true });
    expect(() => validateSafeDesktopKey('alt+f4')).toThrow();
    expect(() => validateSafeDesktopKey('f4', ['alt'])).toThrow();
    expect(() => validateSafeDesktopKey('q', ['cmd'])).toThrow();
    expect(() => validateSafeDesktopKey('tab', ['alt'])).toThrow();
    expect(() => validateSafeDesktopKey('r', ['win'])).toThrow();
    expect(() => validateSafeDesktopKey('delete', ['ctrl', 'alt'])).toThrow();
  });

  it('blocks Windows browsers, terminals, IDEs, and bare ApplicationFrameHost.exe', () => {
    for (const bad of [
      { app: 'chrome.exe' },
      { app: 'msedge.exe' },
      { app: 'Microsoft.MicrosoftEdge.Stable_8wekyb3d8bbwe!App' },
      { app: 'WindowsTerminal.exe' },
      { app: 'powershell.exe' },
      { app: 'Code.exe' },
      { app: 'ApplicationFrameHost.exe' },
    ]) {
      expect(() => checkWindowsDesktopRole(bad)).toThrow();
    }
    expect(() =>
      checkWindowsDesktopRole({ app: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App', name: 'Calculator' }),
    ).not.toThrow();
    expect(() => checkWindowsDesktopRole({ app: 'notepad.exe', name: 'Notepad' })).not.toThrow();

    // macOS display-name launch_app must also block browsers, terminals, scripting apps, and IDEs.
    for (const macBad of ['Safari', 'Terminal', 'iTerm', 'iTerm2', 'Xcode', 'Script Editor', 'Google Chrome', 'VS Code']) {
      expect(() => checkMacDesktopNameRole(macBad)).toThrow();
    }
    expect(() => checkMacDesktopNameRole('Calculator')).not.toThrow();
    expect(() => checkMacDesktopNameRole('TextEdit')).not.toThrow();
  });

  it('launches --legacy-mcp, supports Windows multi-process/UWP, hover, pixel click, incremental snapshot, and run_steps', async () => {
    captureEnv();
    const dir = makeTmp();
    const sysExe = join(dir, 'cua-driver.exe');
    writeFileSync(sysExe, 'MZ');
    writeFileSync(join(dir, 'cua-driver-uia.exe'), 'MZ-uia');
    process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE = sysExe;

    setDesktopDriverHooksForTest({
      platform: 'win32',
      execFile: async () => ({ stdout: JSON.stringify({ session_id: 1, probes: [{ name: 'uia', status: 'ok' }] }), stderr: '' }),
    });

    call.mockImplementation(async (tool: string) => {
      if (tool === 'get_window_state') {
        return [{ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }];
      }
      return [{ type: 'text', text: `${tool}:ok` }];
    });

    let snapshotCallCount = 0;
    structured.mockImplementation(async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'list_apps') {
        return {
          apps: [
            { name: 'Notepad', bundle_id: 'C:\\Windows\\Notepad.exe', executable_path: 'C:\\Windows\\Notepad.exe', pid: 101, running: true, active: false },
            { name: 'Notepad Helper', executable_path: 'C:\\Windows\\Notepad.exe', pid: 102, running: true, active: false },
            { name: 'msedge.exe', bundle_id: null, launch_path: null, pid: 199, running: true, active: false },
            { name: 'Google Chrome', executable_path: 'C:\\Chrome\\chrome.exe', pid: 200, running: true, active: true },
            { name: 'ApplicationFrameHost', executable_path: 'C:\\Windows\\System32\\ApplicationFrameHost.exe', pid: 300, running: true, active: false },
          ],
        };
      }
      if (tool === 'list_windows') {
        return {
          windows: [
            { pid: 101, window_id: 5001, title: 'Notes.txt - Notepad', layer: 0, is_on_screen: true, z_index: 2 },
          ],
        };
      }
      if (tool === 'get_window_state') {
        snapshotCallCount += 1;
        if (snapshotCallCount === 1) {
          return {
            snapshot_id: 's00000001',
            elements: [
              { element_token: 's00000001:1', role: 'Edit', label: 'Editor' },
              { element_token: 's00000001:2', role: 'Button', label: 'Save' },
            ],
          };
        }
        if (snapshotCallCount === 2) {
          // Incremental diff: row 2 unchanged, only row 3 added under new snapshot_id s00000002.
          expect(args.since).toBe('latest');
          expect(args.tree_format).toBe('elements');
          return {
            snapshot_id: 's00000002',
            since_status: 'diff',
            elements: [{ element_token: 's00000002:3', role: 'Button', label: 'Confirm' }],
          };
        }
        if (snapshotCallCount === 3) {
          // Live 0.87.0 returns since_status: 'no_change' with elements: [] when unchanged!
          return {
            snapshot_id: 's00000002',
            since_status: 'no_change',
            elements: [],
          };
        }
        // Post-batch observation from run_steps calls get_window_state cleanly.
        expect(args.since).toBe('latest');
        expect(args.tree_format).toBe('elements');
        return {
          snapshot_id: 's00000003',
          since_status: 'diff',
          elements: [{ element_token: 's00000003:4', role: 'Button', label: 'Done' }],
        };
      }
      if (tool === 'run_steps') {
        expect(args.foreground_fallback).toBe(false);
        // cua-driver 0.87.0 forbids per-step `target` combined with top-level pid/window_id,
        // and its internal run_steps observe errors on returned_element_count.
        expect(args.observe).toBeUndefined();
        for (const step of args.steps as Array<{ args: Record<string, unknown> }>) {
          expect(step.args.target).toBeUndefined();
        }
        return {
          executed: 2,
          failed_step: null,
          ok: true,
        };
      }
      throw new Error(`Unexpected structured call: ${tool}`);
    });

    const backend = new DesktopBackend(dir, { platform: 'win32' });
    const appsRes = await (await backend.prepare('list_apps', {}, signal)).run(signal);
    const appsPayload = JSON.parse(appsRes[0]!.type === 'text' ? appsRes[0]!.text : '{}');
    expect(appsPayload.apps.map((a: { app: string }) => a.app)).toEqual(['notepad.exe', 'notepad.exe']);
    expect(openMcp).toHaveBeenCalledWith(
      sysExe,
      ['mcp', '--legacy-mcp'],
      undefined,
      undefined,
      expect.objectContaining({ onClose: expect.any(Function) }),
    );

    // launch_app rejects urls and browsers.
    await expect(backend.prepare('launch_app', { app: 'notepad.exe', urls: ['https://example.com'] }, signal)).rejects.toThrow();
    await expect(backend.prepare('launch_app', { app: 'msedge.exe' }, signal)).rejects.toThrow(/browser/i);

    // Bind multi-process Windows app window.
    await (await backend.prepare('bind', { app: 'notepad.exe', pid: 101, window_id: 5001 }, signal)).run(signal);

    // Full snapshot followed by incremental since:"latest" (diff + no_change) keeps unchanged row 2 valid under both s00000002:2 and prior s00000001:2 (upgraded transparently on the wire)!
    await (await backend.prepare('snapshot', {}, signal)).run(signal);
    await (await backend.prepare('snapshot', { since: 'latest' }, signal)).run(signal);
    await (await backend.prepare('snapshot', { since: 'latest' }, signal)).run(signal);
    const clickUnchanged = await backend.prepare('click', { element_token: 's00000002:2' }, signal);
    expect(clickUnchanged.access).toBe('review');
    expect(clickUnchanged.evidence).toContain('Save');
    const clickPriorToken = await backend.prepare('click', { element_token: 's00000001:2' }, signal);
    expect(clickPriorToken.evidence).toContain('Save');
    await clickPriorToken.run(signal);
    expect(call).toHaveBeenCalledWith(
      'click',
      expect.objectContaining({ element_token: 's00000002:2', delivery_mode: 'background' }),
      signal,
    );

    // Pixel actions require screenshot first.
    await expect(backend.prepare('click', { x: 10, y: 20 }, signal)).rejects.toThrow(/screenshot/i);
    await (await backend.prepare('screenshot', {}, signal)).run(signal);

    // move calls 0.87.0 `hover`.
    await (await backend.prepare('move', { x: 30, y: 40 }, signal)).run(signal);
    expect(call).toHaveBeenCalledWith(
      'hover',
      expect.objectContaining({ x: 30, y: 40, delivery_mode: 'background' }),
      signal,
    );

    // type with replace:true calls set_value and still accepts s00000002:1 after screenshot minted s00000002b!
    await (
      await backend.prepare('type', { element_token: 's00000002:1', text: 'hello', replace: true }, signal)
    ).run(signal);
    expect(call).toHaveBeenCalledWith(
      'set_value',
      expect.objectContaining({ pid: 101, element_token: 's00000002b:1', value: 'hello' }),
      signal,
    );

    // foreground click sets access:'foreground' and permits execution even if unrelated foreground changed.
    const fgClick = await backend.prepare(
      'click',
      { x: 15, y: 25, button: 'right', count: 1, delivery_mode: 'foreground' },
      signal,
    );
    expect(fgClick.access).toBe('foreground');
    await fgClick.run(signal);

    // run_steps rejects target overrides and updates bound refs from observe.
    await expect(
      backend.prepare('run_steps', { steps: [{ action: 'click', x: 1, y: 2, pid: 999 }] }, signal),
    ).rejects.toThrow();
    const batch = await backend.prepare(
      'run_steps',
      {
        steps: [
          { action: 'click', x: 10, y: 20 },
          { action: 'key', key: 'enter' },
        ],
        observe: true,
      },
      signal,
    );
    await batch.run(signal);
    // Newly observed row 4 from run_steps nested observation.state is immediately valid under s00000003.
    const clickAfterBatch = await backend.prepare('click', { element_token: 's00000003:4' }, signal);
    expect(clickAfterBatch.evidence).toContain('Done');

    // run_steps error must throw once without double-executing the batch!
    const callsBeforeErr = callWithStructured.mock.calls.length;
    callWithStructured.mockRejectedValueOnce(new Error('background_unavailable: occluded'));
    const errBatch = await backend.prepare('run_steps', { steps: [{ action: 'click', x: 10, y: 20 }] }, signal);
    await expect(errBatch.run(signal)).rejects.toThrow(/explicit confirmation.*foreground/i);
    expect(callWithStructured.mock.calls.length).toBe(callsBeforeErr + 1);
    expect(call).not.toHaveBeenCalledWith('run_steps', expect.anything(), expect.anything());

    // Switching unrelated foreground application (pid 200 -> pid 199) must NOT unbind background operations.
    let activePid = 199;
    const prevImpl = structured.getMockImplementation()!;
    structured.mockImplementation(async (tool: string, args: Record<string, unknown>, sig: AbortSignal) => {
      if (tool === 'list_apps') {
        return {
          apps: [
            { name: 'Notepad', bundle_id: 'C:\\Windows\\Notepad.exe', executable_path: 'C:\\Windows\\Notepad.exe', pid: 101, running: true, active: false },
            { name: 'msedge.exe', bundle_id: null, launch_path: null, pid: 199, running: true, active: activePid === 199 },
            { name: 'Google Chrome', executable_path: 'C:\\Chrome\\chrome.exe', pid: 200, running: true, active: activePid === 200 },
          ],
        };
      }
      return prevImpl(tool, args, sig);
    });
    const bgWhileUserSwitched = await backend.prepare('click', { x: 10, y: 20 }, signal);
    activePid = 200; // User switches to another unrelated app before input executes
    await expect(bgWhileUserSwitched.run(signal)).resolves.toBeDefined();

    // macOS display-name launch_app rejects Safari / Terminal / Xcode / Script Editor.
    const macBackend = new DesktopBackend(dir, { platform: 'darwin' });
    for (const badMacApp of ['Safari', 'Terminal', 'iTerm', 'Xcode', 'Script Editor']) {
      await expect(macBackend.prepare('launch_app', { app: badMacApp }, signal)).rejects.toThrow();
    }

    // background_unavailable, UWP pixel unavailable, and UIPI errors produce clear self-explanatory guidance.
    call.mockRejectedValueOnce(new Error('background_unavailable: occluded'));
    await expect((await backend.prepare('click', { x: 10, y: 20 }, signal)).run(signal)).rejects.toThrow(
      /explicit confirmation.*foreground/i,
    );
    call.mockRejectedValueOnce(new Error('UIA pixel click unavailable for pid 6932. retry this action with delivery_mode:"foreground".'));
    await expect((await backend.prepare('click', { x: 10, y: 20 }, signal)).run(signal)).rejects.toThrow(
      /explicit confirmation.*foreground/i,
    );
    call.mockRejectedValueOnce(new Error('background_uipi_blocked: higher-integrity'));
    await expect((await backend.prepare('click', { x: 10, y: 20 }, signal)).run(signal)).rejects.toThrow(
      /Administrator.*UIPI/i,
    );
  });
});
