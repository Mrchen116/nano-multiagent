import { spawn } from 'node:child_process';
import { once } from 'node:events';

// Node generally allows delete sharing. FileShare.Read models an editor or scanner that denies it.
export async function holdFile(path: string) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    "$held = [IO.File]::Open($env:NANO_HELD_FILE, 'Open', 'Read', 'Read')",
    "[Console]::WriteLine('held')",
    '[void][Console]::ReadLine()',
    '$held.Dispose()',
  ].join('; ')], { env: {...process.env, NANO_HELD_FILE: path}, windowsHide: true });
  const exited = once(child, 'close');
  try {
    const first = await Promise.race([once(child.stdout, 'data'), exited]);
    if (String(first[0]).trim() !== 'held') throw new Error('Windows fixture failed to hold the file');
  } catch (error) {
    child.stdin.end();
    throw error;
  }
  return async () => {
    if (!child.stdin.writableEnded) child.stdin.end('\n');
    await exited;
  };
}
