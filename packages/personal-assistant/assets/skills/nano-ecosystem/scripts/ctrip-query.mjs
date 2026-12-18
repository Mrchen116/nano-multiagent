#!/usr/bin/env node
/**
 * Fixed-endpoint official Ctrip Wendao query helper for nano-pa-ecosystem.
 *
 * Security invariants:
 * - Destination URL is hardcoded to the official Ctrip Wendao endpoint and cannot be overridden by CLI args or env.
 * - Supports safe cross-platform local legacy credential detection (`--check-local-file`) and consumption (`--use-local-file`)
 *   without ever printing the credential to stdout/stderr.
 * - Redacts the active token from any error or response text before output.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CTRIP_OFFICIAL_ENDPOINT = 'https://wendao-skill-prod.ctrip.com/skill/query';

/** Resolve the legacy tripai-skill local API key file path cross-platform. */
export function legacyKeyFilePath(homeDir = homedir()) {
  return join(homeDir, '.config', 'tripai-skill', 'api_key');
}

/** Read the trimmed local legacy API key if present and non-empty, else null. */
export async function readLegacyKey(homeDir = homedir()) {
  try {
    const raw = await readFile(legacyKeyFilePath(homeDir), 'utf8');
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/** Redact exact token occurrences from any string before emitting to stdout/stderr. */
export function redactToken(text, token) {
  if (!token) return text;
  let out = String(text).split(token).join('[REDACTED_CREDENTIAL]');
  const encoded = encodeURIComponent(token);
  if (encoded !== token) {
    out = out.split(encoded).join('[REDACTED_CREDENTIAL]');
  }
  return out;
}

/** Parse CLI arguments for ctrip-query.mjs. */
export function parseArgs(argv) {
  let checkLocalFile = false;
  let useLocalFile = false;
  let query = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check-local-file') {
      checkLocalFile = true;
    } else if (arg === '--use-local-file') {
      useLocalFile = true;
    } else if (arg === '--query') {
      query = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--query=')) {
      query = arg.slice('--query='.length);
    }
  }
  return { checkLocalFile, useLocalFile, query };
}

/**
 * Execute the fixed-endpoint Ctrip Wendao command logic.
 *
 * Args:
 *   argv: CLI arguments (excluding node and script path).
 *   deps: Optional injectable dependencies for isolated unit testing.
 * Returns:
 *   Exit code and redacted stdout/stderr strings.
 */
export async function runCtripQuery(argv, deps = {}) {
  const args = parseArgs(argv);
  const homeDir = deps.homeDir ?? homedir();

  if (args.checkLocalFile) {
    const existing = await readLegacyKey(homeDir);
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ exists: existing !== null })}\n`,
      stderr: '',
    };
  }

  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) {
    return {
      exitCode: 2,
      stdout: '',
      stderr: 'Missing required --query argument.\n',
    };
  }

  const env = deps.env ?? process.env;
  let token = '';
  if (args.useLocalFile) {
    token = (await readLegacyKey(homeDir)) ?? '';
  } else {
    token = (env.TRIPAI_API_KEY ?? '').trim();
  }

  if (!token) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: args.useLocalFile
        ? 'Local Ctrip API key file is missing or empty.\n'
        : 'TRIPAI_API_KEY environment variable is missing.\n',
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(CTRIP_OFFICIAL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        token,
        query,
        source: 'github',
      }),
    });
    const text = redactToken(await response.text(), token);
    if (!response.ok) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `Ctrip Wendao HTTP ${response.status}: ${text.slice(0, 1000)}\n`,
      };
    }
    return {
      exitCode: 0,
      stdout: text.endsWith('\n') ? text : `${text}\n`,
      stderr: '',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Ctrip Wendao request failed: ${redactToken(message, token)}\n`,
    };
  }
}

const isMain = process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isMain) {
  runCtripQuery(process.argv.slice(2)).then((result) => {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.exitCode);
  });
}
