import { ChannelKey } from '@nano/channels';
import { channelSecretAad } from '@nano/product-contracts/node-rpc';
import {
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  rm,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import {
  createPublicKey,
  generateKeyPairSync,
  diffieHellman,
  hkdfSync,
  randomBytes,
  createCipheriv,
  createHmac,
  createHash,
} from "node:crypto";
import { expect, it } from "vitest";
import { holdFile } from './windows-file-lock.js';
import { bindDevice } from "../src/device-binding.js";
import { NodeConfiguration } from "../src/configuration.js";
const canonical = (value: object) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
// Windows also starts a native lock holder and exhausts the archive rename retries.
it("recovers a committed binding after a lost response and preserves the prior owner runtime", { timeout: process.platform === "win32" ? 30_000 : 15_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-device-binding-"));
  const path = join(home, "config.yaml");
  const runtime = join(home, ".dsh-runtime/device");
  const challenge = "private-challenge";
  const confirmation = {
    operation_id: "op",
    target_user_id: "new-user",
    epoch: 1,
    snapshot_hash: "hash",
  };
  const key = await ChannelKey.load(join(home,'channel-credentials-v1.pem'));
  const source = {owner_id:'old-owner',node_id:'device',agent_id:'a',channel_id:'channel',provider:'feishu',credential_revision:2,
    credential_key_id:key.registration.credential_key_id,config:{app_id:'test-app'}};
  const values = {app_secret:'synthetic-secret'};
  const envelope = key.sealSecret('channel',values,channelSecretAad(source.owner_id,source));
  const snapshot = {
    agent_profiles: [], personal_agent_bindings: [], agent_config_operations: [],
    channel_manifest_heads: [],
    agent_channels: [{...source,config_json:JSON.stringify(source.config),credential_envelope_json:JSON.stringify(envelope)}],
    agent_channel_removals: [],
  };
  let state = "awaiting_account",
    commits = 0, throttled = false;
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const action = req.url!.split("/").at(-1)!;
    requests.push(action);
    let result: unknown = { state: action === "prove" ? "awaiting_account" : state };
    if (action === "start") {
      const remote = createPublicKey({
        key: {
          kty: "OKP",
          crv: "X25519",
          x: Buffer.from(body.public_key, "base64").toString("base64url"),
        },
        format: "jwk",
      });
      const pair = generateKeyPairSync("x25519");
      const salt = randomBytes(32),
        nonce = randomBytes(12),
        aad = { purpose: "device-binding", node_id: "device", epoch: 1, expires_at: 4000000000, operation_id: "op" };
      const key = Buffer.from(
        hkdfSync(
          "sha256",
          diffieHellman({ privateKey: pair.privateKey, publicKey: remote }),
          salt,
          "nano-multiagent/device-binding-v1",
          32,
        ),
      );
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(canonical(aad)));
      const ciphertext = Buffer.concat([
        cipher.update(challenge),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      result = {
        operation_id: "op",
        operation_token: "op-token",
        browser_token: "browser-token",
        bind_url: "http://example.invalid",
        challenge: {
          aad,
          ephemeral_public_key: Buffer.from(
            pair.publicKey.export({ format: "jwk" }).x!,
            "base64url",
          ).toString("base64"),
          salt: salt.toString("base64"),
          nonce: nonce.toString("base64"),
          ciphertext: ciphertext.toString("base64"),
        },
      };
    } else if (action === "prove") {
      expect(body.challenge).toBe(challenge);
    } else if (action === "accept") {
      expect(req.headers.authorization).toBe("Bearer browser-access");
      state = "awaiting_local_confirmation";
      result = { state, node_id: "device", node_name: "Device", agents: [], is_transfer: true, history_transferred: true };
    } else if (action === "prepare") {
      if (state === 'awaiting_local_confirmation' && !throttled) {
        throttled = true;
        res.writeHead(429, { 'Retry-After': '1' });
        res.end(JSON.stringify({ detail: 'temporarily rate limited' }));
        return;
      }
      result = {
        state,
        target_name: "New owner",
        target_user_id: "new-user",
        target_owner: "new-owner",
        confirmation,
        snapshot,
      };
    } else if (action === "commit") {
      expect(body.channel_v2).toBe(true);
      expect(JSON.stringify(body)).not.toContain(values.app_secret);
      expect(key.openSecret('channel',body.envelopes.channel,channelSecretAad('new-owner',{...source,credential_revision:3}))).toEqual(values);
      expect(() => key.openSecret('channel',body.envelopes.channel,channelSecretAad(source.owner_id,source))).toThrow();
      expect(body.proof).toBe(
        createHmac("sha256", createHash("sha256").update(challenge).digest())
          .update(canonical(confirmation))
          .digest("hex"),
      );
      state = "committed";
      commits++;
      req.socket.destroy();
      return;
    } else if (action === "recover")
      result = {
        node_id: "device",
        owner_id: "new-owner",
        node_epoch: 2, runtime_token: "runtime-secret",
        snapshot,
      };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  try {
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, "old-history"), "preserve");
    await writeFile(
      path,
      JSON.stringify({
        node: { node_id: "device", user_id: "old-owner" },
        im_service: {
          url: `http://127.0.0.1:${address.port}`,
          token: "browser-access",
        },
        agents: [],
        llm: { default_model: "x", providers: [] },
      }),
    );
    const config = await NodeConfiguration.read(path);
    const options = {
      auto: true,
      signal: new AbortController().signal,
      confirm: async () => true,
      open: () => {},
      report: () => {},
    };
    await expect(bindDevice(config, {...options, auto: false,
      open: () => { throw new Error("Opened an untrusted binding URL"); },
    })).rejects.toThrow("different IM service");
    await expect(bindDevice(config, options)).rejects.toThrow();
    expect(
      JSON.parse(
        await readFile(join(home, "device-binding-operation.json"), "utf8"),
      ).operation_id,
    ).toBe("op");
    if (process.platform === 'win32') {
      const release = await holdFile(join(runtime, 'old-history'));
      try {
        await expect(bindDevice(config, options)).rejects.toMatchObject({code: expect.stringMatching(/^(EPERM|EBUSY|EACCES)$/)});
        expect((await NodeConfiguration.read(path)).value.node.user_id).toBe('old-owner');
        const operation = JSON.parse(await readFile(join(home, 'device-binding-operation.json'), 'utf8'));
        expect(operation.archive_path).toBeTruthy();
        expect(await readFile(join(runtime, 'old-history'), 'utf8')).toBe('preserve');
      } finally {
        await release();
      }
    }
    expect(await bindDevice(config, options)).toEqual({
      nodeId: "device",
      ownerId: "new-owner",
    });
    expect(await readdir(runtime)).not.toContain("channels.sqlite3");
    expect(commits).toBe(1);
    expect(requests.filter(action => action === 'recover')).toHaveLength(process.platform === 'win32' ? 2 : 1);
    expect(throttled).toBe(true);
    expect(requests.filter((action) => action === "start")).toHaveLength(1);
    const archive = (await readdir(join(home, ".dsh-runtime"))).find((name) =>
      name.startsWith("device.previous-owner-"),
    )!;
    expect(
      await readFile(
        join(home, ".dsh-runtime", archive, "old-history"),
        "utf8",
      ),
    ).toBe("preserve");
    expect((await NodeConfiguration.read(path)).value.im_service.token).toBe(
      "runtime-secret",
    );
    await expect(
      readFile(join(home, "device-binding-operation.json")),
    ).rejects.toThrow();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

it("separates inAppAccessToken binding from explicit device transfer confirmation", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-device-inapp-"));
  const path = join(home, "config.yaml");
  const challenge = "inapp-challenge";
  const confirmation = { operation_id: "op2", target_user_id: "u2", epoch: 1, snapshot_hash: "h2" };
  const snapshot = { agent_profiles: [], personal_agent_bindings: [], agent_config_operations: [], channel_manifest_heads: [], agent_channels: [], agent_channel_removals: [] };
  let state = "awaiting_account";
  const cancelled: string[] = [];

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const action = req.url!.split("/").at(-1)!;
    let result: unknown = { state: action === "prove" ? "awaiting_account" : state };
    if (action === "start") {
      const remote = createPublicKey({
        key: { kty: "OKP", crv: "X25519", x: Buffer.from(body.public_key, "base64").toString("base64url") },
        format: "jwk",
      });
      const pair = generateKeyPairSync("x25519");
      const salt = randomBytes(32), nonce = randomBytes(12), aad = { purpose: "device-binding", node_id: "device", epoch: 1, expires_at: 4000000000, operation_id: "op2" };
      const key = Buffer.from(hkdfSync("sha256", diffieHellman({ privateKey: pair.privateKey, publicKey: remote }), salt, "nano-multiagent/device-binding-v1", 32));
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(canonical(aad)));
      const ciphertext = Buffer.concat([cipher.update(challenge), cipher.final(), cipher.getAuthTag()]);
      state = "awaiting_account";
      result = {
        operation_id: "op2",
        operation_token: "op-token",
        browser_token: "browser-token",
        bind_url: "http://127.0.0.1/bind",
        challenge: {
          aad,
          ephemeral_public_key: Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"),
          salt: salt.toString("base64"),
          nonce: nonce.toString("base64"),
          ciphertext: ciphertext.toString("base64"),
        },
      };
    } else if (action === "accept") {
      expect(req.headers.authorization).toBe("Bearer desktop-session-token");
      state = "awaiting_local_confirmation";
      result = { state, node_id: "device", node_name: "Device", agents: [], is_transfer: true, history_transferred: true };
    } else if (action === "prepare") {
      result = { state, target_name: "Bob", target_user_id: "u2", target_owner: "owner-bob", confirmation, snapshot };
    } else if (action === "cancel") {
      cancelled.push(body.operation_id);
      state = "cancelled";
      result = { state };
    } else if (action === "commit") {
      state = "committed";
      result = { state };
    } else if (action === "recover") {
      result = { node_id: "device", owner_id: "owner-bob", node_epoch: 2, runtime_token: "rt-bob", snapshot };
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(result));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await writeFile(
      path,
      JSON.stringify({
        node: { node_id: "device", user_id: "owner-alice" },
        im_service: { url: `http://127.0.0.1:${port}`, token: "old-runtime-token" },
        agents: [],
        llm: { default_model: "x", providers: [] },
      }),
    );
    const config = await NodeConfiguration.read(path);
    await expect(
      bindDevice(config, {
        inAppAccessToken: "desktop-session-token",
        confirmTransfer: false,
        signal: new AbortController().signal,
        confirm: async () => true,
        open: () => { throw new Error("Must not open external browser"); },
        report: () => {},
      }),
    ).rejects.toMatchObject({ code: "transfer_confirmation_required" });
    expect(cancelled).toEqual(["op2"]);

    const confirmed = await bindDevice(config, {
      inAppAccessToken: "desktop-session-token",
      confirmTransfer: true,
      signal: new AbortController().signal,
      confirm: async () => false,
      open: () => { throw new Error("Must not open external browser"); },
      report: () => {},
    });
    expect(confirmed).toEqual({ nodeId: "device", ownerId: "owner-bob" });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});
