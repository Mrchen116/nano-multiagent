import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

/** Return a quoted ESM specifier for generated fixture source, including Windows drive paths. */
export function fixtureImport(entry: string): string {
  return JSON.stringify(pathToFileURL(require.resolve(entry)).href);
}
