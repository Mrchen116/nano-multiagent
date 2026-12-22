import { spawn } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { processBirth } from '../src/lifecycle.js';
import { backgroundCli } from './gateway-release-fixture.js';

/** Launch a controlled process behind the same stop transport used by the CLI. */
export async function lockSentinels(config: string) {
  const path = await realpath(config);
  const home = dirname(path);
  const windows = process.platform === 'win32';
  // Only this test's private copy is replaced. The stop/status commands always run the real CLI.
  const entry = windows ? await backgroundCli() : join(home, 'sentinel.mjs');
  return async (delayMs: number) => {
    const marker = join(home, 'sentinel-' + delayMs);
    await writeFile(entry, `
      import {writeFileSync} from 'node:fs';
      import {createInterface} from 'node:readline';
      const marker = ${JSON.stringify(marker)};
      const stop = () => {
        writeFileSync(marker + '.stop', String(process.pid));
        if (${delayMs}) setTimeout(() => process.exit(0), ${delayMs});
      };
      if (process.platform === 'win32') createInterface({input:process.stdin}).on('line', line => {
        if (line === 'stop') stop();
      });
      else process.on('SIGTERM', stop);
      setInterval(() => {}, 1000);
      writeFileSync(marker, String(process.pid));
    `);
    const child = windows
      ? spawn(join(dirname(entry), 'GatewayHost.exe'), ['serve', path, '30000'], {windowsHide:true})
      : spawn(process.execPath, [entry]);
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise<number | null>(resolve => child.once('exit', resolve));
    try {
      // The native controller PID and the Gateway PID are different.
      await expect.poll(() => readFile(marker, 'utf8').catch(() => ''), {timeout:5000}).toMatch(/^[1-9]\d*$/);
      const pid = Number(await readFile(marker, 'utf8'));
      const birth = await processBirth(pid);
      expect(birth).toBeTruthy();
      await writeFile(join(home, '.gateway-state.json'), JSON.stringify({
        pid, config_path:path, process_start:birth, ready:true,
      }));
      return {
        child, exited, pid,
        async assertStopped() {
          expect(await exited, stderr).toBe(0);
          expect(await readFile(marker + '.stop', 'utf8')).toBe(String(pid));
          expect(await processBirth(pid)).toBeUndefined();
        },
      };
    } catch (error) {
      child.kill('SIGKILL');
      await exited;
      throw new Error(`Sentinel startup failed: ${stderr}`, {cause:error});
    }
  };
}
