import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** Install a Node protocol peer in a private test directory and return its executable path. */
export function writeCliFixture(path: string, source: string): string {
  const script = source.replace(/^#![^\n]*\n/, '');
  if (process.platform !== 'win32') {
    writeFileSync(path, `#!${process.execPath}\n${script}`, { mode: 0o755 });
    return path;
  }

  const module = path.endsWith('.mjs') ? path : path + '.cjs';
  writeFileSync(module, script);
  const command = path + '.cmd';
  writeFileSync(command, `@echo off\r\n@"${process.execPath}" "${module}" %*\r\n`);
  return command;
}

/** Keep Git and process utilities available without falling through to a developer's CLI. */
export function cliFixturePath(bin: string): string {
  if (process.platform !== 'win32') return [bin, '/usr/bin', '/bin'].join(delimiter);
  const system = join(process.env.SystemRoot!, 'System32');
  const git = process.env.PATH?.split(delimiter).find(dir => existsSync(join(dir, 'git.exe')));
  return [bin, system, ...(git ? [git] : [])].join(delimiter);
}
