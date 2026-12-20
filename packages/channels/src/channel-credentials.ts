import type { DeviceBindingChallenge } from '@nano/product-contracts/im-device-http';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, diffieHellman, hkdfSync, randomBytes, createCipheriv, createDecipheriv, type KeyObject } from 'node:crypto';
import { readFile, mkdir, open, rename, chmod, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CREDENTIAL_HANDOFF_ALGORITHM,
  CREDENTIAL_HANDOFF_HKDF_INFO,
  type CredentialHandoffAad,
  type CredentialHandoffEnvelope,
  type EventSourceAad,
} from '@nano/product-contracts';

const algorithm = CREDENTIAL_HANDOFF_ALGORITHM;
const context = 'nano-multiagent/channel-envelope-v1';
const eventSourceContext = 'nano-multiagent/event-source-envelope-v1';
const credentialHandoffContext = CREDENTIAL_HANDOFF_HKDF_INFO;
export type { CredentialHandoffAad, CredentialHandoffEnvelope, EventSourceAad };
export interface ChannelAad { owner_id: string; node_id: string; agent_id: string; channel_id: string; provider: string; credential_revision: number }
export interface CredentialEnvelope { version: number; algorithm: string; ephemeral_public_key: string; salt: string; nonce: string; ciphertext: string }

export interface ChannelKeyLoadHooks {
  platform?: NodeJS.Platform;
  rename?: typeof rename;
  chmod?: typeof chmod;
}

/** Wire-compatible node key; plaintext credentials never leave its local caller. */
export class ChannelKey {
  private static readonly loading = new Map<string, Promise<ChannelKey>>();
  private constructor(private readonly key: KeyObject) {}

  /**
   * Load or atomically generate the local X25519 channel credential key.
   *
   * Concurrent calls for the same resolved file path share one in-flight promise
   * so first-boot callers never generate conflicting keypairs.
   *
   * Args:
   *   path: Target PEM file path on disk.
   *   hooks: Optional filesystem/platform overrides for deterministic failure tests.
   * Returns:
   *   Loaded or newly generated `ChannelKey`.
   */
  static load(path: string, hooks?: ChannelKeyLoadHooks): Promise<ChannelKey> {
    const resolved = resolve(path);
    const inflight = ChannelKey.loading.get(resolved);
    if (inflight) return inflight;
    const task = ChannelKey.loadResolved(resolved, hooks).finally(() => {
      if (ChannelKey.loading.get(resolved) === task) {
        ChannelKey.loading.delete(resolved);
      }
    });
    ChannelKey.loading.set(resolved, task);
    return task;
  }

  private static async loadResolved(path: string, hooks?: ChannelKeyLoadHooks): Promise<ChannelKey> {
    const platform = hooks?.platform ?? process.platform;
    const renameFile = hooks?.rename ?? rename;
    const chmodFile = hooks?.chmod ?? chmod;
    let pem: string;
    try { pem = await readFile(path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const pair = generateKeyPairSync('x25519'); pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      await mkdir(dirname(path), { recursive: true }); const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
      const file = await open(temporary, 'wx', 0o600);
      try {
        try {
          await file.writeFile(pem);
          try {
            await file.sync();
          } catch (syncError) {
            const code = (syncError as NodeJS.ErrnoException).code;
            if (platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) throw syncError;
          }
        } finally { await file.close(); }
        for (let attempt = 0; ; attempt++) {
          try { await renameFile(temporary, path); break; }
          catch (renameError) {
            const code = (renameError as NodeJS.ErrnoException).code;
            if (platform !== 'win32' || attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) throw renameError;
            await delay(25 * 2 ** attempt);
          }
        }
      } catch (writeOrRenameError) {
        await rm(temporary, { force: true }).catch(() => {});
        throw writeOrRenameError;
      }
      if (platform !== 'win32') {
        const directory = await open(dirname(path), 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
    }
    if (platform !== 'win32') await chmodFile(path, 0o600);
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'x25519') throw new Error('Channel credential key must be X25519');
    return new ChannelKey(key);
  }
  get registration() {
    const raw = publicBytes(this.key);
    return { credential_key_id: `sha256:${createHash('sha256').update(raw).digest('hex')}`, credential_algorithm: algorithm, credential_public_key: raw.toString('base64') };
  }
  /** Decrypt only the independent device-binding challenge purpose. */
  openBinding(envelope: DeviceBindingChallenge):string {
    if(envelope.aad.purpose!=='device-binding')throw new Error('Invalid binding challenge purpose');
    const remote=createPublicKey({key:{kty:'OKP',crv:'X25519',x:Buffer.from(envelope.ephemeral_public_key,'base64').toString('base64url')},format:'jwk'});
    const shared=diffieHellman({privateKey:this.key,publicKey:remote});
    const key=Buffer.from(hkdfSync('sha256',shared,Buffer.from(envelope.salt,'base64'),'nano-multiagent/device-binding-v1',32));
    const ciphertext=Buffer.from(envelope.ciphertext,'base64');const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.nonce,'base64'));
    decipher.setAAD(encodeCredentialRecord(envelope.aad));decipher.setAuthTag(ciphertext.subarray(-16));
    return Buffer.concat([decipher.update(ciphertext.subarray(0,-16)),decipher.final()]).toString('utf8');
  }
  seal(secret: Record<string, string>, aad: ChannelAad): CredentialEnvelope {
    return this.sealWithContext(secret, aad, context);
  }
  open(envelope: CredentialEnvelope, aad: ChannelAad): Record<string, string> {
    return this.openWithContext(envelope, aad, context);
  }
  /** Seal event source credentials under an isolated HKDF info domain. */
  sealEventSource(secret: Record<string, string>, aad: EventSourceAad): CredentialEnvelope {
    return this.sealWithContext(secret, aad, eventSourceContext);
  }
  /** Open event source credentials bound to the event-source HKDF info domain and AAD. */
  openEventSource(envelope: CredentialEnvelope, aad: EventSourceAad): Record<string, string> {
    return this.openWithContext(envelope, aad, eventSourceContext);
  }
  /** Seal protected chat credential handoff values under the isolated credential-handoff HKDF domain. */
  sealCredentialHandoff(values: Record<string, string>, aad: CredentialHandoffAad): CredentialHandoffEnvelope {
    return this.sealWithContext(values, aad, credentialHandoffContext) as CredentialHandoffEnvelope;
  }
  /**
   * Open a client-sealed protected credential handoff envelope bound to 6-field AAD.
   *
   * Args:
   *   envelope: Client-sealed X25519-HKDF-SHA256-AES-256-GCM envelope.
   *   aad: Authoritative 6-field AAD reconstructed from the IM/Node request.
   *   expectedKeyId: Optional key ID sent with the request; mismatch throws `credential_key_rotated`.
   * Returns:
   *   Decrypted string map of credential field values.
   */
  openCredentialHandoff(
    envelope: CredentialHandoffEnvelope,
    aad: CredentialHandoffAad,
    expectedKeyId?: string,
  ): Record<string, string> {
    if (expectedKeyId && expectedKeyId !== this.registration.credential_key_id) {
      throw Object.assign(new Error('Node credential key has rotated; refresh the card and retry.'), {
        code: 'credential_key_rotated',
      });
    }
    return this.openWithContext(envelope, aad, credentialHandoffContext);
  }
  private sealWithContext(secret: Record<string, string>, aad: object, info: string): CredentialEnvelope {
    const ephemeral = generateKeyPairSync('x25519'); const salt = randomBytes(32); const nonce = randomBytes(12);
    const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: createPublicKey(this.key) });
    const key = Buffer.from(hkdfSync('sha256', shared, salt, info, 32)); const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(encodeCredentialRecord(aad)); const encrypted = Buffer.concat([cipher.update(encodeCredentialRecord(secret)), cipher.final(), cipher.getAuthTag()]);
    return { version: 1, algorithm, ephemeral_public_key: publicBytes(ephemeral.privateKey).toString('base64'), salt: salt.toString('base64'), nonce: nonce.toString('base64'), ciphertext: encrypted.toString('base64') };
  }
  private openWithContext(envelope: CredentialEnvelope, aad: object, info: string): Record<string, string> {
    try {
      if (envelope.version !== 1 || envelope.algorithm !== algorithm) throw new Error('Unsupported envelope');
      const remote = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(envelope.ephemeral_public_key, 'base64').toString('base64url') }, format: 'jwk' });
      const shared = diffieHellman({ privateKey: this.key, publicKey: remote });
      const key = Buffer.from(hkdfSync('sha256', shared, Buffer.from(envelope.salt, 'base64'), info, 32));
      const encrypted = Buffer.from(envelope.ciphertext, 'base64'); const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
      decipher.setAAD(encodeCredentialRecord(aad)); decipher.setAuthTag(encrypted.subarray(-16));
      const decoded: unknown = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString('utf8'));
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded) || !Object.values(decoded).every(value => typeof value === 'string')) throw new Error('Invalid credentials');
      return decoded as Record<string, string>;
    } catch { throw new Error('credential envelope invalid'); }
  }
}
function publicBytes(privateKey: KeyObject): Buffer { return Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x!, 'base64url'); }
// Keep the v1 flat-record encoding: sorting nested extension data would change AAD.
function encodeCredentialRecord(value: object): Buffer { return Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))); }
