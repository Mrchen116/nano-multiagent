import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserBackend } from '../src/computer/browser.js';
import { checkDesktopRole } from '../src/computer/desktop-status.js';
import { HostComputerService } from '../src/computer/host-computer-executor.js';
import { openMcp, type McpClient, type OpenMcpOptions } from '../src/computer/mcp.js';
import { isMcpTransportClosedError } from '../src/computer/mcp-lifecycle.js';

const { mockPairing, mockSeatDirs } = vi.hoisted(() => ({
  mockPairing: {
    current: undefined as { id: string; profile: string; token: string } | undefined,
  },
  mockSeatDirs: [] as string[],
}));

vi.mock('../src/computer/desktop-status.js', async (original) => ({
  ...(await original<typeof import('../src/computer/desktop-status.js')>()),
  resolveCuaDriverApp: () => ({
    appPath: '/fixture/CuaDriver.app',
    binaryPath: '/fixture/cua-driver',
    installSource: 'bundled' as const,
  }),
  desktopStatus: async () => ({
    platform: 'darwin' as const,
    available: true,
    state: 'ready' as const,
    accessibility: true,
    screen_recording: true,
  }),
  verifyDesktopApp: async (bundle: string) => checkDesktopRole({ CFBundleIdentifier: bundle }),
}));

vi.mock('../src/computer/browser-connection.js', async (original) => ({
  ...(await original<typeof import('../src/computer/browser-connection.js')>()),
  chromeExecutable: vi.fn(async () => '/fixture/chrome'),
  dailyPrerequisites: vi.fn(async () => '/fixture/chrome'),
  pairing: vi.fn(async () => mockPairing.current),
  requiresRepair: vi.fn(async () => false),
  recordCheck: vi.fn(async () => {}),
  seatDirectory: vi.fn(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-seat-recovery-'));
    mockSeatDirs.push(dir);
    return dir;
  }),
}));

vi.mock('../src/computer/mcp.js', () => ({ openMcp: vi.fn() }));

const signal = new AbortController().signal;

function closedTransportError(code: 'CONNECTION_CLOSED' | 'NOT_CONNECTED' = 'CONNECTION_CLOSED') {
  return Object.assign(new Error(`MCP transport ${code}`), { code });
}

describe('bugfix-1243: computer-use MCP transport crash recovery', () => {
  const tempRoots: string[] = [];

  async function makeCwd() {
    const dir = await mkdtemp(join(tmpdir(), 'nano-mcp-recovery-cwd-'));
    tempRoots.push(dir);
    return dir;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockPairing.current = undefined;
    mockSeatDirs.length = 0;
  });

  afterEach(async () => {
    while (mockSeatDirs.length) {
      await rm(mockSeatDirs.pop()!, { recursive: true, force: true });
    }
    while (tempRoots.length) {
      await rm(tempRoots.pop()!, { recursive: true, force: true });
    }
  });

  it('real openMcp tracks transport death via isClosed() and fires onClose once when stdio server exits', async () => {
    const actualMcp = await vi.importActual<typeof import('../src/computer/mcp.js')>('../src/computer/mcp.js');
    const serverScript = [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      "const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');",
      'rl.on("line", (line) => {',
      '  if (!line.trim()) return;',
      '  const msg = JSON.parse(line);',
      '  if (msg.method === "initialize") {',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } });',
      '  } else if (msg.method === "tools/list") {',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", inputSchema: { type: "object" } }, { name: "crash", inputSchema: { type: "object" } }] } });',
      '  } else if (msg.method === "tools/call") {',
      '    if (msg.params?.name === "crash") process.exit(1);',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "pong" }] } });',
      '  }',
      '});',
    ].join('\n');

    const onClose = vi.fn();
    const client = await actualMcp.openMcp(process.execPath, ['-e', serverScript], undefined, undefined, { onClose });
    try {
      expect(client.isClosed()).toBe(false);
      expect(await client.call('ping', {}, AbortSignal.timeout(5000))).toEqual([{ type: 'text', text: 'pong' }]);
      await expect(client.call('crash', {}, AbortSignal.timeout(5000))).rejects.toThrow();
      await vi.waitFor(() => {
        expect(client.isClosed()).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);
      });
      await expect(client.call('ping', {}, AbortSignal.timeout(5000))).rejects.toThrow();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      await client.close();
      expect(client.isClosed()).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    }
    expect(isMcpTransportClosedError(closedTransportError('NOT_CONNECTED'))).toBe(true);
    expect(isMcpTransportClosedError(new Error('Normal tool refusal'))).toBe(false);
  });

  it('DesktopBackend invalidates dead connection and bound state on crash without replaying click, then reconnects on singleton HostComputerService', async () => {
    const isWin = process.platform === 'win32';
    const app = isWin ? 'notepad.exe' : 'com.example.Notes';
    const token = 's00000001:1';
    const onCloses: Array<() => void> = [];
    const closeSpies: Array<ReturnType<typeof vi.fn>> = [];
    const clickSpies: Array<ReturnType<typeof vi.fn>> = [];
    let connCount = 0;

    vi.mocked(openMcp).mockImplementation(async (_cmd, _args, _env, _cwd, options?: OpenMcpOptions) => {
      const idx = ++connCount;
      let closed = false;
      const closeSpy = vi.fn(async () => {
        closed = true;
      });
      closeSpies.push(closeSpy);
      const clickSpy = vi.fn(async () => {
        if (idx === 1) throw closedTransportError('CONNECTION_CLOSED');
        return [{ type: 'text' as const, text: 'clicked' }];
      });
      clickSpies.push(clickSpy);
      onCloses.push(() => {
        closed = true;
        options?.onClose?.();
      });

      const structured = vi.fn(async (name: string) => {
        if (name === 'check_permissions') return { accessibility: true, screen_recording: true };
        if (name === 'list_apps') {
          return {
            apps: [
              isWin
                ? { executable_path: 'C:\\Windows\\System32\\notepad.exe', name: 'Notepad', pid: 42, running: true, active: false }
                : { bundle_id: app, name: 'Notes', pid: 42, running: true, active: false },
            ],
          };
        }
        if (name === 'list_windows') {
          return {
            windows: [
              {
                pid: 42,
                window_id: 77,
                title: 'Doc',
                layer: 0,
                is_on_screen: true,
                z_index: 1,
                ...(isWin ? { executable_path: 'C:\\Windows\\System32\\notepad.exe', app: 'notepad.exe' } : {}),
              },
            ],
          };
        }
        if (name === 'get_window_state') {
          return { snapshot_id: 's00000001', elements: [{ role: 'AXButton', label: 'Save', element_token: token }] };
        }
        throw new Error(name);
      });

      return {
        tools: new Set(['list_apps', 'list_windows', 'get_window_state', 'click']),
        isClosed: () => closed,
        call: clickSpy,
        callStructured: structured,
        callWithStructured: vi.fn(),
        close: closeSpy,
      } as unknown as McpClient;
    });

    const service = new HostComputerService();
    const firstApps = await service.execute({ surface: 'desktop', action: 'list_apps' }, signal);
    expect(JSON.stringify(firstApps)).toContain(app);
    await service.execute({ surface: 'desktop', action: 'bind', input: { app, pid: 42, window_id: 77 } }, signal);
    await service.execute({ surface: 'desktop', action: 'snapshot' }, signal);

    // Mid-action transport death surfaces error, does NOT replay click, and invalidates bound + connection.
    await expect(
      service.execute({ surface: 'desktop', action: 'click', input: { element_token: token } }, signal),
    ).rejects.toThrow(/CONNECTION_CLOSED/i);
    expect(clickSpies[0]).toHaveBeenCalledTimes(1);
    expect(openMcp).toHaveBeenCalledTimes(1);
    expect(closeSpies[0]).toHaveBeenCalledTimes(1);

    // Bound window was cleared so snapshot cannot silently reuse stale refs.
    await expect(service.prepare({ surface: 'desktop', action: 'snapshot' }, signal)).rejects.toThrow(/bind/i);

    // Next list_apps transparently spawns connection #2 on the same singleton HostComputerService.
    const secondApps = await service.execute({ surface: 'desktop', action: 'list_apps' }, signal);
    expect(JSON.stringify(secondApps)).toContain(app);
    expect(openMcp).toHaveBeenCalledTimes(2);

    // Late duplicate onClose from connection #1 must NOT invalidate connection #2.
    onCloses[0]!();
    await service.execute({ surface: 'desktop', action: 'list_apps' }, signal);
    expect(openMcp).toHaveBeenCalledTimes(2);

    // Idle onClose from connection #2 invalidates it so connection #3 is spawned next.
    onCloses[1]!();
    await service.execute({ surface: 'desktop', action: 'list_apps' }, signal);
    expect(openMcp).toHaveBeenCalledTimes(3);
    await service.close();
  });

  function mockBrowserOpenMcp() {
    const onCloses: Array<() => void> = [];
    const closeSpies: Array<ReturnType<typeof vi.fn>> = [];
    const failNextOn: boolean[] = [];
    let openCount = 0;

    vi.mocked(openMcp).mockImplementation(async (_cmd, args, _env, _cwd, mcpOpts?: OpenMcpOptions) => {
      const idx = ++openCount;
      const slot = idx - 1;
      failNextOn[slot] = false;
      const outDirIdx = args.indexOf('--output-dir');
      const seatDir = outDirIdx >= 0 ? args[outDirIdx + 1]! : '';
      let currentUrl = 'about:blank';
      let revision = 0;
      let closed = false;
      const tabId = `tab-${idx}`;

      const writeTabs = async () => {
        await writeFile(join(seatDir, 'tabs.json'), JSON.stringify([{ id: tabId, revision, url: currentUrl }]));
      };
      await writeTabs();

      const closeSpy = vi.fn(async () => {
        closed = true;
      });
      closeSpies.push(closeSpy);
      onCloses.push(() => {
        closed = true;
        mcpOpts?.onClose?.();
      });

      const call = vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (closed || failNextOn[slot]) {
          closed = true;
          throw closedTransportError('NOT_CONNECTED');
        }
        if (name === 'browser_tabs' && input.action === 'list') {
          return [
            {
              type: 'text' as const,
              text: JSON.stringify({ result: `- 0: (current) [Fixture](${currentUrl})` }),
            },
          ];
        }
        if (name === 'browser_navigate') {
          currentUrl = String(input.url);
          revision += 1;
          await writeTabs();
          return [{ type: 'text' as const, text: 'navigated' }];
        }
        if (name === 'browser_tabs' && input.action === 'close') {
          return [{ type: 'text' as const, text: 'closed' }];
        }
        return [{ type: 'text' as const, text: JSON.stringify({ snapshot: [] }) }];
      });

      return {
        tools: new Set(['browser_tabs', 'browser_navigate', 'browser_snapshot']),
        isClosed: () => closed,
        call,
        callStructured: vi.fn(),
        callWithStructured: vi.fn(),
        close: closeSpy,
      } as unknown as McpClient;
    });

    return { onCloses, closeSpies, failNextOn };
  }

  it('BrowserBackend reports unopened on transport crash, cleans up old seat dir, and reopens cleanly', async () => {
    const cwd = await makeCwd();
    const { onCloses, closeSpies } = mockBrowserOpenMcp();
    const backend = new BrowserBackend(cwd);

    await (await backend.prepare('open', { mode: 'isolated', url: 'https://example.com/' }, signal)).run(signal);
    expect(openMcp).toHaveBeenCalledTimes(1);
    const firstDir = mockSeatDirs[0]!;
    expect(existsSync(firstDir)).toBe(true);

    // Transport dies unexpectedly while idle.
    onCloses[0]!();
    const statusParts = await (await backend.prepare('status', {}, signal)).run(signal);
    expect(JSON.parse((statusParts[0] as { text: string }).text)).toMatchObject({ seat: 'unopened' });

    // Opening a new seat succeeds (no stale "already has a browser seat") and cleans up the old seat.
    await (await backend.prepare('open', { mode: 'isolated', url: 'https://example.org/' }, signal)).run(signal);
    expect(openMcp).toHaveBeenCalledTimes(2);
    expect(closeSpies[0]).toHaveBeenCalledTimes(1);
    expect(existsSync(firstDir)).toBe(false);

    await backend.close();
  });

  it('BrowserBackend close_tab on dead transport cleans up instead of trapping the seat', async () => {
    const cwd = await makeCwd();
    const { failNextOn } = mockBrowserOpenMcp();
    const backend = new BrowserBackend(cwd);

    await (await backend.prepare('open', { mode: 'isolated', url: 'https://example.com/' }, signal)).run(signal);
    const firstDir = mockSeatDirs[0]!;

    // Transport fails with NOT_CONNECTED during close_tab prepare -> returns clean release action.
    failNextOn[0] = true;
    const closeAction = await backend.prepare('close_tab', {}, signal);
    const res = await closeAction.run(signal);
    expect((res[0] as { text: string }).text).toMatch(/released/i);
    expect(existsSync(firstDir)).toBe(false);

    const statusParts = await (await backend.prepare('status', {}, signal)).run(signal);
    expect(JSON.parse((statusParts[0] as { text: string }).text)).toMatchObject({ seat: 'unopened' });

    // Subsequent open works cleanly.
    await (await backend.prepare('open', { mode: 'isolated', url: 'https://example.org/' }, signal)).run(signal);
    expect(openMcp).toHaveBeenCalledTimes(2);
    await backend.close();
  });

  it('BrowserBackend pairing change releases the seat without permanently closing the singleton backend', async () => {
    const cwd = await makeCwd();
    mockBrowserOpenMcp();
    mockPairing.current = { id: 'pair-1', profile: 'Default', token: 'token_12345678901234567890' };
    const service = new HostComputerService(() => cwd);

    await service.execute({ surface: 'browser', action: 'open', input: { mode: 'daily', url: 'https://example.com/' } }, signal);
    const connectedStatus = JSON.parse(
      ((await service.execute({ surface: 'browser', action: 'status' }, signal))[0] as { text: string }).text,
    );
    expect(connectedStatus.seat).toBe('daily');
    if (['darwin', 'win32'].includes(process.platform)) {
      expect(connectedStatus.daily).toBe('connected');
    }

    // Pairing rotates while daily seat is open.
    mockPairing.current = { id: 'pair-2', profile: 'Default', token: 'token_98765432109876543210' };
    await expect(service.execute({ surface: 'browser', action: 'tabs' }, signal)).rejects.toThrow(
      /Daily Chrome pairing changed/i,
    );

    // Singleton BrowserBackend must remain reusable (not permanently closed).
    const afterStatus = JSON.parse(
      ((await service.execute({ surface: 'browser', action: 'status' }, signal))[0] as { text: string }).text,
    );
    expect(afterStatus.seat).toBe('unopened');
    if (['darwin', 'win32'].includes(process.platform)) {
      expect(afterStatus.daily).toBe('paired; verified on open');
    }

    await service.execute({ surface: 'browser', action: 'open', input: { mode: 'daily', url: 'https://example.org/' } }, signal);
    expect(openMcp).toHaveBeenCalledTimes(2);
    await service.close();
  });
});
