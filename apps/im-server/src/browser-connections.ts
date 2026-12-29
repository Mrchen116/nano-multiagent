import type { Browser } from './gateway-user-stream.js';

/** Index only socket ownership. Eligibility and cursor checks stay live for every delivery. */
export class BrowserConnections extends Set<Browser> {
  private readonly users = new Map<string, Set<Browser>>();

  constructor() {
    super();
  }

  override add(browser: Browser): this {
    let devices = this.users.get(browser.userId);
    if (!devices) this.users.set(browser.userId, devices = new Set());
    devices.add(browser);
    return super.add(browser);
  }

  override delete(browser: Browser): boolean {
    if (!super.delete(browser)) return false;
    const devices = this.users.get(browser.userId)!;
    devices.delete(browser);
    if (!devices.size) this.users.delete(browser.userId);
    return true;
  }

  override clear(): void {
    this.users.clear();
    super.clear();
  }

  /** Expose membership without copying every connected ID for a private event. */
  get connected(): ReadonlyMap<string, ReadonlySet<Browser>> {
    return this.users;
  }
}
