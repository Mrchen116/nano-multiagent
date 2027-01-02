import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { sortedJsonUtf8 } from './serialization.js';
import { secretInfo, type SecretEnvelope } from './node-secrets.js';
import { CREDENTIAL_HANDOFF_ALGORITHM } from './credential-requests.js';

/** Seal a v2 manifest or client reply using the recipient's raw X25519 public key. */
export function sealSecret(publicKey:string,purpose:string,values:Record<string,string>,aad:object):SecretEnvelope {
  const recipient = createPublicKey({format:'jwk',key:{kty:'OKP',crv:'X25519',x:Buffer.from(publicKey,'base64').toString('base64url')}});
  const ephemeral = generateKeyPairSync('x25519');
  const salt = randomBytes(32), nonce = randomBytes(12);
  const shared = diffieHellman({privateKey:ephemeral.privateKey,publicKey:recipient});
  const key = hkdfSync('sha256',shared,salt,secretInfo(purpose),32);
  const cipher = createCipheriv('aes-256-gcm',Buffer.from(key),nonce);
  cipher.setAAD(Buffer.from(sortedJsonUtf8(aad)));
  const bytes = Buffer.concat([cipher.update(sortedJsonUtf8(values)),cipher.final(),cipher.getAuthTag()]);
  return {
    version:2,algorithm:CREDENTIAL_HANDOFF_ALGORITHM,
    ephemeral_public_key:Buffer.from(ephemeral.publicKey.export({format:'jwk'}).x!,'base64url').toString('base64'),
    salt:salt.toString('base64'),nonce:nonce.toString('base64'),ciphertext:bytes.toString('base64'),
  };
}
