import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ComputerBackend, PreparedAction } from './backend.js';
import { prepareRunStepsAction, prepareSingleWindowAction } from './desktop-actions.js';
import {
  type BoundWindow,
  type DesktopMcpClient,
  type NavigationLease,
  type RawWindow,
  type WindowTarget,
  appsResponseSchema,
  descriptionsForPlatform,
  id,
  macAppId,
  noArgs,
  normalizeComparableTitle,
  normalizeWindowsAppId,
  text,
  updateBoundRefsFromState,
  validateSafeDesktopKey,
  winAppId,
  windowsExeOrNameMatches,
  windowsResponseSchema,
} from './desktop-protocol.js';
import {
  checkDesktopRole,
  checkMacDesktopNameRole,
  checkWindowsDesktopRole,
  desktopStatus,
  ensureDesktopDriverRunning,
  getLastVerifiedCuaDriver,
  isSupportedDesktopPlatform,
  resolveCuaDriverApp,
  verifyDesktopApp,
} from './desktop-status.js';
import { openMcp } from './mcp.js';
import { isMcpClientClosed, isMcpTransportClosedError } from './mcp-lifecycle.js';

export { validateSafeDesktopKey };

export interface DesktopBackendOptions {
  platform?: NodeJS.Platform;
}

/** The host owns the MCP connection and all target identities for one task. */
export class DesktopBackend implements ComputerBackend {
  private connection?: Promise<DesktopMcpClient>;
  private activeClient?: DesktopMcpClient;
  private connectionEpoch = 0;
  private stopped = false;
  private bound?: BoundWindow;
  private navigation?: NavigationLease;
  private readonly launchedWinHints = new Map<
    string,
    { app: string; pid?: number; windowIds: Set<number>; titles: Set<string> }
  >();
  private readonly platformOverride?: NodeJS.Platform;

  constructor(private readonly cwd?: string, options?: DesktopBackendOptions) {
    this.platformOverride = options?.platform;
  }

  private get platform(): NodeJS.Platform {
    return this.platformOverride ?? process.platform;
  }

  private parseAppId(raw: unknown): string {
    return this.platform === 'win32' ? winAppId.parse(raw) : macAppId.parse(raw);
  }

  private invalidateConnection(epoch: number) {
    if (this.connectionEpoch !== epoch) return;
    this.connectionEpoch += 1;
    this.connection = undefined;
    const dead = this.activeClient;
    this.activeClient = undefined;
    this.bound = undefined;
    this.navigation = undefined;
    void dead?.close().catch(() => {});
  }

  private syncTransportLiveness() {
    if (this.activeClient && isMcpClientClosed(this.activeClient)) {
      this.invalidateConnection(this.connectionEpoch);
    }
  }

  private wrapClient(raw: DesktopMcpClient, epoch: number): DesktopMcpClient {
    const guard = <T>(fn: () => Promise<T>): Promise<T> =>
      fn().catch((error) => {
        if (isMcpTransportClosedError(error) || isMcpClientClosed(raw)) {
          this.invalidateConnection(epoch);
        }
        throw error;
      });
    return {
      tools: raw.tools,
      call: (name, input, sig) => guard(() => raw.call(name, input, sig)),
      callStructured: (name, input, sig) => guard(() => raw.callStructured(name, input, sig)),
      ...(typeof raw.callWithStructured === 'function'
        ? { callWithStructured: (name, input, sig) => guard(() => raw.callWithStructured(name, input, sig)) }
        : {}),
      isClosed: () => isMcpClientClosed(raw) || this.connectionEpoch !== epoch,
      close: () => raw.close(),
    } as DesktopMcpClient;
  }

  private async client(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.stopped) throw new Error('Desktop task has ended.');
    this.syncTransportLiveness();
    if (!this.connection) {
      const epoch = ++this.connectionEpoch;
      const onClose = () => this.invalidateConnection(epoch);
      this.connection = (async () => {
        let status = await desktopStatus(signal);
        if (!status.available && isSupportedDesktopPlatform(status.platform)) {
          ({ status } = await ensureDesktopDriverRunning(signal));
        }
        if (!status.available) {
          throw new Error(status.message ?? 'Desktop control component is unavailable on this computer.');
        }
        const resolved = getLastVerifiedCuaDriver(status.install_source) ?? resolveCuaDriverApp();
        if (!resolved.binaryPath) {
          throw new Error('Desktop control component is unavailable on this computer.');
        }
        const connectMcp = async (binaryPath: string) => {
          try {
            return await openMcp(binaryPath, ['mcp', '--legacy-mcp'], undefined, undefined, { onClose });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            // Older pre-0.87 system-installed cua-driver binaries lack `--legacy-mcp`.
            if (/unexpected argument|unrecognized|unknown option/i.test(msg) && /--legacy-mcp/i.test(msg)) {
              return await openMcp(binaryPath, ['mcp'], undefined, undefined, { onClose });
            }
            // Upgrade Mac where an older daemon contract is still running: stop & restart daemon once.
            if (this.platform === 'darwin' && /incompatible daemon|contract version/i.test(msg)) {
              await ensureDesktopDriverRunning(signal, { repair: true });
              return await openMcp(binaryPath, ['mcp', '--legacy-mcp'], undefined, undefined, { onClose });
            }
            throw error;
          }
        };
        const raw = await connectMcp(resolved.binaryPath);
        if (this.stopped || this.connectionEpoch !== epoch || isMcpClientClosed(raw)) {
          await raw.close().catch(() => {});
          throw new Error(this.stopped ? 'Desktop task has ended.' : 'Desktop MCP connection closed.');
        }
        const wrapped = this.wrapClient(raw, epoch);
        this.activeClient = wrapped;
        return wrapped;
      })().catch((error) => {
        if (this.connectionEpoch === epoch) {
          this.connection = undefined;
          this.activeClient = undefined;
        }
        throw error;
      });
    }
    const client = await this.connection;
    signal.throwIfAborted();
    if (this.stopped) throw new Error('Desktop task has ended.');
    return client;
  }

  private async listVisibleApps(signal: AbortSignal) {
    const client = await this.client(signal);
    if (this.platform === 'darwin') {
      const permissions = await client.callStructured('check_permissions', { prompt: false }, signal);
      if (permissions.accessibility !== true)
        throw new Error(
          'Accessibility permission is required. Enable Accessibility for Cua Driver in System Settings on this Mac.',
        );
    }
    const states = appsResponseSchema.parse(await client.callStructured('list_apps', {}, signal)).apps;
    const normalized: Array<{
      app: string;
      name: string;
      pid: number;
      running: boolean;
      active: boolean;
      platform_id_kind: 'bundle_id' | 'aumid' | 'exe' | 'name';
    }> = [];

    for (const entry of states) {
      const isRunning = entry.running !== false && entry.pid > 0;
      if (!isRunning) continue;
      if (this.platform === 'win32') {
        const norm = normalizeWindowsAppId(entry);
        if (!norm) continue;
        try {
          checkWindowsDesktopRole({
            app: norm.app,
            name: entry.name ?? undefined,
            launchPath: entry.executable_path ?? entry.launch_path ?? undefined,
            aumid: entry.aumid ?? (norm.kind === 'aumid' ? norm.app : undefined),
          });
        } catch {
          continue;
        }
        normalized.push({
          app: norm.app,
          name: entry.name?.trim() || norm.app,
          pid: entry.pid,
          running: true,
          active: entry.active === true,
          platform_id_kind: norm.kind,
        });
      } else {
        if (!entry.bundle_id) continue;
        try {
          await verifyDesktopApp(entry.bundle_id, entry.launch_path ?? undefined, signal);
        } catch {
          continue;
        }
        normalized.push({
          app: entry.bundle_id,
          name: entry.name?.trim() || entry.bundle_id,
          pid: entry.pid,
          running: true,
          active: entry.active === true,
          platform_id_kind: 'bundle_id',
        });
      }
    }
    if (this.platform === 'win32') {
      const frameHost = states.find(
        (entry) =>
          entry.running !== false &&
          entry.pid > 0 &&
          (windowsExeOrNameMatches(entry.executable_path ?? entry.launch_path, 'applicationframehost.exe') ||
            windowsExeOrNameMatches(entry.name, 'applicationframehost.exe')),
      );
      if (frameHost) {
        const allWindows = windowsResponseSchema.parse(
          await client.callStructured('list_windows', {}, signal),
        ).windows;
        const uwpEntries = states.filter((entry) => entry.kind === 'uwp');
        const seenLower = new Set(normalized.map((item) => item.app.toLowerCase()));
        for (const row of allWindows) {
          if (row.layer !== undefined && row.layer !== null && row.layer !== 0) continue;
          const hostApp = row.app ?? row.app_name ?? row.bundle_id;
          const hostPath = row.executable_path ?? row.launch_path;
          const isHost =
            row.pid === frameHost.pid ||
            windowsExeOrNameMatches(hostPath, 'applicationframehost.exe') ||
            windowsExeOrNameMatches(hostApp, 'applicationframehost.exe');
          if (!isHost) continue;
          const rowTitle = (row.title ?? '').trim().toLowerCase();
          if (!rowTitle) continue;
          const matchedUwp = uwpEntries.find((entry) => {
            const entryName = entry.name?.trim().toLowerCase();
            return Boolean(
              entryName && (entryName === rowTitle || entryName.includes(rowTitle) || rowTitle.includes(entryName)),
            );
          });
          let uwpAppId: string | undefined;
          let uwpName: string | undefined;
          if (matchedUwp) {
            const norm = normalizeWindowsAppId(matchedUwp);
            if (norm?.kind === 'aumid') {
              uwpAppId = norm.app;
            } else if (matchedUwp.bundle_id?.trim()) {
              uwpAppId = matchedUwp.bundle_id.includes('!')
                ? matchedUwp.bundle_id.trim()
                : `${matchedUwp.bundle_id.trim()}!App`;
            }
            uwpName = matchedUwp.name?.trim() || row.title?.trim() || uwpAppId;
          } else {
            for (const hint of this.launchedWinHints.values()) {
              if (hint.windowIds.has(row.window_id) || hint.titles.has(rowTitle)) {
                uwpAppId = hint.app;
                uwpName = row.title?.trim() || hint.app;
                break;
              }
            }
          }
          if (!uwpAppId || seenLower.has(uwpAppId.toLowerCase())) continue;
          try {
            checkWindowsDesktopRole({
              app: uwpAppId,
              name: uwpName,
              launchPath: matchedUwp?.launch_path ?? undefined,
              aumid: uwpAppId.includes('!') ? uwpAppId : undefined,
            });
          } catch {
            continue;
          }
          seenLower.add(uwpAppId.toLowerCase());
          normalized.push({
            app: uwpAppId,
            name: uwpName ?? uwpAppId,
            pid: row.pid,
            running: true,
            active: frameHost.active === true,
            platform_id_kind: uwpAppId.includes('!') ? 'aumid' : 'name',
          });
        }
      }
    }
    return normalized;
  }

  private recordLaunchedWindowsHint(app: string, structured: Record<string, unknown> | undefined) {
    if (!structured) return;
    const keys = new Set<string>([app.trim().toLowerCase()]);
    const bundleId = typeof structured.bundle_id === 'string' ? structured.bundle_id.trim() : '';
    if (bundleId) keys.add(bundleId.toLowerCase());
    const pid =
      typeof structured.pid === 'number' && Number.isInteger(structured.pid) && structured.pid > 0
        ? structured.pid
        : undefined;
    const rawWindows = Array.isArray(structured.windows) ? structured.windows : [];
    for (const key of keys) {
      const existing = this.launchedWinHints.get(key) ?? {
        app: bundleId || app.trim(),
        pid,
        windowIds: new Set<number>(),
        titles: new Set<string>(),
      };
      if (pid) existing.pid = pid;
      for (const item of rawWindows) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.window_id === 'number' && Number.isInteger(rec.window_id) && rec.window_id > 0) {
          existing.windowIds.add(rec.window_id);
        }
        if (typeof rec.title === 'string' && rec.title.trim()) {
          existing.titles.add(normalizeComparableTitle(rec.title.trim(), 'win32').toLowerCase());
        }
      }
      this.launchedWinHints.set(key, existing);
    }
  }

  private async lookup(app: string, signal: AbortSignal) {
    const client = await this.client(signal);
    if (this.platform === 'win32') {
      checkWindowsDesktopRole({ app, aumid: app.includes('!') ? app : undefined });
      const states = appsResponseSchema.parse(await client.callStructured('list_apps', {}, signal)).apps;
      const matchingApps = states.filter(
        (entry) =>
          ((entry.running !== false && entry.pid > 0) || entry.kind === 'uwp') &&
          (windowsExeOrNameMatches(entry.aumid, app) ||
            windowsExeOrNameMatches(entry.bundle_id, app) ||
            windowsExeOrNameMatches(entry.bundle_id, app.split('!')[0]) ||
            windowsExeOrNameMatches(entry.executable_path, app) ||
            windowsExeOrNameMatches(entry.launch_path, app) ||
            (entry.launch_path && entry.launch_path.toLowerCase().includes(app.toLowerCase())) ||
            windowsExeOrNameMatches(entry.name, app)),
      );
      for (const matched of matchingApps) {
        checkWindowsDesktopRole({
          app,
          name: matched.name ?? undefined,
          launchPath: matched.executable_path ?? matched.launch_path ?? undefined,
          aumid: matched.aumid ?? undefined,
        });
      }
      const queryName = app.includes('!') ? app : app.replace(/\.exe$/i, '');
      let rawRows = windowsResponseSchema.parse(
        await client.callStructured('list_windows', { app: queryName }, signal),
      ).windows;
      const launchHint = this.launchedWinHints.get(app.trim().toLowerCase());
      // On Windows 10/11, UWP top-level windows are hosted under `ApplicationFrameHost.exe` and
      // `list_windows({ app: aumid })` returns empty. For validated non-restricted UWP AUMIDs or
      // apps launched by this task, inspect hosted frame windows safely while blocking browsers/terminals/IDEs.
      if (rawRows.length === 0 && (app.includes('!') || matchingApps.some((m) => m.kind === 'uwp') || launchHint)) {
        const allWindows = windowsResponseSchema.parse(
          await client.callStructured('list_windows', {}, signal),
        ).windows;
        const candidateNames = matchingApps
          .map((m) => m.name?.trim().toLowerCase())
          .filter((v): v is string => Boolean(v));
        const pkgHint = app.split('!')[0]!.split('_')[0]!.split('.').pop()?.toLowerCase() ?? '';
        rawRows = allWindows.filter((row) => {
          const hostApp = row.app ?? row.app_name ?? row.bundle_id;
          const hostPath = row.executable_path ?? row.launch_path;
          const isHost =
            windowsExeOrNameMatches(hostPath, 'applicationframehost.exe') ||
            windowsExeOrNameMatches(hostApp, 'applicationframehost.exe');
          const rowTitle = normalizeComparableTitle((row.title ?? '').trim(), 'win32').toLowerCase();
          if (launchHint?.windowIds.has(row.window_id)) {
            return true;
          }
          if (!isHost) return false;
          if (!rowTitle) return false;
          if (launchHint?.titles.has(rowTitle)) {
            return true;
          }
          if (candidateNames.some((n) => n === rowTitle || n.includes(rowTitle) || rowTitle.includes(n))) {
            return true;
          }
          return pkgHint.length >= 4 && rowTitle.includes(pkgHint);
        });
      }
      const rows: RawWindow[] = [];
      for (const row of rawRows) {
        if (row.layer !== undefined && row.layer !== null && row.layer !== 0) continue;
        const winPath = row.executable_path ?? row.launch_path ?? undefined;
        const winApp = row.app ?? row.app_name ?? row.bundle_id ?? undefined;
        // Re-verify each observed window's role so UWP/ApplicationFrameHost cannot smuggle a browser or terminal.
        if (winPath || winApp || row.aumid) {
          const isFrameHost =
            windowsExeOrNameMatches(winPath, 'applicationframehost.exe') ||
            windowsExeOrNameMatches(winApp, 'applicationframehost.exe');
          if (!isFrameHost) {
            checkWindowsDesktopRole({
              app: winApp ?? app,
              name: row.app_name ?? row.title ?? undefined,
              launchPath: winPath,
              aumid: row.aumid ?? undefined,
            });
          } else if (row.title && /\b(?:microsoft edge|windows terminal|powershell|command prompt)\b/i.test(row.title)) {
            throw new Error('Use the browser or approved shell tools for this application.');
          }
        }
        rows.push(row);
      }
      const matchingPids = new Set(matchingApps.map((m) => m.pid));
      return {
        screenRecording: true,
        pids: matchingPids,
        rows,
        foreground: states.find((entry) => entry.running !== false && entry.active === true)?.pid,
      };
    }

    // macOS path
    const permissions = await client.callStructured('check_permissions', { prompt: false }, signal);
    if (permissions.accessibility !== true)
      throw new Error(
        'Accessibility permission is required. Enable Accessibility for Cua Driver in System Settings on this Mac.',
      );
    const states = appsResponseSchema.parse(await client.callStructured('list_apps', {}, signal)).apps;
    const running = states.filter((entry) => entry.bundle_id === app && entry.running !== false && entry.pid > 0);
    if (running.length !== 1)
      throw new Error('Open a single instance of the requested application, then list its windows.');
    await verifyDesktopApp(app, running[0]!.launch_path ?? undefined, signal);
    const pid = running[0]!.pid;
    const rows = windowsResponseSchema
      .parse(await client.callStructured('list_windows', { pid }, signal))
      .windows.filter((row) => row.pid === pid && (row.layer === undefined || row.layer === null || row.layer === 0));
    return {
      screenRecording: permissions.screen_recording === true,
      pids: new Set([pid]),
      rows,
      foreground: states.find((entry) => entry.running !== false && entry.active === true)?.pid,
    };
  }

  private async inspect(target: WindowTarget, signal: AbortSignal) {
    const { pids, rows, foreground, screenRecording } = await this.lookup(target.app, signal);
    const row = rows.find((item) => item.window_id === target.window_id && item.pid === target.pid);
    if (!row) {
      throw new Error('Window identity changed. List windows and bind the intended window again.');
    }
    if (this.platform === 'darwin' && !pids.has(target.pid)) {
      throw new Error('Window identity changed. List windows and bind the intended window again.');
    }
    return { row, foreground, rows, screenRecording };
  }

  private async current(
    bound: BoundWindow,
    input: boolean,
    mode: 'background' | 'foreground',
    signal: AbortSignal,
  ) {
    if (this.bound !== bound) throw new Error('Bind the intended window again.');
    try {
      const { row, foreground, rows, screenRecording } = await this.inspect(bound, signal);
      if (
        this.bound !== bound ||
        normalizeComparableTitle(row.title ?? '', this.platform) !==
          normalizeComparableTitle(bound.title, this.platform)
      ) {
        throw new Error('Window changed. Bind the intended window again.');
      }
      // Unrelated user window switches must never interrupt background operations.
      // On macOS, guard against same-app multi-window z-order occlusion when the bound app is frontmost.
      // On Windows, UIA/HWND background actions target the exact bound HWND (`window_id`), `list_windows({app})`
      // reports `z_index: 0` for all windows, and `ApplicationFrameHost.exe` shares one PID across UWP windows.
      if (
        this.platform !== 'win32' &&
        input &&
        mode === 'background' &&
        foreground === bound.pid &&
        rows.some(
          (other) =>
            other.window_id !== row.window_id &&
            other.is_on_screen !== false &&
            (other.z_index === null ||
              other.z_index === undefined ||
              row.z_index === null ||
              row.z_index === undefined ||
              other.z_index >= row.z_index),
        )
      ) {
        throw new Error('Another window may have focus. Bind the intended window again.');
      }
      bound.foreground = foreground;
      return { screenRecording };
    } catch (error) {
      if (this.bound === bound) this.bound = undefined;
      throw error;
    }
  }

  async prepare(action: string, input: Record<string, unknown>, signal: AbortSignal): Promise<PreparedAction> {
    signal.throwIfAborted();
    if (this.stopped) throw new Error('Desktop task has ended.');
    this.syncTransportLiveness();
    if (action === 'describe' || action === 'status') {
      noArgs.parse(input);
      return {
        access: 'observe',
        evidence: action,
        run: async (runSignal) => {
          if (action !== 'status') return text(descriptionsForPlatform(this.platform));
          let status = await desktopStatus(runSignal);
          if (!status.available && isSupportedDesktopPlatform(status.platform)) {
            ({ status } = await ensureDesktopDriverRunning(runSignal));
          }
          return text(status);
        },
      };
    }
    if (action === 'read_clipboard') {
      noArgs.parse(input);
      return {
        access: 'system_clipboard',
        evidence: 'Read system clipboard text once',
        run: async (runSignal) => {
          const result = await (
            await this.client(runSignal)
          ).callStructured('clipboard_read', { include_text: true }, runSignal);
          if (typeof result.text !== 'string') throw new Error('The system clipboard has no plain text.');
          return [{ type: 'text', text: result.text }];
        },
      };
    }
    if (action === 'list_apps') {
      noArgs.parse(input);
      return {
        access: 'observe',
        evidence: 'list_apps',
        run: async (runSignal) => text({ platform: this.platform, apps: await this.listVisibleApps(runSignal) }),
      };
    }
    if (action === 'launch_app') {
      // Strictly accept only `{ app }` — forbid `urls`, `additional_arguments`, and `webkit_inspector_port`.
      const { app } = z.strictObject({ app: z.string().trim().min(1).max(255) }).parse(input);
      if (/^(?:https?|file|ms-edge|chrome|mailto|javascript):/i.test(app)) {
        throw new Error('URLs and protocol handlers are forbidden in desktop launch_app; use the browser surface.');
      }
      if (this.platform === 'win32') {
        checkWindowsDesktopRole({ app, aumid: app.includes('!') ? app : undefined });
      } else {
        if (macAppId.safeParse(app).success) {
          checkDesktopRole({ CFBundleIdentifier: app });
        } else {
          checkMacDesktopNameRole(app);
          checkWindowsDesktopRole({ name: app, app });
        }
      }
      return {
        access: 'review',
        evidence: JSON.stringify({ action: 'launch_app', app, platform: this.platform }),
        run: async (runSignal) => {
          const client = await this.client(runSignal);
          if (this.platform === 'darwin') {
            const permissions = await client.callStructured('check_permissions', { prompt: false }, runSignal);
            if (permissions.accessibility !== true)
              throw new Error(
                'Accessibility permission is required. Enable Accessibility for Cua Driver in System Settings on this Mac.',
              );
          }
          const launchArgs: Record<string, unknown> =
            this.platform === 'win32'
              ? app.includes('!')
                ? { aumid: app }
                : app.includes('\\') || app.includes('/')
                  ? { path: app }
                  : { name: app }
              : macAppId.safeParse(app).success
                ? { bundle_id: app }
                : { name: app };
          if (this.platform === 'win32' && typeof client.callWithStructured === 'function') {
            const { content, structured } = await client.callWithStructured('launch_app', launchArgs, runSignal);
            this.recordLaunchedWindowsHint(app, structured);
            return content;
          }
          return await client.call('launch_app', launchArgs, runSignal);
        },
      };
    }
    if (action === 'list_windows') {
      const { app, title } = z
        .strictObject({
          app: z.string(),
          title: z.string().max(500).optional(),
        })
        .parse(input);
      const parsedApp = this.parseAppId(app);
      return {
        access: 'observe',
        evidence: parsedApp,
        run: async (runSignal) => {
          const { rows } = await this.lookup(parsedApp, runSignal);
          return text(
            rows
              .filter((row) => title === undefined || (row.title ?? '') === title)
              .map((row) => ({ app: parsedApp, pid: row.pid, window_id: row.window_id })),
          );
        },
      };
    }
    if (action === 'bind') {
      const raw = z.strictObject({ app: z.string(), pid: id, window_id: id }).parse(input);
      const target: WindowTarget = { app: this.parseAppId(raw.app), pid: raw.pid, window_id: raw.window_id };
      const initial = await this.inspect(target, signal);
      const title = initial.row.title ?? '';
      return {
        access: 'review',
        evidence: JSON.stringify({ ...target, title }),
        window: { title, candidates: initial.rows.length },
        run: async (runSignal) => {
          const { row, foreground } = await this.inspect(target, runSignal);
          if ((row.title ?? '') !== title)
            throw new Error('Window changed during binding. Bind again.');
          this.bound = {
            ...target,
            title,
            foreground,
            pixels: false,
            priorIncrementalIds: new Set(),
            rowLabels: new Map(),
            refs: new Map(),
          };
          this.navigation = undefined;
          return text({ bound: target, title });
        },
      };
    }

    const bound = this.bound;
    if (!bound) throw new Error('List windows for the requested app and bind one window first.');
    const target = { kind: 'window' as const, pid: bound.pid, window_id: bound.window_id };
    const identity = { pid: bound.pid, window_id: bound.window_id };
    const evidence = { ...identity, app: bound.app, title: bound.title, action };

    if (action === 'snapshot') {
      const args = z
        .strictObject({
          query: z.string().min(1).max(250).optional(),
          since: z.string().min(1).max(64).optional(),
          max_elements: z.number().int().min(1).max(500).optional(),
        })
        .parse(input);
      return {
        access: 'observe',
        evidence: JSON.stringify(evidence),
        run: async (runSignal) => {
          await this.current(bound, false, 'background', runSignal);
          const result = await (
            await this.client(runSignal)
          ).callStructured(
            'get_window_state',
            {
              ...identity,
              ...(args.query ? { query: args.query } : {}),
              ...(args.since ? { since: args.since } : {}),
              tree_format: 'elements',
              include_screenshot: false,
              max_elements: args.max_elements ?? 150,
            },
            runSignal,
          );
          const elements = updateBoundRefsFromState(bound, result, args.since);
          return text({
            snapshot_id: bound.snapshotId ?? result.snapshot_id,
            ...(typeof result.since_status === 'string' ? { since_status: result.since_status } : {}),
            elements,
            truncated: result.truncated === true,
          });
        },
      };
    }
    if (action === 'screenshot') {
      const args = z
        .strictObject({
          max_image_dimension: z.number().int().min(0).max(4096).optional(),
        })
        .parse(input);
      return {
        access: 'observe',
        evidence: JSON.stringify(evidence),
        run: async (runSignal) => {
          const { screenRecording } = await this.current(bound, false, 'background', runSignal);
          if (this.platform === 'darwin' && !screenRecording)
            throw new Error('Screen Recording permission is required for a window screenshot.');
          const client = await this.client(runSignal);
          const preserveTree = bound.refs.size > 0;
          const { content: result, structured } = await client.callWithStructured(
            'get_window_state',
            {
              ...identity,
              include_screenshot: true,
              include_accessibility_tree: preserveTree,
              ...(preserveTree ? { tree_format: 'elements', max_elements: 150 } : {}),
              max_image_dimension: args.max_image_dimension ?? 1400,
            },
            runSignal,
          );
          if (preserveTree && structured) {
            // Preserve element_token continuity across screenshots because cua-driver mints a new snapshot_id.
            updateBoundRefsFromState(bound, structured, 'latest');
          }
          const image = result.find((block) => block.type === 'image');
          if (!image)
            throw new Error(
              this.platform === 'darwin'
                ? 'Window capture unavailable. Check Screen Recording permission on the node.'
                : 'Window capture unavailable on this Windows node.',
            );
          bound.pixels = true;
          if (this.cwd) {
            const outDir = join(this.cwd, '.nano-screenshots');
            await mkdir(outDir, { recursive: true, mode: 0o700 });
            const ext = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType === 'image/webp' ? 'webp' : 'png';
            const savedPath = join(outDir, `window-${randomUUID()}.${ext}`);
            await writeFile(savedPath, Buffer.from(image.data, 'base64'), { mode: 0o600 });
            return [
              {
                type: 'text',
                text: `Screenshot saved to ${savedPath} (pass in send_message local_images when delivering to chat).`,
              },
              image,
            ];
          }
          return [image];
        },
      };
    }

    const actionCtx = {
      bound,
      identity,
      target,
      evidence,
      ensureCurrent: (b: BoundWindow, inp: boolean, m: 'background' | 'foreground', sig: AbortSignal) =>
        this.current(b, inp, m, sig),
      getClient: (sig: AbortSignal) => this.client(sig),
      getNavigation: () => this.navigation,
      setNavigation: (lease: NavigationLease | undefined) => {
        this.navigation = lease;
      },
    };
    if (action === 'run_steps') {
      return prepareRunStepsAction(actionCtx, input);
    }
    return prepareSingleWindowAction(actionCtx, action, input);
  }

  async close() {
    this.stopped = true;
    const conn = this.connection;
    const active = this.activeClient;
    this.connectionEpoch += 1;
    this.connection = undefined;
    this.activeClient = undefined;
    this.bound = undefined;
    this.navigation = undefined;
    const client = active ?? (await conn?.catch(() => undefined));
    await client?.close().catch(() => {});
  }
}
