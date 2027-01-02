import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'darwin')('native macOS identity matches ps for a live group leader and rejects dead PIDs', async () => {
  const { nativeBirth, nativeGroupCommand } = await import('../src/darwin-process.js');
  const child = spawn('/bin/sleep', ['15'], { detached: true, stdio: 'ignore' });
  const exited = once(child, 'exit');
  const pid = child.pid!;
  const ps = (format: string) => execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', format], {encoding:'utf8'}).trim();
  try {
    expect(nativeBirth(pid)).toBe(ps('lstart='));
    expect(nativeGroupCommand(pid)).toBe(ps('pgid=,command=').replace(/\s+/, ' '));
    expect(nativeBirth(-1)).toBeUndefined();
  } finally {
    child.kill();
    await exited;
  }
  expect(nativeBirth(pid)).toBeUndefined();
  expect(nativeGroupCommand(pid)).toBe('');
});
