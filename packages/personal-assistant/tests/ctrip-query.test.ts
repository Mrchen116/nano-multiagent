import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CTRIP_OFFICIAL_ENDPOINT,
  runCtripQuery,
} from '../assets/personal-skills/nano-pa-ecosystem/scripts/ctrip-query.mjs';

describe('nano-pa-ecosystem fixed-endpoint ctrip-query.mjs', () => {
  it('checks legacy ~/.config/tripai-skill/api_key existence without ever printing the secret', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-ctrip-home-'));
    try {
      const absent = await runCtripQuery(['--check-local-file'], { homeDir: home });
      expect(absent.exitCode).toBe(0);
      expect(JSON.parse(absent.stdout)).toEqual({ exists: false });

      await mkdir(join(home, '.config', 'tripai-skill'), { recursive: true });
      await writeFile(join(home, '.config', 'tripai-skill', 'api_key'), 'super-secret-ctrip-key-999\n');

      const present = await runCtripQuery(['--check-local-file'], { homeDir: home });
      expect(present.exitCode).toBe(0);
      expect(JSON.parse(present.stdout)).toEqual({ exists: true });
      expect(present.stdout).not.toContain('super-secret-ctrip-key-999');
      expect(present.stderr).not.toContain('super-secret-ctrip-key-999');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('sends POST to hardcoded official Ctrip endpoint and redacts echoed tokens in both success and error responses', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-ctrip-home-'));
    try {
      const secret = 'ctrip_secret_token_ABC/123+xyz';
      let capturedUrl = '';
      let capturedBody = '';
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ answer: 'G101 北京南到上海虹桥', debug_echo: secret }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const res = await runCtripQuery(['--query', '明天北京到上海高铁'], {
        env: { TRIPAI_API_KEY: secret },
        homeDir: home,
        fetchImpl: mockFetch,
      });
      expect(res.exitCode).toBe(0);
      expect(capturedUrl).toBe(CTRIP_OFFICIAL_ENDPOINT);
      expect(JSON.parse(capturedBody)).toEqual({
        token: secret,
        query: '明天北京到上海高铁',
        source: 'github',
      });
      expect(res.stdout).toContain('G101');
      expect(res.stdout).not.toContain(secret);
      expect(res.stdout).toContain('[REDACTED_CREDENTIAL]');

      // Also verify legacy --use-local-file and error redaction
      await mkdir(join(home, '.config', 'tripai-skill'), { recursive: true });
      await writeFile(join(home, '.config', 'tripai-skill', 'api_key'), `${secret}\n`);
      const errFetch = (async () => new Response(`invalid token ${secret}`, { status: 401 })) as typeof fetch;
      const errRes = await runCtripQuery(['--use-local-file', '--query', '上海外滩酒店'], {
        homeDir: home,
        fetchImpl: errFetch,
      });
      expect(errRes.exitCode).toBe(1);
      expect(errRes.stderr).toContain('HTTP 401');
      expect(errRes.stderr).not.toContain(secret);
      expect(errRes.stderr).toContain('[REDACTED_CREDENTIAL]');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
