import {
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from 'node:crypto';
import { expect, vi } from 'vitest';
import WebSocket from 'ws';
import { serializeIdentityJson } from '../../src/identity.js';
import type { createServer } from '../../src/server.js';

export const VALID_SECRET = '0123456789abcdef'.repeat(4); // 64 hex chars

export function performX25519BindingChallengeOpen(
  privateKey: ReturnType<typeof createPrivateKey>,
  challenge: {
    aad: Record<string, unknown>;
    ephemeral_public_key: string;
    salt: string;
    nonce: string;
    ciphertext: string;
  },
): string {
  const remotePub = {
    kty: 'OKP',
    crv: 'X25519',
    x: Buffer.from(challenge.ephemeral_public_key, 'base64').toString('base64url'),
  } as const;
  const shared = diffieHellman({
    privateKey,
    publicKey: createPublicKey({ key: remotePub, format: 'jwk' }),
  });
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      shared,
      Buffer.from(challenge.salt, 'base64'),
      Buffer.from('nano-multiagent/device-binding-v1'),
      32,
    ),
  );
  const raw = Buffer.from(challenge.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(challenge.nonce, 'base64'));
  decipher.setAAD(Buffer.from(serializeIdentityJson(challenge.aad)));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString('utf8');
}

export async function bindNodeViaAccept(
  app: Awaited<ReturnType<typeof createServer>>,
  nodeId: string,
  nodeName: string,
  authOrPairing: { accessToken: string } | { pairingCode: string },
) {
  const kp = generateKeyPairSync('x25519');
  const pubRaw = kp.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const publicKey = pubRaw.toString('base64');
  const keyId = 'sha256:' + createHash('sha256').update(pubRaw).digest('hex');

  const startRes = await app.inject({
    method: 'POST',
    url: '/im/v1/device-binding/start',
    headers: { 'content-type': 'application/json' },
    payload: { node_id: nodeId, node_name: nodeName, public_key: publicKey, key_id: keyId },
  });
  expect(startRes.statusCode).toBe(200);
  const started = startRes.json();
  const opened = performX25519BindingChallengeOpen(kp.privateKey, started.challenge);

  const proveRes = await app.inject({
    method: 'POST',
    url: '/im/v1/device-binding/prove',
    headers: { 'content-type': 'application/json' },
    payload: {
      operation_id: started.operation_id,
      operation_token: started.operation_token,
      challenge: opened,
    },
  });
  expect(proveRes.statusCode).toBe(200);

  if ('accessToken' in authOrPairing) {
    const acceptRes = await app.inject({
      method: 'POST',
      url: '/im/v1/device-binding/accept',
      headers: {
        authorization: `Bearer ${authOrPairing.accessToken}`,
        'content-type': 'application/json',
      },
      payload: { browser_token: started.browser_token },
    });
    expect(acceptRes.statusCode).toBe(200);
  } else {
    const acceptRes = await app.inject({
      method: 'POST',
      url: '/im/v1/device-binding/accept-pairing',
      headers: { 'content-type': 'application/json' },
      payload: {
        browser_token: started.browser_token,
        pairing_code: authOrPairing.pairingCode,
      },
    });
    expect(acceptRes.statusCode).toBe(200);
  }

  const prepRes = await app.inject({
    method: 'POST',
    url: '/im/v1/device-binding/prepare',
    headers: { 'content-type': 'application/json' },
    payload: {
      operation_id: started.operation_id,
      operation_token: started.operation_token,
    },
  });
  expect(prepRes.statusCode).toBe(200);
  const prepared = prepRes.json();
  expect(prepared.state).toBe('awaiting_local_confirmation');

  const proof = createHmac('sha256', createHash('sha256').update(opened).digest())
    .update(serializeIdentityJson(prepared.confirmation))
    .digest('hex');
  const commitRes = await app.inject({
    method: 'POST',
    url: '/im/v1/device-binding/commit',
    headers: { 'content-type': 'application/json' },
    payload: {
      operation_id: started.operation_id,
      operation_token: started.operation_token,
      proof,
      envelopes: {},
    },
  });
  expect(commitRes.statusCode).toBe(200);

  const recRes = await app.inject({
    method: 'POST',
    url: '/im/v1/device-binding/recover',
    headers: { 'content-type': 'application/json' },
    payload: {
      operation_id: started.operation_id,
      operation_token: started.operation_token,
    },
  });
  expect(recRes.statusCode).toBe(200);
  return {
    ...recRes.json(),
    publicKey,
    keyId,
  };
}

export async function connectStubbedSoloHostNode(
  app: Awaited<ReturnType<typeof createServer>>,
  port: string,
  ownerToken: string,
) {
  const boundHost = await bindNodeViaAccept(app, 'node-host', 'Alice Mac', { accessToken: ownerToken });
  const taskTools = [
    'read',
    'send_message',
    'task_graph',
    'schedule_create',
    'schedule_list',
    'schedule_view',
    'schedule_edit',
  ];
  vi.spyOn(app.im.gateway, 'request').mockImplementation(async (_node, method, payload: any) => {
    if (method === 'node.capabilities.resolve' || method === 'agent.capabilities.resolve') {
      return {
        capabilities: {
          models: [{ name: 'anthropic:claude-sonnet', provider: 'anthropic' }],
          skills: [{ name: 'nano-ongoing-work', description: 'Ongoing work', default_on: true }],
          tools: taskTools.map((name) => ({ name, description: name, default_on: true })),
          features: [],
          fixed_tools: [],
          commands: [],
          platform_default_model: 'anthropic:claude-sonnet',
        },
      } as any;
    }
    if (method === 'agent.create' || method === 'agent.config.apply') {
      return {
        status: 'applied',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: {
          ...payload.agent,
          workspace_root: payload.agent.workspace_root ?? `/tmp/ws/${payload.agent.agent_id}`,
          workspace_is_default: true,
        },
      } as any;
    }
    return null as any;
  });
  const hostWs = new WebSocket(`ws://127.0.0.1:${port}/im/ws/gateway`, {
    headers: { authorization: `Bearer ${boundHost.runtime_token}` },
  });
  await new Promise<void>((open, err) => {
    hostWs.once('open', () => open());
    hostWs.once('error', err);
  });
  await new Promise<void>((ackDone) => {
    const onMsg = (raw: WebSocket.RawData) => {
      const f = JSON.parse(raw.toString());
      if (f.type === 'ack' && f.payload?.message_type === 'node.register') {
        hostWs.off('message', onMsg);
        ackDone();
      }
    };
    hostWs.on('message', onMsg);
    hostWs.send(
      JSON.stringify({
        type: 'node.register',
        payload: {
          request_id: 'reg-host',
          node_id: 'node-host',
          node_name: 'Alice Mac',
          version: '0.2.0',
          agents: [],
          credential_key_id: boundHost.keyId,
          credential_public_key: boundHost.publicKey,
        },
      }),
    );
  });
  return hostWs;
}
