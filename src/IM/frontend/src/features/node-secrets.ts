import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { identityRequests } from '@nano/product-contracts/im-identity-http';
import { onboardingHttp } from '@nano/product-contracts/im-onboarding-http';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import { secretAad, secretInfo, secretEnvelopeSchema, type SecretEnvelope, type CredentialTarget } from '@nano/product-contracts/node-secrets';
import { getDesktopStorageKey } from '../desktop/desktop-context';
import { sendImJson } from './auth/auth-fetch';
import { useAuthStore } from './auth/auth-store';
import { base64ToBytes, bytesToBase64, encryptFields, randomBytes } from './chat/credential-handoff-crypto';

const encoder = new TextEncoder();
const memory = new Set<string>();
const team = () => getDesktopStorageKey() || window.location.origin;
function remember(key:string) {
  memory.add(key);
  try { localStorage.setItem(key,'1'); } catch { /* Private browsing: keep this page protected. */ }
}
function known(key:string) {
  try { return memory.has(key) || localStorage.getItem(key)==='1'; } catch { return memory.has(key); }
}

function fresh<T>(request:{path:string;init:RequestInit;decode(value:unknown):T}) {
  return sendImJson({...request,init:{...request.init,cache:'no-store',redirect:'error'}},AbortSignal.timeout(15000));
}

type RouteMode = 'legacy' | 'sealed';
const routeListeners = new Set<(scope: string, mode: RouteMode) => void>();
const routeScope = (origin: string, owner: string | undefined, node: string, purpose: string) =>
  'crewden:sealed:' + JSON.stringify([origin, owner, node, purpose]);

// The submit can finish before the preview, or use a node upgraded while the form was open.
// Publish only the negotiated mode. Never share a challenge or a credential between requests.
function publishRoute(scope: string, target: CredentialTarget | null) {
  if (routeListeners.size) {
    flushSync(() => routeListeners.forEach(listener => listener(scope, target ? 'sealed' : 'legacy')));
  }
  return target;
}

/** Only a valid, positively identified legacy deployment can select the old path. */
export async function credentialTarget(nodeId:string,purpose:string):Promise<CredentialTarget|null> {
  const origin = team();
  const owner = useAuthStore.getState().user?.owner_id;
  const server = 'crewden:credential-im:'+origin;
  const scope = routeScope(origin, owner, nodeId, purpose);
  const check = () => {
    if (team()!==origin || owner!==useAuthStore.getState().user?.owner_id) throw new Error('Account changed');
  };
  const policy = (await fresh(identityRequests.config())).node_secret_policy;
  check();
  if (!policy) {
    if (known(server) || known(scope)) throw new Error('Credential protection unavailable');
    return publishRoute(scope, null);
  }
  remember(server);
  const target = await fresh(onboardingHttp.credentialTarget.request({params:{node_id:nodeId}}));
  check();
  if (target.mode==='legacy') {
    if (policy!=='compatible' || known(scope)) throw new Error('Update the node to submit credentials');
    return publishRoute(scope, null);
  }
  const fp = Array.from(sha256(base64ToBytes(target.public_key)),b=>b.toString(16).padStart(2,'0')).join('');
  if (!owner || owner!==target.owner_id || nodeId!==target.node_id || target.key_id!=='sha256:'+fp)
    throw new Error('Invalid node credential target');
  remember(scope);
  return publishRoute(scope, target);
}

/** Display only the negotiated mode. A submit always obtains its own fresh binding. */
export function useCredentialProtection(nodeId:string|undefined|null,purpose:string) {
  const [state, set] = useState<RouteMode | 'unknown'>('unknown');
  const owner = useAuthStore(s => s.user?.owner_id);
  useEffect(() => {
    set('unknown');
    if (!nodeId || !owner) return;
    const scope = routeScope(team(), owner, nodeId, purpose);
    const update = (route: string, mode: RouteMode) => { if (route === scope) set(mode); };
    routeListeners.add(update);
    void credentialTarget(nodeId, purpose).catch(() => {});
    return () => { routeListeners.delete(update); };
  }, [nodeId, owner, purpose]);
  return state;
}

export function sealSecret(publicKey:string,purpose:string,values:Record<string,string>,aad:object):SecretEnvelope {
  return {...encryptFields(publicKey,sortedJsonUtf8(values),sortedJsonUtf8(aad),secretInfo(purpose)),version:2};
}

export function submission(target:CredentialTarget,purpose:string,input:object,values:Record<string,string>,
                           operation_id=bytesToBase64(randomBytes(24))) {
  const {key_id,node_epoch,connection_id,challenge} = target;
  const envelope = sealSecret(target.public_key,purpose,values,secretAad(purpose,target,operation_id,input));
  return {key_id,node_epoch,connection_id,challenge,operation_id,envelope};
}

/** A response key is held only by the caller that initiated this request. */
export function createReplyKey() {
  const privateKey = x25519.utils.randomSecretKey();
  return {
    publicKey:bytesToBase64(x25519.getPublicKey(privateKey)),
    open(purpose:string,envelope:SecretEnvelope,aad:object):Record<string,string> {
      secretEnvelopeSchema.parse(envelope);
      const shared=x25519.getSharedSecret(privateKey,base64ToBytes(envelope.ephemeral_public_key));
      const key=hkdf(sha256,shared,base64ToBytes(envelope.salt),encoder.encode(secretInfo(purpose)),32);
      try {
        const plain=gcm(key,base64ToBytes(envelope.nonce),encoder.encode(sortedJsonUtf8(aad))).decrypt(base64ToBytes(envelope.ciphertext));
        try { return JSON.parse(new TextDecoder().decode(plain)); } finally { plain.fill(0); }
      } finally { shared.fill(0); key.fill(0); }
    },
  };
}
