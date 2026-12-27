import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { ensurePrivateDirectory } from './platform-io.js';
import { chmod, lstat, mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface LogicalClockTarget {
  advancePartitions(nowMs: number, settle: boolean): Promise<void>;
  tickNode(nowMs: number): Promise<void>;
  isNodeBusy(): boolean;
}

// A killed controller leaves its socket inode behind. Only reclaim the same
// socket after connection refusal, never a live peer, symlink or ordinary file.
async function reclaimStaleClock(path: string): Promise<void> {
  const existing = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!existing?.isSocket()) return;
  const probe = createConnection(path);
  try {
    await once(probe, 'connect');
    throw new Error('Logical clock is already running');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error;
    const current = await lstat(path);
    if (current.dev === existing.dev && current.ino === existing.ino && current.isSocket()) await rm(path);
  } finally { probe.destroy(); }
}

/** Isolated E2E-only monotonic logical clock endpoint; zero HTTP surface and refused in public mode. */
export class LogicalClockController {
  private server?: Server;
  private pipeToken?: string;
  private readonly sockets = new Set<Socket>();
  private currentMs: number;
  private chain: Promise<unknown> = Promise.resolve();
  readonly socketPath: string;

  private constructor(socketPath: string, initialNowMs: number, private readonly target: LogicalClockTarget) {
    this.socketPath = resolve(socketPath);
    this.currentMs = initialNowMs;
  }

  /** Create a logical clock controller strictly when NANO_E2E_LOGICAL_CLOCK_SOCKET is set outside public mode. */
  static fromEnvironment(target: LogicalClockTarget): LogicalClockController | undefined {
    const rawPath = process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET?.trim();
    if (!rawPath) return undefined;
    if (process.env.IM_PUBLIC_MODE === '1') {
      throw new Error('NANO_E2E_LOGICAL_CLOCK_SOCKET is forbidden when IM_PUBLIC_MODE=1');
    }
    const rawInitial = process.env.NANO_E2E_INITIAL_LOGICAL_CLOCK_MS?.trim();
    const parsedInitial = rawInitial ? Number(rawInitial) : Date.now();
    if (!Number.isSafeInteger(parsedInitial) || parsedInitial < Date.now() - 60_000) {
      throw new Error('NANO_E2E_INITIAL_LOGICAL_CLOCK_MS must be a safe integer >= current wall clock');
    }
    return new LogicalClockController(rawPath, Math.max(Date.now(), parsedInitial), target);
  }

  now(): number {
    return this.currentMs;
  }

  async start(): Promise<void> {
    await mkdir(dirname(this.socketPath), { recursive: true, mode: 0o700 });
    const windows = process.platform === 'win32';
    const address = windows ? `\\\\.\\pipe\\nano-clock-${randomUUID()}` : this.socketPath;
    const server = createServer(socket => this.attachSocket(socket));
    if (windows) this.pipeToken = randomUUID();
    else await reclaimStaleClock(this.socketPath);
    server.listen(address);
    await once(server, 'listening');
    this.server = server;
    try {
      if (!windows) {
        await chmod(address, 0o600);
        return;
      }
      // Publish only a fully populated private directory. Never repair the
      // caller's parent ACL, reuse an existing path or expose the token in argv.
      const stage = this.socketPath + '.' + randomUUID();
      await ensurePrivateDirectory(stage);
      try {
        await writeFile(resolve(stage, 'endpoint.json'), JSON.stringify({address, token: this.pipeToken}), {flag:'wx'});
        await rename(stage, this.socketPath);
      } finally {
        await rm(stage, {recursive:true, force:true});
      }
    } catch (error) {
      await this.stopListening();
      throw error;
    }
  }

  private async stopListening(): Promise<void> {
    const active = this.server;
    this.server = undefined;
    if (active) {
      const closed = new Promise<void>(done => active.close(() => done()));
      for (const socket of this.sockets) socket.destroy();
      await closed;
    }
  }

  async close(): Promise<void> {
    if (!this.server) return;
    await this.stopListening();
    // Node unlinks its Unix socket on close. The Windows discovery directory
    // belongs to this instance only while its original credential is present.
    if (this.pipeToken) {
      const file = resolve(this.socketPath, 'endpoint.json');
      if (JSON.parse(await readFile(file, 'utf8')).token === this.pipeToken) {
        await rm(file);
        await rmdir(this.socketPath);
      }
    }
  }

  async advance(input: { targetIso?: string; targetMs?: number; settle?: boolean }): Promise<{ nowMs: number; nowIso: string }> {
    const run = this.chain.catch(() => {}).then(async () => {
      const nextMs = typeof input.targetMs === 'number'
        ? input.targetMs
        : typeof input.targetIso === 'string'
          ? Date.parse(input.targetIso)
          : NaN;
      if (!Number.isSafeInteger(nextMs)) throw new Error('clock.advance requires a valid targetIso or targetMs');
      if (nextMs < this.currentMs) throw new Error(`Logical clock is monotonic: target ${nextMs} < current ${this.currentMs}`);
      const settle = input.settle !== false;
      this.currentMs = nextMs;
      await this.target.advancePartitions(nextMs, settle);
      await this.target.tickNode(nextMs);
      if (settle) {
        const deadline = Date.now() + 180_000;
        for (;;) {
          await this.target.advancePartitions(nextMs, true);
          if (!this.target.isNodeBusy()) break;
          if (Date.now() > deadline) throw new Error('Logical clock settle timed out while node work remained active');
          await new Promise<void>(r => setTimeout(r, 100));
        }
      }
      return { nowMs: this.currentMs, nowIso: new Date(this.currentMs).toISOString() };
    });
    this.chain = run;
    return run;
  }

  private attachSocket(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => this.sockets.delete(socket));
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    lines.on('line', line => {
      if (!line.trim()) return;
      void (async () => {
        let id: unknown = null;
        try {
          const req = JSON.parse(line) as { token?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
          if (this.pipeToken && req.token !== this.pipeToken) throw new Error('Invalid logical clock credential');
          id = req.id ?? null;
          let result: unknown;
          if (req.method === 'clock.status') {
            result = { nowMs: this.currentMs, nowIso: new Date(this.currentMs).toISOString() };
          } else if (req.method === 'clock.advance') {
            result = await this.advance((req.params ?? {}) as { targetIso?: string; targetMs?: number; settle?: boolean });
          } else {
            throw new Error(`Unsupported logical clock method: ${String(req.method)}`);
          }
          socket.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
        } catch (error) {
          socket.write(JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
          }) + '\n');
        }
      })();
    });
  }
}
