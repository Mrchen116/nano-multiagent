import { existsSync } from "node:fs";
import { appendFile, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureGatewayLogBaseline,
  inspectGatewayLogProgress,
  manageGateway,
  processBirth,
  waitForGatewayStartup,
  type GatewayLogBaseline,
} from "../src/lifecycle.js";
import type { NodeConfigurationFile } from "../src/configuration.js";
import * as windowsPlatform from "../src/windows-platform.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeFixtureDir(prefix: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  const configPath = join(dir, "config.yaml");
  const logPath = join(dir, "gateway.log");
  await writeFile(configPath, "node:\n  node_id: log-rotation-test\n", "utf8");
  return { dir, configPath, logPath };
}

describe("inspectGatewayLogProgress", () => {
  const base: GatewayLogBaseline = {
    size: 10_500_000n,
    dev: 1n,
    ino: 100n,
    birthtimeNs: 1_000_000n,
  };

  it("detects rotation via size shrink, inode change, device change, or birthtime change", () => {
    expect(
      inspectGatewayLogProgress(base, { ...base, size: 120n }),
    ).toEqual({ rotated: true, hasNewOutput: true, readOffset: 0 });

    expect(
      inspectGatewayLogProgress(base, { ...base, size: 0n, ino: 200n }),
    ).toEqual({ rotated: true, hasNewOutput: false, readOffset: 0 });

    expect(
      inspectGatewayLogProgress(base, { ...base, size: base.size + 50n, ino: 200n }),
    ).toEqual({ rotated: true, hasNewOutput: true, readOffset: 0 });

    expect(
      inspectGatewayLogProgress(base, { ...base, size: base.size, dev: 2n }),
    ).toEqual({ rotated: true, hasNewOutput: true, readOffset: 0 });

    expect(
      inspectGatewayLogProgress(base, { ...base, size: base.size, birthtimeNs: 2_000_000n }),
    ).toEqual({ rotated: true, hasNewOutput: true, readOffset: 0 });
  });

  it("preserves byte offset when unrotated and handles missing files safely", () => {
    expect(inspectGatewayLogProgress(null, null)).toEqual({
      rotated: false,
      hasNewOutput: false,
      readOffset: 0,
    });

    expect(inspectGatewayLogProgress(base, null)).toEqual({
      rotated: false,
      hasNewOutput: false,
      readOffset: Number(base.size),
    });

    expect(inspectGatewayLogProgress(null, { ...base, size: 64n })).toEqual({
      rotated: false,
      hasNewOutput: true,
      readOffset: 0,
    });

    expect(inspectGatewayLogProgress(base, { ...base })).toEqual({
      rotated: false,
      hasNewOutput: false,
      readOffset: Number(base.size),
    });

    expect(inspectGatewayLogProgress(base, { ...base, size: base.size + 42n })).toEqual({
      rotated: false,
      hasNewOutput: true,
      readOffset: Number(base.size),
    });
  });
});

describe("waitForGatewayStartup log rotation handling", () => {
  it("fails fast instead of timing out when a >10MB gateway.log is rotated to a small crash log", async () => {
    const { dir, configPath, logPath } = await makeFixtureDir("nano-log-rot-large-");
    // Simulate a pre-existing >10 MiB log matching GatewayHost/DesktopGatewayHost MaxLogBytes.
    await writeFile(logPath, Buffer.alloc(10 * 1024 * 1024 + 4096, 0x61));
    const logBaseline = await captureGatewayLogBaseline(logPath);
    expect(logBaseline).not.toBeNull();
    expect(logBaseline!.size).toBeGreaterThan(10n * 1024n * 1024n);

    // Simulate RotateLogIfNeeded moving gateway.log -> gateway.log.prev and child crashing with a short error.
    await rename(logPath, join(dir, "gateway.log.prev"));
    await writeFile(
      logPath,
      "Error: Cannot find module '/missing/bootstrap.js'\n    at Module._load (node:internal/modules/cjs/loader:1:1)\n",
      "utf8",
    );

    const startedAt = Date.now();
    await expect(
      waitForGatewayStartup({
        configPath,
        logPath,
        logBaseline,
        startupSeconds: 30,
        pollSeconds: 0.05,
      }),
    ).rejects.toThrow(/Gateway exited before becoming ready: Error: Cannot find module '\/missing\/bootstrap\.js'/);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  it("reads from offset 0 when a rotated log coincidentally reaches or exceeds the prior log size", async () => {
    const { dir, configPath, logPath } = await makeFixtureDir("nano-log-rot-larger-");
    const oldContent = "[info] previous session started normally and shut down cleanly\n".repeat(2);
    await writeFile(logPath, oldContent, "utf8");
    const logBaseline = await captureGatewayLogBaseline(logPath);
    expect(logBaseline).not.toBeNull();

    // Rotate to a new file whose total length exceeds oldContent, with the error strictly before oldContent.length
    // and only non-matching stack frames after oldContent.length.
    await rename(logPath, join(dir, "gateway.log.prev"));
    const errorHead = "Error: EADDRINUSE: failed to bind local gateway port\n";
    const stackTail = "    at Server.setupListenHandle (node:net:1900:16)\n".repeat(6);
    expect(Buffer.byteLength(errorHead)).toBeLessThan(Number(logBaseline!.size));
    expect(Buffer.byteLength(errorHead + stackTail)).toBeGreaterThan(Number(logBaseline!.size));
    await writeFile(logPath, errorHead + stackTail, "utf8");

    const startedAt = Date.now();
    await expect(
      waitForGatewayStartup({
        configPath,
        logPath,
        logBaseline,
        startupSeconds: 30,
        pollSeconds: 0.05,
      }),
    ).rejects.toThrow(/Gateway exited before becoming ready: Error: EADDRINUSE: failed to bind local gateway port/);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  it("does not misread historical error lines when unrotated gateway.log stays healthy", async () => {
    const { dir, configPath, logPath } = await makeFixtureDir("nano-log-unrot-healthy-");
    await writeFile(
      logPath,
      "Error: stale crash from previous launch\n[info] previous process exited\n",
      "utf8",
    );
    const logBaseline = await captureGatewayLogBaseline(logPath);

    // Append benign current-launch output before .gateway-state.json is published so the early-exit probe actually runs.
    await appendFile(logPath, "[info] current launch initializing runtime\n", "utf8");

    const hasCompiledWindowsHost =
      process.platform !== "win32" ||
      existsSync(fileURLToPath(new URL("../src/GatewayHost.exe", import.meta.url)));
    const hostSpy = hasCompiledWindowsHost
      ? undefined
      : vi.spyOn(windowsPlatform, "windowsHost").mockImplementation(async (name) => {
          if (name === "boot-filetime") return "133000000000000000";
          if (name === "birth") return "133100000000000000";
          return "";
        });

    const birth = await processBirth(process.pid);
    expect(birth).toBeTruthy();
    const timer = setTimeout(() => {
      void writeFile(
        join(dir, ".gateway-state.json"),
        JSON.stringify({
          config_path: configPath,
          pid: process.pid,
          process_start: birth,
          ready: true,
        }),
        "utf8",
      );
    }, 450);

    try {
      const state = await waitForGatewayStartup({
        configPath,
        logPath,
        logBaseline,
        startupSeconds: 10,
        pollSeconds: 0.05,
      });
      expect(state).toMatchObject({ pid: process.pid, ready: true });
    } finally {
      clearTimeout(timer);
      hostSpy?.mockRestore();
    }
  });

  it("fails fast with only the newly appended error when unrotated gateway.log has prior errors", async () => {
    const { configPath, logPath } = await makeFixtureDir("nano-log-unrot-crash-");
    await writeFile(
      logPath,
      "Error: stale crash from previous launch\n",
      "utf8",
    );
    const logBaseline = await captureGatewayLogBaseline(logPath);

    await appendFile(
      logPath,
      "[info] booting gateway\nError: ECONNREFUSED 127.0.0.1:8011\n",
      "utf8",
    );

    const startedAt = Date.now();
    await expect(
      waitForGatewayStartup({
        configPath,
        logPath,
        logBaseline,
        startupSeconds: 30,
        pollSeconds: 0.05,
      }),
    ).rejects.toSatisfy((error: Error) => {
      expect(error.message).toContain("Gateway exited before becoming ready: Error: ECONNREFUSED 127.0.0.1:8011");
      expect(error.message).not.toContain("stale crash from previous launch");
      return true;
    });
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  it("uses rotated offset 0 on startup timeout and avoids leaking stale unrotated errors on timeout", async () => {
    const { dir, configPath, logPath } = await makeFixtureDir("nano-log-timeout-rot-");
    await writeFile(logPath, Buffer.alloc(4096, 0x78));
    const rotatedBaseline = await captureGatewayLogBaseline(logPath);
    await rename(logPath, join(dir, "gateway.log.prev"));
    await writeFile(logPath, "bootstrap stalled waiting for relay handshake\n", "utf8");

    await expect(
      waitForGatewayStartup({
        configPath,
        logPath,
        logBaseline: rotatedBaseline,
        startupSeconds: 0.35,
        pollSeconds: 0.05,
      }),
    ).rejects.toThrow(/Gateway startup timed out: bootstrap stalled waiting for relay handshake/);

    // Unrotated log with historical error and no new bytes written in this launch must not surface stale error.
    const unrotated = await makeFixtureDir("nano-log-timeout-stale-");
    await writeFile(unrotated.logPath, "Error: stale crash from yesterday\n", "utf8");
    const unrotatedBaseline = await captureGatewayLogBaseline(unrotated.logPath);

    await expect(
      waitForGatewayStartup({
        configPath: unrotated.configPath,
        logPath: unrotated.logPath,
        logBaseline: unrotatedBaseline,
        startupSeconds: 0.35,
        pollSeconds: 0.05,
      }),
    ).rejects.toSatisfy((error: Error) => {
      expect(error.message).toContain("Gateway startup timed out; inspect ");
      expect(error.message).not.toContain("stale crash from yesterday");
      return true;
    });
  });

  it("reads rotated log from offset 0 when supervised child exits immediately (hasExited path)", async () => {
    const { dir, configPath, logPath } = await makeFixtureDir("nano-log-hasexited-rot-");
    await writeFile(logPath, Buffer.alloc(8192, 0x7a));
    const logBaseline = await captureGatewayLogBaseline(logPath);
    await rename(logPath, join(dir, "gateway.log.prev"));
    await writeFile(logPath, "Error: child crashed right after rotation\n", "utf8");

    await expect(
      waitForGatewayStartup({
        configPath,
        logPath,
        logBaseline,
        startupSeconds: 10,
        pollSeconds: 0.05,
        hasExited: () => true,
      }),
    ).rejects.toThrow(/Gateway exited before becoming ready: Error: child crashed right after rotation/);
  });

  it.runIf(process.platform === "win32")(
    "wires manageGateway start through logBaseline capture and fails fast after Windows host rotation",
    async () => {
      const { dir, configPath, logPath } = await makeFixtureDir("nano-manage-gw-rot-");
      await writeFile(logPath, Buffer.alloc(10 * 1024 * 1024 + 1024, 0x62));
      const config: NodeConfigurationFile = {
        node: { node_id: "rot-e2e", user_id: "owner" },
        im_service: { url: "http://127.0.0.1:9", token: "test" },
        agents: [],
        gateway: {
          autostart: false,
          startup_timeout_seconds: 30,
          poll_interval_seconds: 0.05,
        },
        llm: { default_model: "", providers: [] },
      };
      const hostSpy = vi.spyOn(windowsPlatform, "windowsHost").mockImplementation(async (name) => {
        if (name === "boot-filetime") return "133000000000000000";
        if (name === "birth") return "133100000000000000";
        if (name === "start") {
          await rename(logPath, join(dir, "gateway.log.prev"));
          await writeFile(
            logPath,
            "Error: simulated crash right after GatewayHost rotation\n",
            "utf8",
          );
          return "disabled";
        }
        return "";
      });
      try {
        const startedAt = Date.now();
        await expect(manageGateway(configPath, config, "start")).rejects.toThrow(
          /Gateway exited before becoming ready: Error: simulated crash right after GatewayHost rotation/,
        );
        expect(Date.now() - startedAt).toBeLessThan(4000);
      } finally {
        hostSpy.mockRestore();
      }
    },
  );
});
