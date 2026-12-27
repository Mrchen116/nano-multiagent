import type { ComputerBackend, ComputerContent, PreparedAction } from './backend.js';
import { BrowserBackend } from './browser.js';
import { DesktopBackend } from './desktop.js';
import type { ComputerSurface } from './surface-lock.js';
import type { HostComputerExecutor } from '../mcp/host-gateway.js';

/**
 * Zero-DSH host-side `computer_use` executor shared by external CLI main agents.
 *
 * Manages lazy per-surface `BrowserBackend` / `DesktopBackend` seats and exposes
 * both `prepare()` (for post-prepare guardrail review) and `execute()`.
 */
export class HostComputerService implements HostComputerExecutor {
  private readonly backends = new Map<ComputerSurface, ComputerBackend>();

  constructor(private readonly getDefaultCwd: () => string = () => process.cwd()) {}

  private backendFor(surface: ComputerSurface): ComputerBackend {
    let backend = this.backends.get(surface);
    if (!backend) {
      const cwd = this.getDefaultCwd();
      backend = surface === 'desktop' ? new DesktopBackend(cwd) : new BrowserBackend(cwd);
      this.backends.set(surface, backend);
    }
    return backend;
  }

  /** Prepare one `computer_use` action and collect host-verified observation evidence before execution. */
  async prepare(
    args: { surface: ComputerSurface; action: string; input?: Record<string, unknown>; request_ref?: string },
    signal: AbortSignal,
  ): Promise<PreparedAction> {
    const backend = this.backendFor(args.surface);
    return backend.prepare(args.action, args.input ?? {}, signal);
  }

  /** Execute one `computer_use` action against the selected host surface. */
  async execute(
    args: { surface: ComputerSurface; action: string; input?: Record<string, unknown>; request_ref?: string },
    signal: AbortSignal,
  ): Promise<ComputerContent[]> {
    const prepared = await this.prepare(args, signal);
    return prepared.run(signal);
  }

  /** Close all open browser/desktop backend seats cleanly. */
  async close(): Promise<void> {
    const active = [...this.backends.values()];
    this.backends.clear();
    await Promise.allSettled(active.map(backend => backend.close()));
  }
}
