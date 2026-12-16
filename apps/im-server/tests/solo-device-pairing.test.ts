import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer } from '../src/server.js';
import { bindNodeViaAccept, performX25519BindingChallengeOpen, VALID_SECRET } from './helpers/solo-multidevice-harness.js';

describe('Solo one-time QR pairing codes, X25519 node accept-pairing, rate limiting, and device revocation', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-solo-pairing-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('enforces pairing code TTL, single-use consumption, kind matching, rate limiting, and clean client/node revocation', async () => {
    const dir = makeDir();
    const app = await createServer({
      dbPath: join(dir, 'solo-pair-revoke.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
      soloMode: true,
      soloAllowLan: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    const addr = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(addr).port;
    try {
      const boot = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: { display_name: 'Owner' },
      });
      const ownerToken = boot.json().access_token as string;
      const ownerId = boot.json().user.owner_id as string;

      await bindNodeViaAccept(app, 'node-host', 'MacBook Host', { accessToken: ownerToken });
      await app.inject({
        method: 'PUT',
        url: '/im/v1/auth/solo-access-policy',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: {
          allowed_origins: [`http://192.168.1.10:${port}`],
          share_origin: `http://192.168.1.10:${port}`,
          primary_host_node_id: 'node-host',
        },
      });

      const badShare = await app.inject({
        method: 'POST',
        url: '/im/v1/solo/pairings',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: { kind: 'client', share_origin: 'http://203.0.113.9:8011' },
      });
      expect(badShare.statusCode).toBe(422);

      const clientPair = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'client', share_origin: `http://192.168.1.10:${port}`, label: 'iPhone 16' },
        })
      ).json();

      const firstRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        remoteAddress: '192.168.1.21',
        headers: { 'content-type': 'application/json', host: `192.168.1.10:${port}` },
        payload: { code: clientPair.code, device_name: 'iPhone 16 Pro' },
      });
      expect(firstRedeem.statusCode).toBe(200);
      const lan = await app.inject({method:'GET',url:'/im/v1/lan/identity',headers:{host:`192.168.1.10:${port}`}});
      expect(firstRedeem.json().lan_im_id).toBe(lan.json().lan_im_id);
      expect(firstRedeem.json().lan_im_id).toEqual(expect.any(String));
      const mobileAccessToken = firstRedeem.json().access_token as string;
      expect(firstRedeem.json().refresh_token).toEqual(expect.any(String));
      expect(firstRedeem.json().kind).toBe('client');

      const replayRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        remoteAddress: '192.168.1.21',
        headers: { 'content-type': 'application/json' },
        payload: { code: clientPair.code },
      });
      expect(replayRedeem.statusCode).toBe(409);

      const expiredPair = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'client', share_origin: `http://192.168.1.10:${port}` },
        })
      ).json();
      app.im.db
        .prepare('UPDATE solo_pairing_codes SET expires_at=? WHERE id=?')
        .run(Math.floor(Date.now() / 1000) - 5, expiredPair.pairing_id);
      const expiredRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        remoteAddress: '192.168.1.22',
        headers: { 'content-type': 'application/json' },
        payload: { code: expiredPair.code },
      });
      expect(expiredRedeem.statusCode).toBe(410);

      const nodePair = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'node', share_origin: `http://192.168.1.10:${port}`, label: 'Office Workstation' },
        })
      ).json();
      expect(nodePair.cli_command).toBe(
        `curl -fsSL 'http://192.168.1.10:${port}/install.sh' -o /tmp/crewden-node-install.sh && bash /tmp/crewden-node-install.sh --pairing-code ${nodePair.code}`,
      );
      expect(nodePair.desktop_deep_link).toBe(
        `crewden-desktop://pair-node?im=${encodeURIComponent(`http://192.168.1.10:${port}`)}&code=${nodePair.code}`,
      );

      const wrongKindRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        remoteAddress: '192.168.1.23',
        headers: { 'content-type': 'application/json' },
        payload: { code: nodePair.code },
      });
      expect(wrongKindRedeem.statusCode).toBe(409);

      const desktopNodePair = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'node', share_origin: `http://192.168.1.10:${port}`, label: 'Second Desktop' },
        })
      ).json();
      const desktopRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        remoteAddress: '192.168.1.24',
        headers: { 'content-type': 'application/json' },
        payload: { code: desktopNodePair.code, bind_desktop_node: true, device_name: 'Office Mac Studio' },
      });
      expect(desktopRedeem.statusCode).toBe(200);
      expect(desktopRedeem.json()).toMatchObject({
        access_token: expect.any(String),
        refresh_token: expect.any(String),
        kind: 'node',
      });

      const boundNode2 = await bindNodeViaAccept(app, 'node-office', 'Office Workstation', {
        pairingCode: nodePair.code,
      });
      expect(boundNode2.owner_id).toBe(ownerId);

      const wsUrl = `ws://127.0.0.1:${port}/im/ws/gateway`;
      const nodeWs = new WebSocket(wsUrl, {
        headers: { authorization: `Bearer ${boundNode2.runtime_token}` },
      });
      await new Promise<void>((open, failOpen) => {
        nodeWs.once('open', () => open());
        nodeWs.once('error', failOpen);
      });
      const regAck = new Promise<any>((resolveAck) => {
        nodeWs.once('message', (raw) => resolveAck(JSON.parse(raw.toString())));
      });
      nodeWs.send(
        JSON.stringify({
          type: 'node.register',
          payload: {
            request_id: 'req-reg-1',
            node_id: 'node-office',
            node_name: 'Office Workstation',
            version: '0.2.0',
            agents: ['office-coder'],
            agent_work_modes: { 'office-coder': 'global' },
            credential_key_id: boundNode2.keyId,
            credential_public_key: boundNode2.publicKey,
          },
        }),
      );
      const ackFrame = await regAck;
      expect(ackFrame.type).toBe('ack');

      await app.inject({
        method: 'PATCH',
        url: '/im/v1/me',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: { display_name: 'Owner', default_entry_node_id: 'node-office', locale: 'zh-CN' },
      });

      const devicesRes = await app.inject({
        method: 'GET',
        url: '/im/v1/solo/devices',
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(devicesRes.statusCode).toBe(200);
      const items = devicesRes.json().items as Array<Record<string, any>>;
      expect(items.find((d) => d.device_id === 'node:node-host')).toMatchObject({
        kind: 'host_node',
        revocable: false,
      });
      expect(items.find((d) => d.device_id === 'node:node-office')).toMatchObject({
        kind: 'paired_node',
        status: 'online',
        revocable: true,
      });
      expect(items.find((d) => d.kind === 'client_session' && d.name === 'Office Mac Studio')).toMatchObject({
        name: 'Office Mac Studio',
        status: 'active',
        revocable: true,
      });
      const mobileItem = items.find((d) => d.kind === 'client_session' && d.name === 'iPhone 16 Pro');
      expect(mobileItem).toMatchObject({
        name: 'iPhone 16 Pro',
        status: 'active',
        revocable: true,
      });

      const revokeHost = await app.inject({
        method: 'POST',
        url: '/im/v1/solo/devices/node%3Anode-host/revoke',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(revokeHost.statusCode).toBe(409);

      const revokeClient = await app.inject({
        method: 'POST',
        url: `/im/v1/solo/devices/${encodeURIComponent(mobileItem!.device_id)}/revoke`,
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(revokeClient.statusCode).toBe(200);

      const mobileMeAfter = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/me',
        headers: { authorization: `Bearer ${mobileAccessToken}` },
      });
      expect(mobileMeAfter.statusCode).toBe(401);

      const ownerMeAfter = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/me',
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(ownerMeAfter.statusCode).toBe(200);

      const wsClosed = new Promise<number>((done) => nodeWs.once('close', (code) => done(code)));
      const revokeNode2 = await app.inject({
        method: 'POST',
        url: '/im/v1/solo/devices/node%3Anode-office/revoke',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(revokeNode2.statusCode).toBe(200);
      expect(await wsClosed).toBe(1008);

      const nodesList = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/nodes',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json() as Array<{ node_id: string }>;
      expect(nodesList.map((n) => n.node_id)).toEqual(['node-host']);

      const meAfterNodeRevoke = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/auth/me',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json();
      expect(meAfterNodeRevoke.default_entry_node_id).toBe('node-host');
      expect(meAfterNodeRevoke.owned_node_ids).toEqual(['node-host']);

      const agentsAfterRevoke = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/agents',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json() as Array<{ agent_id: string; node_status: string }>;
      expect(agentsAfterRevoke.find((a) => a.agent_id === 'office-coder')).toMatchObject({
        agent_id: 'office-coder',
        node_status: 'offline',
      });

      // Unauthenticated recover-device against a revoked node MUST fail 409 WITHOUT mutating node_epoch or runtime_token_hash
      const epochBefore = (app.im.db.prepare('SELECT node_epoch,runtime_token_hash FROM node_binding_state WHERE node_id=?').get('node-office') as any);
      const rogueKp = generateKeyPairSync('x25519');
      const roguePubRaw = rogueKp.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
      const rogueStart = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/device-binding/start',
          headers: { 'content-type': 'application/json' },
          payload: {
            node_id: 'node-office',
            node_name: 'Rogue',
            public_key: roguePubRaw.toString('base64'),
            key_id: 'sha256:' + createHash('sha256').update(roguePubRaw).digest('hex'),
          },
        })
      ).json();
      const rogueChallenge = performX25519BindingChallengeOpen(rogueKp.privateKey, rogueStart.challenge);
      await app.inject({
        method: 'POST',
        url: '/im/v1/device-binding/prove',
        headers: { 'content-type': 'application/json' },
        payload: {
          operation_id: rogueStart.operation_id,
          operation_token: rogueStart.operation_token,
          challenge: rogueChallenge,
        },
      });
      const rogueRecover = await app.inject({
        method: 'POST',
        url: '/im/v1/device-binding/recover-device',
        headers: { 'content-type': 'application/json' },
        payload: { operation_id: rogueStart.operation_id, operation_token: rogueStart.operation_token },
      });
      expect(rogueRecover.statusCode).toBe(409);
      const epochAfter = (app.im.db.prepare('SELECT node_epoch,runtime_token_hash FROM node_binding_state WHERE node_id=?').get('node-office') as any);
      expect(epochAfter).toEqual(epochBefore);

      const nodePairAgain = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'node', share_origin: `http://192.168.1.10:${port}` },
        })
      ).json();
      await bindNodeViaAccept(app, 'node-office', 'Office Workstation', {
        pairingCode: nodePairAgain.code,
      });
      const nodesAfterRepair = (
        await app.inject({
          method: 'GET',
          url: '/im/v1/nodes',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json() as Array<{ node_id: string }>;
      expect(nodesAfterRepair.map((n) => n.node_id)).toEqual(['node-host', 'node-office']);

      let hit429 = false;
      for (let i = 0; i < 15; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/im/v1/auth/pair-redeem',
          remoteAddress: '192.168.1.99',
          headers: { 'content-type': 'application/json' },
          payload: { code: 'CRWD-ZZZZ-ZZZZ-ZZZZ' },
        });
        if (res.statusCode === 429) {
          hit429 = true;
          expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
          break;
        }
      }
      expect(hit429).toBe(true);
    } finally {
      await app.close();
    }
  });
});
