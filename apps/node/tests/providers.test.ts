import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentConfiguration } from "@nano/product-contracts";
import { BUILTIN_MODEL_CATALOG } from "@nano/product-contracts/builtin-model-catalog";
import { buildProviderPatches, prepareProfile, RuntimeClient } from "@nano/dsh-integration/client";
import { NodeConfiguration } from "../src/configuration.js";
import { providerProfiles } from "../src/providers.js";
import { ModelSetup } from "../src/model-setup.js";

// These native fixtures have no Task data; register their product context host explicitly.
function registerEmptyTaskContext(client: RuntimeClient): void {
  client.rpc.handle("product.task_context.prepare", () => ({ messages: [], revoked: [] }));
  client.rpc.handle("product.task_context.commit", () => ({confirmed:[]}));
}

async function submitAndCheckCompletion(client: RuntimeClient, sessionId: string, inputId: string, actorId: string, text: string) {
  const ended = Promise.withResolvers<void>();
  const unsubscribe = client.rpc.onNotification((method, value) => {
    if (method === "session.event" && value.sessionId === sessionId && value.event.type === "turn/end") ended.resolve();
  });
  try {
    await client.rpc.request("session.submit", {
      sessionId, inputId, mode: "followup", content: [{ type: "text", text }],
      source: { kind: "human", actorId, channel: "test", messageId: inputId },
    });
    await ended.promise;
    expect(await client.rpc.request("session.lookup", { sessionId, inputId })).toMatchObject({ terminal: { kind: "completed" } });
  } finally {
    unsubscribe();
  }
}

it("keeps built-in provider identity separate from the service label after cold initialization", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-provider-catalog-"));
  let client: RuntimeClient | undefined;
  try {
    const profile = providerProfiles({ default_model: "deepseek/deepseek-chat", providers: [{
      name: "deepseek", native: true, display_name: "My Research API",
      models: [{ name: "deepseek/deepseek-chat", id: "deepseek-chat" }],
    }] });
    await prepareProfile(home, buildProviderPatches(profile.providers));
    client = new RuntimeClient({ home, cwd: home, env: { DEEPSEEK_API_KEY: undefined } });
    registerEmptyTaskContext(client);
    await client.rpc.request("initialize", { protocol: 1, agents: [], bindings: [], providers: profile.providers });
    // The zero-API settings page uses the generated catalog without a DSH launch.
    expect(await client.rpc.request("model.setup.catalog", {})).toEqual(BUILTIN_MODEL_CATALOG);
    await client.shutdown(); client = undefined;
  } finally {
    if (client) { client.process.kill("SIGKILL"); await client.exited; }
    await rm(home, { recursive: true, force: true });
  }
});

it("keeps the remaining legacy service credential in the same live session after removing an earlier service", async () => {
  const authorization: Array<string | undefined> = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    authorization.push(req.headers.authorization);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const delta of [{ content: "READY" }, {}]) {
      res.write(`data: ${JSON.stringify({
        id: "reply", object: "chat.completion.chunk", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason: "content" in delta ? null : "stop" }],
      })}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const home = await mkdtemp(join(tmpdir(), "nano-provider-removal-"));
  let client: RuntimeClient | undefined;
  let setup: ModelSetup | undefined;
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    const path = join(home, "node.json");
    await writeFile(path, JSON.stringify({
      node: {}, agents: [],
      llm: { default_model: "b-model", providers: [
        { name: "legacy-a", base_url: base, api_key: "fixture-key-A", models: [{ name: "a-model" }] },
        { name: "legacy-b", base_url: base, api_key: "fixture-key-B", models: [{ name: "b-model" }] },
      ] },
    }));
    const config = await NodeConfiguration.read(path);
    const initial = providerProfiles(config.value.llm);
    await prepareProfile(home, [{ id: "llm-pi-ai", config: { providers: {} } }]);
    client = new RuntimeClient({ home, cwd: home, env: initial.env });
    registerEmptyTaskContext(client);
    await client.rpc.request("initialize", { protocol: 1, agents: [], bindings: [], providers: initial.providers });
    setup = new ModelSetup(config, {
      request: (method, params) => client!.rpc.request(method, params),
      onNotification: listener => client!.rpc.onNotification(listener),
    });
    const agent = config.runtime({
      agent_id: "fixture", workspace_root: home, tool_allowlist: [],
      features: { intelligent_ui: false, task_graph: false, dreaming: false, memory_curation: false, skill_creation: false, heartbeat: false, cron_scheduling: false },
    });
    expect(await client.rpc.request("configuration.apply", agent)).toMatchObject({ effective: true });
    await client.rpc.request("session.ensure", {
      sessionId: "fixture", agentId: agent.agentId, revision: agent.revision, ownerId: "fixture", cwd: home,
    });
    await submitAndCheckCompletion(client, "fixture", "before", "fixture", "Reply READY");
    await setup.handle({ action: "remove", provider: "legacy-a", revision: config.modelRevision });
    await expect.poll(async () => (await setup!.handle({ action: "status" })).operation?.state).toBe("succeeded");
    await submitAndCheckCompletion(client, "fixture", "after", "fixture", "Reply READY");
    expect(authorization).toEqual(["Bearer fixture-key-B", "Bearer fixture-key-B"]);
  } finally {
    await setup?.stop();
    if (client) { client.process.kill("SIGKILL"); await client.exited; }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 20_000);

describe("native Anthropic adapter", () => {
  const bodies: Record<string, any>[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      {
        type: "message_start",
        message: {
          id: "wire-message",
          type: "message",
          role: "assistant",
          model: bodies.at(-1)!.model,
          content: [],
          usage: { input_tokens: 4, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "wire reply" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      },
      { type: "message_stop" },
    ])
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  let home: string;
  let client: RuntimeClient;
  let logs = "";
  const sessions = ["adaptive", "high", "max", "none"];
  let agents: AgentConfiguration[];
  const trace = (stage: string) => { if (process.env.NANO_SCALE_TRACE) console.info(Date.now(), stage); };

  // Bound native boot separately from the four real HTTP requests and their terminal receipts.
  beforeAll(async () => {
    trace("provider boot");
    home = await mkdtemp(join(tmpdir(), "nano-provider-"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const path = join(home, "node.json");
    await writeFile(
      path,
      JSON.stringify({
        node: {},
        agents: [],
        llm: {
          default_model: "proxy-adaptive",
          providers: [
            {
              name: "anthropic",
              base_url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
              models: [
                {
                  name: "proxy-adaptive",
                  context_window: 100000,
                  extra_request_body: { thinking: { type: "adaptive" } },
                },
                {
                  name: "proxy-selectable",
                  context_window: 200000,
                  reasoning: {
                    default: "high",
                    levels: ["none", "high", "xhigh", "max"],
                  },
                },
              ],
            },
          ],
        },
      }),
    );
    const config = await NodeConfiguration.read(path);
    const profile = providerProfiles(config.value.llm);
    await prepareProfile(home, [
      { id: "llm-pi-ai", config: { providers: profile.providers } },
    ]);
    client = new RuntimeClient({
      home,
      cwd: home,
      env: profile.env,
      onLog: (value) => {
        logs += value;
      },
    });
    registerEmptyTaskContext(client);
    agents = [
      config.runtime({
        agent_id: "adaptive",
        workspace_root: join(home,"adaptive"),
        tool_allowlist: [],
      }),
      ...sessions.slice(1).map((effort) =>
        config.runtime({
          agent_id: effort,
          workspace_root: join(home,effort),
          default_model: "proxy-selectable",
          reasoning_effort: effort,
          tool_allowlist: [],
        }),
      ),
    ];
    for (const agent of agents) await mkdir(agent.workspace!, {recursive:true});
    await client.rpc.request("initialize", {
      protocol: 1,
      agents,
      bindings: [],
    });
    trace("provider initialized");
  }, 20_000);

  // Session preparation mounts four different workspaces. No model calls occur in this step.
  beforeAll(async () => {
    await Promise.all(agents.map(async agent => {
      const sessionId = agent.agentId;
      await client.rpc.request("session.ensure", {
        sessionId,
        agentId: agent.agentId,
        revision: agent.revision,
        ownerId: "owner",
        cwd: agent.workspace,
      });
      trace("provider ready " + sessionId);
    }));
  }, 20_000);

  afterAll(async () => {
    if (client && client.process.exitCode === null && client.process.signalCode === null) {
      client.process.kill("SIGKILL");
      await client.exited;
    }
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (home) await rm(home, {recursive: true, force: true});
  });

  it("sends adaptive thinking and selectable proxy effort through the actual native Anthropic HTTP adapter", async () => {
    try {
      for (const sessionId of sessions) {
        await submitAndCheckCompletion(client, sessionId, sessionId, "owner", "hello");
      }
      trace("provider requests completed");
      expect(bodies).toHaveLength(4);
      expect(bodies[0]!.thinking).toMatchObject({ type: "adaptive" });
      expect(bodies[1]!.output_config).toMatchObject({ effort: "high" });
      expect(bodies[2]!.output_config).toMatchObject({ effort: "max" });
      expect(bodies[2]!.thinking.type).toBe("adaptive");
      expect(bodies[3]!.thinking?.type).not.toBe("adaptive");
      await client.shutdown();
    } catch (error) {
      throw new Error(`${String(error)}\n${logs}`, { cause: error });
    }
  }, 20_000);
});

it('follows the committed DeepSeek listing before the first chat without waking DSH on status reads', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-provider-updates-'));
  const provider = 'deepseek-official', id = 'deepseek-flash';
  let listing = 'first-listing';
  const server = createServer((req, res) => {
    if (req.url !== '/models' || req.headers['x-api-key'] !== 'test-listing-key') {
      res.writeHead(403).end();
      return;
    }
    const data = [id, listing].map(model => ({
      id: model, context_window: 65536, max_output_tokens: 8192,
      client_requirements:{'deepseek-harness':{min_version:listing === 'future' ? '99.0.0' : '0.3.0'}}, api_capabilities:{anthropic_messages:{}},
    }));
    res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({data}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let client: RuntimeClient | undefined;
  let setup: ModelSetup | undefined;
  try {
    const file = join(home, 'config.yaml');
    await writeFile(file, JSON.stringify({node:{node_id:'n',user_id:'u',workspace_base:home},
      im_service:{url:'https://im.example',token:'fixture'},agents:[],llm:{default_model:'',providers:[]}}));
    const config = await NodeConfiguration.read(file);
    // Preserve the official origin, since a custom deployment does not follow /models.
    const preload = join(home, 'local-only.cjs');
    const url = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
    await writeFile(preload, `
      const send = globalThis.fetch;
      globalThis.fetch = (input,init) => {
        const origin = new URL(input?.url ?? input);
        if (origin.origin !== 'https://api.deepseek.com' || origin.pathname !== '/models') throw new Error('Unexpected URL');
        const target = '${url}/models';
        return send(input?.url ? new Request(target,input) : target,init);
      };
    `);
    await prepareProfile(home, [{id:'llm-deepseek',config:{modelsMaxAgeMs:200}}]);
    client = new RuntimeClient({home,cwd:home,env:{NODE_OPTIONS:'--require='+JSON.stringify(preload),
      DEEPSEEK_BASE_URL:'https://api.deepseek.com',DEEPSEEK_API_KEY:''}});
    await client.rpc.request('initialize', {protocol:1,agents:[],bindings:[],providers:{}});
    setup = new ModelSetup(config, client.rpc, async () => ({deepseek_models:[{id}]}));
    const ids = async () => (await setup!.handle({action:'status'})).catalog.find(p=>p.provider===provider)!.models.map(m=>m.id);
    await setup.handle({action:'save', revision:config.modelRevision, source:provider,
      display_name:'DeepSeek', api_key:'test-listing-key', models:[{id}]});
    await expect.poll(async ()=>(await setup!.handle({action:'status'})).operation?.state).toBe('succeeded');
    await expect.poll(ids, {timeout:5000}).toEqual([id, 'first-listing']);
    listing = 'new-listing';
    await expect.poll(ids, {timeout:5000}).toEqual([id, listing]);
    const view = await setup.handle({action:'status'});
    expect(view.services[0]?.models).toMatchObject([{id,context_window:65536,max_tokens:8192}]);
    listing = 'future';
    await expect.poll(ids, {timeout:5000}).toEqual([]);
    expect(config.value.llm.providers[0]?.models.map(model=>model.id)).toEqual([id]);
  } finally {
    await setup?.stop();
    await client?.shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home,{recursive:true,force:true});
  }
}, 30_000);
