import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const releasePreload = ['--require', fileURLToPath(new URL('./release-commands.cjs', import.meta.url))];

export function releaseEnvironment(root: string) {
  const { SystemRoot, TEMP, TMP, TMPDIR, PATH } = process.env;
  return { SystemRoot, TEMP, TMP, TMPDIR, PATH, RELEASE_FIXTURE_DIR: root };
}

export async function releaseCommand(root: string, name: string, source: string) {
  await writeFile(join(root, name + '.cjs'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const dir = __dirname;
    ${source}
  `);
}

export function downloadCommand(root: string, url: string, archive: string) {
  return releaseCommand(root, 'curl', `
    const assert = require('node:assert/strict');
    assert.equal(args[0], '--disable');
    assert(!args.includes('--header') && !args.includes('--user'));
    assert.deepEqual(args.slice(-7, -1), ['--proto', '=https', '--proto-redir', '=https', ${JSON.stringify(url)}, '-o']);
    fs.copyFileSync(${JSON.stringify(archive)}, args.at(-1));
  `);
}
