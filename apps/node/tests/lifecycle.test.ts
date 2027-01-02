import { mkdir, mkdtemp, writeFile, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect } from "node:net";
import { WebSocketServer } from "ws";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
  GATEWAY_CONFIG_MISMATCH_CODE,
  GATEWAY_CONFIG_MISMATCH_MESSAGE,
  GatewayConfigMismatchError,
  applyGatewayEnvironment,
  inspectGatewayStateConflict,
  isLocalOrPrivateHostname,
  manageGateway,
  mergeNoProxyWithPrivateSearxng,
  processBirth,
} from "../src/lifecycle.js";
import type { NodeConfigurationFile } from "../src/configuration.js";
import {lockSentinels} from "./gateway-lock-fixture.js";
import {backgroundCli, verifyGatewayIdentity, verifyReleaseGuard} from "./gateway-release-fixture.js";
const exec = promisify(execFile);

it("publishes the scheduled PID before runtime imports and releases it on failed initialization", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "nano-scheduled-start-")));
  const config = join(dir, "config.yaml");
  const probe = join(dir, "observe.mjs");
  try {
    await writeFile(config, JSON.stringify({
      node: {node_id: "fixture", user_id: "owner"}, im_service: {url: "http://127.0.0.1:9", token: "bound"},
      agents: [], llm: {default_model: "", providers: []},
    }));
    await writeFile(probe, `import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
registerHooks({load(url, context, next) {
  if (url.endsWith('/apps/node/lib/main.js')) {
    const state = JSON.parse(readFileSync(process.env.OBSERVED_STATE, 'utf8'));
    if (state.pid === process.pid && state.ready === false) throw new Error('fixture observed starting lease');
    throw new Error('incorrect starting lease');
  }
  return next(url, context);
}});`);
    const statePath = join(dir, ".gateway-state.json");
    await expect(exec(process.execPath, ["--import", pathToFileURL(probe).href, "apps/node/lib/cli.js", "--foreground", "--config", config], {
      env: {...process.env, CREWDEN_SUPERVISED_GATEWAY: "1", OBSERVED_STATE: statePath},
    })).rejects.toMatchObject({stderr: expect.stringContaining("fixture observed starting lease")});
    await expect(readFile(statePath)).rejects.toMatchObject({code: "ENOENT"});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it.each([false, true])("reaches device binding in a supervised foreground process and guards another PID (recover=%s)", async recover => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "nano-supervised-bind-")));
  const requests: string[] = [];
  const server = createHttpServer((request, response) => {
    requests.push(request.url!);
    response.writeHead(400).end("binding fixture reached");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as {port: number}).port;
  const config = join(dir, "config.yaml");
  const args = ["apps/node/lib/cli.js", "--foreground", "--config", config, ...(recover ? ["--recover-device"] : [])];
  const env = {...process.env, CREWDEN_SUPERVISED_GATEWAY: "1"};
  try {
    await writeFile(config, JSON.stringify({
      node: {node_id: "fixture", user_id: recover ? "old-owner" : ""},
      im_service: {url: `http://127.0.0.1:${port}`, token: recover ? "old-device" : ""},
      agents: [], llm: {default_model: "", providers: []},
    }));
    await expect(exec(process.execPath, args, {env, timeout: 8000})).rejects.toMatchObject({
      stderr: expect.stringContaining("binding fixture reached"),
    });
    expect(requests).toEqual(["/im/v1/device-binding/start"]);
    const statePath = join(dir, ".gateway-state.json");
    const foreign = {pid: process.pid, ready: false, process_start: await processBirth(process.pid), config_path: config};
    await writeFile(statePath, JSON.stringify(foreign));
    await expect(exec(process.execPath, args, {env, timeout: 8000})).rejects.toMatchObject({
      stderr: expect.stringContaining("Stop this node before device binding"),
    });
    expect(requests).toHaveLength(1);
    expect(JSON.parse(await readFile(statePath, "utf8"))).toEqual(foreign);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, {recursive: true, force: true});
  }
});

it("reads login registration while a live lifecycle writer holds the lock", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "nano-login-status-")));
  const config = join(dir, "config.yaml");
  const owner = join(dir, ".gateway-owner", ".gateway-lifecycle.lock.json");
  const lease = {pid: process.pid, process_start: await processBirth(process.pid), acquired_at: Date.now()};
  try {
    await writeFile(config, "{}");
    await mkdir(join(dir, ".gateway-lifecycle.lock"));
    await mkdir(join(dir, ".gateway-owner"));
    await writeFile(owner, JSON.stringify(lease));
    const module = pathToFileURL(resolve("apps/node/lib/lifecycle.js")).href;
    const query = `import {manageGateway} from ${JSON.stringify(module)};
      console.log((await manageGateway(process.argv[1], {}, "autostart-status")).text);`;
    const {stdout} = await exec(process.execPath, ["--input-type=module", "-e", query, config], {
      env: {...process.env, NANO_TEST_AUTOSTART_DIR: dir}, timeout: 5000,
    });
    expect(stdout.trim()).toBe("disabled");
    expect(JSON.parse(await readFile(owner, "utf8"))).toEqual(lease);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it("acknowledges a repeated Desktop bind while the same gateway is initializing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nano-binding-start-"));
  const configPath = join(await realpath(dir), "config.yaml");
  const config: NodeConfigurationFile = {
    node: { node_id: "bind-test", user_id: "owner" },
    im_service: { url: "http://127.0.0.1:9", token: "test" },
    agents: [],
    llm: { default_model: "", providers: [] },
  };
  try {
    await writeFile(configPath, JSON.stringify(config));
    await writeFile(join(dir, ".gateway-state.json"), JSON.stringify({
      config_path: configPath, pid: process.pid, process_start: await processBirth(process.pid), ready: false,
    }));
    const result = await manageGateway(configPath, config, "ensure-started");
    expect(result.state).toMatchObject({ pid: process.pid, ready: false });
    await expect(manageGateway(configPath, config, "start")).rejects.toThrow("already running");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("manages one real node, preserves its environment, and refuses a reused PID", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-lifecycle-"));
  const config = join(home, "config.yaml");
  const entry = await backgroundCli();
  const probe = join(home, "runtime-environment.cjs");
  const cli = (...args: string[]) =>
    exec(
      process.execPath,
      [entry, ...args, "--config", config],
      { env: { ...process.env, NANO_OWNER_CONFIG_ROOT: home }, timeout: 70000 },
    );
  // Empty nodes intentionally use the gateway PID. Register a real DSH owner before testing child recovery.
  const server = new WebSocketServer({host: "127.0.0.1", port: 0});
  await new Promise<void>(resolve => server.once("listening", resolve));
  server.on("connection", socket => socket.on("message", bytes => {
    const {type, payload} = JSON.parse(String(bytes));
    socket.send(JSON.stringify({type: "ack", payload: {
      ok: true, message_type: type, request_id: payload.request_id, node_id: "lifecycle",
      relay_request_ids: 1, work_sync_http: 1, agent_lifecycle_v1: 1, node_epoch: 1, schedule_ids: [],
      agent_lifecycles: [{
        agent_id: "fixture", desired: "enabled", revision: 1, disabled_through_revision: 0,
        request_id: null, actor_user_id: null, requested_at: "2026-11-10", applied_revision: 0,
        observed: "enabling", process_instance_id: null, confirmed_at: null, error_code: null, error_detail: null,
      }],
    }}));
  }));
  let unrelated: ReturnType<typeof spawn> | undefined;
  try {
    await mkdir(join(home, "workspace"));
    if (process.platform === "win32") {
      await writeFile(probe, `
        require("node:fs").writeFileSync(require("node:path").join(__dirname, "env-" + process.pid), process.env.NANO_TEST_ENV ?? "");
      `);
    }
    await writeFile(
      config,
      JSON.stringify({
        node: { node_id: "lifecycle", user_id: "owner" },
        im_service: { url: `http://127.0.0.1:${(server.address() as {port: number}).port}`, token: "device-test" },
        agents: [{
          agent_id: "fixture", workspace_root: join(home, "workspace"), main_runtime: "dsh",
          skills_selection_mode: "explicit_denylist", tool_allowlist: [],
          features: {task_graph: false, intelligent_ui: false, memory_curation: false, skill_creation: false, dreaming: false},
        }],
        gateway: {
          autostart: false,
          environment: {
            NANO_TEST_ENV: "configured", NANO_OWNER_CONFIG_ROOT: home,
            ...(process.platform === "win32" ? {NODE_OPTIONS: `--require "${probe.replaceAll("\\", "/")}"`} : {}),
          },
        },
        llm: {
          default_model: "test",
          providers: [
            {
              name: "fixture",
              base_url: "http://127.0.0.1:9",
              models: [{ name: "test" }],
            },
          ],
        },
      }),
    );
    if (process.platform === "win32") await verifyReleaseGuard(entry, config);
    expect((await cli("start")).stdout).toContain("Gateway started");
    let state = JSON.parse(
      await readFile(join(home, ".gateway-state.json"), "utf8"),
    );
    expect(state.ready).toBe(true);
    expect(state.runtime_pid).toBeGreaterThan(0);
    if (process.platform === "win32") {
      await verifyGatewayIdentity(entry, config);
      expect(state.runtime_pid).not.toBe(state.pid);
      expect(await readFile(join(home, "env-" + state.runtime_pid), "utf8")).toBe("configured");
    } else {
      const environment = await exec("/bin/ps", [
        "eww",
        "-p",
        String(state.runtime_pid),
        "-o",
        "command=",
      ]);
      expect(environment.stdout.includes("NANO_TEST_ENV=configured")).toBe(true);
    }
    expect((await cli("status")).stdout).toContain("RUNNING");
    await expect(cli("start")).rejects.toThrow("already running");
    const gatewayPid = state.pid;
    const oldRuntime = state.runtime_pid;
    expect(oldRuntime).not.toBe(gatewayPid);
    process.kill(oldRuntime, "SIGKILL");
    await expect.poll(async () => JSON.parse(await readFile(join(home, ".gateway-state.json"), "utf8")).ready, {interval: 10, timeout: 3000}).toBe(false);
    await expect.poll(async () => {
      state = JSON.parse(await readFile(join(home, ".gateway-state.json"), "utf8"));
      return state.ready && state.runtime_pid > 0 && state.runtime_pid !== oldRuntime && state.runtime_pid !== gatewayPid;
    }, {timeout: 15000}).toBe(true);
    expect(state.pid).toBe(gatewayPid);
    if (process.platform === "win32") {
      await verifyGatewayIdentity(entry, config);
      expect(await readFile(join(home, "env-" + state.runtime_pid), "utf8")).toBe("configured");
    }
    expect((await cli("status")).stdout).toContain(String(state.runtime_pid));
    expect((await cli("stop")).stdout).toContain("STOPPED");
    await expect
      .poll(
        () => {
          try {
            process.kill(state.runtime_pid, 0);
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 10000 },
      )
      .toBe(false);
    unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      stdio: "ignore",
    });
    await new Promise((resolve) => unrelated!.once("spawn", resolve));
    await writeFile(
      join(home, ".gateway-state.json"),
      JSON.stringify({
        ...state,
        pid: unrelated.pid,
        process_start: "different birth",
      }),
    );
    await expect(cli("stop")).rejects.toThrow("identity changed");
    expect(() => process.kill(unrelated!.pid!, 0)).not.toThrow();
    expect(
      JSON.parse(await readFile(join(home, ".gateway-state.json"), "utf8")).pid,
    ).toBe(unrelated.pid);
  } finally {
    unrelated?.kill();
    await cli("stop").catch(() => {});
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 90000);


it("applies configured proxy routing to initialized HTTP clients and inherited tool processes", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-proxy-"));
  const key = join(home, "key.pem"); const cert = join(home, "cert.pem");
  let origin: ReturnType<typeof createHttpsServer> | undefined;
  let proxy: ReturnType<typeof createHttpServer> | undefined;
  const sockets = new Set<import("node:stream").Duplex>();
  const connections: string[] = [];
  try {
    await exec("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=proxy-only.invalid", "-addext", "subjectAltName=DNS:proxy-only.invalid,IP:127.0.0.1",
      "-keyout", key, "-out", cert]);
    origin = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => response.end(request.url));
    const web = new WebSocketServer({ server: origin });
    web.on("connection", socket => socket.on("message", data => {
      const frame=JSON.parse(data.toString()); socket.send(JSON.stringify({type:"ack",payload:{message_type:frame.type,node_id:"proxy-test",gateway_access_token:"gateway-test",node_epoch:1,relay_request_ids:1,work_sync_http:1,agent_lifecycle_v1:1,agent_lifecycles:[],probe:"websocket-through-proxy"}}));
    }));
    await new Promise<void>(resolve => origin!.listen(0, "127.0.0.1", resolve));
    const originPort = (origin.address() as import("node:net").AddressInfo).port;
    proxy = createHttpServer();
    proxy.on("connect", (request, downstream, head) => {
      connections.push(request.url!);
      const upstream = connect(originPort, "127.0.0.1", () => {
        downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        downstream.pipe(upstream); upstream.pipe(downstream);
      });
      sockets.add(downstream); sockets.add(upstream);
      downstream.on("error", () => upstream.destroy()); upstream.on("error", () => downstream.destroy());
    });
    await new Promise<void>(resolve => proxy!.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxy.address() as import("node:net").AddressInfo).port;
    const environment = { ...process.env, NODE_EXTRA_CA_CERTS: cert };
    for (const name of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY"])
      delete environment[name];
    const program = `
      import https from 'node:https'; import { promisify } from 'node:util'; import { execFile } from 'node:child_process';
      import { applyGatewayEnvironment } from ${JSON.stringify(pathToFileURL(resolve("apps/node/lib/lifecycle.js")).href)};
      import { WebRelayConnection } from ${JSON.stringify(pathToFileURL(resolve("packages/channels/lib/index.js")).href)};
      const direct='https://127.0.0.1:${originPort}'; const target='https://proxy-only.invalid:${originPort}';
      const get=url=>new Promise((resolve,reject)=>{const request=https.get(url,response=>{let body='';response.on('data',data=>body+=data);response.on('end',()=>resolve(body));});request.on('error',reject);});
      // Clients already exist when the foreground Gateway reads its config.
      await get(direct+'/warm-http'); await (await fetch(direct+'/warm-fetch')).text();
      applyGatewayEnvironment({gateway:{environment:{NODE_USE_ENV_PROXY:'1',HTTP_PROXY:'http://127.0.0.1:${proxyPort}',HTTPS_PROXY:'http://127.0.0.1:${proxyPort}',NO_PROXY:'127.0.0.1',no_proxy:'127.0.0.1'}}});
      const result={http:await get(target+'/http'),fetch:await(await fetch(target+'/fetch')).text()};
      const relay=new WebRelayConnection({url:target,credentials:()=>({accessToken:'fixture',registration:{node_id:'proxy-test',agents:[]}}),onFrame(){},ackTimeoutMs:2000});result.websocket=(await relay.start()).probe;await relay.stop();
      result.tool=(await promisify(execFile)(process.execPath,['--input-type=module','-e',\`console.log(await(await fetch('https://proxy-only.invalid:${originPort}/tool')).text())\`],{env:process.env})).stdout.trim();
      result.bypass=await(await fetch(direct+'/no-proxy')).text();
      applyGatewayEnvironment({gateway:{environment:{HTTPS_PROXY:'http://127.0.0.1:9'}}});
      try{await fetch(target+'/must-not-fallback');throw Error('unexpected success')}catch(error){result.failure=error.cause?.code;}
      console.log(JSON.stringify(result));
    `;
    const result = await exec(process.execPath, ["--input-type=module", "-e", program], { env: environment, timeout: 20000 });
    expect(JSON.parse(result.stdout)).toEqual({ http: "/http", fetch: "/fetch", websocket: "websocket-through-proxy", tool: "/tool", bypass: "/no-proxy", failure: "ECONNREFUSED" });
    expect(connections.length).toBeGreaterThan(0);
    expect(connections.every(target => target === `proxy-only.invalid:${originPort}`)).toBe(true);
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([origin, proxy].filter(Boolean).map(server => new Promise<void>(resolve => server!.close(() => resolve()))));
    await rm(home, {recursive:true,force:true});
  }
}, 30000);

it("fails fast within seconds and surfaces gateway.log reason when foreground process crashes on startup", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-fastfail-"));
  const config = join(home, "config.yaml");
  try {
    // Setting NODE_OPTIONS in gateway.environment leaves the parent CLI intact while making the spawned foreground child crash immediately.
    await writeFile(
      config,
      JSON.stringify({
        node: { node_id: "crash-node", user_id: "owner" },
        im_service: { url: "http://127.0.0.1:9", token: "device-test" },
        agents: [],
        gateway: {
          autostart: false,
          startup_timeout_seconds: 60,
          environment: { NANO_OWNER_CONFIG_ROOT: home, NODE_OPTIONS: "--require /nonexistent-fastfail-fixture.cjs" },
        },
        llm: { default_model: "", providers: [] },
      }),
    );
    const entry = await backgroundCli(join(home, "nonexistent-fastfail-fixture.cjs"));
    const startedAt = Date.now();
    await expect(
      exec(
        process.execPath,
        [entry, "start", "--config", config],
        { env: { ...process.env, NANO_OWNER_CONFIG_ROOT: home }, timeout: 15000 },
      ),
    ).rejects.toThrow(/Gateway exited before becoming ready.*nonexistent-fastfail-fixture/);
    expect(Date.now() - startedAt).toBeLessThan(8000);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("recovers immediately when a .gateway-lifecycle.lock holder is force-killed while still serializing live holders", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-deadlock-"));
  const config = join(home, "config.yaml");
  const env = { ...process.env, NANO_OWNER_CONFIG_ROOT: home };
  let ignorer: ReturnType<typeof spawn> | undefined;
  let killerCli: ReturnType<typeof spawn> | undefined;
  let liveHolder: ReturnType<typeof spawn> | undefined;
  const cli = (timeoutMs: number, ...args: string[]) =>
    exec(
      process.execPath,
      [resolve("apps/node/lib/cli.js"), ...args, "--config", config],
      { env, timeout: timeoutMs },
    );
  try {
    await writeFile(
      config,
      JSON.stringify({
        node: { node_id: "deadlock-node", user_id: "owner" },
        im_service: { url: "http://127.0.0.1:9", token: "device-test" },
        agents: [],
        gateway: {
          autostart: false,
          shutdown_grace_seconds: 30,
        },
        llm: { default_model: "", providers: [] },
      }),
    );

    const startSentinel = await lockSentinels(config);
    // Ignore the first stop until we force-kill the holder and its controlled Gateway.
    const stalled = await startSentinel(0);
    ignorer = stalled.child;
    killerCli = spawn(
      process.execPath,
      [resolve("apps/node/lib/cli.js"), "stop", "--config", config],
      { env, stdio: "ignore" },
    );
    await expect.poll(
      async () =>
        (await import("node:fs")).existsSync(join(home, ".gateway-lifecycle.lock")),
      { interval: 25, timeout: 5000 },
    ).toBe(true);

    await expect.poll(() => readFile(join(home, "sentinel-0.stop"), "utf8").catch(() => ""), {timeout:5000})
      .toBe(String(stalled.pid));
    // Leave the CLI lock and state file behind. On Windows killing the host closes the Job Object.
    const killed = new Promise((r) => killerCli!.once("exit", r));
    killerCli.kill("SIGKILL");
    ignorer.kill("SIGKILL");
    await Promise.all([killed, stalled.exited]);

    const t0 = Date.now();
    const statusAfterKill = await cli(5000, "status");
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(statusAfterKill.stdout).toContain("NOT RUNNING");

    // 3. Verify a live lock holder is NOT prematurely stolen, and waits cleanly until released.
    const live = await startSentinel(600);
    ignorer = live.child;
    liveHolder = spawn(
      process.execPath,
      [resolve("apps/node/lib/cli.js"), "stop", "--config", config],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "", stderr = "";
    liveHolder.stdout!.on("data", chunk => { stdout += chunk; });
    liveHolder.stderr!.on("data", chunk => { stderr += chunk; });
    const stopped = new Promise(resolve => liveHolder!.once("close", resolve));
    await expect.poll(
      async () =>
        (await import("node:fs")).existsSync(join(home, ".gateway-lifecycle.lock")),
      { interval: 25, timeout: 5000 },
    ).toBe(true);
    const tLive = Date.now();
    const serializedStatus = await cli(10000, "status");
    expect(Date.now() - tLive).toBeGreaterThanOrEqual(350);
    expect(await stopped, stderr).toBe(0);
    expect(stdout).toContain("STOPPED");
    expect(serializedStatus.stdout).toContain("NOT RUNNING");
    await live.assertStopped();

    // 4. Signal-exit leftover `.gateway-owner/*.json` (without lockDir) AND concurrent dead-lock reapers
    // must NEVER steal a newly acquired live lock or trigger proper-lockfile ECOMPROMISED across >1s heartbeat!
    const { mkdir } = await import("node:fs/promises");
    const ownerDir = join(home, ".gateway-owner");
    await mkdir(ownerDir, { recursive: true });
    await writeFile(
      join(ownerDir, ".gateway-lifecycle.lock.json"),
      JSON.stringify({ pid: 999999991, process_start: "signal-exit-residue", acquired_at: 1 }),
    );
    const race = await startSentinel(1400);
    ignorer = race.child;
    // Also plant a dead `.gateway-lifecycle.lock` so 4 concurrent callers race to reap + hold >1s + serialize!
    await mkdir(join(home, ".gateway-lifecycle.lock"), { recursive: true });
    const concurrentResults = await Promise.all([
      cli(15000, "stop"),
      cli(15000, "status"),
      cli(15000, "status"),
      cli(15000, "status"),
    ]);
    expect(concurrentResults[0]!.stdout).toContain("STOPPED");
    await race.assertStopped();
    for (const r of concurrentResults.slice(1)) {
      expect(r.stdout).toMatch(/RUNNING|NOT RUNNING/);
    }
  } finally {
    ignorer?.kill("SIGKILL");
    killerCli?.kill("SIGKILL");
    liveHolder?.kill("SIGKILL");
    await cli(5000, "stop").catch(() => {});
    await rm(home, { recursive: true, force: true });
  }
}, 40000);

it("authenticates through a Basic-auth HTTP CONNECT proxy with special-character credentials and redacts crash logs", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-auth-proxy-"));
  const key = join(home, "key.pem");
  const cert = join(home, "cert.pem");
  let origin: ReturnType<typeof createHttpsServer> | undefined;
  let proxy: ReturnType<typeof createHttpServer> | undefined;
  const sockets = new Set<import("node:stream").Duplex>();
  const observedDecodedAuth: string[] = [];
  let rejectedUnauthed = 0;
  const expectedUser = "w00123";
  const expectedPass = "P@ss:123#%20\\ ";
  const expectedBasic = `Basic ${Buffer.from(`${expectedUser}:${expectedPass}`).toString("base64")}`;

  try {
    await exec("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=auth-proxy-only.invalid", "-addext", "subjectAltName=DNS:auth-proxy-only.invalid,IP:127.0.0.1",
      "-keyout", key, "-out", cert,
    ]);
    origin = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) =>
      response.end(request.url),
    );
    await new Promise<void>(resolve => origin!.listen(0, "127.0.0.1", resolve));
    const originPort = (origin.address() as import("node:net").AddressInfo).port;

    proxy = createHttpServer();
    proxy.on("connect", (request, downstream, head) => {
      const auth = String(request.headers["proxy-authorization"] ?? "");
      if (auth !== expectedBasic) {
        rejectedUnauthed += 1;
        downstream.write("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"corp\"\r\n\r\n");
        downstream.destroy();
        return;
      }
      observedDecodedAuth.push(Buffer.from(auth.slice(6), "base64").toString("utf8"));
      const upstream = connect(originPort, "127.0.0.1", () => {
        downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        downstream.pipe(upstream);
        upstream.pipe(downstream);
      });
      sockets.add(downstream);
      sockets.add(upstream);
      downstream.on("error", () => upstream.destroy());
      upstream.on("error", () => downstream.destroy());
    });
    await new Promise<void>(resolve => proxy!.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxy.address() as import("node:net").AddressInfo).port;

    const environment = { ...process.env, NODE_EXTRA_CA_CERTS: cert };
    for (const name of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY"]) {
      delete environment[name];
    }

    const program = `
      import https from 'node:https';
      import { promisify } from 'node:util';
      import { execFile } from 'node:child_process';
      import { mergeDesktopEnvironment } from ${JSON.stringify(pathToFileURL(resolve("packages/product-contracts/lib/desktop-local.js")).href)};
      import { applyGatewayEnvironment } from ${JSON.stringify(pathToFileURL(resolve("apps/node/lib/lifecycle.js")).href)};
      const target = 'https://auth-proxy-only.invalid:${originPort}';
      const get = url => new Promise((resolve, reject) => {
        const req = https.get(url, res => {
          let body = '';
          res.on('data', d => body += d);
          res.on('end', () => resolve(body));
        });
        req.on('error', reject);
      });
      // First verify unauthenticated proxy request is rejected with 407.
      applyGatewayEnvironment({ gateway: { environment: mergeDesktopEnvironment(undefined, {
        enabled: true, url: 'http://127.0.0.1:${proxyPort}', no_proxy: '127.0.0.1',
      }, []) } });
      let unauthedFailed = false;
      try { await fetch(target + '/no-auth'); } catch { unauthedFailed = true; }
      // Now apply authenticated proxy with special characters.
      const env = mergeDesktopEnvironment(undefined, {
        enabled: true,
        url: 'http://127.0.0.1:${proxyPort}',
        no_proxy: '127.0.0.1',
        username: ${JSON.stringify(expectedUser)},
        password: ${JSON.stringify(expectedPass)},
      }, []);
      applyGatewayEnvironment({ gateway: { environment: env } });
      const httpResp = await get(target + '/https');
      const fetchResp = await (await fetch(target + '/fetch')).text();
      const toolResp = (await promisify(execFile)(
        process.execPath,
        ['--input-type=module', '-e', \`console.log(await (await fetch('\${target}/tool')).text())\`],
        { env: process.env },
      )).stdout.trim();
      console.log(JSON.stringify({ unauthedFailed, httpResp, fetchResp, toolResp }));
    `;
    const result = await exec(process.execPath, ["--input-type=module", "-e", program], { env: environment, timeout: 20000 });
    expect(JSON.parse(result.stdout)).toEqual({
      unauthedFailed: true,
      httpResp: "/https",
      fetchResp: "/fetch",
      toolResp: "/tool",
    });
    expect(rejectedUnauthed).toBeGreaterThanOrEqual(1);
    expect(observedDecodedAuth.length).toBeGreaterThanOrEqual(3);
    expect(observedDecodedAuth.every(v => v === `${expectedUser}:${expectedPass}`)).toBe(true);

    // Also verify startup crash error extraction redacts proxy URL credentials from gateway.log.
    const crashConfig = join(home, "crash-config.yaml");
    const crashPreload = join(home, "crash-preload.cjs");
    await writeFile(
      crashPreload,
      `console.error('Error: cannot connect via http://w00123:CrashLeakSecret@proxyhk.huawei.com:8080'); process.exit(1);`,
    );
    await writeFile(
      crashConfig,
      JSON.stringify({
        node: { node_id: "crash-auth-node", user_id: "owner" },
        im_service: { url: "http://127.0.0.1:9", token: "device-test" },
        agents: [],
        gateway: {
          autostart: false,
          startup_timeout_seconds: 10,
          environment: { NANO_OWNER_CONFIG_ROOT: home, NODE_OPTIONS: `--require ${crashPreload}` },
        },
        llm: { default_model: "", providers: [] },
      }),
    );
    const crashErr = await exec(
      process.execPath,
      [await backgroundCli(crashPreload), "start", "--config", crashConfig],
      { env: { ...process.env, NANO_OWNER_CONFIG_ROOT: home }, timeout: 15000 },
    ).catch(e => e);
    expect(String(crashErr.stderr || crashErr.message)).toContain("http://w00123:[redacted]@proxyhk.huawei.com:8080");
    expect(String(crashErr.stderr || crashErr.message)).not.toContain("CrashLeakSecret");
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([origin, proxy].filter(Boolean).map(server => new Promise<void>(resolve => server!.close(() => resolve()))));
    await rm(home, { recursive: true, force: true });
  }
}, 30000);

it("self-heals stale foreign .gateway-state.json for dead or reused PIDs while refusing live foreign configs", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "nano-state-mismatch-")));
  const configPath = join(dir, "config.yaml");
  const otherConfigPath = join(dir, "other", "config.yaml");
  const stateFile = join(dir, ".gateway-state.json");
  const config: NodeConfigurationFile = {
    node: { node_id: "mismatch-test", user_id: "owner" },
    im_service: { url: "http://127.0.0.1:9", token: "test" },
    agents: [],
    gateway: { autostart: false, startup_timeout_seconds: 20, environment: {NANO_OWNER_CONFIG_ROOT: dir} },
    llm: { default_model: "", providers: [] },
  };
  let exitedPid = 0;
  let foreignProc: ReturnType<typeof spawn> | undefined;
  const stderrChunks: string[] = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  try {
    await writeFile(configPath, JSON.stringify(config));

    // Spawn a short-lived process and wait for it to exit so we get a guaranteed-dead PID.
    const deadChild = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
    await new Promise<void>((res) => deadChild.once("exit", () => res()));
    exitedPid = deadChild.pid!;
    await writeFile(
      stateFile,
      JSON.stringify({
        pid: exitedPid,
        config_path: otherConfigPath,
        process_start: "Sat Jan  1 00:00:00 2022",
        ready: true,
      }),
    );

    // Read-only classification and `status` must not delete the stale state file.
    await expect(inspectGatewayStateConflict(configPath)).resolves.toMatchObject({ kind: "dead_mismatch" });
    const statusRes = await manageGateway(configPath, config, "status");
    expect(statusRes.text).toBe("NOT RUNNING");
    expect(JSON.parse(await readFile(stateFile, "utf8")).config_path).toBe(otherConfigPath);

    // Real mutating `stop` cleans up the stale dead foreign state file and logs clearly.
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    await expect(manageGateway(configPath, config, "stop")).resolves.toMatchObject({ text: "STOPPED", success: true });
    process.stderr.write = origWrite;
    await expect(readFile(stateFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(stderrChunks.join("")).toContain("removing stale .gateway-state.json");

    // Re-seed dead mismatched state and verify the real CLI `start` heals and launches the node cleanly.
    await writeFile(
      stateFile,
      JSON.stringify({
        pid: exitedPid,
        config_path: otherConfigPath,
        process_start: "Sat Jan  1 00:00:00 2022",
        ready: true,
      }),
    );
    const entry = await backgroundCli();
    const cli = (...args: string[]) =>
      exec(
        process.execPath,
        [entry, ...args, "--config", configPath],
        { env: { ...process.env, NANO_OWNER_CONFIG_ROOT: dir }, timeout: 30000 },
      );
    const startRes = await cli("start");
    expect(startRes.stdout).toContain("Gateway started");
    expect(startRes.stderr).toContain("removing stale .gateway-state.json");
    const healedState = JSON.parse(await readFile(stateFile, "utf8"));
    expect(healedState.config_path).toBe(configPath);
    expect(healedState.ready).toBe(true);
    if (process.platform === "win32") await verifyGatewayIdentity(entry, configPath);
    await cli("stop");

    // Start an unrelated live process to test PID reuse and live foreign config protection.
    foreignProc = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    await new Promise<void>((res) => foreignProc!.once("spawn", () => res()));
    const foreignBirth = await processBirth(foreignProc.pid!);
    expect(foreignBirth).toBeTruthy();

    // Case 1: Live PID with a DIFFERENT recorded birth -> original foreign process exited (PID reused).
    await writeFile(
      stateFile,
      JSON.stringify({
        pid: foreignProc.pid,
        config_path: otherConfigPath,
        process_start: "different birth",
        ready: true,
      }),
    );
    await expect(inspectGatewayStateConflict(configPath)).resolves.toMatchObject({ kind: "dead_mismatch" });
    await expect(manageGateway(configPath, config, "stop")).resolves.toMatchObject({ text: "STOPPED", success: true });
    await expect(readFile(stateFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(() => process.kill(foreignProc!.pid!, 0)).not.toThrow();

    // Case 2: Live PID with matching birth -> active foreign node; refuse to signal and keep state file.
    const liveForeignState = {
      pid: foreignProc.pid,
      config_path: otherConfigPath,
      process_start: foreignBirth,
      ready: true,
    };
    await writeFile(stateFile, JSON.stringify(liveForeignState));
    await expect(inspectGatewayStateConflict(configPath)).resolves.toMatchObject({ kind: "live_mismatch" });
    await expect(manageGateway(configPath, config, "stop")).rejects.toMatchObject({
      name: "GatewayConfigMismatchError",
      code: GATEWAY_CONFIG_MISMATCH_CODE,
      message: GATEWAY_CONFIG_MISMATCH_MESSAGE,
      stateConfigPath: otherConfigPath,
    });
    await expect(manageGateway(configPath, config, "start")).rejects.toBeInstanceOf(GatewayConfigMismatchError);
    expect(() => process.kill(foreignProc!.pid!, 0)).not.toThrow();
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual(liveForeignState);

    // Case 3: Live PID with missing process_start -> fail closed, keep state file, refuse to signal.
    const missingBirthState = {
      pid: foreignProc.pid,
      config_path: otherConfigPath,
      process_start: "",
      ready: true,
    };
    await writeFile(stateFile, JSON.stringify(missingBirthState));
    await expect(inspectGatewayStateConflict(configPath)).resolves.toMatchObject({ kind: "live_mismatch" });
    await expect(manageGateway(configPath, config, "start")).rejects.toBeInstanceOf(GatewayConfigMismatchError);
    expect(() => process.kill(foreignProc!.pid!, 0)).not.toThrow();
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual(missingBirthState);
  } finally {
    process.stderr.write = origWrite;
    foreignProc?.kill();
    await manageGateway(configPath, config, "stop").catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it.skipIf(process.platform === "win32")("force-kills a SIGTERM-ignoring non-PGID-leader gateway and its child subtree on POSIX without leaving it stopped", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "nano-posix-force-stop-")));
  const configPath = join(dir, "config.yaml");
  const childPidPath = join(dir, "grandchild.pid");
  const stateFile = join(dir, ".gateway-state.json");
  const config: NodeConfigurationFile = {
    node: { node_id: "posix-force-stop", user_id: "owner" },
    im_service: { url: "http://127.0.0.1:9", token: "test" },
    agents: [],
    gateway: { autostart: false, shutdown_grace_seconds: 1, environment: { NANO_OWNER_CONFIG_ROOT: dir } },
    llm: { default_model: "", providers: [] },
  };
  let gatewayProc: ReturnType<typeof spawn> | undefined;
  let grandchildPid: number | undefined;
  try {
    await writeFile(configPath, JSON.stringify(config));
    // Spawn with `detached: false` so the gateway is NOT its own PGID leader, simulating a foreground/non-leader gateway.
    gatewayProc = spawn(
      process.execPath,
      [
        "-e",
        `const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(childPidPath)}, String(child.pid));
setInterval(() => {}, 1000);`,
      ],
      { detached: false, stdio: "ignore" },
    );
    await new Promise<void>((res) => gatewayProc!.once("spawn", () => res()));
    await expect
      .poll(async () => Number((await readFile(childPidPath, "utf8").catch(() => "")).trim()), { timeout: 5000 })
      .toBeGreaterThan(0);
    grandchildPid = Number((await readFile(childPidPath, "utf8")).trim());
    const gwBirth = await processBirth(gatewayProc.pid!);
    expect(gwBirth).toBeTruthy();

    await writeFile(
      stateFile,
      JSON.stringify({
        pid: gatewayProc.pid,
        config_path: configPath,
        process_start: gwBirth,
        ready: true,
      }),
    );

    const result = await manageGateway(configPath, config, "stop");
    expect(result).toMatchObject({ text: "STOPPED", success: true });
    await expect(readFile(stateFile)).rejects.toMatchObject({ code: "ENOENT" });
    await expect
      .poll(
        () => {
          try {
            process.kill(gatewayProc!.pid!, 0);
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 5000 },
      )
      .toBe(false);
    await expect
      .poll(
        () => {
          try {
            process.kill(grandchildPid!, 0);
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 5000 },
      )
      .toBe(false);
  } finally {
    if (grandchildPid) {
      try { process.kill(grandchildPid, "SIGKILL"); } catch {}
    }
    if (gatewayProc?.pid) {
      try { process.kill(gatewayProc.pid, "SIGKILL"); } catch {}
    }
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);

it("preserves private and Tailscale SEARXNG_URL hostnames in NO_PROXY under Desktop-managed broker mode", () => {
  expect(isLocalOrPrivateHostname("100.88.34.122")).toBe(true);
  expect(isLocalOrPrivateHostname("192.168.1.50")).toBe(true);
  expect(isLocalOrPrivateHostname("10.0.0.2")).toBe(true);
  expect(isLocalOrPrivateHostname("172.20.1.5")).toBe(true);
  expect(isLocalOrPrivateHostname("[::ffff:6458:227a]")).toBe(true);
  expect(isLocalOrPrivateHostname("[::ffff:808:808]")).toBe(false);
  expect(isLocalOrPrivateHostname("search.example.com")).toBe(false);
  expect(mergeNoProxyWithPrivateSearxng("localhost,127.0.0.1,::1,[::1]", "http://127.0.0.1:8888")).toBe(
    "localhost,127.0.0.1,::1,[::1]",
  );
  expect(mergeNoProxyWithPrivateSearxng("localhost,127.0.0.1,::1,[::1]", "http://[fd7a:115c:a1e0::1]:8888")).toBe(
    "localhost,127.0.0.1,::1,[::1],fd7a:115c:a1e0::1,[fd7a:115c:a1e0::1]",
  );
  expect(mergeNoProxyWithPrivateSearxng("localhost,127.0.0.1,::1,[::1]", "https://search.example.com")).toBe(
    "localhost,127.0.0.1,::1,[::1]",
  );

  const keys = [
    "CREWDEN_DESKTOP_MANAGED",
    "CREWDEN_DESKTOP_PROXY_BROKER_URL",
    "NODE_USE_ENV_PROXY",
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
    "SEARXNG_URL",
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.CREWDEN_DESKTOP_MANAGED = "1";
    process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL = "http://127.0.0.1:18080";
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
    delete process.env.SEARXNG_URL;

    applyGatewayEnvironment({
      node: { node_id: "air", user_id: "owner", workspace_base: "/tmp" },
      im_service: { url: "https://im.example.com", token: "tok" },
      agents: [],
      llm: { default_model: "", providers: [] },
      gateway: {
        environment: {
          SEARXNG_URL: "http://100.88.34.122:8888",
        },
      },
    });
    expect(process.env.NO_PROXY).toBe("localhost,127.0.0.1,::1,[::1],100.88.34.122");
    expect(process.env.no_proxy).toBe("localhost,127.0.0.1,::1,[::1],100.88.34.122");

    // Non-Desktop mode: empty uppercase NO_PROXY="" must NOT wipe existing lowercase no_proxy.
    delete process.env.CREWDEN_DESKTOP_MANAGED;
    delete process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL;
    process.env.NO_PROXY = "";
    process.env.no_proxy = "localhost,.corp";
    applyGatewayEnvironment({
      node: { node_id: "air", user_id: "owner", workspace_base: "/tmp" },
      im_service: { url: "https://im.example.com", token: "tok" },
      agents: [],
      llm: { default_model: "", providers: [] },
      gateway: {
        environment: {
          SEARXNG_URL: "http://100.88.34.122:8888",
        },
      },
    });
    expect(process.env.NO_PROXY).toBe("localhost,.corp,100.88.34.122");
    expect(process.env.no_proxy).toBe("localhost,.corp,100.88.34.122");
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
