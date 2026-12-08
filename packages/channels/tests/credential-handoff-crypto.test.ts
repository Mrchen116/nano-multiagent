import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChannelKey } from '../src/channel-credentials.js';

interface VectorFile {
  hkdf_info: string;
  algorithm: string;
  vectors: Array<{
    name: string;
    node_private_pem: string;
    node_public_key_base64: string;
    credential_key_id: string;
    aad: {
      owner_id: string;
      node_id: string;
      agent_id: string;
      consumer_id: string;
      credential_slot: string;
      request_id: string;
    };
    plaintext_values: Record<string, string>;
    envelope: {
      version: 1;
      algorithm: 'X25519-HKDF-SHA256-AES-256-GCM';
      ephemeral_public_key: string;
      salt: string;
      nonce: string;
      ciphertext: string;
    };
  }>;
}

describe('ChannelKey protected credential handoff crypto & cross-language vectors', () => {
  it('opens shared cross-language X25519 vectors, rejects AAD cross-service replay, and reports credential_key_rotated on key ID mismatch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cred-crypto-'));
    try {
      const vectorsPath = resolve(import.meta.dirname, '../../../src/IM/shared/credential-handoff-vectors.json');
      const file = JSON.parse(await readFile(vectorsPath, 'utf8')) as VectorFile;
      expect(file.vectors.length).toBeGreaterThanOrEqual(2);

      for (const vec of file.vectors) {
        const keyPath = join(dir, `${vec.name}.pem`);
        await writeFile(keyPath, vec.node_private_pem, { mode: 0o600 });
        const key = await ChannelKey.load(keyPath);
        expect(key.registration.credential_key_id).toBe(vec.credential_key_id);
        expect(key.registration.credential_public_key).toBe(vec.node_public_key_base64);

        const opened = key.openCredentialHandoff(vec.envelope, vec.aad, vec.credential_key_id);
        expect(opened).toEqual(vec.plaintext_values);

        // Cross-service replay fails AAD verification.
        expect(() =>
          key.openCredentialHandoff(vec.envelope, { ...vec.aad, consumer_id: 'ecosystem.ctrip' }, vec.credential_key_id),
        ).toThrow(/credential envelope invalid/);

        // Key ID mismatch returns structured `credential_key_rotated`.
        try {
          key.openCredentialHandoff(vec.envelope, vec.aad, 'sha256:stale-key-id');
          expect.fail('Expected credential_key_rotated error');
        } catch (error) {
          expect((error as { code?: string }).code).toBe('credential_key_rotated');
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
