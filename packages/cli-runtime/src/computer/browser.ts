import { randomUUID } from 'node:crypto';
import { realpath as realpathCallback } from 'node:fs';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { ComputerBackend, ComputerContent, PreparedAction } from './backend.js';
import { openMcp } from './mcp.js';
import { isMcpClientClosed, isMcpTransportClosedError } from './mcp-lifecycle.js';
import {
  chromeExecutable,
  dailyPrerequisites,
  pairing,
  recordCheck,
  requiresRepair,
  seatDirectory,
  type Pairing,
} from './browser-connection.js';

type Client = Awaited<ReturnType<typeof openMcp>>;
type Tab = { id: string; index: number; url: string; title: string; revision: number };
type Mode = 'daily' | 'isolated';
const operations = {
  status: [],
  describe: [],
  open: ['url', 'mode'],
  navigate: ['url'],
  new_tab: ['url'],
  tabs: [],
  select_tab: ['tab'],
  close_tab: [],
  snapshot: [],
  screenshot: [],
  console: [],
  network: [],
  click: ['ref'],
  type: ['ref', 'text'],
  upload: ['path'],
  copy: ['text'],
  paste: ['ref'],
} as const;
type Action = keyof typeof operations;
const reads = new Set<Action>([
  'status',
  'describe',
  'tabs',
  'select_tab',
  'snapshot',
  'screenshot',
  'console',
  'network',
  'copy',
]);
const realpathNative = promisify(realpathCallback.native);

function stripWin32ExtendedPrefix(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
}

async function resolveCanonicalUploadPath(path: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  if (platform === 'win32') {
    return stripWin32ExtendedPrefix(await realpathNative(path));
  }
  return realpath(path);
}

/**
 * Resolve a browser upload path strictly inside `cwd` while excluding the node-private
 * `NANO_BROWSER_PAIRING_FILE` directory (expanding Windows 8.3 short paths via `realpath.native`).
 *
 * Args:
 *   cwd: Task workspace root directory.
 *   raw: Requested file path relative to `cwd` or absolute.
 *   options: Optional overrides for testing across platforms and canonicalization paths.
 * Returns:
 *   Canonical file path verified to reside inside `cwd` and outside the private pairing directory.
 */
export async function resolveBrowserUploadFile(
  cwd: string,
  raw: string,
  options: {
    privateFile?: string;
    platform?: NodeJS.Platform;
    canonicalize?: (target: string) => Promise<string>;
  } = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const canonicalize = options.canonicalize ?? (target => resolveCanonicalUploadPath(target, platform));
  const root = await canonicalize(cwd);
  const target = await canonicalize(resolve(root, raw));
  const privateFile = 'privateFile' in options ? options.privateFile : process.env.NANO_BROWSER_PAIRING_FILE;
  if (privateFile) {
    const privateDir = await canonicalize(dirname(privateFile)).catch(() => dirname(privateFile));
    const norm = (p: string) =>
      platform === 'win32' ? stripWin32ExtendedPrefix(p).replaceAll('/', '\\').toLowerCase() : p;
    const sepChar = platform === 'win32' ? '\\' : sep;
    const normTarget = norm(target);
    const normPrivate = norm(privateDir).replace(platform === 'win32' ? /\\+$/ : /\/+$/, '');
    if (normTarget === normPrivate || normTarget.startsWith(normPrivate + sepChar)) {
      throw new Error('Node-private browser data cannot be uploaded.');
    }
  }
  const rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !(await stat(target)).isFile()) {
    throw new Error('Choose a file within the task workspace.');
  }
  return target;
}

const text = (value: string): ComputerContent[] => [{ type: 'text', text: value }];
function body(content: ComputerContent[]) {
  return content
    .filter((x) => x.type === 'text')
    .map((x) => x.text)
    .join('\n');
}
function field(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== 'string' || !value.length) throw new Error('Supply ' + key + '.');
  return value;
}
function webUrl(raw: string) {
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error('A web URL without embedded credentials is required.');
  return url;
}
function publicUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin + url.pathname;
    return url.protocol + (url.pathname || '');
  } catch {
    return 'non-web-page';
  }
}
function label(t: Tab) {
  return publicUrl(t.url) + ' ' + t.title.slice(0, 140);
}
function sameDocument(a: Tab, b: Tab) {
  return a.id === b.id && a.url === b.url && a.revision === b.revision;
}

// Playwright loads this fixed hook for client-owned pages. Keep document identities
// outside page JavaScript, so page text cannot turn a stale ref into a live one.
const initCode = `const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const byPage=new WeakMap();
const file=path.join(__dirname,'tabs.json');
exports.default=async ({page})=>{
  if(byPage.has(page)) return;
  const state={id:randomUUID(),revision:0};
  byPage.set(page,state);
  const publish=()=>{
    const tabs=page.context().pages().map(p=>{
      const known=byPage.get(p);
      return known ? {...known,url:p.url()} : null;
    });
    const tmp=file+'.'+process.pid+'.'+randomUUID()+'.tmp';
    try{
      fs.writeFileSync(tmp,JSON.stringify(tabs),{mode:0o600});
      for(let attempt=0;;attempt++){
        try{
          fs.renameSync(tmp,file);
          break;
        }catch(err){
          const code=err&&err.code;
          if(process.platform!=='win32'||attempt>=5||(code!=='EPERM'&&code!=='EBUSY'&&code!=='EACCES')) throw err;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15*(attempt+1));
        }
      }
    }catch{
      // Never crash Playwright's MCP server on transient concurrent tabs.json reads on Windows.
    }finally{
      try{fs.rmSync(tmp,{force:true});}catch{}
    }
  };
  page.on('framenavigated',frame=>{if(frame===page.mainFrame()){++state.revision;publish();}});
  page.on('close',publish);
  publish();
  // Extension chrome.debugger forbids browser-level newCDPSession (Target.attachToBrowserTarget /
  // Target.attachToTarget), so reuse the tab's already-attached main-frame session when available.
  const session=page._connection?.toImpl?.(page)?.delegate?._mainFrameSession?._client;
  if(session?.send){
    await session.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  }else{
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  }
};`;

async function removeSeatDir(dir: string | undefined) {
  if (!dir) return;
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    if (!(process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(code))) {
      throw err;
    }
  }
}

/** One paired extension client or isolated browser for one host-owned task. */
export class BrowserBackend implements ComputerBackend {
  private client?: Client;
  private dir?: string;
  private mode?: Mode;
  private connection?: Pairing;
  private closed = false;
  private seatEpoch = 0;
  private releasePromise?: Promise<void>;
  private seatDiedPendingAck = false;
  private readonly tabs = new Set<string>();
  private readonly pendingTabs = new Set<string>();
  private seen?: { tab: Tab; snapshot: string; refs: Map<string, string> };
  private clipboard?: string;

  constructor(private readonly cwd: string) {}

  private enqueueCleanup(work: () => Promise<void>): Promise<void> {
    const prev = this.releasePromise ?? Promise.resolve();
    const next = prev.catch(() => {}).then(work);
    const tracked = next.finally(() => {
      if (this.releasePromise === tracked) this.releasePromise = undefined;
    });
    this.releasePromise = tracked;
    return tracked;
  }

  private detachDeadSeat(epoch: number) {
    if (this.seatEpoch !== epoch) return;
    this.seatEpoch += 1;
    const deadClient = this.client;
    const deadDir = this.dir;
    this.client = undefined;
    this.mode = undefined;
    this.dir = undefined;
    this.connection = undefined;
    this.clipboard = undefined;
    this.seen = undefined;
    this.tabs.clear();
    this.pendingTabs.clear();
    if (!this.closed) this.seatDiedPendingAck = true;
    if (!deadClient && !deadDir) return;
    void this.enqueueCleanup(async () => {
      try {
        await deadClient?.close().catch(() => {});
      } finally {
        await removeSeatDir(deadDir);
      }
    }).catch(() => {});
  }

  private syncTransportLiveness() {
    if (this.client && isMcpClientClosed(this.client)) {
      this.detachDeadSeat(this.seatEpoch);
    }
  }

  private async callMcp(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ComputerContent[]> {
    this.syncTransportLiveness();
    const client = this.client;
    const epoch = this.seatEpoch;
    if (!client) throw new Error('Open a browser seat first.');
    try {
      return await client.call(name, input, signal);
    } catch (error) {
      if (isMcpTransportClosedError(error) || isMcpClientClosed(client)) {
        this.detachDeadSeat(epoch);
      }
      throw error;
    }
  }

  private async start(mode: Mode, signal: AbortSignal, saved?: Pairing) {
    const exe = saved ? await dailyPrerequisites(saved.profile) : await chromeExecutable();
    signal.throwIfAborted();
    const epoch = ++this.seatEpoch;
    this.seatDiedPendingAck = false;
    this.dir = await seatDirectory();
    const init = join(this.dir, 'page.cjs');
    await writeFile(init, initCode, { mode: 0o600 });
    const cli = join(dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')), 'cli.js');
    const argv = [
      cli,
      '--executable-path',
      exe,
      '--no-webmcp',
      '--codegen',
      'none',
      '--output-dir',
      this.dir,
      '--snapshot-mode',
      'none',
      '--init-page',
      init,
    ];
    if (saved)
      argv.push(
        '--extension',
        '--background',
        '--profile-dir-name',
        saved.profile,
        '--session-name',
        'Nano ' + randomUUID().slice(0, 8),
      );
    else argv.push('--headless', '--user-data-dir', join(this.dir, 'profile'));
    const client = await openMcp(
      process.execPath,
      argv,
      saved ? { PLAYWRIGHT_MCP_EXTENSION_TOKEN: saved.token } : {},
      this.cwd,
      { onClose: () => this.detachDeadSeat(epoch) },
    );
    if (this.closed || signal.aborted || this.seatEpoch !== epoch || isMcpClientClosed(client)) {
      await client.close().catch(() => {});
      throw new Error(this.closed ? 'Browser task ended.' : 'Browser seat failed to start.');
    }
    this.client = client;
    this.mode = mode;
    this.connection = saved;
  }

  private async inventoryFor(
    client: Client,
    dir: string,
    signal: AbortSignal,
    epoch?: number,
  ): Promise<{ tabs: Tab[]; current: Tab }> {
    let parts: ComputerContent[];
    try {
      parts = await client.call('browser_tabs', { action: 'list', _meta: { json: true } }, signal);
    } catch (error) {
      if (epoch !== undefined && (isMcpTransportClosedError(error) || isMcpClientClosed(client))) {
        this.detachDeadSeat(epoch);
      }
      throw error;
    }
    const rows: string[] = JSON.parse(body(parts)).result.split('\n');
    const data: (Pick<Tab, 'id' | 'revision' | 'url'> | null)[] = JSON.parse(
      await readFile(join(dir, 'tabs.json'), 'utf8'),
    );
    if (rows.length !== data.length) throw new Error('The browser tab list changed. Try the observation again.');
    let active: Tab | undefined;
    const tabs = rows.map((line, index) => {
      const doc = data[index];
      const prefix = '- ' + index + ': ';
      const current = line.startsWith(prefix + '(current) ');
      const start = prefix + (current ? '(current) ' : '') + '[';
      const end = doc && '](' + doc.url + ')';
      if (!doc || !end || !line.startsWith(start) || !line.endsWith(end))
        throw new Error('Browser tab metadata is stale. Refresh the browser task.');
      const tab = { ...doc, index, title: line.slice(start.length, -end.length) };
      if (current) active = tab;
      return tab;
    });
    if (!active) throw new Error('No verified browser tab for this task. Reopen the browser task.');
    return { tabs, current: active };
  }

  private async inventory(signal: AbortSignal): Promise<{ tabs: Tab[]; current: Tab }> {
    this.syncTransportLiveness();
    if (!this.client || !this.dir) throw new Error('Open a browser seat first.');
    return this.inventoryFor(this.client, this.dir, signal, this.seatEpoch);
  }

  private async current(signal: AbortSignal) {
    this.syncTransportLiveness();
    if (this.closed) throw new Error('Browser task ended.');
    if (!this.client) throw new Error('Open a browser seat first.');
    if (this.connection && (await pairing())?.id !== this.connection.id) {
      await this.release();
      throw new Error('Daily Chrome pairing changed. Open a new browser seat.');
    }
    return (await this.inventory(signal)).current;
  }
  private owned(t: Tab) {
    return this.tabs.has(t.id);
  }
  private webPage(t: Tab) {
    return this.tabs.has(t.id) && /^https?:\/\//i.test(t.url);
  }
  private async snapshot(signal: AbortSignal) {
    const parts = await this.callMcp('browser_snapshot', { _meta: { json: true } }, signal);
    type Node = {
      role?: string;
      name?: string;
      ref?: string;
      text?: string;
      disabled?: boolean;
      checked?: boolean;
      children?: Node[];
    };
    const nodes = JSON.parse(body(parts)).snapshot as Node[];
    if (!Array.isArray(nodes)) throw new Error('A fresh page snapshot is unavailable.');
    const refs = new Map<string, string>();
    const lines: string[] = [];
    let length = 0;
    const visit = (node: Node, depth: number) => {
      if (length >= 48000) return;
      const ref = node.ref && /^(?:[a-z]+\d+)+$/i.test(node.ref) ? node.ref : undefined;
      const label = [
        node.role,
        node.name && JSON.stringify(node.name.slice(0, 512)),
        ref && '[ref=' + ref + ']',
        node.disabled && 'disabled',
        node.checked !== undefined && 'checked=' + node.checked,
      ]
        .filter(Boolean)
        .join(' ');
      const line =
        '  '.repeat(Math.min(depth, 12)) + label + (node.text ? ' ' + JSON.stringify(node.text.slice(0, 3000)) : '');
      length += line.length + 1;
      lines.push(line);
      if (ref) refs.set(ref, label);
      if (node.role !== 'iframe') for (const child of node.children ?? []) visit(child, depth + 1);
    };
    for (const node of nodes) visit(node, 0);
    if (length >= 48000) lines.push('[snapshot truncated]');
    return { snapshot: lines.join('\n'), refs };
  }
  private async uploadFile(raw: string) {
    return resolveBrowserUploadFile(this.cwd, raw);
  }

  async prepare(actionName: string, input: Record<string, unknown>, signal: AbortSignal): Promise<PreparedAction> {
    if (this.closed) throw new Error('Browser task ended.');
    this.syncTransportLiveness();
    if (!Object.hasOwn(operations, actionName)) throw new Error('Unknown browser action. Use describe.');
    const action = actionName as Action;
    if (Object.keys(input).some((k) => !(operations[action] as readonly string[]).includes(k)))
      throw new Error('Unsupported browser parameter. Use describe.');
    if (action === 'describe' || action === 'status')
      return {
        access: 'observe',
        evidence: action,
        run: async () => {
          if (action === 'describe')
            return text(
              'First open with url and optional mode (daily or isolated). Use snapshot before ref-based actions; screenshot returns the image plus its saved local file path (for send_message local_images). tab is the ID returned by tabs. copy takes text seen on this page; paste uses only this task’s clipboard. Actions and fields: ' +
                JSON.stringify(operations),
            );
          this.syncTransportLiveness();
          const saved = await pairing();
          let daily =
            'not_paired: Ask the owner to connect Daily Chrome in [Settings -> Computers](/settings/nodes?pair_browser=1), or choose isolated mode.';
          if (!['darwin', 'win32'].includes(process.platform)) daily = 'unsupported: choose isolated mode.';
          else if (saved) {
            try {
              await dailyPrerequisites(saved.profile);
              daily = (await requiresRepair(saved.id))
                ? 'reconnect: Ask the owner to re-pair Daily Chrome in [Settings -> Computers](/settings/nodes?pair_browser=1).'
                : this.connection?.id === saved.id
                  ? 'connected'
                  : 'paired; verified on open';
            } catch (error) {
              daily = String(error);
            }
          }
          return text(JSON.stringify({ daily, seat: this.mode ?? 'unopened' }));
        },
      };
    const url = ['open', 'navigate', 'new_tab'].includes(action) ? webUrl(field(input, 'url')) : undefined;
    if (action === 'open') {
      const mode = input.mode ?? 'daily';
      if (mode !== 'daily' && mode !== 'isolated') throw new Error('Choose daily or isolated.');
      if (this.client) throw new Error('This task already has a browser seat.');
      const saved = mode === 'daily' ? await pairing() : undefined;
      if (mode === 'daily' && !saved)
        throw new Error(
          'Daily Chrome is not paired. Ask the owner to connect Daily Chrome in [Settings -> Computers](/settings/nodes?pair_browser=1), or choose isolated mode.',
        );
      if (saved) {
        if (await requiresRepair(saved.id))
          throw new Error(
            'Daily Chrome needs re-pairing in [Settings -> Computers](/settings/nodes?pair_browser=1).',
          );
        await dailyPrerequisites(saved.profile);
      }
      return {
        access: 'review',
        evidence: `Open ${mode} browser at ${publicUrl(url!.href)}`,
        run: async (sig) => {
          this.syncTransportLiveness();
          if (this.releasePromise) {
            await this.releasePromise;
            sig.throwIfAborted();
          }
          if (this.client || this.closed) throw new Error('Browser seat changed.');
          let started = false;
          try {
            if (saved && (await pairing())?.id !== saved.id)
              throw new Error('Browser pairing changed. Request the action again.');
            await this.start(mode, sig, saved);
            started = true;
            const initial = await this.current(sig);
            if (initial.url !== 'about:blank' && initial.url !== 'chrome://newtab/')
              throw new Error('The new browser seat did not start on a blank tab.');
            this.tabs.add(initial.id);
            if (this.connection) await recordCheck(this.connection.id, 'verified');
            await this.callMcp('browser_navigate', { url: url!.href }, sig);
            const landed = await this.current(sig);
            return text(`Browser seat opened at ${publicUrl(landed.url)}. Use snapshot to observe the page.`);
          } catch (error) {
            if (saved && started && !this.tabs.size) await recordCheck(saved.id, 'reconnect');
            await this.release();
            if (mode === 'daily')
              throw new Error(
                'Daily Chrome could not be opened. Check browser status, start Chrome and verify the Playwright Extension pairing.',
              );
            throw error;
          }
        },
      };
    }
    let tab: Tab;
    if (action === 'close_tab' && !this.client && this.seatDiedPendingAck) {
      return {
        access: 'review',
        evidence: 'close_tab · dead browser seat',
        run: async () => {
          if (this.releasePromise) await this.releasePromise;
          this.seatDiedPendingAck = false;
          return text('Browser seat released.');
        },
      };
    }
    try {
      tab = await this.current(signal);
    } catch (error) {
      if (action === 'close_tab' && !this.client && this.seatDiedPendingAck) {
        return {
          access: 'review',
          evidence: 'close_tab · dead browser seat',
          run: async () => {
            if (this.releasePromise) await this.releasePromise;
            this.seatDiedPendingAck = false;
            return text('Browser seat released.');
          },
        };
      }
      throw error;
    }
    if (!['tabs', 'select_tab'].includes(action)) {
      if (!this.owned(tab))
        throw new Error('Current tab does not belong to this browser task. Use tabs and select_tab.');
      if (!['navigate', 'new_tab', 'close_tab'].includes(action) && !this.webPage(tab))
        throw new Error('This tab is not on an http(s) web page. Navigate to an authorized web URL or close the tab.');
    }
    let target: string | undefined;
    let value: string | undefined;
    let file: string | undefined;
    if (['click', 'type', 'paste'].includes(action)) {
      const ref = field(input, 'ref');
      target = this.seen && sameDocument(this.seen.tab, tab) ? this.seen.refs.get(ref) : undefined;
      if (!target) throw new Error('Unknown or expired ref. Request a new snapshot.');
      if (action === 'type') value = field(input, 'text');
      if (action === 'paste') {
        if (this.clipboard === undefined) throw new Error('This browser task clipboard is empty.');
        value = this.clipboard;
      }
    }
    if (action === 'upload') file = await this.uploadFile(field(input, 'path'));
    const evidence = [action, label(tab), target, url && publicUrl(url.href), file].filter(Boolean).join(' · ');
    return {
      access: reads.has(action) ? 'observe' : 'review',
      evidence,
      run: async (sig) => {
        if (action === 'close_tab') {
          this.syncTransportLiveness();
          if (!this.client && this.seatDiedPendingAck) {
            if (this.releasePromise) await this.releasePromise;
            this.seatDiedPendingAck = false;
            return text('Browser seat released.');
          }
        }
        let live: Tab;
        try {
          live = await this.current(sig);
        } catch (error) {
          if (action === 'close_tab' && !this.client && this.seatDiedPendingAck) {
            if (this.releasePromise) await this.releasePromise;
            this.seatDiedPendingAck = false;
            return text('Browser seat released.');
          }
          throw error;
        }
        if (!sameDocument(tab, live))
          throw new Error('Browser target changed. Observe the page and request the action again.');
        if (action === 'tabs' || action === 'select_tab') {
          const list = (await this.inventory(sig)).tabs.filter((t) => this.owned(t));
          if (action === 'tabs')
            return text(JSON.stringify(list.map((t) => ({ tab: t.id, current: t.id === live.id, label: label(t) }))));
          const chosen = list.find((t) => t.id === field(input, 'tab'));
          if (!chosen) throw new Error('Unknown task tab.');
          await this.callMcp('browser_tabs', { action: 'select', index: chosen.index }, sig);
          if (!sameDocument(chosen, await this.current(sig))) throw new Error('Selected tab changed. List tabs again.');
          this.seen = undefined;
          return text('Tab selected.');
        }
        if (action === 'snapshot') {
          const observed = await this.snapshot(sig);
          if (!sameDocument(live, await this.current(sig)))
            throw new Error('Page changed while reading. Retry snapshot.');
          this.seen = { tab: live, ...observed };
          return text(label(live) + '\n' + observed.snapshot);
        }
        if (action === 'copy') {
          const value = field(input, 'text');
          if (!this.seen || !sameDocument(this.seen.tab, live) || !this.seen.snapshot.includes(value))
            throw new Error('Copy text from the current page snapshot.');
          this.clipboard = value;
          return text('Copied to this task’s browser clipboard.');
        }
        if (action === 'screenshot' || action === 'console' || action === 'network') {
          const name = {
            screenshot: 'browser_take_screenshot',
            console: 'browser_console_messages',
            network: 'browser_network_requests',
          }[action];
          const parts = await this.callMcp(name, action === 'screenshot' ? { type: 'jpeg' } : {}, sig);
          if (!sameDocument(live, await this.current(sig))) throw new Error('Page changed while reading. Retry.');
          if (action === 'screenshot') {
            const images = parts.filter((p) => p.type === 'image');
            const first = images[0];
            if (!first) throw new Error('Page screenshot unavailable.');
            const outDir = join(this.cwd, '.nano-screenshots');
            await mkdir(outDir, { recursive: true, mode: 0o700 });
            const ext = first.mimeType === 'image/png' ? 'png' : first.mimeType === 'image/webp' ? 'webp' : 'jpg';
            const savedPath = join(outDir, `browser-${randomUUID()}.${ext}`);
            await writeFile(savedPath, Buffer.from(first.data, 'base64'), { mode: 0o600 });
            return [
              {
                type: 'text',
                text: `Screenshot saved to ${savedPath} (pass in send_message local_images when delivering to chat).`,
              },
              ...images,
            ];
          }
          if (action === 'console')
            return text(
              body(parts).match(/Total messages: \d+ \(Errors: \d+, Warnings: \d+\)/)?.[0] ??
                'Console summary unavailable.',
            );
          const requests = [];
          for (const m of body(parts).matchAll(
            /^\d+\. \[([A-Z]+)\] (https?:\/\/\S+?)(?: => \[(\d{3}|FAILED)\].*)?$/gm,
          )) {
            try {
              requests.push([m[1], new URL(m[2]!).origin, m[3] ?? 'pending']);
            } catch {
              /* omit unparseable request */
            }
          }
          return text(JSON.stringify(requests.slice(-100)));
        }
        if (target && (!this.seen || (await this.snapshot(sig)).refs.get(field(input, 'ref')) !== target))
          throw new Error('Target control changed. Request a fresh snapshot.');
        this.seen = undefined;
        if (action === 'navigate' || action === 'new_tab') {
          if (action === 'navigate') await this.callMcp('browser_navigate', { url: url!.href }, sig);
          else {
            const marker = 'about:blank#nano-' + randomUUID();
            this.pendingTabs.add(marker);
            await this.callMcp('browser_tabs', { action: 'new', url: marker }, sig);
            const created = await this.current(sig);
            if (created.url !== marker) throw new Error('New tab changed before binding.');
            this.tabs.add(created.id);
            this.pendingTabs.delete(marker);
            await this.callMcp('browser_navigate', { url: url!.href }, sig);
          }
          const landed = await this.current(sig);
          return text(`Navigated to ${publicUrl(landed.url)}. Use snapshot to observe the page.`);
        } else if (action === 'close_tab') {
          try {
            await this.callMcp('browser_tabs', { action: 'close', index: live.index }, sig);
          } catch (error) {
            if (!this.client && this.seatDiedPendingAck) {
              if (this.releasePromise) await this.releasePromise;
              this.seatDiedPendingAck = false;
              return text('Tab closed; browser seat released.');
            }
            throw error;
          }
          this.tabs.delete(live.id);
          if (!this.tabs.size) {
            await this.release();
            return text('Tab closed; browser seat released.');
          }
          return text('Tab closed.');
        } else if (action === 'upload') {
          if ((await this.uploadFile(field(input, 'path'))) !== file) throw new Error('Upload target changed.');
          await this.callMcp('browser_file_upload', { paths: [file] }, sig);
        } else if (action === 'click') {
          const beforeIds = new Set((await this.inventory(sig)).tabs.map((t) => t.id));
          await this.callMcp('browser_click', { target: input.ref }, sig);
          const after = await this.inventory(sig);
          for (const t of after.tabs) {
            if (!beforeIds.has(t.id)) this.tabs.add(t.id);
          }
          return text(`Action completed on ${publicUrl(after.current.url)}. Use snapshot to verify the result.`);
        } else await this.callMcp('browser_type', { target: input.ref, text: value }, sig);
        return text('Action completed. Use snapshot to verify the result.');
      },
    };
  }

  async close() {
    this.closed = true;
    await this.release();
  }

  private async release() {
    const client = this.client;
    const dir = this.dir;
    const mode = this.mode;
    const tabs = new Set(this.tabs);
    const pendingTabs = new Set(this.pendingTabs);
    this.seatEpoch += 1;
    this.client = undefined;
    this.mode = undefined;
    this.dir = undefined;
    this.connection = undefined;
    this.clipboard = undefined;
    this.seen = undefined;
    this.tabs.clear();
    this.pendingTabs.clear();
    this.seatDiedPendingAck = false;

    await this.enqueueCleanup(async () => {
      try {
        if (mode === 'daily' && client && !isMcpClientClosed(client) && (tabs.size || pendingTabs.size) && dir) {
          // Chrome keeps extension tab groups on disconnect. Leave any tabs added by the user alone.
          const signal = AbortSignal.timeout(5000);
          try {
            if (pendingTabs.size) {
              for (const tab of (await this.inventoryFor(client, dir, signal)).tabs)
                if (pendingTabs.has(tab.url)) tabs.add(tab.id);
            }
            for (const id of tabs) {
              const live = (await this.inventoryFor(client, dir, signal)).tabs.find((t) => t.id === id);
              if (live) await client.call('browser_tabs', { action: 'close', index: live.index }, signal);
            }
          } catch {
            // Transport may die mid-release; still close client and remove temporary seat directory.
          } finally {
            await client.close().catch(() => {});
          }
        } else {
          await client?.close().catch(() => {});
        }
      } finally {
        await removeSeatDir(dir);
      }
    });
  }
}
