import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** Install a Node protocol peer in a private test directory and return its executable path. */
export function writeCliFixture(path: string, source: string): string {
  const esm = path.endsWith('.mjs');
  const script = esm ? path : path + '.cjs';
  writeFileSync(script, source);
  if (process.platform === 'win32') {
    const command = path + '.cmd';
    writeFileSync(command, `@echo off\r\n@"${process.execPath}" "${script}" %*\r\n`);
    return command;
  }

  // An interpreter path containing spaces cannot be embedded in a shebang.
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const command = esm ? path + '.sh' : path;
  writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });
  return command;
}

/** Keep Git and process utilities available without falling through to a developer's CLI. */
export function cliFixturePath(bin: string): string {
  const windows = process.platform === 'win32';
  const extensions = windows ? ['.exe', '.cmd', '.bat'] : [''];
  const hasCli = (dir: string) => ['codex', 'claude', 'agy'].some(name =>
    extensions.some(ext => existsSync(join(dir, name + ext))));
  const system = windows ? [join(process.env.SystemRoot!, 'System32')] : ['/usr/bin', '/bin'];
  if (windows) {
    const git = process.env.PATH?.split(delimiter).find(dir =>
      isAbsolute(dir) && existsSync(join(dir, 'git.exe')) && !hasCli(dir));
    if (git) system.push(git);
  }
  return [bin, ...system.filter(dir => !hasCli(dir))].join(delimiter);
}
