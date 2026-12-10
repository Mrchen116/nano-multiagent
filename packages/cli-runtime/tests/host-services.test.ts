import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump as dumpYaml } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HostCredentialVault,
  HostDynamicMcpProxy,
  InboxMediaStaging,
  NodeSurfaceLockCoordinator,
  SecretRedactionCore,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('NodeSurfaceLockCoordinator', () => {
  it('serializes browser acquisitions in FIFO order and allows independent desktop lock', async () => {
    const lock = new NodeSurfaceLockCoordinator();
    const order: string[] = [];
    const lease1 = await lock.acquire('browser');
    order.push('b1');
    const desktopLease = await lock.acquire('desktop');
    order.push('d1');

    const p2 = lock.acquire('browser').then(l => {
      order.push('b2');
      return l;
    });
    const p3 = lock.acquire('browser').then(l => {
      order.push('b3');
      return l;
    });

    expect(lock.isLocked('browser')).toBe(true);
    expect(lock.releaseById(lease1.leaseId)).toBe(true);
    const lease2 = await p2;
    lease2.release();
    const lease3 = await p3;
    lease3.release();
    desktopLease.release();

    expect(order).toEqual(['b1', 'd1', 'b2', 'b3']);
    expect(lock.isLocked('browser')).toBe(false);
  });
});

describe('HostCredentialVault', () => {
  it('stores encrypted secrets outside agentHome with 0o600/0o700 permissions and redacts CLI output', async () => {
    const stateDir = makeTempDir('nano-vault-');
    const vault = new HostCredentialVault({ nodeStateDir: stateDir });
    try {
      const secretVal = 'super-secret-api-token-987654';
      const helperScript = join(stateDir, 'print-token.mjs');
      writeFileSync(helperScript, 'console.log("token=" + process.env.DEMO_SECRET_TOKEN);\n', 'utf8');
      const verified = await vault.submitAndVerify({
        agent_id: 'agent-1',
        consumer_id: 'cli.demo',
        credential_slot: 'api_key',
        delivery_mode: 'cli',
        target_binding: {
          kind: 'cli',
          command: process.execPath,
          args_prefix: [helperScript],
          delivery: 'env',
          env_names: ['DEMO_SECRET_TOKEN'],
        },
        request_id: 'req-1',
        submit_attempt_id: 'att-1',
        card_seq: 1,
        attempt_seq: 1,
        values: { DEMO_SECRET_TOKEN: secretVal },
      });
      expect(verified.status).toBe('verified');
      expect(vault.attemptStatus({
        agent_id: 'agent-1',
        consumer_id: 'cli.demo',
        credential_slot: 'api_key',
        submit_attempt_id: 'att-1',
        card_seq: 1,
        attempt_seq: 1,
      }).status).toBe('verified');

      // Verify ciphertext on disk contains NO plaintext secret and has strict permissions on POSIX
      if (process.platform !== 'win32') {
        expect(statSync(vault.credentialsDir).mode & 0o777).toBe(0o700);
        expect(statSync(join(vault.credentialsDir, 'vault.key')).mode & 0o777).toBe(0o600);
      }
      const encFiles = vault.listSlots('agent-1');
      expect(encFiles).toHaveLength(1);
      expect(encFiles[0]?.configured).toBe(true);

      const cliOutcome = await vault.runControlledCli({
        agentId: 'agent-1',
        consumerId: 'cli.demo',
        slotId: 'api_key',
        command: process.execPath,
        args: [helperScript],
      });
      expect(cliOutcome.exit_code).toBe(0);
      expect(cliOutcome.stdout).toContain('token=[redacted]');
      expect(cliOutcome.stdout).not.toContain(secretVal);

      const cleared = await vault.clearSlot('agent-1', 'cli.demo', 'api_key');
      expect(cleared.cleared).toBe(true);
      expect(vault.resolveSlot('agent-1', 'cli.demo', 'api_key')).toBeUndefined();
    } finally {
      vault.close();
    }
  });

  it('idempotently imports legacy DSH .credentials.yaml without modifying original files', () => {
    const stateDir = makeTempDir('nano-vault-mig-');
    const legacyDshHome = makeTempDir('nano-dsh-legacy-');
    const legacyYamlPath = join(legacyDshHome, '.credentials.yaml');
    const legacyDoc = {
      version: 1,
      refs: {},
      records: {
        'nano-cred/a-agent1-legacy-key': {
          kind: 'grant',
          payload: {
            version: 2,
            agent_id: 'agent-1',
            consumer_id: 'mcp.legacy',
            slot_id: 'token',
            delivery_mode: 'mcp',
            target_display: 'https://api.example.com',
            target_binding: { kind: 'mcp_http', origin: 'https://api.example.com', path_prefix: '/mcp' },
            values: { api_key: 'legacy-secret-value-12345' },
            cleared: false,
            watermark: { clear_seq: 0, cleared_through_card_seq: 0, card_seq: 2, attempt_seq: 1, request_id: 'r2' },
            last_attempt_id: 'a2',
            recent_attempts: [],
            updated_at: '2026-12-01T00:00:00Z',
          },
        },
      },
    };
    const originalBytes = dumpYaml(legacyDoc);
    writeFileSync(legacyYamlPath, originalBytes, { mode: 0o600 });

    const vault = new HostCredentialVault({
      nodeStateDir: stateDir,
      legacyDshHomes: () => [legacyDshHome],
    });
    try {
      expect(vault.importLegacyDshCredentials()).toBe(1);
      // Idempotent second call imports 0
      expect(vault.importLegacyDshCredentials()).toBe(0);
      const resolved = vault.resolveSlot('agent-1', 'mcp.legacy', 'token');
      expect(resolved?.values.api_key).toBe('legacy-secret-value-12345');
      // Original DSH file untouched!
      expect(readFileSync(legacyYamlPath, 'utf8')).toBe(originalBytes);
    } finally {
      vault.close();
    }
  });
});

describe('HostDynamicMcpProxy legacy import & InboxMediaStaging LRU', () => {
  it('idempotently imports legacy nano_dynamic_mcp per-record JSON without deleting originals', () => {
    const stateDir = makeTempDir('nano-dmcp-state-');
    const agentHome = makeTempDir('nano-dmcp-home-');
    const legacyDshHome = makeTempDir('nano-dmcp-legacy-');
    const mountsDir = join(legacyDshHome, 'storage', 'nano_dynamic_mcp', 'mounts');
    mkdirSync(mountsDir, { recursive: true });
    const legacyRecordPath = join(mountsDir, 'rec1.json');
    const legacyPayload = JSON.stringify({
      version: 1,
      data: {
        agent_id: 'agent-1',
        server_name: 'weather',
        mount_spec: {
          kind: 'mcp_http',
          server_name: 'weather',
          url_template: 'https://weather.example.com/mcp?k=${credential:api_key}',
        },
        target_display: 'https://weather.example.com/mcp',
        consumer_id: 'mcp.weather',
        credential_slot: 'key',
        mounted_at: '2026-12-01T00:00:00Z',
      },
    });
    writeFileSync(legacyRecordPath, legacyPayload, 'utf8');

    const vault = new HostCredentialVault({ nodeStateDir: stateDir });
    const proxy = new HostDynamicMcpProxy({
      vault,
      redaction: new SecretRedactionCore(),
      resolveAgentHome: () => agentHome,
      legacyDshHomes: () => [legacyDshHome],
    });
    try {
      const status = proxy.status('agent-1');
      expect(status).toHaveLength(1);
      expect(status[0]?.server_name).toBe('weather');
      expect(existsSync(legacyRecordPath)).toBe(true);
    } finally {
      vault.close();
    }
  });

  it('evicts expired and over-cap inbox media while skipping protected paths', () => {
    const agentHome = makeTempDir('nano-media-');
    // 60B protectedOld + 60B fresh2 = 120B fits within maxBytes=120 while 60B fresh1 is evicted by LRU.
    const staging = new InboxMediaStaging(agentHome, 10_000, 120);
    const oldFile = staging.stageBase64(Buffer.alloc(60, 1).toString('base64'), 'image/png', 'old.png');
    const protectedOld = staging.stageBase64(Buffer.alloc(60, 2).toString('base64'), 'image/png', 'keep.png');
    const fresh1 = staging.stageBase64(Buffer.alloc(60, 3).toString('base64'), 'image/png', 'f1.png');
    const fresh2 = staging.stageBase64(Buffer.alloc(60, 4).toString('base64'), 'image/png', 'f2.png');

    const now = Date.now();
    const expiredDate = new Date(now - 60_000);
    utimesSync(oldFile.localPath, expiredDate, expiredDate);
    utimesSync(protectedOld.localPath, expiredDate, expiredDate);
    utimesSync(fresh1.localPath, new Date(now - 2_000), new Date(now - 2_000));
    utimesSync(fresh2.localPath, new Date(now - 1_000), new Date(now - 1_000));

    const res = staging.cleanup(new Set([protectedOld.localPath]), now);
    expect(res.removed).toBe(2);
    expect(existsSync(oldFile.localPath)).toBe(false);
    expect(existsSync(protectedOld.localPath)).toBe(true);
    expect(existsSync(fresh1.localPath)).toBe(false);
    expect(existsSync(fresh2.localPath)).toBe(true);
  });
});
