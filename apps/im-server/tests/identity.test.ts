import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import {
  createHash,
  createHmac,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_BINDING_ERROR_CODES } from "@nano/product-contracts/im-device-http";
import { openDatabase } from "../src/db.js";
import { serializeIdentityJson, createIdentity, digest, canActorAccess, canAccessSpace, type Identity } from "../src/identity.js";
import { registerIdentityRoutes } from "../src/identity-routes.js";
import { Gateway } from "../src/gateway.js";
import { Messaging } from "../src/messaging.js";
import type { ImContext } from "../src/context.js";

// Created with Python bcrypt.hashpw, not with the implementation under test.
const legacyHash = "$2b$12$EF/L52c0/DOIAIzztg.vLeo3btIdIuVbW5/M3UBiyztqi7ZLIfTUW";
const legacyRefresh =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhbGljZSIsInNpZCI6InB5dGhvbi1zZXNzaW9uIiwiZXBvY2giOjAsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjo0MTAyNDQ0ODAwLCJqdGkiOiJweXRob24tcmVmcmVzaCIsInR5cGUiOiJyZWZyZXNoIn0.uN2Ay187pl7YpiLAVPOibK0qAdQ29AkDTtXv8ymzvss";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanups.splice(0).reverse()) await close();
});
function fixture(path = ":memory:", publishWithdrawals?: Parameters<typeof createIdentity>[2]) {
  const db = openDatabase(path),
    identity = createIdentity(db, "migration-test-secret", publishWithdrawals);
  db.exec("UPDATE team_settings SET public_application_enabled=1");
  cleanups.push(() => db.close());
  return { db, identity };
}
function human(identity: Identity, id: string, admin = false, status = "active") {
  identity.run(
    "INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,is_company_admin,created_at) VALUES(?,?,?,?,?,?,?,?)",
    id,
    id,
    id,
    id,
    legacyHash,
    status,
    Number(admin),
    "2026-01-01T00:00:00+00:00",
  );
}
async function server(identity: Identity) {
  const app = Fastify();
  app.setErrorHandler((error: any, _request, reply) => {
    if (error.retry_after) reply.header("Retry-After", error.retry_after);
    reply.code(error.statusCode ?? 500).send({
      detail: error.detail ?? error.message,
      ...(error.retry_after ? { retry_after: error.retry_after } : {}),
    });
  });
  registerIdentityRoutes(app, {
    identity,
    db: identity.db,
    publicUrl: "https://im.example.test",
    gateway: {
      broadcast() {},
      closeSession() {},
      closeUser() {},
      revokeOwner() {},
      revokeNode() {},
    },
  } as unknown as ImContext);
  await app.ready();
  cleanups.push(() => app.close());
  return app;
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
async function post(
  app: FastifyInstance,
  url: string,
  payload: any,
  headers: Record<string, string> = {},
) {
  return app.inject({ method: "POST", url, payload, headers });
}

describe("durable identity compatibility", () => {
  it("reads Python bcrypt users, keeps program refresh idempotent across restart, and revokes access at logout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "im-identity-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { identity } = fixture(join(dir, "im.db"));
    human(identity, "alice");
    identity.run(
      "INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at) VALUES('python-session','alice',0,?,4102444800)",
      digest("python-refresh"),
    );
    const migrated = identity.refresh(legacyRefresh);
    expect(migrated.user.id).toBe("alice");
    // Replaying the same refresh token after a dropped response remains idempotent.
    const migratedReplay = identity.refresh(legacyRefresh);
    expect(migratedReplay.user.id).toBe("alice");
    const login = await identity.login("alice", "old-password");
    expect(login.user).not.toHaveProperty("password_hash");
    const replacement = identity.refresh(login.refresh_token);
    const replaySame = identity.refresh(login.refresh_token);
    expect(replaySame.user.id).toBe("alice");
    const restarted = fixture(join(dir, "im.db")).identity;
    const replayAfterRestart = restarted.refresh(login.refresh_token);
    expect(replayAfterRestart.user.id).toBe("alice");
    expect(restarted.accessSession(replacement.access_token).sub).toBe("alice");
    const ticket = restarted.issueTicket(restarted.accessSession(replacement.access_token).sid);
    expect(restarted.consumeTicket(ticket)?.user_id).toBe("alice");
    expect(restarted.consumeTicket(ticket)).toBeUndefined();
    restarted.logout(replacement.refresh_token);
    expect(() => identity.accessSession(login.access_token)).toThrow();
    expect(() => identity.refresh(login.refresh_token)).toThrow();
    expect(() => identity.refresh(replacement.refresh_token)).toThrow();
  });

  it("keeps program refresh idempotent across concurrent retries while revoking immediately on suspension and password change", async () => {
    const { identity } = fixture();
    human(identity, "owner");
    human(identity, "alice");
    identity.initializeCompany("owner", ["alice"]);
    const owner = identity.user("owner")!;
    const session = await identity.login("alice", "old-password");
    const app = await server(identity);

    // Concurrent and repeated refreshes using the same refresh token (simulating dropped response) all succeed.
    const responses = await Promise.all([
      post(app, "/im/v1/auth/refresh", { refresh_token: session.refresh_token }),
      post(app, "/im/v1/auth/refresh", { refresh_token: session.refresh_token }),
    ]);
    for (const res of responses) {
      expect(res.statusCode).toBe(200);
      expect(res.json().user.id).toBe("alice");
    }
    const extendedRefresh = responses[0]!.json().refresh_token as string;

    // Changing password immediately invalidates both original and extended refresh tokens.
    const changed = await identity.changePassword("alice", "old-password", "new-password-123");
    expect((await post(app, "/im/v1/auth/refresh", { refresh_token: session.refresh_token })).statusCode).toBe(401);
    expect((await post(app, "/im/v1/auth/refresh", { refresh_token: extendedRefresh })).statusCode).toBe(401);

    // Suspending the member immediately revokes the newly issued session and all of its refresh tokens.
    const postChangeExtended = (await post(app, "/im/v1/auth/refresh", { refresh_token: changed.pair.refresh_token })).json().refresh_token as string;
    identity.transition("owner", "alice", "suspend");
    expect((await post(app, "/im/v1/auth/refresh", { refresh_token: changed.pair.refresh_token })).statusCode).toBe(401);
    expect((await post(app, "/im/v1/auth/refresh", { refresh_token: postChangeExtended })).statusCode).toBe(401);
  });

  it("keeps ten password login records across restart and extends sessions for thirty days", async () => {
    const dir = mkdtempSync(join(tmpdir(), "im-login-history-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { identity } = fixture(join(dir, "im.db"));
    human(identity, "alice");
    for (let index = 0; index < 10; index++) {
      identity.run("INSERT INTO auth_login_events(user_id,logged_in_at,user_agent) VALUES(?,?,?)",
        "alice", 1, `Chrome device ${index}`);
    }
    await identity.login("alice", "old-password", "Chrome device 10");
    await expect(identity.login("alice", "wrong", "failed-device")).rejects.toThrow();
    const restarted = fixture(join(dir, "im.db")).identity;
    const records = restarted.all("SELECT * FROM auth_login_events ORDER BY id");
    expect(records).toHaveLength(10);
    expect(records[0].user_agent).toBe("Chrome device 1");
    expect(records[9].user_agent).toBe("Chrome device 10");
    expect(records[9].logged_in_at).toBeGreaterThan(0);
    const session = await restarted.login("alice", "old-password", "Chrome");
    const pair = restarted.refresh(session.refresh_token);
    const payload = JSON.parse(Buffer.from(pair.refresh_token.split(".")[1]!, "base64url").toString());
    expect(payload.exp - payload.iat).toBe(30 * 24 * 60 * 60);
    expect(restarted.all("SELECT * FROM auth_login_events")).toHaveLength(10);
    expect(restarted.get("SELECT user_agent FROM auth_login_events ORDER BY id DESC LIMIT 1")?.user_agent).toBe("Chrome");
  });

  it("preserves browser Origin and Cookie-only refresh while applicants receive restricted sessions", async () => {
    const { identity } = fixture(),
      app = await server(identity);
    const payload = {
      username: "new-human",
      password: "password-123",
      display_name: "人类",
    };
    const refused = await post(app, "/im/v1/auth/register", payload, {
      "x-im-session": "browser",
      origin: "https://im.example.test.evil",
    });
    expect(refused.statusCode).toBe(403);
    expect(identity.get("SELECT * FROM users WHERE username=?", payload.username)).toBeUndefined();
    const headers = {
      "x-im-session": "browser",
      origin: "https://im.example.test",
    };
    const created = await post(app, "/im/v1/auth/register", payload, headers);
    expect(created.statusCode).toBe(201);
    expect(created.json()).not.toHaveProperty("refresh_token");
    expect(created.json().user.membership_status).toBe("pending");
    expect(created.json().user.account_status).toBe("pending");
    expect(created.headers["set-cookie"]).toContain("HttpOnly; SameSite=Strict; Secure");
    const access = auth(created.json().access_token),
      cookie = String(created.headers["set-cookie"]).split(";")[0]!;
    expect((await app.inject({ url: "/im/v1/auth/me", headers: access })).statusCode).toBe(200);
    expect((await app.inject({ url: "/im/v1/me", headers: access })).statusCode).toBe(403);
    expect((await post(app, "/im/v1/auth/refresh", {}, { cookie })).statusCode).toBe(422);
    expect(
      (
        await post(
          app,
          "/im/v1/auth/refresh",
          { refresh_token: "explicit" },
          { ...headers, cookie },
        )
      ).statusCode,
    ).toBe(422);
    const refreshed = await post(app, "/im/v1/auth/refresh", {}, { ...headers, cookie });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.headers["set-cookie"]).toContain("Max-Age=2592000");
    const signedIn = await post(app, "/im/v1/auth/login", {
      username: payload.username, password: payload.password,
    }, { ...headers, "user-agent": "Mozilla/5.0 Chrome test device" });
    expect(signedIn.statusCode).toBe(200);
    const record = identity.get("SELECT * FROM auth_login_events WHERE user_id=?", created.json().user.id);
    expect(record?.user_agent).toBe("Mozilla/5.0 Chrome test device");
    const retried = await post(app, "/im/v1/auth/refresh", {}, { ...headers, cookie });
    expect(retried.statusCode).toBe(200);
    expect(String(retried.headers["set-cookie"]).split(";")[0]).toBe(cookie);
    expect(
      (
        await post(
          app,
          "/im/v1/auth/logout",
          {},
          {
            ...headers,
            cookie: String(refreshed.headers["set-cookie"]).split(";")[0]!,
          },
        )
      ).statusCode,
    ).toBe(200);
    expect((await app.inject({ url: "/im/v1/auth/me", headers: access })).statusCode).toBe(401);
  });

  it("retries a lost browser upgrade response, preserves the cookie across restart and rolls thirty days", async () => {
    // Keep issuing and renewing the session on the same clock, even across slow setup.
    vi.useFakeTimers({ toFake: ["Date"] });
    const dir = mkdtempSync(join(tmpdir(), "im-stable-browser-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "im.db");
    const legacyDb = new DatabaseSync(path);
    legacyDb.exec("CREATE TABLE auth_sessions(session_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,epoch INTEGER NOT NULL,refresh_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0)");
    legacyDb.close();
    const { identity } = fixture(path);
    human(identity, "alice");
    const legacy = await identity.login("alice", "old-password");
    const app = await server(identity);
    const headers = { "x-im-session": "browser", origin: "https://im.example.test", cookie: `im_refresh=${legacy.refresh_token}` };
    // Discard the upgrade response and retry the exact pre-upgrade cookie.
    const lost = await post(app, "/im/v1/auth/refresh", {}, headers);
    const retry = await post(app, "/im/v1/auth/refresh", {}, headers);
    expect(lost.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    const cookie = String(retry.headers["set-cookie"]).split(";")[0]!;
    expect(String(lost.headers["set-cookie"]).split(";")[0]).toBe(cookie);
    expect((await post(app, "/im/v1/auth/refresh", { refresh_token: legacy.refresh_token })).statusCode).toBe(401);
    expect((await post(app, "/im/v1/auth/refresh", { refresh_token: cookie.slice("im_refresh=".length) })).statusCode).toBe(401);
    const restarted = fixture(path).identity;
    const reopened = await server(restarted);
    const sid = identity.accessSession(retry.json().access_token).sid;
    const previousExpiry = identity.get("SELECT expires_at FROM auth_sessions WHERE session_id=?", sid)!.expires_at;
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    const simultaneous = await Promise.all([1, 2].map(() => post(reopened, "/im/v1/auth/refresh", {}, { ...headers, cookie })));
    for (const response of simultaneous) {
      expect(response.statusCode).toBe(200);
      expect(String(response.headers["set-cookie"]).split(";")[0]).toBe(cookie);
    }
    expect(identity.get("SELECT expires_at FROM auth_sessions WHERE session_id=?", sid)!.expires_at).toBe(previousExpiry + 86400);
    expect((await post(reopened, "/im/v1/auth/refresh", {}, { ...headers, cookie: cookie + "bad" })).statusCode).toBe(401);
    vi.setSystemTime(Date.now() + 31 * 86400 * 1000);
    expect((await post(reopened, "/im/v1/auth/refresh", {}, { ...headers, cookie })).statusCode).toBe(401);
    vi.useRealTimers();
    expect((await post(reopened, "/im/v1/auth/logout", {}, { ...headers, cookie })).statusCode).toBe(200);
    expect((await post(reopened, "/im/v1/auth/refresh", {}, { ...headers, cookie })).statusCode).toBe(401);
    expect((await app.inject({ url: "/im/v1/auth/me", headers: auth(retry.json().access_token) })).statusCode).toBe(401);
  });

  it("keeps consumed legacy tokens invalid and applies account revocation to stable browser sessions", async () => {
    const { identity } = fixture();
    human(identity, "alice");
    const consumedLegacy = await identity.login("alice", "old-password");
    const consumedSid = identity.decode(consumedLegacy.refresh_token, "refresh").sid;
    // Simulate a legacy pre-bugfix-1167 rotated session whose stored refresh_hash moved past the old JWT.
    identity.run("UPDATE auth_sessions SET refresh_hash=? WHERE session_id=?", digest("superseded-jti"), consumedSid);
    const latest = await identity.login("alice", "old-password");
    const app = await server(identity);
    const headers = { "x-im-session": "browser", origin: "https://im.example.test" };
    expect((await post(app, "/im/v1/auth/refresh", {}, { ...headers, cookie: `im_refresh=${consumedLegacy.refresh_token}` })).statusCode).toBe(401);
    const upgraded = await post(app, "/im/v1/auth/refresh", {}, { ...headers, cookie: `im_refresh=${latest.refresh_token}` });
    expect(upgraded.statusCode).toBe(200);
    const cookie = String(upgraded.headers["set-cookie"]).split(";")[0]!;
    identity.run("UPDATE users SET auth_epoch=auth_epoch+1 WHERE id=?", "alice");
    expect((await post(app, "/im/v1/auth/refresh", {}, { ...headers, cookie })).statusCode).toBe(401);
    expect((await app.inject({ url: "/im/v1/auth/me", headers: auth(upgraded.json().access_token) })).statusCode).toBe(401);
  });

  it("rejects reserved and oversized passwords without creating humans and limits without extending cooldown", async () => {
    const { identity } = fixture();
    await expect(identity.register(" agent:root ", "password", "Agent")).rejects.toMatchObject({
      statusCode: 422,
    });
    await expect(identity.register("human", "密".repeat(25), "Human")).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(identity.get("SELECT count(*) AS n FROM users")!.n).toBe(0);
    identity.rateLimit("source", 1, 60);
    const expires = identity.get(
      "SELECT expires_at FROM auth_rate_limits WHERE bucket=?",
      digest("source"),
    )!.expires_at;
    expect(() => identity.rateLimit("source", 1, 60)).toThrow();
    expect(
      identity.get("SELECT expires_at FROM auth_rate_limits WHERE bucket=?", digest("source"))!
        .expires_at,
    ).toBe(expires);
  });

  it("does not block account reads while bounded password computations run", async () => {
    const { identity } = fixture();
    human(identity, "alice");
    const pair = await identity.login("alice", "old-password");
    let completed = false;
    const first = identity.login("alice", "old-password").then(() => {
      completed = true;
    });
    const second = identity.login("alice", "old-password");
    await expect(identity.login("alice", "old-password")).rejects.toMatchObject({
      statusCode: 429,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(identity.authenticateRequest({ headers: auth(pair.access_token) }).id).toBe("alice");
    expect(completed).toBe(false);
    await Promise.all([first, second]);
  });

  it("requires explicit company bootstrap and suspends sessions and node epochs without deleting content", async () => {
    const { identity } = fixture();
    human(identity, "admin", false, "pending");
    human(identity, "member", false, "pending");
    const pending = await identity.login("member", "old-password");
    expect(() => identity.authenticateRequest({headers: auth(pending.access_token)})).toThrow();
    identity.initializeCompany("admin", ["member"]);
    identity.initializeCompany("admin", ["member"]);
    expect(() => identity.initializeCompany("member", ["admin"])).toThrow();
    const pair = await identity.login("member", "old-password");
    identity.run(
      "INSERT INTO nodes(node_id,node_name,owner_id,status) VALUES('node','Device','member','offline')",
    );
    identity.run("INSERT INTO node_binding_state VALUES('node',1,?,'member')", digest("runtime"));
    expect(identity.authenticateRuntime("runtime")?.node_id).toBe("node");
    expect(() => identity.transition("member", "admin", "suspend")).toThrow();
    identity.transition("admin", "member", "suspend");
    expect(() => identity.accessSession(pair.access_token)).toThrow();
    expect(identity.authenticateRuntime("runtime")).toBeNull();
    expect(identity.get("SELECT owner_id FROM nodes WHERE node_id='node'")!.owner_id).toBe(
      "member",
    );
    expect(() => identity.transition("admin", "member", "approve")).toThrow();
    expect(() => identity.transition("admin", "admin", "suspend")).toThrow();
  });
});

describe("device possession and ownership transfer", () => {
  const deviceKey = () => {
    const key = generateKeyPairSync("x25519"),
      raw = key.publicKey.export({ type: "spki", format: "der" }).subarray(-32);
    return {
      key,
      public_key: raw.toString("base64"),
      key_id: "sha256:" + createHash("sha256").update(raw).digest("hex"),
    };
  };
  function openChallenge(key: ReturnType<typeof deviceKey>, envelope: any): string {
    const pub = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b656e032100", "hex"),
        Buffer.from(envelope.ephemeral_public_key, "base64"),
      ]),
      type: "spki",
      format: "der",
    });
    const shared = diffieHellman({
      privateKey: key.key.privateKey,
      publicKey: pub,
    });
    const aesKey = hkdfSync(
      "sha256",
      shared,
      Buffer.from(envelope.salt, "base64"),
      Buffer.from("nano-multiagent/device-binding-v1"),
      32,
    );
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(aesKey),
      Buffer.from(envelope.nonce, "base64"),
    );
    const ciphertext = Buffer.from(envelope.ciphertext, "base64");
    decipher.setAuthTag(ciphertext.subarray(-16));
    decipher.setAAD(Buffer.from(serializeIdentityJson(envelope.aad)));
    return Buffer.concat([
      decipher.update(ciphertext.subarray(0, -16)),
      decipher.final(),
    ]).toString();
  }
  const proof = (challenge: string, confirmation: any) =>
    createHmac("sha256", createHash("sha256").update(challenge).digest())
      .update(serializeIdentityJson(confirmation))
      .digest("hex");

  it("completes encrypted proof and local commit, rejects stale snapshots, and recovers with a new node epoch", async () => {
    const published: any[][] = [], liveFrames: any[] = [];
    let ctx: ImContext;
    const { identity } = fixture(":memory:", messages => {
      expect(identity.db.isTransaction).toBe(false);
      for(const message of messages)expect(identity.get("SELECT message_id FROM task_context_revocations WHERE message_id=?",message.id)).toBeDefined();
      published.push(messages);
      ctx.messaging.publishMessages(messages,{deferDelivery:true});
    });
    ctx={db:identity.db,identity,publicUrl:"https://im.test"} as ImContext;
    ctx.messaging=new Messaging(ctx);ctx.gateway=new Gateway(ctx);
    human(identity, "owner");
    human(identity, "receiver");
    identity.run("INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at,revoked) VALUES('transfer-browser','owner',0,'unused',?,0)",Math.floor(Date.now()/1000)+300);
    ctx.gateway.browsers.add({userId:"owner",sessionId:"transfer-browser",cursor:0,ready:true,socket:{readyState:1,bufferedAmount:0,send:(raw:string)=>{
      expect(identity.db.isTransaction).toBe(false);liveFrames.push(JSON.parse(raw));
    },close(){}}} as any);
    const key = deviceKey(),
      started = identity.deviceStart({
        node_id: "new-node",
        node_name: "我的设备",
        ...key,
      });
    expect(() => identity.deviceBrowser("accept", started.browser_token, "owner")).toThrow();
    const challenge = openChallenge(key, started.challenge);
    identity.deviceProve(started.operation_id, started.operation_token, challenge);
    identity.deviceBrowser("accept", started.browser_token, "owner");
    expect(() => identity.deviceBrowser("accept", started.browser_token, "receiver")).toThrow();
    expect(identity.get("SELECT * FROM nodes WHERE node_id='new-node'")).toBeUndefined();
    const prepared = identity.devicePrepare(started.operation_id, started.operation_token);
    expect(() =>
      identity.deviceCommit(started.operation_id, started.operation_token, "wrong", {}),
    ).toThrow();
    identity.deviceCommit(
      started.operation_id,
      started.operation_token,
      proof(challenge, prepared.confirmation),
      {},
    );
    const runtime = identity.deviceRecover(started.operation_id, started.operation_token);
    expect(identity.authenticateRuntime(runtime.runtime_token)).toMatchObject({
      node_id: "new-node",
      node_epoch: 1,
      owner_id: "owner",
    });
    expect(identity.user("owner")!.default_entry_node_id).toBe("new-node");

    identity.run("INSERT INTO personal_agent_bindings VALUES('pa-binding','owner','owner','pa-test','new-node',1,'pa-chat','Assistant','create','active',NULL,datetime('now'))");
    const recover = identity.deviceStart({
      node_id: "new-node",
      node_name: "Device",
      ...key,
    });
    identity.deviceProve(
      recover.operation_id,
      recover.operation_token,
      openChallenge(key, recover.challenge),
    );
    identity.deviceRecoverDevice(recover.operation_id, recover.operation_token);
    const recovered = identity.deviceRecover(recover.operation_id, recover.operation_token);
    expect(recovered.node_epoch).toBe(2);
    expect(recovered.snapshot.personal_agent_bindings).toMatchObject([{binding_id:'pa-binding',node_epoch:2}]);
    expect(identity.authenticateRuntime(runtime.runtime_token)).toBeNull();
    expect(() => identity.deviceRecover(started.operation_id, started.operation_token)).toThrow();

    // The explicit device handoff carries private Agent execution history, not
    // the old owner's conversations or task graphs.
    identity.run("UPDATE users SET personal_space_enabled=1 WHERE id='owner'");
    identity.run("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,space_id,created_at,updated_at) VALUES('private','owner','new-node','Private','company:default','then','then')");
    identity.run("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES('agent-private','agent:private','Private','owner','then')");
    identity.run("INSERT INTO conversations(id,title,owner_id,space_id,created_at) VALUES('private-chat','Private','owner','company:default','then')");
    identity.run("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('private-chat','agent-private'),('private-chat','owner')");
    identity.run("INSERT INTO task_graphs(graph_id,owner_id,space_id,conversation_id,root_title,revision,document_json,created_at,updated_at,updated_by) VALUES('private-task','owner','company:default','private-chat','Private',1,'{}','then','then','owner')");
    identity.run("INSERT INTO agent_work_sessions VALUES('work-history','private','new-node','global_main',NULL,'{}')");
    expect(canActorAccess(identity.db, 'agent-private', 'company:default')).toBe(true);
    identity.run("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('private-original','private-chat','owner','system','PRIVATE original Task','completed','then')");
    identity.run("INSERT INTO task_context_index(agent_id,message_id,conversation_id,projection_kind) VALUES('private','private-original','private-chat','full')");
    // Company handling survives an owner transfer between active company members.
    identity.run("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,space_id,created_at,updated_at) VALUES('company','owner','new-node','Company','company:default','then','then')");
    identity.run("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES('agent-company','agent:company','Company','owner','then')");
    identity.run("INSERT INTO conversations(id,title,owner_id,space_id,created_at) VALUES('company-chat','Company','owner','company:default','then')");
    identity.run("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('company-chat','agent-company'),('company-chat','receiver')");
    identity.run("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('company-original','company-chat','owner','system','Company Task','completed','then')");
    identity.run("INSERT INTO task_context_index(agent_id,message_id,conversation_id,projection_kind) VALUES('company','company-original','company-chat','full')");
    const transfer = identity.deviceStart({
      node_id: "new-node",
      node_name: "Device",
      ...key,
    });
    const transferChallenge = openChallenge(key, transfer.challenge);
    identity.deviceProve(transfer.operation_id, transfer.operation_token, transferChallenge);
    expect(identity.deviceBrowser("inspect", transfer.browser_token, "receiver")).toMatchObject({is_transfer: true, history_transferred: true});
    identity.deviceBrowser("accept", transfer.browser_token, "receiver");
    let ready = identity.devicePrepare(transfer.operation_id, transfer.operation_token);
    identity.run(
      "INSERT INTO channel_manifest_heads(owner_id,node_id,manifest_revision,updated_at) VALUES('owner','new-node',1,'2026-01-01T00:00:00Z')",
    );
    expect(() =>
      identity.deviceCommit(
        transfer.operation_id,
        transfer.operation_token,
        proof(transferChallenge, ready.confirmation),
        {},
      ),
    ).toThrow("node configuration changed");
    expect(identity.all("SELECT * FROM task_context_revocations")).toEqual([]);
    ready = identity.devicePrepare(transfer.operation_id, transfer.operation_token);
    expect(published).toEqual([]);
    identity.run("CREATE TRIGGER fail_device_withdrawal AFTER INSERT ON task_context_index WHEN NEW.projection_kind='revoked' BEGIN SELECT RAISE(ABORT,'test device rollback'); END");
    expect(()=>identity.deviceCommit(transfer.operation_id,transfer.operation_token,proof(transferChallenge,ready.confirmation),{})).toThrow("test device rollback");
    expect(published).toEqual([]);expect(liveFrames).toEqual([]);
    expect(identity.get("SELECT owner_id FROM agent_profiles WHERE agent_id='private'")?.owner_id).toBe("owner");
    expect(identity.get("SELECT owner_id FROM nodes WHERE node_id='new-node'")?.owner_id).toBe("owner");
    identity.run("DROP TRIGGER fail_device_withdrawal");
    expect(identity.deviceCommit(
      transfer.operation_id,
      transfer.operation_token,
      proof(transferChallenge, ready.confirmation),
      {},
    )).toEqual({state:"committed"});
    expect(published).toHaveLength(1);
    expect(published[0]).toHaveLength(1);
    expect(published[0][0]).toMatchObject({sender_type:"system",system_notice:{kind:"task_graph",change_kinds:["access_revoked"]}});
    expect(JSON.stringify(published)).not.toMatch(/PRIVATE|private-task|private-original/);
    expect(liveFrames).toHaveLength(1);
    expect(liveFrames[0]).toMatchObject({op:"event",data:{system_notice:{change_kinds:["access_revoked"]}}});
    expect(JSON.stringify(liveFrames)).not.toMatch(/PRIVATE|private-task|private-original/);
    const withdrawals=identity.all("SELECT * FROM task_context_index WHERE projection_kind='revoked'");
    expect(withdrawals).toHaveLength(1);
    expect(withdrawals[0]).toMatchObject({agent_id:'private',conversation_id:'private-chat'});
    const fact=identity.get('SELECT * FROM task_context_revocations WHERE message_id=?',withdrawals[0].message_id)!;
    const visible=identity.get('SELECT * FROM messages WHERE id=?',fact.message_id)!;
    expect(visible.created_at).toBe(fact.created_at);
    expect(visible.content).not.toContain('PRIVATE');
    expect(identity.get("SELECT content FROM messages WHERE id='private-original'")?.content).toBe('PRIVATE original Task');
    identity.deviceCommit(transfer.operation_id,transfer.operation_token,proof(transferChallenge,ready.confirmation),{});
    expect(published).toHaveLength(1);expect(liveFrames).toHaveLength(1);
    expect(identity.all('SELECT * FROM task_context_revocations')).toHaveLength(1);
    expect(identity.get("SELECT owner_id,space_id FROM agent_profiles WHERE agent_id='private'")).toEqual({owner_id: 'receiver', space_id: 'company:default'});
    expect(identity.publicUser(identity.user('receiver')!)).not.toHaveProperty('personal_space_enabled');
    expect(canAccessSpace(identity.user('owner'), 'company:default')).toBe(true);
    expect(canAccessSpace(identity.user('receiver'), 'company:default')).toBe(true);
    expect(identity.get("SELECT 1 FROM conversation_participants WHERE conversation_id='private-chat' AND user_id='agent-private'")).toBeUndefined();
    expect(identity.get("SELECT session_id FROM agent_work_sessions WHERE root_agent_id='private'")?.session_id).toBe('work-history');
    expect(identity.get("SELECT space_id FROM conversations WHERE id='private-chat'")?.space_id).toBe('company:default');
    expect(identity.get("SELECT space_id FROM task_graphs WHERE graph_id='private-task'")?.space_id).toBe('company:default');
    expect(identity.user("owner")!.owned_node_ids).toEqual([]);
    expect(identity.user("receiver")!.owned_node_ids).toEqual(["new-node"]);
    expect(identity.authenticateRuntime(recovered.runtime_token)).toBeNull();
    expect(
      identity.get("SELECT owner_id FROM channel_manifest_heads WHERE node_id='new-node'")!
        .owner_id,
    ).toBe("receiver");
  });

  it("requires company approval before handing over a device containing company Agents", () => {
    const { identity } = fixture();
    human(identity, "owner");
    human(identity, "personal", false, "none");
    identity.run("UPDATE users SET personal_space_enabled=1 WHERE id='personal'");
    identity.run("INSERT INTO nodes(node_id,node_name,owner_id,status) VALUES('company-device','Company','owner','offline')");
    identity.run("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at) VALUES('company-agent','owner','company-device','Company','then','then')");
    const key = deviceKey();
    identity.enrollDevice('company-device', key.public_key, key.key_id);
    const operation = identity.deviceStart({node_id: 'company-device', node_name: 'Company', ...key});
    identity.deviceProve(operation.operation_id, operation.operation_token, openChallenge(key, operation.challenge));
    expect(() => identity.deviceBrowser('accept', operation.browser_token, 'personal')).toThrow('receiving account must be active');
    expect(identity.get("SELECT owner_id FROM nodes WHERE node_id='company-device'")?.owner_id).toBe('owner');
    identity.run("UPDATE users SET membership_status='active' WHERE id='personal'");
    expect(identity.deviceBrowser('accept', operation.browser_token, 'personal').state).toBe('awaiting_local_confirmation');
  });

  it("does not transfer a computer that has held personal assistant data to another owner", () => {
    const {identity}=fixture();human(identity,'owner');human(identity,'receiver');
    identity.run("INSERT INTO nodes(node_id,node_name,owner_id,status) VALUES('pa-device','Private','owner','offline')");
    identity.run("INSERT INTO pa_node_residencies VALUES('pa-device','owner')");
    const key=deviceKey();identity.enrollDevice('pa-device',key.public_key,key.key_id);
    const operation=identity.deviceStart({node_id:'pa-device',node_name:'Private',...key});
    identity.deviceProve(operation.operation_id,operation.operation_token,openChallenge(key,operation.challenge));
    expect(()=>identity.deviceBrowser('accept',operation.browser_token,'receiver')).toThrow('personal assistant data');
    expect(identity.get("SELECT owner_id FROM nodes WHERE node_id='pa-device'")?.owner_id).toBe('owner');
    expect(identity.deviceBrowser('accept',operation.browser_token,'owner').state).toBe('awaiting_local_confirmation');
  });

  it("carries pending Agent deletion across same-owner binding and omits completed identities from transfer", () => {
    const {identity}=fixture();
    human(identity,'owner');
    human(identity,'personal',false,'active');
    identity.run("UPDATE users SET personal_space_enabled=1 WHERE id='personal'");
    const key=deviceKey();
    const node_id='delete-device';
    const bind=()=>{
      const operation=identity.deviceStart({node_id,node_name:'Device',...key});
      const challenge=openChallenge(key,operation.challenge);
      identity.deviceProve(operation.operation_id,operation.operation_token,challenge);
      return {operation,challenge};
    };
    const commit=({operation,challenge}:ReturnType<typeof bind>)=>{
      identity.deviceBrowser('accept',operation.browser_token,'owner');
      const prepared=identity.devicePrepare(operation.operation_id,operation.operation_token);
      identity.deviceCommit(operation.operation_id,operation.operation_token,proof(challenge,prepared.confirmation),{});
    };
    commit(bind());
    identity.run("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at) VALUES('a','owner',?,'A','then','then')",node_id);
    identity.run("INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state) VALUES('a','deletion','request','owner',?,1,2,1,'deleting')",node_id);
    commit(bind());
    expect(identity.get("SELECT node_epoch FROM agent_deletions WHERE agent_id='a'")?.node_epoch).toBe(2);
    const recovery=bind().operation;
    identity.deviceRecoverDevice(recovery.operation_id,recovery.operation_token);
    expect(identity.get("SELECT node_epoch FROM agent_deletions WHERE agent_id='a'")?.node_epoch).toBe(3);
    identity.run("UPDATE agent_deletions SET state='deleted' WHERE agent_id='a'");
    identity.run(`INSERT INTO agent_channel_removals(channel_id,removal_token,owner_id,agent_id,node_id,provider,display_config_json,
      deleted_channel_revision,deletion_manifest_revision,apply_state,expires_at,created_at,updated_at)
      VALUES('a-channel','a-removal','owner','a',?,'feishu','{}',1,1,'applied',datetime('now'),datetime('now'),datetime('now'))`,node_id);
    const {operation:transfer,challenge}=bind();
    expect(identity.deviceBrowser('accept',transfer.browser_token,'personal')).toMatchObject({agents:[],state:'awaiting_local_confirmation'});
    const prepared=identity.devicePrepare(transfer.operation_id,transfer.operation_token);
    expect(prepared.snapshot).toMatchObject({agent_profiles:[],agent_channel_removals:[]});
    identity.deviceCommit(transfer.operation_id,transfer.operation_token,proof(challenge,prepared.confirmation),{});
    expect(identity.get("SELECT owner_id FROM agent_profiles WHERE agent_id='a'")?.owner_id).toBe('owner');
    expect(identity.get("SELECT owner_id FROM agent_channel_removals WHERE agent_id='a'")).toBeUndefined();
  });

  it("requires local enrollment of existing nodes and keeps the enrolled key immutable", () => {
    const { identity } = fixture();
    human(identity, "owner");
    identity.run(
      "INSERT INTO nodes(node_id,node_name,owner_id,status) VALUES('existing','Device','owner','offline')",
    );
    const key = deviceKey(),
      other = deviceKey();
    expect(() =>
      identity.deviceStart({
        node_id: "existing",
        node_name: "Device",
        ...key,
      }),
    ).toThrow("offline local enrollment");
    identity.enrollDevice("existing", key.public_key, key.key_id);
    expect(() => identity.enrollDevice("existing", other.public_key, other.key_id)).toThrow(
      "key replacement",
    );
    const start = identity.deviceStart({
      node_id: "existing",
      node_name: "Device",
      ...other,
    });
    expect(() => openChallenge(other, start.challenge)).toThrow();
    expect(openChallenge(key, start.challenge)).toBeTypeOf("string");
  });

  it("emits structured DEVICE_BINDING_ERROR_CODES on 409 device-binding conflicts", () => {
    const { identity } = fixture();
    human(identity, "owner");
    human(identity, "receiver");
    human(identity, "personal", false, "none");

    const key = deviceKey();
    const started = identity.deviceStart({ node_id: "code-node", node_name: "Device", ...key });
    // Before prove -> binding_invalid_or_expired
    expect(() => identity.deviceBrowser("accept", started.browser_token, "owner")).toThrowError(
      expect.objectContaining({
        statusCode: 409,
        detail: expect.objectContaining({ code: DEVICE_BINDING_ERROR_CODES.invalidOrExpired }),
      }),
    );

    const challenge = openChallenge(key, started.challenge);
    identity.deviceProve(started.operation_id, started.operation_token, challenge);
    identity.deviceBrowser("accept", started.browser_token, "owner");

    // Another account trying to accept -> binding_account_locked
    expect(() => identity.deviceBrowser("accept", started.browser_token, "receiver")).toThrowError(
      expect.objectContaining({
        statusCode: 409,
        detail: expect.objectContaining({ code: DEVICE_BINDING_ERROR_CODES.accountLocked }),
      }),
    );

    // Commit then cancel -> binding_already_committed
    const prepared = identity.devicePrepare(started.operation_id, started.operation_token);
    identity.deviceCommit(started.operation_id, started.operation_token, proof(challenge, prepared.confirmation), {});
    expect(() => identity.deviceCancel(started.operation_id, started.operation_token)).toThrowError(
      expect.objectContaining({
        statusCode: 409,
        detail: expect.objectContaining({ code: DEVICE_BINDING_ERROR_CODES.alreadyCommitted }),
      }),
    );

    // Transfer with PA residency -> binding_transfer_pa_not_allowed
    identity.run("INSERT INTO pa_node_residencies VALUES('code-node','owner')");
    const paTransfer = identity.deviceStart({ node_id: "code-node", node_name: "Device", ...key });
    identity.deviceProve(paTransfer.operation_id, paTransfer.operation_token, openChallenge(key, paTransfer.challenge));
    expect(() => identity.deviceBrowser("accept", paTransfer.browser_token, "receiver")).toThrowError(
      expect.objectContaining({
        statusCode: 409,
        detail: expect.objectContaining({ code: DEVICE_BINDING_ERROR_CODES.transferPaNotAllowed }),
      }),
    );

    // Transfer of company node to non-active member -> binding_transfer_active_member_required
    identity.run("DELETE FROM pa_node_residencies WHERE node_id='code-node'");
    identity.run("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at) VALUES('co-a','owner','code-node','Co','then','then')");
    const coTransfer = identity.deviceStart({ node_id: "code-node", node_name: "Device", ...key });
    identity.deviceProve(coTransfer.operation_id, coTransfer.operation_token, openChallenge(key, coTransfer.challenge));
    expect(() => identity.deviceBrowser("accept", coTransfer.browser_token, "personal")).toThrowError(
      expect.objectContaining({
        statusCode: 409,
        detail: expect.objectContaining({ code: DEVICE_BINDING_ERROR_CODES.transferActiveMemberRequired }),
      }),
    );
  });
});

// Fixed snapshot/proof bytes from a34af8473, including DEL and nested Unicode.
it('preserves identity snapshot bytes across serializer ownership changes', () => {
  expect(serializeIdentityJson({"z":"\u4e2d\u6587\ud83d\ude00\u007f\u0080\u2028\ud800","a":{"b":2,"a":1},"arr":[{"z":"e\u0301","a":null},false,0],"keys":{"2":2,"10":10,"\u00e9":1,"e":2,"\u4e2d":3,"\ud83d\ude00":4,"\ue000":5}})).toBe("{\"a\":{\"a\":1,\"b\":2},\"arr\":[{\"a\":null,\"z\":\"e\\u0301\"},false,0],\"keys\":{\"2\":2,\"10\":10,\"e\":2,\"\\u00e9\":1,\"\\u4e2d\":3,\"\\ud83d\\ude00\":4,\"\\ue000\":5},\"z\":\"\\u4e2d\\u6587\\ud83d\\ude00\\u007f\\u0080\\u2028\\ud800\"}");
});
