#!/usr/bin/env node
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { randomUUID } from "node:crypto";
import {nodeUpdateHttp} from '@nano/product-contracts/im-settings-http';
import { parseArgs } from "node:util";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    origin: { type: "string" },
    "owner-id": { type: "string" },
    "log-query": { type: "string" },
    "no-logs": { type: "boolean" },
    "no-browser": { type: "boolean" },
    "no-chrome-probe": { type: "boolean" },
    "no-workers": { type: "boolean" },
    "source-root": {type: "string"},
    destination: {type: "string"},
    foreground: { type: "boolean" },
    profile: { type: "string" },
    "auto-bind": { type: "boolean" },
    "recover-device": { type: "boolean" },
    "im-service-url": { type: "string" },
    "pairing-code": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
let closeEarlyLease: (() => Promise<void>) | undefined;
const command = positionals[0] ?? "start";
const action = command === "setup" || command === "pair" ? "start" : command;
if (values.help) {
  process.stdout.write(
    "Usage: pnpm pa [setup|pair|start|stop|restart|status|bind|migrate|local-admin|browser pair|browser status|browser disconnect] [--config path] [--foreground] [--im-service-url URL] [--pairing-code CODE] [--auto-bind] [--recover-device]\n",
  );
} else
  try {
    if (action === "local-admin") {
      const {runLocalAdminCli} = await import('./local-admin-cli.js');
      const exitCode = await runLocalAdminCli(positionals.slice(1), {
        origin: values.origin ?? values["im-service-url"] ?? '', ownerId: values["owner-id"],
        configPath: values.config, logQuery: values["log-query"],
        ...(values["no-logs"] ? { includeLogs: false } : {}),
        ...(values["no-browser"] ? { includeBrowser: false } : {}),
        ...(values["no-chrome-probe"] ? { probeChrome: false } : {}),
        ...(values["no-workers"] ? { includeWorkers: false } : {}),
      });
      await new Promise<void>(done => process.stdout.write('', () => done()));
      process.exit(exitCode);
    }
    if (action === 'migrate') {
      if(!values['source-root']||!values.destination)throw new Error('Usage: pnpm pa migrate --source-root <old-owner-root> --destination <new-empty-directory>');
      const {migrateNode}=await import('./migration.js');
      const report=await migrateNode(values['source-root'],values.destination);
      process.stdout.write(JSON.stringify({nodeId:report.nodeId,counts:report.counts,blockers:report.blockers,readyForCutover:report.readyForCutover})+'\n');
      process.exit(report.blockers.length?2:0);
    }
    const {windowsHost} = await import("./windows-platform.js");
    const {NodeConfiguration} = await import("./configuration.js");
    const {manageGateway, applyGatewayEnvironment, browserPairingFile} = await import("./lifecycle.js");
    if (action === "browser") {
      const config = await NodeConfiguration.read(resolve(values.config ?? join(homedir(), ".nanoassistant/config.yaml")));
      if (!config.value.node.user_id) throw new Error("Bind this node before pairing a browser.");
      const {browserCommand} = await import("./browser-pairing.js");
      const result = await browserCommand(positionals[1] ?? "status", browserPairingFile(config.path, config.value.node), values.profile ?? "Default");
      process.stdout.write(JSON.stringify(result) + "\n");
      process.exit(0);
    }
    if (!["start", "stop", "restart", "status", "bind", "autostart-on", "autostart-off", "autostart-status"].includes(action))
      throw new Error("Unknown personal-assistant command: " + action);
    if (command === "setup" && !values["im-service-url"])
      throw new Error("setup requires --im-service-url <your Crewden IM address>");
    if (command === "pair") {
      if (!values["im-service-url"]?.trim())
        throw new Error("pair requires --im-service-url <your Crewden IM address>");
      if (!values["pairing-code"]?.trim())
        throw new Error("pair requires --pairing-code <one-time pairing code>");
    }
    const config = await (async () => {
      if (command === "setup") {
        const { bootstrapNode } = await import("./bootstrap.js");
        return bootstrapNode(values["im-service-url"]!, values.config);
      }
      if (command === "pair") {
        const { existsSync } = await import("node:fs");
        const { connectionConfigPathForOrigin } = await import("./local-connection.js");
        const resolvedConfigPath = connectionConfigPathForOrigin(values["im-service-url"]!, values.config);
        if (!existsSync(resolvedConfigPath)) {
          const { bootstrapNode } = await import("./bootstrap.js");
          return bootstrapNode(values["im-service-url"]!, resolvedConfigPath);
        }
        return NodeConfiguration.read(resolvedConfigPath);
      }
      return NodeConfiguration.read(resolve(values.config ?? join(homedir(), ".nanoassistant/config.yaml")));
    })();
    if (config.value.im_service.lan_im_id) {
      const {applyLanRoute} = await import('./lan-identity.js');
      applyLanRoute(config.value.im_service.url);
    }
    const configPath = config.path;
    const reconnect = process.platform === "win32" && command === "setup" && !!config.value.node.user_id && !!config.value.im_service.token;
    const returnToSetup = async () => {
      if (!reconnect) return;
      const url = new URL("/onboarding", config.value.im_service.url);
      url.searchParams.set("node", config.value.node.node_id);
      await windowsHost("open-browser", {url:url.href});
    };
    if (command === "setup") {
      process.stdout.write(`Crewden connection: ${config.value.im_service.url}\nConfiguration: ${configPath}\n`);
      let current = await manageGateway(configPath, config.value, "status");
      if (reconnect && !current.state) current = await manageGateway(configPath, config.value, "start");
      if (current.state?.ready) {
        const {loadNodeRelease, resolveManagedSetupAction} = await import("./release.js");
        const {nodeUpdateTerminal} = await import("@nano/product-contracts/node-update");
        const target = await loadNodeRelease();
        const transition = resolveManagedSetupAction(current.state.release, target);
        if (target.kind === 'source' || transition === 'already_connected') {
          await returnToSetup();
          process.stdout.write("Your computer is already connected. Continue in the Crewden webpage.\n");
          process.exit(0);
        }
        if (transition === 'source_error') throw new Error('This computer runs a source checkout. Update it using its original deployment method.');
        if (transition === 'switch_unix_mode') {
          process.stdout.write('Switching Unix background node packaging mode while preserving your configuration and binding.\n');
          await manageGateway(configPath, config.value, 'stop');
        } else if (transition === 'request_update') {
          const request = nodeUpdateHttp.report.request({body:{node_id: config.value.node.node_id, action: 'request_install', request_id: randomUUID(), version: target.version, sha256: target.sha256}});
          const {verifyLanIdentity} = await import('./lan-identity.js');
          await verifyLanIdentity(config.value.im_service);
          const response = await fetchImHttp(new URL(request.path, config.value.im_service.url), {
            ...request.init, ...(config.value.im_service.lan_im_id ? {redirect:'error'} : {}), headers: {...request.init.headers, Authorization: `Bearer ${config.value.im_service.token}`},
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) throw new Error('The selected installation version is no longer available. Run the installation command again.');
          const report = request.decode(await response.json());
          process.stdout.write('Update requested. Existing work will finish before the computer switches. You can follow or cancel it in Crewden.\n');
          // The detached worker owns liveness; this CLI must not keep a crashed worker alive in IM.
          if (nodeUpdateTerminal(report.operation.state) && report.operation.state !== 'succeeded')
            throw new Error(`Update finished: ${report.operation.state}. Open Crewden for recovery instructions.`);
          await returnToSetup();
          process.exit(0);
        } else {
          process.stdout.write('Enabling safe updates for this older installation. Existing tasks must be finished before running this command. Preserving your configuration and workspace.\n');
          await manageGateway(configPath, config.value, 'stop');
        }
      }
    }
    if (["start", "restart"].includes(action)) {
      config.validateNodeSettings();
      for (const agent of config.value.agents) config.runtime(agent, { allowUnsupportedReasoningEffort: true });
    }
    if (values["im-service-url"]) {
      config.value.im_service.url =
        command === "pair" ? new URL(values["im-service-url"]).origin : values["im-service-url"];
    }
    if (
      command === "pair" ||
      action === "bind" ||
      values["recover-device"] ||
      (["start", "restart"].includes(action) &&
        (!config.value.node.user_id || !config.value.im_service.token))
    ) {
      if ((await manageGateway(configPath, config.value, "status")).state) {
        if (command === "pair") {
          await manageGateway(configPath, config.value, "stop");
        } else {
          throw new Error("Stop this node before device binding");
        }
      }
      const abort = new AbortController();
      process.once("SIGINT", () => abort.abort());
      const {bindDevice} = await import("./device-binding.js");
      const result = await bindDevice(config, {
        auto:
          values["auto-bind"] || process.env.NANO_MULTIAGENT_AUTO_BIND === "1",
        pairingCode: values["pairing-code"]?.trim() || undefined,
        recover: values["recover-device"],
        signal: abort.signal,
        report: (text) => process.stdout.write(text + "\n"),
        open: async (url) => {
          if (process.platform === "win32") {
            await windowsHost("open-browser", {url});
            return;
          }
          const child = spawn(
            process.platform === "darwin" ? "open" : "xdg-open",
            [url],
            { stdio: "ignore" },
          );
          child.on("error", () => {});
          child.unref();
        },
        confirm: async (text) => {
          if (process.platform === "win32") return await windowsHost("confirm-transfer", {message:text}) === "yes";
          const terminal = createInterface({
            input: process.stdin,
            output: process.stdout,
          });
          try {
            return (await terminal.question(text)).trim() === "yes";
          } finally {
            terminal.close();
          }
        },
      });
      process.stdout.write(`Device bound: ${result.nodeId}\n`);
      if (action === "bind") process.exit(0);
    }
    if (values.foreground) {
      if (action !== "start")
        throw new Error("--foreground only applies to start");
      process.argv = [
        process.execPath,
        process.argv[1]!,
        "--config",
        configPath,
        ...(values["im-service-url"]
          ? ["--im-service-url", config.value.im_service.url]
          : []),
      ];
      if (process.env.CREWDEN_SUPERVISED_GATEWAY === "1") {
        // Binding and recovery must finish their occupancy check before this worker claims the configuration.
        closeEarlyLease = (await import("./foreground-lease.js")).lifecycle.close;
      }
      await import("./main.js");
    } else {
      applyGatewayEnvironment(config.value);
      const args = values["im-service-url"]
        ? ["--im-service-url", config.value.im_service.url]
        : [];
      const result = await manageGateway(
        configPath,
        config.value,
        action as "start" | "stop" | "restart" | "status",
        args,
      );
      process.stdout.write(result.text + "\n");
      if (!result.success) process.exitCode = 1;
    }
  } catch (error) {
    await closeEarlyLease?.();
    process.stderr.write(
      (error instanceof Error ? error.message : String(error)) + "\n",
    );
    process.exitCode = 1;
  }
