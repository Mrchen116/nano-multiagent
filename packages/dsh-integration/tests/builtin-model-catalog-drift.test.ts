import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_MODEL_CATALOG } from '@nano/product-contracts/builtin-model-catalog';
import { isProtectedCredentialTarget } from '../src/credentials/guard.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('BUILTIN_MODEL_CATALOG & nodeCredentialsDir guard', () => {
  it('exports a complete non-empty zero-DSH built-in provider catalog including core providers', () => {
    expect(BUILTIN_MODEL_CATALOG.length).toBeGreaterThanOrEqual(20);
    const providers = new Set(BUILTIN_MODEL_CATALOG.map(item => item.provider));
    expect(providers.has('openai')).toBe(true);
    expect(providers.has('anthropic')).toBe(true);
    expect(providers.has('google')).toBe(true);
    expect(providers.has('deepseek')).toBe(true);
    expect(providers.has('openai-codex')).toBe(true);
    for (const entry of BUILTIN_MODEL_CATALOG) {
      expect(entry.provider.length).toBeGreaterThan(0);
      expect(entry.display_name.length).toBeGreaterThan(0);
      expect(entry.models.length).toBeGreaterThan(0);
    }
  });

  it('blocks file access and directory-wide searches over nodeCredentialsDir (vault.key, *.enc.json, grants.sqlite3)', () => {
    const root = mkdtempSync(join(tmpdir(), 'nano-cred-guard-'));
    tempDirs.push(root);
    const nodeCredentialsDir = join(root, 'node-state', 'credentials');
    const opts = { nodeCredentialsDir };

    expect(isProtectedCredentialTarget(join(nodeCredentialsDir, 'vault.key'), root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(nodeCredentialsDir, 'abc123.enc.json'), root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(nodeCredentialsDir, 'grants.sqlite3'), root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(root, 'node-state'), root, opts, true)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(root, 'workspace', 'README.md'), root, opts)).toBeUndefined();
  });
});
