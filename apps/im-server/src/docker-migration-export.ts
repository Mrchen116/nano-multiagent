import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import bcrypt from "bcryptjs";
import { classifyOriginSecurity } from "@nano/product-contracts";
import { openDatabase } from "./db.js";
import {
  cleanupStaleStagingDirs,
  preparePrivateStagingDir,
  writeTarGzArchive,
  type ArchivePlatformOps,
} from "./docker-migration-archive.js";
import { humanUserSql, isReservedUsername } from "./identity.js";

export { NON_NTFS_SECURITY_NOTICE, type ArchivePlatformOps } from "./docker-migration-archive.js";

export class DockerMigrationExportError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ExportDockerMigrationInput {
  sourceDbPath: string;
  outputDir: string;
  adminUsername: string;
  adminPassword: string;
  publicUrl: string;
  /** Optional fault-injection / inspection hook used by unit tests before archiving starts. */
  onBeforeArchive?: (ctx: { stagingDir: string }) => Promise<void> | void;
  /** Optional low-level platform hooks used by unit tests to simulate Windows/POSIX filesystem tiers. */
  platformOps?: ArchivePlatformOps;
}

export interface ExportDockerMigrationResult {
  ok: true;
  archive_path: string;
  file_name: string;
  size_bytes: number;
  admin_username: string;
  public_url: string;
  storage_acl_protected?: boolean;
  security_notice?: string;
}

const EPHEMERAL_TABLES_TO_CLEAR = [
  "solo_pairing_codes",
  "solo_team_hosting",
  "auth_ws_tickets",
  "auth_sessions",
  "auth_password_reset_links",
  "auth_oauth_states",
  "auth_oauth_exchanges",
  "auth_email_codes",
  "bind_requests",
  "node_binding_operations",
  "work_sync_parts",
  "work_sync_uploads",
] as const;

const MEDIA_DIRECTORIES = ["uploads", "message-images", "user-avatars"] as const;

function mapExportError(error: unknown): Error {
  if (error instanceof DockerMigrationExportError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const text = error instanceof Error ? error.message : String(error);
  if (
    code === "ENOSPC" ||
    /ENOSPC|database or disk is full|no space left on device/i.test(text)
  ) {
    return new DockerMigrationExportError(
      507,
      "disk_space_exhausted",
      "磁盘剩余空间不足，无法导出迁移包，请清理磁盘后重试",
    );
  }
  return error instanceof Error ? error : new Error(text);
}

function validateAdminUsername(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (
    !trimmed ||
    trimmed.length > 64 ||
    [...trimmed].length > 64 ||
    /[\s\u0000-\u001f\u007f]/.test(trimmed) ||
    isReservedUsername(trimmed)
  ) {
    throw new DockerMigrationExportError(
      400,
      "invalid_admin_username",
      "请输入 1-64 个字符的有效管理员用户名（不能包含空白字符或使用系统保留名称）",
    );
  }
  return trimmed;
}

function validateAdminPassword(raw: string): string {
  const password = raw ?? "";
  if ([...password].length < 8 || Buffer.byteLength(password, "utf8") > 72) {
    throw new DockerMigrationExportError(
      400,
      "invalid_admin_password",
      "管理员密码长度须不少于 8 位且不超过 72 个 UTF-8 字节",
    );
  }
  return password;
}

function validatePublicUrl(raw: string): { origin: string; hostPort: string; isPrivateHttp: boolean } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed.includes("*") || /['"\\\s`$]/.test(trimmed)) {
    throw new DockerMigrationExportError(
      400,
      "invalid_public_url",
      "请输入有效的服务器访问地址（如 https://im.your-team.com 或 http://192.168.1.100:8011）",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DockerMigrationExportError(
      400,
      "invalid_public_url",
      "服务器访问地址格式无效，请填写以 http:// 或 https:// 开头的完整地址",
    );
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.origin === "null" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    throw new DockerMigrationExportError(
      400,
      "invalid_public_url",
      "服务器访问地址不能包含子路径、查询参数、片段或内嵌账号密码",
    );
  }
  const sec = classifyOriginSecurity(parsed.origin);
  return {
    origin: parsed.origin,
    hostPort: parsed.port || "8011",
    isPrivateHttp: sec.kind === "private_http",
  };
}

function formatArchiveTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

async function copyMediaDirectory(srcDir: string, dstDir: string): Promise<void> {
  await mkdir(dstDir, { recursive: true, mode: 0o700 });
  await chmod(dstDir, 0o700).catch(() => {});
  let entries;
  try {
    entries = await readdir(srcDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name.endsWith(".tmp")) continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    const info = await lstat(srcPath);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      await copyMediaDirectory(srcPath, dstPath);
    } else if (info.isFile()) {
      await pipeline(
        createReadStream(srcPath),
        createWriteStream(dstPath, { mode: 0o600 }),
      );
      await chmod(dstPath, 0o600).catch(() => {});
    }
  }
}

async function migrationImage(): Promise<string> {
  // Resolve alongside the active app, including when it was hot-switched after installation.
  const metadata = new URL("../../../.nano-release.json", import.meta.url);
  const image = existsSync(metadata) ? JSON.parse(await readFile(metadata, "utf8")).im_image : null;
  return image
    ? `\${CREWDEN_IM_IMAGE:-${image}}`
    : "${CREWDEN_IM_IMAGE:?Set CREWDEN_IM_IMAGE to the matching IM image}";
}

function renderDockerComposeYaml(params: {
  image: string;
  publicUrl: string;
  hostPort: string;
  isPrivateHttp: boolean;
}): string {
  const allowPrivateDefault = params.isPrivateHttp ? "1" : "0";
  return [
    "services:",
    "  crewden-im-init:",
    `    image: ${params.image}`,
    '    user: "0:0"',
    '    restart: "no"',
    '    entrypoint: ["/bin/sh", "-ec"]',
    "    command:",
    '      - "if [ ! -f /data/im_service.sqlite3 ]; then cp -a /seed/. /data/; fi && chown -R 1000:1000 /data && chmod -R u+rwX,go-rwx /data && chmod 700 /data && chmod 600 /data/im_service.sqlite3 /data/.im_jwt_secret"',
    "    volumes:",
    "      - ./seed-data:/seed:ro",
    "      - crewden-data:/data",
    "",
    "  crewden-im:",
    `    image: ${params.image}`,
    "    depends_on:",
    "      crewden-im-init:",
    "        condition: service_completed_successfully",
    "    restart: unless-stopped",
    "    ports:",
    `      - "\${IM_PORT:-${params.hostPort}}:8011"`,
    "    environment:",
    "      IM_HOST: 0.0.0.0",
    '      IM_PORT: "8011"',
    "      IM_DB_PATH: /data/im_service.sqlite3",
    "      IM_UPLOAD_DIR: /data/uploads",
    `      IM_PUBLIC_URL: "\${IM_PUBLIC_URL:-${params.publicUrl}}"`,
    `      IM_ALLOW_PRIVATE_HTTP: "\${IM_ALLOW_PRIVATE_HTTP:-${allowPrivateDefault}}"`,
    '      IM_USAGE_RECEIVER_URL: "${IM_USAGE_RECEIVER_URL:-}"',
    '      IM_USAGE_CHANNEL: "${IM_USAGE_CHANNEL:-}"',
    '      IM_USAGE_TOKEN: "${IM_USAGE_TOKEN:-}"',
    '      IM_USAGE_ALLOW_PRIVATE_HTTP: "${IM_USAGE_ALLOW_PRIVATE_HTTP:-0}"',
    '      IM_USAGE_ACCEPT_TOKEN: "${IM_USAGE_ACCEPT_TOKEN:-}"',
    '      IM_TRUSTED_PROXY: "${IM_TRUSTED_PROXY:-}"',
    '      IM_SHARED_EGRESS_IPS: "${IM_SHARED_EGRESS_IPS:-}"',
    "    volumes:",
    "      - crewden-data:/data",
    "",
    "volumes:",
    "  crewden-data: {}",
    "",
  ].join("\n");
}

function renderMigrationReadme(params: {
  fileName: string;
  adminUsername: string;
  publicUrl: string;
  hostPort: string;
}): string {
  return [
    "Crewden 本机团队 -> 7×24 Docker 团队服一键迁移指南",
    "====================================================",
    "",
    `归档文件：${params.fileName}`,
    `管理员账号：${params.adminUsername}（密码为您导出时设置的管理员密码，本文件不保存明文密码）`,
    `服务访问地址（IM_PUBLIC_URL）：${params.publicUrl}`,
    `容器映射端口（IM_PORT）：${params.hostPort} -> 8011`,
    "",
    "一、在目标服务器 / NAS 上启动服务",
    "--------------------------------",
    "1. 将归档包上传至已安装 Docker 与 Docker Compose 插件的 Linux 服务器或 NAS。",
    "   官方发行包已固定镜像。如需使用自建镜像或打包时未绑定镜像，请先在服务器执行 export CREWDEN_IM_IMAGE=对应镜像地址。",
    "2. 解压并后台启动（内置 crewden-im-init 会自动将种子数据安全导入命名卷并适配容器非 root UID 1000 权限）：",
    "",
    `   tar -xzf ${params.fileName}`,
    "   cd crewden-im-migration",
    "   docker compose up -d",
    "",
    "3. 验证服务健康状态：",
    "",
    `   curl -fsS http://127.0.0.1:${params.hostPort}/health`,
    "",
    "4. 若使用域名反向代理（Nginx / Caddy / Cloudflare Tunnel），请将 HTTPS 流量反代至容器映射端口，并保持浏览器访问地址与 IM_PUBLIC_URL 完全一致。",
    "",
    "二、迁移范围与桌面端衔接说明",
    "----------------------------",
    "- 已 100% 完整保留：全部历史聊天记录、聊天图片与文件附件、自定义头像、已邀请同事账号及历史助手档案归属。",
    "- 节点与数字员工衔接：原本机节点上的本机团队数据库未做任何修改，在新团队服中历史节点初始标记为离线（offline），两边互不干扰。",
    "  在 Crewden Desktop 左上角团队切换器点击「加入团队」输入上方服务访问地址并以管理员账号登录后：",
    "  1) 连接当前本机节点（或新服务器上的节点）作为团队执行节点；",
    "  2) 点击「一键复用本机团队模型服务」与「从本机团队导入助手」，无需重填 API Key 即可秒级就绪模型与普通数字员工（迁移包已保留助手档案与私人对话；模型凭据和运行工作区仍在原电脑，不随迁移包复制）。",
    "",
    "三、安全提醒",
    "------------",
    "- seed-data/ 内包含完整历史聊天数据库与全新生成的会话签名密钥（.im_jwt_secret），请勿公开分享本归档包。",
    "- 确认新团队服务器启动并登录验证正常后，建议及时删除本机与服务器临时目录中的 .tar.gz 归档包及解压后的 seed-data/ 目录（线上运行数据已持久化在 Docker 命名卷 crewden-data 中）。",
    "",
  ].join("\n");
}

/** Create an online read-only snapshot of a Desktop Solo SQLite database and package a non-root UID 1000 Docker Compose bundle. */
export async function exportDockerMigrationArchive(
  input: ExportDockerMigrationInput,
): Promise<ExportDockerMigrationResult> {
  let stagingDir: string | undefined;
  let cleanupParentDir: string | undefined;
  try {
    const rawSourceDb = (input.sourceDbPath ?? "").trim();
    if (!rawSourceDb) {
      throw new DockerMigrationExportError(400, "invalid_source_db", "未指定本机团队数据库路径");
    }
    const resolvedSourceDb = resolve(rawSourceDb);
    if (!existsSync(resolvedSourceDb)) {
      throw new DockerMigrationExportError(
        404,
        "solo_db_not_found",
        "未找到本机本机团队数据库，请先进入本机团队完成初始化",
      );
    }

    const rawOutputDir = (input.outputDir ?? "").trim();
    if (!rawOutputDir) {
      throw new DockerMigrationExportError(400, "invalid_output_dir", "未指定迁移包导出目录");
    }
    const resolvedOutputDir = resolve(rawOutputDir);
    await mkdir(resolvedOutputDir, { recursive: true, mode: 0o700 });
    // Sweep any legacy `.staging-*` directories left behind by older versions inside `outputDir`.
    await cleanupStaleStagingDirs(resolvedOutputDir);

    const adminUsername = validateAdminUsername(input.adminUsername);
    const adminPassword = validateAdminPassword(input.adminPassword);
    const { origin: publicUrl, hostPort, isPrivateHttp } = validatePublicUrl(input.publicUrl);

    const sourceDataDir = dirname(resolvedSourceDb);
    const prepared = await preparePrivateStagingDir({
      sourceDbDir: sourceDataDir,
      resolvedOutputDir,
      ops: input.platformOps,
    });
    stagingDir = prepared.stagingDir;
    cleanupParentDir = prepared.cleanupParentDir;

    const bundleRoot = join(stagingDir, "crewden-im-migration");
    const seedDataDir = join(bundleRoot, "seed-data");
    await mkdir(seedDataDir, { recursive: true, mode: 0o700 });
    const copiedDbPath = join(seedDataDir, "im_service.sqlite3");

    let ownerRow: { id: string; owner_id: string; username: string } | undefined;
    const sourceDb = new DatabaseSync(resolvedSourceDb, { readOnly: true });
    try {
      sourceDb.exec("PRAGMA busy_timeout = 5000;");
      const hasCompanyInit = Boolean(
        sourceDb
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'company_initialization'")
          .get(),
      );
      const initRow = hasCompanyInit
        ? (sourceDb
            .prepare("SELECT admin_id FROM company_initialization WHERE singleton = 1")
            .get() as { admin_id?: string } | undefined)
        : undefined;
      ownerRow = initRow?.admin_id
        ? (sourceDb
            .prepare("SELECT id, owner_id, username FROM users WHERE id = ?")
            .get(initRow.admin_id) as { id: string; owner_id: string; username: string } | undefined)
        : (sourceDb
            .prepare(
              `SELECT u.id, u.owner_id, u.username FROM users u WHERE ${humanUserSql("u")} ORDER BY u.created_at ASC, u.rowid ASC LIMIT 1`,
            )
            .get() as { id: string; owner_id: string; username: string } | undefined);

      if (!ownerRow) {
        throw new DockerMigrationExportError(
          409,
          "solo_owner_not_found",
          "本机团队尚未完成房主账号初始化，无法导出迁移包",
        );
      }

      const duplicateUser = sourceDb
        .prepare("SELECT 1 FROM users WHERE id != ? AND lower(username) = lower(?) LIMIT 1")
        .get(ownerRow.id, adminUsername);
      if (duplicateUser) {
        throw new DockerMigrationExportError(
          409,
          "username_already_taken",
          "该管理员用户名已被团队内其他成员占用，请换一个用户名",
        );
      }

      const escapedTarget = copiedDbPath.replace(/'/g, "''");
      sourceDb.exec(`VACUUM INTO '${escapedTarget}'`);
    } finally {
      sourceDb.close();
    }

    const passwordHash = await bcrypt.hash(adminPassword, 12);
    const copiedDb = openDatabase(copiedDbPath, { soloMode: true });
    try {
      copiedDb.exec("BEGIN IMMEDIATE");
      try {
        copiedDb
          .prepare("UPDATE users SET username = ?, password_hash = ? WHERE id = ?")
          .run(adminUsername, passwordHash, ownerRow.id);

        const existingTables = new Set(
          (
            copiedDb
              .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
              .all() as Array<{ name: string }>
          ).map((row) => row.name),
        );
        for (const table of EPHEMERAL_TABLES_TO_CLEAR) {
          if (existingTables.has(table)) {
            copiedDb.exec(`DELETE FROM ${table}`);
          }
        }
        if (existingTables.has("nodes")) {
          copiedDb.exec("UPDATE nodes SET status = 'offline'");
        }

        copiedDb.exec("COMMIT");
      } catch (txError) {
        copiedDb.exec("ROLLBACK");
        throw txError;
      }

      copiedDb.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;");
    } finally {
      copiedDb.close();
    }

    await rm(`${copiedDbPath}-wal`, { force: true });
    await rm(`${copiedDbPath}-shm`, { force: true });
    await chmod(copiedDbPath, 0o600).catch(() => {});

    const jwtSecretPath = join(seedDataDir, ".im_jwt_secret");
    await writeFile(jwtSecretPath, `${randomBytes(32).toString("hex")}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await chmod(jwtSecretPath, 0o600).catch(() => {});

    for (const mediaDir of MEDIA_DIRECTORIES) {
      await copyMediaDirectory(join(sourceDataDir, mediaDir), join(seedDataDir, mediaDir));
    }

    let fileName = `crewden-im-migration-${formatArchiveTimestamp()}-${randomBytes(4).toString("hex")}.tar.gz`;
    let archivePath = join(resolvedOutputDir, fileName);
    for (let attempt = 0; attempt < 8 && existsSync(archivePath); attempt += 1) {
      fileName = `crewden-im-migration-${formatArchiveTimestamp()}-${randomBytes(4).toString("hex")}.tar.gz`;
      archivePath = join(resolvedOutputDir, fileName);
    }

    const composePath = join(bundleRoot, "docker-compose.yml");
    await writeFile(
      composePath,
      renderDockerComposeYaml({ publicUrl, hostPort, isPrivateHttp, image: await migrationImage() }),
      { encoding: "utf8", mode: 0o600 },
    );
    await chmod(composePath, 0o600).catch(() => {});

    const readmePath = join(bundleRoot, "README-MIGRATE.txt");
    await writeFile(
      readmePath,
      renderMigrationReadme({ fileName, adminUsername, publicUrl, hostPort }),
      { encoding: "utf8", mode: 0o600 },
    );
    await chmod(readmePath, 0o600).catch(() => {});

    await input.onBeforeArchive?.({ stagingDir });
    const publishOutcome = await writeTarGzArchive(
      bundleRoot,
      "crewden-im-migration",
      prepared.archiveTempPath,
      archivePath,
      input.platformOps,
    );
    const archiveStat = await stat(archivePath);

    return {
      ok: true,
      archive_path: archivePath,
      file_name: fileName,
      size_bytes: archiveStat.size,
      admin_username: adminUsername,
      public_url: publicUrl,
      storage_acl_protected: publishOutcome.storageAclProtected,
      ...(publishOutcome.securityNotice ? { security_notice: publishOutcome.securityNotice } : {}),
    };
  } catch (error) {
    throw mapExportError(error);
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
    if (cleanupParentDir) {
      await rm(cleanupParentDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/** Read stdin JSON so `export-migration` CLI receives `admin_password` without `argv` exposure. */
export async function readExportMigrationStdin(
  stream: AsyncIterable<Buffer | string> = process.stdin,
): Promise<{ admin_username: string; admin_password: string; public_url: string }> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    throw new DockerMigrationExportError(400, "invalid_params", "缺少迁移导出参数");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DockerMigrationExportError(400, "invalid_params", "迁移导出参数 JSON 格式无效");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new DockerMigrationExportError(400, "invalid_params", "迁移导出参数格式无效");
  }
  const rec = parsed as Record<string, unknown>;
  return {
    admin_username: typeof rec.admin_username === "string" ? rec.admin_username : "",
    admin_password: typeof rec.admin_password === "string" ? rec.admin_password : "",
    public_url: typeof rec.public_url === "string" ? rec.public_url : "",
  };
}
