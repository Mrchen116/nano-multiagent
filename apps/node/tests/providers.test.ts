import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentConfiguration } from "@nano/product-contracts";
import { prepareProfile, RuntimeClient } from "@nano/dsh-integration/client";
import { NodeConfiguration } from "../src/configuration.js";
import { providerProfiles } from "../src/providers.js";
import { ModelSetup } from "../src/model-setup.js";

// These native fixtures have no Task data; register their product context host explicitly.
function registerEmptyTaskContext(client: RuntimeClient): void {
  client.rpc.handle("product.task_context.prepare", () => ({ messages: [], revoked: [] }));
  client.rpc.handle("product.task_context.commit", () => ({confirmed:[]}));
}

it("keeps built-in provider identity separate from the service label after cold initialization", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-provider-catalog-"));
  let client: RuntimeClient | undefined;
  try {
    await prepareProfile(home, [{ id: "llm-pi-ai", config: { providers: {} } }]);
    const catalog = async (providers: Record<string, unknown>) => {
      client = new RuntimeClient({ home, cwd: home });
      registerEmptyTaskContext(client);
      await client.rpc.request("initialize", { protocol: 1, agents: [], bindings: [], providers });
      const entries = await client.rpc.request("model.setup.catalog", {}) as Array<{ provider: string; display_name: string }>;
      await client.shutdown(); client = undefined;
      return entries.find(entry => entry.provider === "deepseek")!.display_name;
    };
    const original = await catalog({});
    const profile = providerProfiles({ default_model: "deepseek/deepseek-chat", providers: [{
      name: "deepseek", native: true, display_name: "My Research API",
      models: [{ name: "deepseek/deepseek-chat", id: "deepseek-chat" }],
    }] });
    expect(await catalog(profile.providers)).toBe(original);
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
    async function submit(inputId: string) {
      await client!.rpc.request("session.submit", {
        sessionId: "fixture", inputId, mode: "followup", content: [{ type: "text", text: "Reply READY" }],
        source: { kind: "human", actorId: "fixture", channel: "test", messageId: inputId },
      });
      await expect.poll(async () => ((await client!.rpc.request("session.lookup", {
        sessionId: "fixture", inputId,
      })) as { terminal?: { kind: string } }).terminal?.kind).toBe("completed");
    }
    await submit("before");
    await setup.handle({ action: "remove", provider: "legacy-a", revision: config.modelRevision });
    await expect.poll(async () => (await setup!.handle({ action: "status" })).operation?.state).toBe("succeeded");
    await submit("after");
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
        await client.rpc.request("session.submit", {
          sessionId,
          inputId: sessionId,
          mode: "followup",
          content: [{ type: "text", text: "hello" }],
          source: {
            kind: "human",
            actorId: "owner",
            channel: "test",
            messageId: sessionId,
          },
        });
        await expect
          .poll(
            async () =>
              (
                (await client.rpc.request("session.lookup", {
                  sessionId,
                  inputId: sessionId,
                })) as { terminal?: { kind: string } }
              ).terminal?.kind,
          )
          .toBe("completed");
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
