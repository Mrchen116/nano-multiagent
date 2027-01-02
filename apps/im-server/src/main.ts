import { createInterface } from 'node:readline';
import { parseArgs } from "node:util";
import { createServer, defaultLoopbackPublicUrl, resolveSecret } from "./server.js";
import { openDatabase } from "./db.js";
import { createIdentity } from "./identity.js";
import { formatStartupError } from "./startup-error.js";
import {
  DockerMigrationExportError,
  exportDockerMigrationArchive,
  readExportMigrationStdin,
} from "./docker-migration-export.js";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    host: { type: "string" },
    port: { type: "string" },
    db: { type: "string" },
    "db-path": { type: "string" },
    "source-db": { type: "string" },
    "output-dir": { type: "string" },
    username: { type: "string" },
    email: { type: "string" },
    password: { type: "string" },
    "display-name": { type: "string" },
    "team-name": { type: "string" },
    locale: { type: "string" },
    "public-url": { type: "string" },
    "node-id": { type: "string" },
    "public-key": { type: "string" },
    "key-id": { type: "string" },
  },
});
async function main() {
  const command = positionals[0] ?? "serve";
  if (command === "export-migration" || command === "export_migration") {
    try {
      const stdinInput = await readExportMigrationStdin();
      const sourceDbPath =
        values["source-db"] ?? values.db ?? values["db-path"] ?? process.env.IM_DB_PATH ?? "";
      const outputDir = values["output-dir"] ?? "";
      const exported = await exportDockerMigrationArchive({
        sourceDbPath,
        outputDir,
        adminUsername: stdinInput.admin_username,
        adminPassword: stdinInput.admin_password,
        publicUrl: stdinInput.public_url,
      });
      process.stdout.write(`${JSON.stringify(exported)}\n`);
    } catch (error) {
      const failure =
        error instanceof DockerMigrationExportError
          ? {
              ok: false as const,
              status: error.status,
              error_code: error.errorCode,
              message: error.message,
            }
          : {
              ok: false as const,
              status: 500,
              error_code: "export_failed",
              message: error instanceof Error ? error.message : String(error),
            };
      const line = `${JSON.stringify(failure)}\n`;
      process.stdout.write(line);
      process.stderr.write(line);
      process.exitCode = 2;
    }
    return;
  }
  if (["init-admin", "init_admin", "enroll-device", "enroll_device", "create-reset-link", "create_reset_link"].includes(command)) {
    const dbPath = values.db ?? values["db-path"] ?? process.env.IM_DB_PATH ?? "data/im_service.sqlite3";
    const db = openDatabase(dbPath);
    try {
      const identity = createIdentity(db, resolveSecret(dbPath));
      if (command === "init-admin" || command === "init_admin") {
        if (!values.username || !values.password || !values["display-name"])
          throw Error("--username, --password and --display-name required");
        const pair = await identity.setupInitialAdmin({
          username: values.username, password: values.password, displayName: values['display-name'],
          locale: values.locale ?? 'en', teamName: values['team-name'],
        });
        console.log(`init_admin: created user ${pair.user.id} (owner_id=${pair.user.owner_id})`);
      } else if (command === "create-reset-link" || command === "create_reset_link") {
        const identifier = values.username ?? values.email;
        if (!identifier) throw Error("--username or --email required");
        const publicUrl = values["public-url"] ?? process.env.IM_PUBLIC_URL ?? "http://127.0.0.1:8011";
        const link = identity.createPasswordResetLinkByIdentifier(identifier, "local_operator", publicUrl);
        console.log(`reset_link (${link.username}, expires ${link.expires_at}): ${link.reset_url}`);
      } else {
        if (!values["node-id"] || !values["public-key"] || !values["key-id"])
          throw Error("--node-id, --public-key and --key-id required");
        identity.enrollDevice(values["node-id"], values["public-key"], values["key-id"]);
        console.log("Device public key enrolled. Run Gateway --recover-device locally.");
      }
    } finally {
      db.close();
    }
    return;
  }
  if (command === "public-server" || command === "public_server") {
    if (!process.env.IM_PUBLIC_URL?.startsWith("https://"))
      throw Error("IM_PUBLIC_URL must name the public HTTPS origin");
    process.env.IM_PUBLIC_MODE = "1";
    process.env.IM_TRUSTED_PROXY = "127.0.0.1";
  } else if (command !== "serve") throw Error("unknown command");
  const port = Number(values.port ?? process.env.IM_PORT ?? 8011);
  const listenHost = command.startsWith("public")
    ? "127.0.0.1"
    : (values.host ?? process.env.IM_HOST ?? "127.0.0.1");
  if (process.env.IM_SOLO_MODE === "1") {
    if (command !== "serve") {
      throw Error("IM_SOLO_MODE only supports the serve command");
    }
    if (
      process.env.IM_SOLO_ALLOW_LAN !== "1" &&
      listenHost !== "127.0.0.1" &&
      listenHost !== "::1" &&
      listenHost !== "localhost"
    ) {
      throw Error(`IM_SOLO_MODE refuses to listen on non-loopback host: ${listenHost}`);
    }
  }
  const defaultPublicUrl =
    command === "serve" && process.env.IM_PUBLIC_URL === undefined
      ? defaultLoopbackPublicUrl(listenHost, port)
      : undefined;
  const app = await createServer({
    dbPath: values.db ?? values["db-path"],
    ...(defaultPublicUrl ? { publicUrl: defaultPublicUrl } : {}),
  });
  await app.listen({
    host: listenHost,
    port,
  });
  console.log(
    `IM listening on ${app.server.address() && typeof app.server.address() === "object" ? (app.server.address() as any).port : ""}`,
  );
  let shuttingDown = false;
  const gracefulShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.server.closeIdleConnections?.();
    setTimeout(() => {
      app.server.closeAllConnections?.();
    }, 400).unref();
    void app.close().then(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, gracefulShutdown);
  }
  if (process.env.IM_SOLO_MODE === "1" && process.env.IM_SOLO_WATCH_STDIN_EOF === "1") {
    // A managed desktop can withdraw even when its preference file is read-only.
    const {usage}=app.getDecorator<import("./context.js").ImContext>("im");
    const input=createInterface({input:process.stdin});
    let retry:ReturnType<typeof setTimeout>|undefined;
    let revision=0;
    input.on('line',line=>{
      const id=/^usage:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(line)?.[1];
      const current=++revision;
      clearTimeout(retry);
      const sync=()=>void usage?.setDesktop(id).catch(()=>{
        if(revision===current)retry=setTimeout(sync,5000).unref();
      });
      sync();
    });
    // EOF means normal host shutdown. The next host must explicitly confirm or revoke.
    process.stdin.once('end',()=>{revision++;clearTimeout(retry);});
    process.stdin.once("end", gracefulShutdown);
    process.stdin.once("close", gracefulShutdown);
  }
}
main().catch((error: unknown) => {
  console.error(formatStartupError(error));
  process.exitCode = 1;
});
