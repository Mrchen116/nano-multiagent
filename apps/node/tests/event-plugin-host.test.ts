import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ManagedEventSourceItem } from '@nano/product-contracts/event-sources';
import { LocalEventPluginRuntime } from '../src/event-plugin-host.js';

describe('LocalEventPluginRuntime', () => {
  it('spawns structured command with shell:false, parses NDJSON events, restarts on crash, and stops cleanly', async () => {
    const dir = await mkdtemp(join(process.platform === 'win32' ? homedir() : tmpdir(), 'nano-plugin-host-'));
    const cwd = process.platform === 'win32' ? join('~', relative(homedir(), dir)) : dir;
    const scriptPath = join(dir, 'plugin.mjs');
    const crashFlag = join(dir, 'crashed-once');
    await writeFile(
      scriptPath,
      `
import { existsSync, writeFileSync } from 'node:fs';
const stateDir = process.env.NANO_EVENT_STATE_DIR;
const secret = process.env.PLUGIN_SECRET || '';
console.log(JSON.stringify({ type: 'heartbeat' }));
console.log('not-json-should-be-ignored');
console.log(JSON.stringify({
  type: 'event',
  external_event_id: existsSync(${JSON.stringify(crashFlag)}) ? 'evt-after-restart' : 'evt-first',
  delivery: 'immediate_wake',
  title: 'Door unlocked',
  summary: 'secret=' + secret + ',dir=' + Boolean(stateDir),
}));
if (!existsSync(${JSON.stringify(crashFlag)})) {
  writeFileSync(${JSON.stringify(crashFlag)}, '1');
  process.exit(1);
}
setInterval(() => {}, 10_000);
      `.trim(),
    );

    const emitted: { external_event_id: string; delivery: string; title: string; summary?: string }[] = [];
    const states: string[] = [];
    const source: ManagedEventSourceItem = {
      source_id: 'es-plugin-1',
      node_id: 'node-1',
      agent_id: 'pa',
      source_type: 'local_plugin',
      display_name: 'Smart Lock Watcher',
      enabled: true,
      config: { command: process.execPath, args: [scriptPath], cwd },
      secret_revision: 1,
      source_revision: 1,
    };

    const runtime = new LocalEventPluginRuntime({
      source,
      secret: { PLUGIN_SECRET: 's3cr3t' },
      stateDir: join(dir, 'state'),
      backoffMs: [100, 200],
      stopTimeoutMs: 500,
      onEmit: async ev => {
        emitted.push({
          external_event_id: ev.external_event_id,
          delivery: ev.delivery,
          title: ev.title,
          summary: ev.summary,
        });
      },
      onStatus: report => { states.push(report.state); },
      onError: () => {},
    });

    try {
      await runtime.start();
      await expect.poll(() => emitted.map(e => e.external_event_id), { timeout: 5000 }).toEqual([
        'evt-first',
        'evt-after-restart',
      ]);
      expect(emitted[0]?.summary).toBe('secret=s3cr3t,dir=true');
      expect(states).toContain('error');
      expect(states).toContain('running');
      await runtime.stop();
    } finally {
      await runtime.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
