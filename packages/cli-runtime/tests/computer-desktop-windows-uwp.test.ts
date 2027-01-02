import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDesktopDriverHooksForTest } from '../src/computer/desktop-status.js';
import { DesktopBackend } from '../src/computer/desktop.js';
import { openMcp } from '../src/computer/mcp.js';

vi.mock('../src/computer/mcp.js', () => ({ openMcp: vi.fn() }));

const signal = new AbortController().signal;

describe('feat-1218: Windows UWP launch/lookup, multi-window focus, and dirty-title resilience', () => {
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
    const dir = mkdtempSync(join(tmpdir(), 'feat-1218-uwp-'));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    vi.clearAllMocks();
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

  it('handles localized Windows UWP launch/list_apps/bind, multi-window ApplicationFrameHost/z_index=0, and Notepad dirty title', async () => {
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

    let notepadTitle = '无标题 - 记事本';
    callWithStructured.mockImplementation(async (tool: string, args: Record<string, unknown>, sig: AbortSignal) => {
      if (tool === 'launch_app' && args.aumid === 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App') {
        return {
          content: [{ type: 'text', text: 'Launched Calculator (pid 6932) [window_id: 7800852]' }],
          structured: {
            pid: 6932,
            app_pid: 10092,
            bundle_id: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
            windows: [{ window_id: 7800852, title: '计算器', layer: 0, is_on_screen: true, z_index: 0 }],
          },
        };
      }
      if (tool === 'get_window_state' && args.include_screenshot === true) {
        return {
          content: [{ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }],
          structured: { snapshot_id: 's00000002', since_status: 'no_change', elements: [] },
        };
      }
      const res = await structured(tool, args, sig);
      return { content: [{ type: 'text', text: JSON.stringify(res) }], structured: res };
    });

    structured.mockImplementation(async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'list_apps') {
        return {
          apps: [
            { name: 'ApplicationFrameHost.exe', bundle_id: null, launch_path: null, pid: 6932, running: true, active: true },
            {
              name: 'Windows 计算器',
              bundle_id: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe',
              kind: 'uwp',
              launch_path: 'shell:appsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
              pid: 0,
              running: false,
              active: false,
            },
            {
              name: 'Notepad',
              bundle_id: 'C:\\Windows\\system32\\notepad.exe',
              launch_path: 'C:\\Windows\\system32\\notepad.exe',
              pid: 67676,
              running: true,
              active: false,
            },
          ],
        };
      }
      if (tool === 'list_windows') {
        if (args.app === 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App') {
          return { windows: [] };
        }
        if (args.app === 'notepad') {
          return {
            windows: [
              { app_name: 'notepad.exe', pid: 67676, window_id: 2886498, title: notepadTitle, layer: 0, is_on_screen: true, z_index: 0 },
              { app_name: 'notepad.exe', pid: 67676, window_id: 2886499, title: 'Other.txt - 记事本', layer: 0, is_on_screen: true, z_index: 0 },
            ],
          };
        }
        return {
          windows: [
            { app_name: 'ApplicationFrameHost.exe', pid: 6932, window_id: 1444814, title: '计算器', layer: 0, is_on_screen: true, z_index: 17 },
            { app_name: 'ApplicationFrameHost.exe', pid: 6932, window_id: 7800852, title: '计算器', layer: 0, is_on_screen: true, z_index: 15 },
            { app_name: 'ApplicationFrameHost.exe', pid: 6932, window_id: 1050780, title: '设置', layer: 0, is_on_screen: false, z_index: 8 },
            { app_name: 'notepad.exe', pid: 67676, window_id: 2886498, title: notepadTitle, layer: 0, is_on_screen: true, z_index: 16 },
          ],
        };
      }
      if (tool === 'get_window_state') {
        return {
          snapshot_id: 's00000001',
          elements: [
            { element_token: 's00000001:30', role: 'Button', label: '二' },
            { element_token: 's00000001:10', role: 'Edit', label: '文本编辑器' },
          ],
        };
      }
      if (tool === 'run_steps') {
        return { executed: 1, failed_step: null, ok: true };
      }
      throw new Error(`Unexpected structured call: ${tool}`);
    });
    call.mockResolvedValue([{ type: 'text', text: 'ok' }]);

    const backend = new DesktopBackend(dir, { platform: 'win32' });

    // 1. list_apps surfaces running UWP Calculator via ApplicationFrameHost + shell:appsFolder AUMID.
    const appsRes = await (await backend.prepare('list_apps', {}, signal)).run(signal);
    const appsPayload = JSON.parse(appsRes[0]!.type === 'text' ? appsRes[0]!.text : '{}');
    expect(appsPayload.apps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          app: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
          pid: 6932,
          running: true,
          platform_id_kind: 'aumid',
        }),
      ]),
    );

    // 2. launch_app records the launched UWP window; immediate bind & background click/run_steps succeed
    // even while ApplicationFrameHost.exe is foreground and another Calculator window has higher z_index.
    await (await backend.prepare('launch_app', { app: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' }, signal)).run(signal);
    await (
      await backend.prepare(
        'bind',
        { app: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App', pid: 6932, window_id: 7800852 },
        signal,
      )
    ).run(signal);
    await (await backend.prepare('snapshot', {}, signal)).run(signal);
    await expect((await backend.prepare('click', { element_token: 's00000001:30' }, signal)).run(signal)).resolves.toBeDefined();
    await expect(
      (await backend.prepare('run_steps', { steps: [{ action: 'click', element_token: 's00000001:30' }] }, signal)).run(signal),
    ).resolves.toBeDefined();

    // 3. Windows Notepad dirty-title prefix `*` survives editing while real title changes still unbind.
    await (await backend.prepare('bind', { app: 'notepad.exe', pid: 67676, window_id: 2886498 }, signal)).run(signal);
    await (await backend.prepare('snapshot', {}, signal)).run(signal);
    notepadTitle = '*无标题 - 记事本';
    await expect(
      (await backend.prepare('type', { element_token: 's00000001:10', text: '1. 备份数据库' }, signal)).run(signal),
    ).resolves.toBeDefined();
    await expect((await backend.prepare('screenshot', {}, signal)).run(signal)).resolves.toBeDefined();

    notepadTitle = 'CompletelyDifferent.txt - 记事本';
    await expect((await backend.prepare('screenshot', {}, signal)).run(signal)).rejects.toThrow(/Window changed/i);
  });
});
