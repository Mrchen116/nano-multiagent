import { existsSync } from 'node:fs';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyGatewayEnvironment } from '../src/lifecycle.js';
import { probeDesktopWorkers } from '../src/local-admin.js';
import { buildServicePath, buildWorkerProbeEnv, splitServicePath } from '../src/service-path.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('service-path unification', () => {
  it('merges configured PATH, ambient PATH, standard POSIX system dirs, and existing user CLI dirs without duplicates', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-service-path-'));
    tempDirs.push(home);
    const localBin = join(home, '.local/bin');
    const cargoBin = join(home, '.cargo/bin');
    await mkdir(localBin, { recursive: true });
    await mkdir(cargoBin, { recursive: true });

    // Keep the real directory probe, but never put a Windows drive colon into a POSIX PATH.
    const resolved = buildServicePath({
      configuredPath: `/custom/bin:/usr/local/bin`,
      basePath: `/ambient/bin:/usr/bin`,
      homeDir: '/home/test',
      exists: dir => existsSync(join(home, dir.slice('/home/test/'.length))),
      platform: 'darwin',
    });
    const parts = resolved.split(':');
    expect(parts.indexOf('/custom/bin')).toBe(0);
    expect(parts.indexOf('/ambient/bin')).toBeGreaterThan(parts.indexOf('/custom/bin'));
    expect(parts).toContain('/opt/homebrew/bin');
    expect(parts).toContain('/home/test/.local/bin');
    expect(parts).toContain('/home/test/.cargo/bin');
    expect(parts).not.toContain('/home/test/.npm-global/bin');
    expect(new Set(parts).size).toBe(parts.length);
  });

  it('merges configured PATH, ambient Path, Windows system dirs, and existing Windows user CLI dirs case-insensitively with ;', () => {
    const existing = new Set([
      'C:\\Users\\Alice\\AppData\\Roaming\\npm',
      'C:\\Users\\Alice\\.local\\bin',
      'C:\\Users\\Alice\\AppData\\Local\\Programs\\Antigravity\\bin',
      'C:\\Users\\Alice\\.cargo\\bin',
    ]);
    const resolved = buildServicePath({
      configuredPath: 'C:\\Custom\\Bin;c:\\windows\\system32\\',
      basePath: 'C:\\Program Files\\nodejs;C:\\CUSTOM\\bin',
      homeDir: 'C:\\Users\\Alice',
      env: {
        SystemRoot: 'C:\\Windows',
        APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
      },
      platform: 'win32',
      exists: dir => existing.has(dir),
    });

    const parts = resolved.split(';');
    expect(parts[0]).toBe('C:\\Custom\\Bin');
    expect(parts[1]).toBe('c:\\windows\\system32\\');
    expect(parts[2]).toBe('C:\\Program Files\\nodejs');
    expect(parts).toContain('C:\\Windows');
    expect(parts).toContain('C:\\Users\\Alice\\AppData\\Roaming\\npm');
    expect(parts).toContain('C:\\Users\\Alice\\.local\\bin');
    expect(parts).toContain('C:\\Users\\Alice\\AppData\\Local\\Programs\\Antigravity\\bin');
    expect(parts).toContain('C:\\Users\\Alice\\.cargo\\bin');
    // Case-insensitive & trailing-backslash deduplication prevented duplicates of System32 and Custom\Bin
    expect(parts.filter(p => p.toLowerCase().replace(/\\+$/, '') === 'c:\\windows\\system32')).toHaveLength(1);
    expect(parts.filter(p => p.toLowerCase() === 'c:\\custom\\bin')).toHaveLength(1);
    expect(splitServicePath(resolved, 'win32')).toEqual(parts);
  });

  it('merges Windows Path in buildWorkerProbeEnv without creating duplicate Path/PATH keys or dropping System32', () => {
    const env = buildWorkerProbeEnv(
      { PATH: 'C:\\Only\\Custom', EXTRA: '1' },
      {
        Path: 'C:\\Program Files\\Git\\cmd',
        SystemRoot: 'C:\\Windows',
        USERPROFILE: 'C:\\Users\\Bob',
        APPDATA: 'C:\\Users\\Bob\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\Bob\\AppData\\Local',
      },
      {
        platform: 'win32',
        exists: dir => dir === 'C:\\Users\\Bob\\AppData\\Roaming\\npm',
      },
    );
    expect(Object.keys(env).filter(k => k.toUpperCase() === 'PATH')).toEqual(['Path']);
    const parts = (env.Path ?? '').split(';');
    expect(parts[0]).toBe('C:\\Only\\Custom');
    expect(parts).toContain('C:\\Program Files\\Git\\cmd');
    expect(parts).toContain('C:\\Windows\\System32');
    expect(parts).toContain('C:\\Users\\Bob\\AppData\\Roaming\\npm');
  });

  it('keeps system and user CLI dirs in buildWorkerProbeEnv even when gateway.environment sets a narrow PATH', () => {
    const fakeHome = '/Users/fake-home';
    const env = buildWorkerProbeEnv(
      { PATH: '/only/custom', EXTRA: '1' },
      { PATH: '/usr/bin', BASE: 'yes' },
      {
        homeDir: fakeHome,
        platform: 'darwin',
        exists: dir => dir === '/Users/fake-home/.local/bin',
      },
    );
    expect(env.EXTRA).toBe('1');
    expect(env.BASE).toBe('yes');
    const parts = (env.PATH ?? '').split(':');
    expect(parts[0]).toBe('/only/custom');
    expect(parts).toContain('/opt/homebrew/bin');
    expect(parts).toContain('/Users/fake-home/.local/bin');
  });

  it('keeps node-private paths out of probes while preserving same-name user values', () => {
    const settings = { NANO_OWNER_CONFIG_ROOT: '/private', NANO_USER: 'node' };
    expect(buildWorkerProbeEnv(settings, {})).not.toHaveProperty('NANO_OWNER_CONFIG_ROOT');
    expect(buildWorkerProbeEnv(settings, { NANO_OWNER_CONFIG_ROOT: '/user', NANO_USER: 'host' }))
      .toMatchObject({ NANO_OWNER_CONFIG_ROOT: '/user', NANO_USER: 'node' });
  });

  it('augments process.env.PATH in applyGatewayEnvironment without dropping configured or ambient PATH', () => {
    const prevPath = process.env.PATH;
    try {
      if (process.platform === 'win32') {
        process.env.PATH = 'C:\\Ambient\\Bin';
        applyGatewayEnvironment({
          node: { node_id: 'n1', node_name: 'N1', user_id: 'u1' },
          im_service: { url: 'http://127.0.0.1:8011', token: 'tok' },
          llm: { default_model: 'm', providers: [] },
          gateway: { environment: { PATH: 'C:\\Custom\\Gateway\\Bin' } },
          agents: [],
        });
        const parts = (process.env.PATH ?? '').split(';');
        expect(parts[0]).toBe('C:\\Custom\\Gateway\\Bin');
        expect(parts).toContain('C:\\Ambient\\Bin');
      } else {
        process.env.PATH = '/usr/bin:/bin';
        applyGatewayEnvironment({
          node: { node_id: 'n1', node_name: 'N1', user_id: 'u1' },
          im_service: { url: 'http://127.0.0.1:8011', token: 'tok' },
          llm: { default_model: 'm', providers: [] },
          gateway: { environment: { PATH: '/custom/gateway/bin' } },
          agents: [],
        });
        const parts = (process.env.PATH ?? '').split(':');
        expect(parts).toContain('/custom/gateway/bin');
        expect(parts).toContain('/opt/homebrew/bin');
        expect(parts).toContain('/usr/bin');
      }
    } finally {
      process.env.PATH = prevPath;
    }
  });

  it('honors an explicit empty candidatePath in probeDesktopWorkers while inheriting ambient PATH when omitted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-probe-empty-path-'));
    tempDirs.push(root);
    const bin = join(root, 'worker-bin');
    await mkdir(bin, { recursive: true });
    if (process.platform === 'win32') {
      await writeFile(join(bin, 'codex.cmd'), '@echo off\r\necho ok\r\n');
    } else {
      await writeFile(join(bin, 'codex'), '#!/bin/sh\necho ok\n');
      await chmod(join(bin, 'codex'), 0o755);
    }
    const prevPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      const inherited = await probeDesktopWorkers();
      expect(inherited.find(w => w.runtime === 'codex')?.resolved_path).toBe(
        join(bin, process.platform === 'win32' ? 'codex.cmd' : 'codex'),
      );
      const restricted = await probeDesktopWorkers('');
      expect(restricted.find(w => w.runtime === 'codex')?.available).toBe(false);
    } finally {
      process.env.PATH = prevPath;
    }
  });
});
