import {channelSecretAad} from '@nano/product-contracts/node-rpc';
import { renameWithRetry } from './platform-io.js';
import { identityRequests } from '@nano/product-contracts/im-identity-http';
import { deviceHttp } from '@nano/product-contracts/im-device-http';
import { verifyLanIdentity } from './lan-identity.js';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { readFile, rm, mkdir, access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import {
  ChannelKey,
  type ChannelAad,
  type CredentialEnvelope,
} from "@nano/channels/channel-credentials";
import { dump } from "js-yaml";
import { atomicPrivate } from "./lifecycle.js";
import { NodeConfiguration } from "./configuration.js";
interface Operation {
  operation_id: string;
  operation_token: string;
  browser_token: string;
  challenge_response: string;
  bind_url: string;
  archive_path?: string;
}
// The device proof uses a flat confirmation record and escapes DEL.
const serializeBindingConfirmation = (value: object) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  ).replace(
    /[\u007f-\uffff]/g,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  );
const exists = async (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
/** Persist a device proof before commit so a lost HTTP result can be recovered. */
export async function bindDevice(
  configuration: NodeConfiguration,
  options: {
    auto?: boolean;
    inAppAccessToken?: string;
    pairingCode?: string;
    confirmTransfer?: boolean;
    recover?: boolean;
    signal: AbortSignal;
    confirm(text: string): Promise<boolean>;
    open(url: string): void | Promise<void>;
    report(text: string): void;
  },
) {
  const config = configuration.value;
  const directory = dirname(configuration.path);
  const path = join(directory, "device-binding-operation.json");
  const key = await ChannelKey.load(
    join(directory, "channel-credentials-v1.pem"),
  );
  const base = new URL(config.im_service.url);
  base.protocol =
    base.protocol === "wss:"
      ? "https:"
      : base.protocol === "ws:"
        ? "http:"
        : base.protocol;
  const post = async <T>(
    request: {path:string; init:RequestInit; decode:(value:unknown)=>T},
    browserToken?: string | boolean,
  ): Promise<T> => {
    const bearerToken =
      typeof browserToken === "string"
        ? browserToken
        : browserToken
          ? config.im_service.token
          : undefined;
    for (;;) {
    await verifyLanIdentity(config.im_service, options.signal);
    const headers = new Headers(request.init.headers);
    if (bearerToken) headers.set("Authorization", "Bearer " + bearerToken);
    const response = await fetchImHttp(new URL(request.path, base), {
      ...request.init, headers, ...(config.im_service.lan_im_id ? {redirect:'error'} : {}), signal: AbortSignal.any([options.signal, AbortSignal.timeout(15000)]),
    });
    // A person may take minutes to approve; polling shares the browser's source quota.
    if (request.path === deviceHttp.prepare.route.url && response.status === 429) {
      const seconds = Number(response.headers.get('retry-after')) || 3;
      await response.body?.cancel();
      await wait(Math.max(1, seconds) * 1000, undefined, { signal: options.signal });
      continue;
    }
    if (!response.ok)
      throw new Error(
        `Device binding ${request.path}: HTTP ${response.status} ${await response.text()}`,
      );
    return request.decode(await response.json());
    }
  };
  if(options.auto&&!config.im_service.token&&config.im_service.username&&config.im_service.password){
    const login = identityRequests.programLogin({username:config.im_service.username, password:config.im_service.password});
    await verifyLanIdentity(config.im_service, options.signal);
    const response = await fetchImHttp(new URL(login.path,base), {
      ...(config.im_service.lan_im_id ? {redirect:'error'} : {}),
      ...login.init, signal:AbortSignal.any([options.signal, AbortSignal.timeout(15000)]),
    });
    if(!response.ok)throw new Error(`Device binding login: HTTP ${response.status}`);
    config.im_service.token = login.decode(await response.json()).access_token;
  }
  const startNewOperation = async (): Promise<Operation> => {
    const created = await post(deviceHttp.start.request({body: {
      node_id: config.node.node_id,
      node_name: config.node.node_name ?? config.node.node_id,
      public_key: key.registration.credential_public_key,
      key_id: key.registration.credential_key_id,
    }}));
    const nextOp: Operation = {
      ...created,
      challenge_response: key.openBinding(created.challenge),
    };
    await atomicPrivate(path, nextOp);
    return nextOp;
  };
  let operation: Operation;
  let loadedExistingOperation = false;
  try {
    operation = JSON.parse(await readFile(path, "utf8")) as Operation;
    loadedExistingOperation = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    operation = await startNewOperation();
  }
  let credential = {
    channel_v2: true as const,
    operation_id: operation.operation_id,
    operation_token: operation.operation_token,
  };
  try {
    await post(deviceHttp.prove.request({body: {
      ...credential,
      challenge: operation.challenge_response,
    }}));
  } catch (error) {
    if (options.pairingCode && loadedExistingOperation && error instanceof Error && error.message.includes("HTTP 409")) {
      await rm(path, { force: true });
      operation = await startNewOperation();
      credential = {
        channel_v2: true,
        operation_id: operation.operation_id,
        operation_token: operation.operation_token,
      };
      await post(deviceHttp.prove.request({body: {
        ...credential,
        challenge: operation.challenge_response,
      }}));
    } else {
      throw error;
    }
  }
  if (options.recover) await post(deviceHttp['recover-device'].request({body: credential}));
  let state = await post(deviceHttp.prepare.request({body: credential}));
  if (state.state === "awaiting_account") {
    if (options.pairingCode)
      await post(deviceHttp['accept-pairing'].request({body: { browser_token: operation.browser_token, pairing_code: options.pairingCode }}));
    else if (options.inAppAccessToken)
      await post(deviceHttp.accept.request({body: { browser_token: operation.browser_token }}), options.inAppAccessToken);
    else if (options.auto)
      await post(deviceHttp.accept.request({body: { browser_token: operation.browser_token }}), true);
    else {
      const bindingUrl = new URL(operation.bind_url);
      if (bindingUrl.origin !== base.origin || bindingUrl.username || bindingUrl.password || !['http:', 'https:'].includes(bindingUrl.protocol))
        throw new Error("The device confirmation link belongs to a different IM service");
      options.report(
        "Open this link and confirm your Crewden account:\n" +
          operation.bind_url,
      );
      await options.open(bindingUrl.href);
    }
    while (state.state === "awaiting_account") {
      options.signal.throwIfAborted();
      if (options.pairingCode) {
        state = await post(deviceHttp.prepare.request({body: credential}));
        if (state.state === "awaiting_account") {
          await wait(50, undefined, { signal: options.signal });
        }
        continue;
      }
      await wait(options.inAppAccessToken ? 50 : 3000, undefined, { signal: options.signal });
      state = await post(deviceHttp.prepare.request({body: credential}));
    }
  }
  if (state.state !== "committed") {
    const agents = [
      ...new Set([
        ...state.snapshot.agent_profiles.map((row) => String(row.agent_id)),
        ...config.agents.map((agent) => agent.agent_id),
      ]),
    ];
    const transfer = !!config.node.user_id || agents.length > 0;
    if (transfer) options.report(
      `Transfer this device to ${state.target_name} (${state.target_user_id})\nAgents: ${agents.join(", ")}\nAssistant work history transfers with the device. Existing private chats and task graphs remain in their original space.`,
    );
    else options.report(`Connecting this computer to ${state.target_name}…`);
    if (transfer && options.inAppAccessToken && !options.auto && !options.confirmTransfer) {
      await post(deviceHttp.cancel.request({body: credential}));
      await rm(path, { force: true });
      throw Object.assign(
        new Error("Device transfer confirmation required"),
        {
          code: "transfer_confirmation_required",
          targetName: state.target_name,
          targetUserId: state.target_user_id,
          targetOwner: state.target_owner,
          agents,
        },
      );
    }
    if (
      transfer && !options.auto && !options.pairingCode && !(options.inAppAccessToken && options.confirmTransfer) &&
      !(await options.confirm(
        process.platform === "win32" ? `将这台电脑、助手及工作记录移交给 ${state.target_name}（${state.target_user_id}）？\n助手：${agents.join(", ")}` : "Type yes to confirm the complete device transfer: ",
      ))
    ) {
      await post(deviceHttp.cancel.request({body: credential}));
      await rm(path);
      throw new Error(
        "Local confirmation cancelled; device ownership unchanged",
      );
    }
    const envelopes: Record<string, CredentialEnvelope> = {};
    for (const row of state.snapshot.agent_channels) {
      const aad: ChannelAad = {
        owner_id: row.owner_id,
        node_id: row.node_id,
        agent_id: row.agent_id,
        channel_id: row.channel_id,
        provider: row.provider,
        credential_revision: row.credential_revision,
      };
      const envelope: CredentialEnvelope = JSON.parse(row.credential_envelope_json);
      const next = {...aad, owner_id:state.target_owner, credential_revision:row.credential_revision+1};
      if (envelope.version === 2) {
        const target = {config:JSON.parse(row.config_json),credential_key_id:key.registration.credential_key_id};
        const secret = key.openSecret('channel', envelope, channelSecretAad(row.owner_id,{...aad,...target}));
        envelopes[row.channel_id] = key.sealSecret('channel',secret,channelSecretAad(next.owner_id,{...next,...target}));
      } else {
        envelopes[row.channel_id] = key.seal(key.open(envelope,aad),next);
      }
    }
    const proof = createHmac(
      "sha256",
      createHash("sha256").update(operation.challenge_response).digest(),
    )
      .update(serializeBindingConfirmation(state.confirmation))
      .digest("hex");
    await post(deviceHttp.commit.request({body: { ...credential, proof, envelopes }}));
  }
  const result = await post(deviceHttp.recover.request({body: credential}));
  const home = join(directory, ".dsh-runtime", config.node.node_id);
  if (config.node.user_id && config.node.user_id !== result.owner_id) {
    operation.archive_path ??= home + ".previous-owner-" + randomUUID();
    await atomicPrivate(path, operation);
    if (!(await exists(operation.archive_path)) && (await exists(home)))
      await renameWithRetry(home, operation.archive_path);
  }
  await mkdir(home, { recursive: true });
  const snapshot = result.snapshot;
  // An absent center manifest is a first binding; local channel seed still owns bootstrap.
  if (snapshot.channel_manifest_heads.length > 0) {
    const manifest = {
      request_id: randomUUID(),
      owner_id: result.owner_id,
      node_id: result.node_id,
      manifest_revision:
        snapshot.channel_manifest_heads[0]?.manifest_revision ?? 0,
      channels: snapshot.agent_channels.map((row) => ({
        ...row,
        enabled: !!row.enabled,
        config: JSON.parse(String(row.config_json)),
        provider_runtime: JSON.parse(String(row.provider_runtime_json)),
        credential_envelope: JSON.parse(String(row.credential_envelope_json)),
      })),
      removals: snapshot.agent_channel_removals.filter(
        (row) => row.apply_state !== "applied",
      ),
    };
    const db = new DatabaseSync(join(home, "channels.sqlite3"));
    try {
      db.exec(
        "CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT NOT NULL,payload TEXT NOT NULL);",
      );
      db.prepare(
        "INSERT INTO state VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run("manifest", JSON.stringify(manifest));
    } finally {
      db.close();
    }
  }
  // Device recovery runs before startup. Preserve same-device data while retiring the old epoch.
  for (const binding of snapshot.personal_agent_bindings ?? []) {
    if(binding.owner_id!==result.owner_id)throw new Error('Personal binding owner mismatch');
    const agent=config.agents.find(agent=>agent.agent_id===binding.agent_id);
    if(!agent)continue;
    const previous=agent.personal_agent as {bindingId:string;ownerId:string;epoch:number}|undefined;
    if(previous && (previous.bindingId!==binding.binding_id || previous.ownerId!==binding.owner_id))throw new Error('Personal binding identity changed');
    if(previous && previous.epoch!==binding.node_epoch) {
      const partition=(epoch:number)=>join(home,'pa',Buffer.from(`personal:${binding.binding_id}:${epoch}`).toString('base64url'));
      if(await exists(partition(previous.epoch)) && !await exists(partition(binding.node_epoch)))await renameWithRetry(partition(previous.epoch),partition(binding.node_epoch));
    }
    agent.personal_agent={bindingId:binding.binding_id,ownerId:binding.owner_id,conversationId:binding.conversation_id,epoch:binding.node_epoch};
  }
  config.node.user_id = result.owner_id;
  config.im_service.token = result.runtime_token;
  const im = config.im_service as unknown as Record<string, unknown>;
  delete im.refresh_token;
  delete im.username;
  delete im.password;
  await atomicPrivate(
    configuration.path,
    dump(config, { lineWidth: 140, noRefs: true }),
  );
  await rm(path);
  return { nodeId: result.node_id, ownerId: result.owner_id };
}
