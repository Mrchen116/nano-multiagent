import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareDesktopShellProtocol,
  compareDesktopShellProtocolBaseCompatibility,
  compareDesktopShellProtocolTransition,
  computeDesktopShellContractFingerprint,
  resolveContractBaseRef,
  toContractRelativeKey,
  type DesktopShellContractSurface,
  type DesktopShellProtocolSpec,
} from '../../../scripts/contract-inventory/desktop-shell-protocol.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function makeSpec(
  macVer = 8,
  winVer = 9,
  optionalCapabilities: DesktopShellProtocolSpec['optional_capabilities'] = {},
  fingerprint = 'fp-base',
): DesktopShellProtocolSpec {
  return {
    platforms: {
      'desktop-darwin-arm64': { shell_protocol: macVer },
      'desktop-win32-x64': { shell_protocol: winVer },
    },
    optional_capabilities: optionalCapabilities,
    contract_fingerprint: fingerprint,
  };
}

function makeSurface(overrides?: Partial<DesktopShellContractSurface>): DesktopShellContractSurface {
  return {
    desktopHttp: {
      context: { method: 'GET', path: '/desktop/v1/context', body: 'none' },
      switchServer: { method: 'PUT', path: '/desktop/v1/server', body: 'json' },
    },
    desktopHttpBodies: {
      bodies: {
        switchServer: ':SwitchServerBody',
      },
      referencedTypes: {
        'desktop-http.ts#SwitchServerBody': 'interface SwitchServerBody { origin: string; }',
      },
    },
    desktopQueries: {
      context: { required: [], optional: ['mode'] },
    },
    desktopHistorySocket: { request: { type: 'object' }, reply: { type: 'object' } },
    desktopBoot: { global: '__DESKTOP__', payload: { type: 'object' } },
    desktopWindowBridge: { shellReady: 'ready', events: ['nav'], navigation: { type: 'object' } },
    ...overrides,
  };
}

describe('desktop-shell-protocol compatibility & cross-platform normalization', () => {
  it('normalizes Windows backslash declaration paths into OS-independent POSIX contract keys', () => {
    expect(
      toContractRelativeKey(
        'C:\\Users\\dev\\nano\\packages\\product-contracts\\src',
        'C:\\Users\\dev\\nano\\packages\\product-contracts\\src\\sub\\desktop-http.ts',
        'SwitchServerBody',
      ),
    ).toBe('sub/desktop-http.ts#SwitchServerBody');
    expect(
      toContractRelativeKey(
        '/repo/packages/product-contracts/src',
        '/repo/packages/product-contracts/src/desktop-http.ts',
        'Bodies',
      ),
    ).toBe('desktop-http.ts#Bodies');
  });

  it('passes unchanged surfaces and rejects shell_protocol downgrades', () => {
    const baseSpec = makeSpec(8, 9);
    const baseSurface = makeSurface();
    expect(compareDesktopShellProtocolTransition(baseSpec, baseSurface, baseSpec, baseSurface)).toEqual([]);

    const downgraded = makeSpec(7, 9);
    const errors = compareDesktopShellProtocolTransition(baseSpec, baseSurface, downgraded, baseSurface);
    expect(errors.some((e) => e.includes('decreased from 8 to 7'))).toBe(true);
  });

  it('blocks breaking route/body/query/bridge changes when --ack-shell-protocol does not bump shell_protocol', () => {
    const baseSpec = makeSpec(8, 9);
    const baseSurface = makeSurface();

    // 1. Removed operation
    const removedOpSurface = makeSurface({
      desktopHttp: { context: baseSurface.desktopHttp.context },
    });
    expect(
      compareDesktopShellProtocolTransition(baseSpec, baseSurface, makeSpec(8, 9, {}, 'fp-new'), removedOpSurface).join('\n'),
    ).toContain('removed desktopHttp operation "switchServer"');

    // 2. Modified existing operation
    const mutatedOpSurface = makeSurface({
      desktopHttp: {
        ...baseSurface.desktopHttp,
        switchServer: { method: 'POST', path: '/desktop/v1/server', body: 'json' },
      },
    });
    expect(
      compareDesktopShellProtocolTransition(baseSpec, baseSurface, makeSpec(8, 9, {}, 'fp-new'), mutatedOpSurface).join('\n'),
    ).toContain('modified desktopHttp operation "switchServer"');

    // 3. Added non-optional operation
    const nonOptionalSurface = makeSurface({
      desktopHttp: {
        ...baseSurface.desktopHttp,
        newRequired: { method: 'POST', path: '/desktop/v1/new-required', body: 'none' },
      },
    });
    expect(
      compareDesktopShellProtocolTransition(baseSpec, baseSurface, makeSpec(8, 9, {}, 'fp-new'), nonOptionalSurface).join('\n'),
    ).toContain('added non-optional desktopHttp operation "newRequired"');

    // 4. Modified referenced body type
    const mutatedRefSurface = makeSurface({
      desktopHttpBodies: {
        bodies: { switchServer: ':SwitchServerBody' },
        referencedTypes: {
          'desktop-http.ts#SwitchServerBody': 'interface SwitchServerBody { origin: string; requiredFlag: boolean; }',
        },
      },
    });
    expect(
      compareDesktopShellProtocolTransition(baseSpec, baseSurface, makeSpec(8, 9, {}, 'fp-new'), mutatedRefSurface).join('\n'),
    ).toContain('modified or removed referenced body contract type "desktop-http.ts#SwitchServerBody"');

    // 5. Partial bump (only mac bumped, win unbumped) still blocks unbumped platform
    const partialBumpErrors = compareDesktopShellProtocolTransition(
      baseSpec,
      baseSurface,
      makeSpec(9, 9, {}, 'fp-new'),
      removedOpSurface,
    );
    expect(partialBumpErrors.join('\n')).toContain('desktop-win32-x64');
    expect(partialBumpErrors.join('\n')).not.toContain('desktop-darwin-arm64');

    // 6. Bumping all platforms allows breaking changes
    expect(
      compareDesktopShellProtocolTransition(baseSpec, baseSurface, makeSpec(9, 10, {}, 'fp-new'), removedOpSurface),
    ).toEqual([]);
  });

  it('allows additive optional_capabilities with fallback without bumping shell_protocol', () => {
    const baseSpec = makeSpec(8, 9);
    const baseSurface = makeSurface();
    const headSpec = makeSpec(
      8,
      9,
      {
        newPreview: {
          operations: ['previewOpen'],
          min_shell_protocol: { 'desktop-darwin-arm64': 8, 'desktop-win32-x64': 9 },
          fallback: 'falls back to inline browser preview when host returns 404/405',
        },
      },
      'fp-opt',
    );
    const headSurface = makeSurface({
      desktopHttp: {
        ...baseSurface.desktopHttp,
        previewOpen: { method: 'POST', path: '/desktop/v1/preview', body: 'json' },
      },
      desktopHttpBodies: {
        bodies: {
          ...baseSurface.desktopHttpBodies.bodies,
          previewOpen: ':PreviewBody',
        },
        referencedTypes: {
          ...baseSurface.desktopHttpBodies.referencedTypes,
          'desktop-http.ts#PreviewBody': 'interface PreviewBody { url: string; }',
        },
      },
      desktopQueries: {
        ...baseSurface.desktopQueries,
        previewOpen: { required: [], optional: ['tab'] },
      },
    });

    expect(compareDesktopShellProtocolTransition(baseSpec, baseSurface, headSpec, headSurface)).toEqual([]);

    // Adding a query to an EXISTING operation still fails even if another op is optional
    const mutatedExistingQuery = makeSurface({
      ...headSurface,
      desktopQueries: {
        ...headSurface.desktopQueries,
        context: { required: ['requiredNow'], optional: ['mode'] },
      },
    });
    expect(
      compareDesktopShellProtocolTransition(baseSpec, baseSurface, headSpec, mutatedExistingQuery).join('\n'),
    ).toContain('modified or removed desktopQueries for "context"');
  });

  it('validates live repo contract and base compatibility against HEAD cleanly, and fails closed on corrupt manifests', async () => {
    expect(compareDesktopShellProtocol(REPO_ROOT)).toEqual([]);
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    expect(await compareDesktopShellProtocolBaseCompatibility(REPO_ROOT, headSha)).toEqual([]);

    const { fingerprint } = computeDesktopShellContractFingerprint(REPO_ROOT);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);

    // Invalid base ref fails closed
    const badRefErrors = await compareDesktopShellProtocolBaseCompatibility(REPO_ROOT, 'nonexistent-ref-0000');
    expect(badRefErrors.length).toBeGreaterThan(0);

    // Corrupt change manifest fails closed
    const tmp = mkdtempSync(join(tmpdir(), 'nano-manifest-test-'));
    try {
      const corruptPath = join(tmp, 'manifest.json');
      writeFileSync(corruptPath, '{invalid-json');
      const res = resolveContractBaseRef(REPO_ROOT, [], { CHANGE_MANIFEST: corruptPath });
      expect(res.baseRef).toBeNull();
      expect(res.error).toContain('Failed to read change manifest');

      const validPath = join(tmp, 'valid-manifest.json');
      writeFileSync(validPath, JSON.stringify({ merge_base: headSha }));
      expect(resolveContractBaseRef(REPO_ROOT, [], { CHANGE_MANIFEST: validPath })).toEqual({ baseRef: headSha });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('materializes base git commit contracts and blocks unbumped breaking changes end-to-end', async () => {
    const tmpRepo = mkdtempSync(join(tmpdir(), 'nano-shell-compat-repo-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: tmpRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q', '-b', 'develop');
      git('config', 'user.name', 'Contract Test');
      git('config', 'user.email', 'contract@example.test');
      cpSync(resolve(REPO_ROOT, 'packages/product-contracts/src'), join(tmpRepo, 'packages/product-contracts/src'), {
        recursive: true,
      });
      cpSync(
        resolve(REPO_ROOT, 'packages/product-contracts/package.json'),
        join(tmpRepo, 'packages/product-contracts/package.json'),
      );

      // Modify base commit's desktop-http.ts to contain an operation that HEAD "removes" (triggers real base extraction).
      const httpPath = join(tmpRepo, 'packages/product-contracts/src/desktop-http.ts');
      const originalHttp = readFileSync(httpPath, 'utf8');
      const baseHttp = originalHttp.replace(
        "  bootstrap: route('GET', '/desktop/bootstrap', 'none'),",
        "  bootstrap: route('GET', '/desktop/bootstrap', 'none'),\n  legacyRemovedOp: route('GET', '/desktop/v1/legacy-removed', 'none'),",
      );
      expect(baseHttp).not.toBe(originalHttp);
      writeFileSync(httpPath, baseHttp);

      const specPath = join(tmpRepo, 'packages/product-contracts/src/desktop-shell-protocol.json');
      const headSpec = JSON.parse(readFileSync(specPath, 'utf8')) as DesktopShellProtocolSpec;
      writeFileSync(specPath, JSON.stringify({ ...headSpec, contract_fingerprint: '0'.repeat(64) }, null, 2) + '\n');
      git('add', '-A');
      git('commit', '-qm', 'base with legacyRemovedOp');
      const baseSha = git('rev-parse', 'HEAD');

      // Restore HEAD's desktop-http.ts (removing legacyRemovedOp) without bumping shell_protocol.
      writeFileSync(httpPath, originalHttp);
      writeFileSync(specPath, JSON.stringify(headSpec, null, 2) + '\n');
      git('add', '-A');
      git('commit', '-qm', 'head removes legacyRemovedOp without bump');

      const blocked = await compareDesktopShellProtocolBaseCompatibility(tmpRepo, baseSha);
      expect(blocked.join('\n')).toContain('removed desktopHttp operation "legacyRemovedOp"');

      // Bumping both platforms in specOverride unblocks the breaking change.
      const bumpedSpec: DesktopShellProtocolSpec = {
        ...headSpec,
        platforms: {
          'desktop-darwin-arm64': { shell_protocol: headSpec.platforms['desktop-darwin-arm64'].shell_protocol + 1 },
          'desktop-win32-x64': { shell_protocol: headSpec.platforms['desktop-win32-x64'].shell_protocol + 1 },
        },
      };
      expect(
        await compareDesktopShellProtocolBaseCompatibility(tmpRepo, baseSha, { specOverride: bumpedSpec }),
      ).toEqual([]);
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('compares synthetic PR merge checkouts against develop base.sha so prior develop bumps cannot mask PR breaks', async () => {
    const tmpRepo = mkdtempSync(join(tmpdir(), 'nano-shell-merge-repo-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: tmpRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q', '-b', 'develop');
      git('config', 'user.name', 'Contract Test');
      git('config', 'user.email', 'contract@example.test');
      cpSync(resolve(REPO_ROOT, 'packages/product-contracts/src'), join(tmpRepo, 'packages/product-contracts/src'), {
        recursive: true,
      });
      cpSync(
        resolve(REPO_ROOT, 'packages/product-contracts/package.json'),
        join(tmpRepo, 'packages/product-contracts/package.json'),
      );

      const httpPath = join(tmpRepo, 'packages/product-contracts/src/desktop-http.ts');
      const specPath = join(tmpRepo, 'packages/product-contracts/src/desktop-shell-protocol.json');
      const originalHttp = readFileSync(httpPath, 'utf8');
      const originalSpec = JSON.parse(readFileSync(specPath, 'utf8')) as DesktopShellProtocolSpec;

      // MB: base commit with legacyRemovedOp at (8, 9)
      const mbHttp = originalHttp.replace(
        "  bootstrap: route('GET', '/desktop/bootstrap', 'none'),",
        "  bootstrap: route('GET', '/desktop/bootstrap', 'none'),\n  legacyRemovedOp: route('GET', '/desktop/v1/legacy-removed', 'none'),",
      );
      writeFileSync(httpPath, mbHttp);
      writeFileSync(specPath, JSON.stringify({ ...originalSpec, contract_fingerprint: '0'.repeat(64) }, null, 2) + '\n');
      git('add', '-A');
      git('commit', '-qm', 'MB base');
      const mbSha = git('rev-parse', 'HEAD');

      // PR branch from MB removes legacyRemovedOp without bumping past develop's future bump
      git('checkout', '-qb', 'pr-branch');
      writeFileSync(httpPath, originalHttp);
      git('add', '-A');
      git('commit', '-qm', 'PR removes legacyRemovedOp without bump');
      const prHeadSha = git('rev-parse', 'HEAD');

      // develop advances independently with a shell_protocol bump to (mac+1, win+1)
      git('checkout', '-q', 'develop');
      const developSpec: DesktopShellProtocolSpec = {
        ...originalSpec,
        platforms: {
          'desktop-darwin-arm64': { shell_protocol: originalSpec.platforms['desktop-darwin-arm64'].shell_protocol + 1 },
          'desktop-win32-x64': { shell_protocol: originalSpec.platforms['desktop-win32-x64'].shell_protocol + 1 },
        },
        contract_fingerprint: '1'.repeat(64),
      };
      writeFileSync(specPath, JSON.stringify(developSpec, null, 2) + '\n');
      git('add', '-A');
      git('commit', '-qm', 'develop advances shell_protocol');
      const developBaseSha = git('rev-parse', 'HEAD');

      // Synthetic GitHub PR merge commit: HEAD = merge(developBaseSha, prHeadSha)
      git('merge', '--no-ff', '-m', 'synthetic PR merge', 'pr-branch');
      const mergedHeadSpec = { ...developSpec, contract_fingerprint: originalSpec.contract_fingerprint };
      writeFileSync(specPath, JSON.stringify(mergedHeadSpec, null, 2) + '\n');

      // Resolving via NANO_CONTRACT_BASE_REF + HEAD must resolve developBaseSha (NOT mbSha!)
      const envRes = resolveContractBaseRef(tmpRepo, [], {
        NANO_CONTRACT_BASE_REF: developBaseSha,
        NANO_CONTRACT_HEAD_REF: 'HEAD',
      });
      expect(envRes).toEqual({ baseRef: developBaseSha });

      // Resolving via CHANGE_MANIFEST with base_sha must also resolve developBaseSha (NOT mbSha!)
      const manifestPath = join(tmpRepo, 'pr-manifest.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({ base_sha: developBaseSha, merge_base: mbSha, head_sha: prHeadSha }),
      );
      expect(resolveContractBaseRef(tmpRepo, [], { CHANGE_MANIFEST: manifestPath })).toEqual({
        baseRef: developBaseSha,
      });

      // Comparing HEAD against developBaseSha blocks the unbumped PR breaking change
      const errors = await compareDesktopShellProtocolBaseCompatibility(tmpRepo, envRes.baseRef!);
      expect(errors.join('\n')).toContain('removed desktopHttp operation "legacyRemovedOp"');
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
