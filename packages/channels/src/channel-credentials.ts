import { secretEnvelopeSchema, secretInfo, type SecretPolicy } from '@nano/product-contracts/node-secrets';
import { sealSecret } from '@nano/product-contracts/node-secret-crypto';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import type { DeviceBindingChallenge } from '@nano/product-contracts/im-device-http';
import { execFile } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, diffieHellman, hkdfSync, randomBytes, createCipheriv, createDecipheriv, type KeyObject } from 'node:crypto';
import { readFile, mkdir, open, rename, chmod, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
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
  protectWindowsKey?: (path: string) => Promise<void>;
}

const SECURE_WINDOWS_KEY_SCRIPT = `
  $ErrorActionPreference = 'Stop'
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $file = [IO.FileInfo]::new($env:NANO_CHANNEL_KEY_PATH)
  if (!$file.Exists) { throw 'Channel key file not found' }
  if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked channel key file' }
  $acl = [Security.AccessControl.FileSecurity]::new()
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
  $file.SetAccessControl($acl)
  $actual = $file.GetAccessControl()
  $sid = [Security.Principal.SecurityIdentifier]
  $rules = $actual.GetAccessRules($true, $true, $sid)
  if ($actual.GetOwner($sid) -ne $user -or $rules.Count -ne 1 -or
      $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne 'Allow' -or
      $rules[0].FileSystemRights -ne 'FullControl') { throw 'Unprotected channel key file' }
`;

async function protectWindowsPrivateKeyFile(path: string): Promise<void> {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const shell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', SECURE_WINDOWS_KEY_SCRIPT], {
    env: { ...process.env, NANO_CHANNEL_KEY_PATH: path },
    windowsHide: true,
    timeout: 10_000,
  });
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
    const platform = hooks?.platform ?? process.platform;
    const resolved = resolve(path);
    const loadKey = platform === 'win32' ? resolved.toLowerCase() : resolved;
    const inflight = ChannelKey.loading.get(loadKey);
    if (inflight) return inflight;
    const task = ChannelKey.loadResolved(resolved, hooks).finally(() => {
      if (ChannelKey.loading.get(loadKey) === task) {
        ChannelKey.loading.delete(loadKey);
      }
    });
    ChannelKey.loading.set(loadKey, task);
    return task;
  }

  private static async loadResolved(path: string, hooks?: ChannelKeyLoadHooks): Promise<ChannelKey> {
    const platform = hooks?.platform ?? process.platform;
    const renameFile = hooks?.rename ?? rename;
    const chmodFile = hooks?.chmod ?? chmod;
    const protectWinKey = async (targetPath: string) => {
      if (hooks?.protectWindowsKey) {
        await hooks.protectWindowsKey(targetPath);
      } else if (process.platform === 'win32') {
        await protectWindowsPrivateKeyFile(targetPath);
      }
    };
    let pem: string;
    let createdFresh = false;
    try { pem = await readFile(path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      createdFresh = true;
      const pair = generateKeyPairSync('x25519'); pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      await mkdir(dirname(path), { recursive: true }); const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
      const created = await open(temporary, 'wx', 0o600);
      try {
        if (platform === 'win32') {
          // Harden the empty temp file's NTFS DACL BEFORE writing plaintext key bytes or renaming
          // into place so the key never exists on disk with inherited permissions and ACL errors roll back.
          await created.close();
          await protectWinKey(temporary);
          const writer = await open(temporary, 'r+');
          try {
            await writer.writeFile(pem);
            try {
              await writer.sync();
            } catch (syncError) {
              const code = (syncError as NodeJS.ErrnoException).code;
              if (code !== 'EPERM' && code !== 'EACCES') throw syncError;
            }
          } finally { await writer.close(); }
        } else {
          try {
            await created.writeFile(pem);
            await created.sync();
          } finally { await created.close(); }
        }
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
    if (platform === 'win32') {
      // Repair existing legacy keys on reload (freshly created keys already carry the verified DACL).
      if (!createdFresh) await protectWinKey(path);
    } else {
      await chmodFile(path, 0o600);
    }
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
  /** Negotiated per registration. Older IMs omit this field. */
  secretPolicy?: SecretPolicy;

  /** Encrypt a credential for local persistence or an explicit reply recipient. */
  sealSecret(purpose:string, values:Record<string,string>, aad:object, publicKey=this.registration.credential_public_key) {
    return sealSecret(publicKey,purpose,values,aad);
  }

  /** Open only v2 envelopes, with the receiver's reconstruction of the request. */
  openSecret(purpose:string, envelope:CredentialEnvelope, aad:object): Record<string,string> {
    if (!secretEnvelopeSchema.safeParse(envelope).success) throw new Error('credential envelope invalid');
    return this.openWithContext(envelope,aad,secretInfo(purpose),2);
  }

  private sealWithContext(secret: Record<string, string>, aad: object, info: string): CredentialEnvelope {
    const ephemeral = generateKeyPairSync('x25519'); const salt = randomBytes(32); const nonce = randomBytes(12);
    const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: createPublicKey(this.key) });
    const key = Buffer.from(hkdfSync('sha256', shared, salt, info, 32)); const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(encodeCredentialRecord(aad)); const encrypted = Buffer.concat([cipher.update(encodeCredentialRecord(secret)), cipher.final(), cipher.getAuthTag()]);
    return { version: 1, algorithm, ephemeral_public_key: publicBytes(ephemeral.privateKey).toString('base64'), salt: salt.toString('base64'), nonce: nonce.toString('base64'), ciphertext: encrypted.toString('base64') };
  }
  private openWithContext(envelope: CredentialEnvelope, aad: object, info: string, version = 1): Record<string, string> {
    try {
      if (envelope.version !== version || envelope.algorithm !== algorithm) throw new Error('Unsupported envelope');
      const remote = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(envelope.ephemeral_public_key, 'base64').toString('base64url') }, format: 'jwk' });
      const shared = diffieHellman({ privateKey: this.key, publicKey: remote });
      const key = Buffer.from(hkdfSync('sha256', shared, Buffer.from(envelope.salt, 'base64'), info, 32));
      const encrypted = Buffer.from(envelope.ciphertext, 'base64'); const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
      decipher.setAAD(version === 2 ? Buffer.from(sortedJsonUtf8(aad)) : encodeCredentialRecord(aad)); decipher.setAuthTag(encrypted.subarray(-16));
      const decoded: unknown = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString('utf8'));
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded) || !Object.values(decoded).every(value => typeof value === 'string')) throw new Error('Invalid credentials');
      return decoded as Record<string, string>;
    } catch { throw new Error('credential envelope invalid'); }
  }
}
function publicBytes(privateKey: KeyObject): Buffer { return Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x!, 'base64url'); }
// Keep the v1 flat-record encoding: sorting nested extension data would change AAD.
function encodeCredentialRecord(value: object): Buffer { return Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))); }
