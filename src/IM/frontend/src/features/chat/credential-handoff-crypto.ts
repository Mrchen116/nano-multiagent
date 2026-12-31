import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  CREDENTIAL_HANDOFF_ALGORITHM,
  CREDENTIAL_HANDOFF_HKDF_INFO,
  canonicalCredentialAadJson,
  canonicalCredentialPayloadJson,
  type CredentialHandoffAad,
  type CredentialHandoffEnvelope,
} from "@nano/product-contracts/credential-requests";

const encoder = new TextEncoder();

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/**
 * Determine whether the current Web/Desktop origin is trusted for protected credential entry.
 *
 * Plain remote HTTP (`!window.isSecureContext`) is hard-blocked because a MITM can tamper
 * with served JS and the node public key. HTTPS, loopback (`localhost`/`127.0.0.1`/`[::1]`),
 * and local packaged Desktop protocols (`file:`, `tauri:`, `app:`) are trusted.
 */
export function isTrustedCredentialOrigin(): boolean {
  if (typeof window === "undefined") return true;
  const protocol = window.location?.protocol ?? "";
  if (protocol === "tauri:" || protocol === "app:" || protocol === "file:") return true;
  if (typeof window.isSecureContext === "boolean") {
    return window.isSecureContext;
  }
  const host = window.location?.hostname ?? "";
  return protocol === "https:" || host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/**
 * Seal a flat credential field map to the target node's X25519 public key using
 * X25519 + HKDF-SHA256 (`nano-multiagent/credential-handoff-v1`) + AES-256-GCM with 6-field AAD.
 *
 * Args:
 *   nodePublicKeyBase64: Raw 32-byte X25519 public key of the target node in standard Base64.
 *   values: Flat map of credential field values submitted by the owner.
 *   aad: Six-field authoritative AAD binding owner, node, agent, consumer, slot, and request.
 *   deterministic: Optional fixed ephemeral key / salt / nonce ONLY for cross-language vector tests.
 * Returns:
 *   Wire-compatible CredentialHandoffEnvelope whose ciphertext appends the 16-byte GCM auth tag.
 */
export function sealCredentialHandoffEnvelope(
  nodePublicKeyBase64: string,
  values: Readonly<Record<string, string>>,
  aad: CredentialHandoffAad,
  deterministic?: {
    ephemeralPrivateKey?: Uint8Array;
    salt?: Uint8Array;
    nonce?: Uint8Array;
  },
): CredentialHandoffEnvelope {
  return {...encryptFields(nodePublicKeyBase64, canonicalCredentialPayloadJson(values),
    canonicalCredentialAadJson(aad), CREDENTIAL_HANDOFF_HKDF_INFO, deterministic), version:1};
}

/** Shared X25519 envelope primitive. Callers own domain separation and wire encoding. */
export function encryptFields(nodePublicKeyBase64:string, payload:string, associatedData:string, info:string,
  deterministic?: {ephemeralPrivateKey?:Uint8Array; salt?:Uint8Array; nonce?:Uint8Array}) {
  const nodePub = base64ToBytes(nodePublicKeyBase64);
  if (nodePub.length !== 32) {
    throw new Error("Invalid node X25519 public key length");
  }
  const ephPriv = deterministic?.ephemeralPrivateKey
    ? new Uint8Array(deterministic.ephemeralPrivateKey)
    : x25519.utils.randomSecretKey();
  const salt = deterministic?.salt ? new Uint8Array(deterministic.salt) : randomBytes(32);
  const nonce = deterministic?.nonce ? new Uint8Array(deterministic.nonce) : randomBytes(12);
  let shared: Uint8Array | undefined;
  let aesKey: Uint8Array | undefined;
  let plaintextBytes: Uint8Array | undefined;

  try {
    const ephPub = x25519.getPublicKey(ephPriv);
    shared = x25519.getSharedSecret(ephPriv, nodePub);
    const infoBytes = encoder.encode(info);
    aesKey = hkdf(sha256, shared, salt, infoBytes, 32);
    const aadBytes = encoder.encode(associatedData);
    plaintextBytes = encoder.encode(payload);
    const ciphertextWithTag = gcm(aesKey, nonce, aadBytes).encrypt(plaintextBytes);

    return {
      algorithm: CREDENTIAL_HANDOFF_ALGORITHM,
      ephemeral_public_key: bytesToBase64(ephPub),
      salt: bytesToBase64(salt),
      nonce: bytesToBase64(nonce),
      ciphertext: bytesToBase64(ciphertextWithTag),
    } as const;
  } finally {
    ephPriv.fill(0);
    shared?.fill(0);
    aesKey?.fill(0);
    plaintextBytes?.fill(0);
  }
}
