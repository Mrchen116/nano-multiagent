import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import bcrypt from "bcryptjs";
import { classifyOriginSecurity } from "@nano/product-contracts";
import { openDatabase } from "./db.js";
import { humanUserSql, isReservedUsername, serializeIdentityJson } from "./identity.js";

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
  /** Optional fault-injection hook used by unit tests to verify ENOSPC cleanup and error mapping. */
  onBeforeArchive?: () => Promise<void> | void;
}

export interface ExportDockerMigrationResult {
  ok: true;
  archive_path: string;
  file_name: string;
  size_bytes: number;
  admin_username: string;
  public_url: string;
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

async function cleanupStaleStagingDirs(outputDir: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(outputDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".staging-")) {
      await rm(join(outputDir, entry.name), { recursive: true, force: true });
    }
  }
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

function renderDockerComposeYaml(params: {
  publicUrl: string;
  hostPort: string;
  isPrivateHttp: boolean;
}): string {
  const allowPrivateDefault = params.isPrivateHttp ? "1" : "0";
  return [
    "services:",
    "  crewden-im-init:",
    "    image: ${CREWDEN_IM_IMAGE:-ghcr.io/mrchen116/crewden-im:latest}",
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
    "    image: ${CREWDEN_IM_IMAGE:-ghcr.io/mrchen116/crewden-im:latest}",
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
    '      IM_REGISTRATION_MODE: "${IM_REGISTRATION_MODE:-invite}"',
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
    "Crewden 个人空间 -> 7×24 Docker 团队服一键迁移指南",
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
    "- 节点与数字员工衔接：原本机节点上的个人空间数据库未做任何修改，在新团队服中历史节点初始标记为离线（offline），两边互不干扰。",
    "  在 Crewden Desktop 左上角空间切换器点击「加入团队」输入上方服务访问地址并以管理员账号登录后：",
    "  1) 连接当前本机节点（或新服务器上的节点）作为团队执行节点；",
    "  2) 点击「一键复用个人空间模型服务」与「从个人空间导入助手」，无需重填 API Key 即可秒级就绪模型与普通数字员工（个人专属助手 PA 与私人对话始终留在个人空间本地，保障隐私安全）。",
    "",
    "三、安全提醒",
    "------------",
    "- seed-data/ 内包含完整历史聊天数据库与全新生成的会话签名密钥（.im_jwt_secret），请勿公开分享本归档包。",
    "- 确认新团队服务器启动并登录验证正常后，建议及时删除本机与服务器临时目录中的 .tar.gz 归档包及解压后的 seed-data/ 目录（线上运行数据已持久化在 Docker 命名卷 crewden-data 中）。",
    "",
  ].join("\n");
}

function writeOctalField(buf: Buffer, offset: number, length: number, value: number): void {
  const digits = length - 1;
  const octal = Math.max(0, Math.floor(value)).toString(8).padStart(digits, "0");
  if (octal.length > digits) {
    throw new Error(`Tar header value ${value} overflows ${length}-byte octal field`);
  }
  buf.write(octal, offset, digits, "ascii");
  buf[offset + digits] = 0;
}

function splitUstarNameAndPrefix(entryPath: string): {
  name: string;
  prefix: string;
  needsPax: boolean;
} {
  const hasNonAscii = /[^\x20-\x7e]/.test(entryPath);
  const totalBytes = Buffer.byteLength(entryPath, "utf8");
  if (!hasNonAscii && totalBytes <= 100) {
    return { name: entryPath, prefix: "", needsPax: false };
  }
  if (!hasNonAscii && totalBytes <= 255) {
    for (let idx = entryPath.length - 1; idx > 0; idx--) {
      if (entryPath[idx] !== "/") continue;
      const prefix = entryPath.slice(0, idx);
      const name = entryPath.slice(idx + 1);
      if (
        name.length > 0 &&
        Buffer.byteLength(name, "utf8") <= 100 &&
        Buffer.byteLength(prefix, "utf8") <= 155
      ) {
        return { name, prefix, needsPax: false };
      }
    }
  }
  const asciiFallback = entryPath.replace(/[^\x20-\x7e]/g, "_");
  return {
    name: asciiFallback.slice(-100),
    prefix: "",
    needsPax: true,
  };
}

function formatPaxRecord(key: string, value: string): Buffer {
  const tail = ` ${key}=${value}\n`;
  const tailBytes = Buffer.byteLength(tail, "utf8");
  let digits = String(tailBytes + 1).length;
  while (String(tailBytes + digits).length !== digits) {
    digits = String(tailBytes + digits).length;
  }
  return Buffer.from(`${tailBytes + digits}${tail}`, "utf8");
}

function buildUstarHeader(params: {
  name: string;
  prefix?: string;
  mode: number;
  uid: number;
  gid: number;
  size: number;
  mtime: number;
  typeflag: "0" | "5" | "x";
}): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(params.name, 0, Math.min(100, Buffer.byteLength(params.name, "ascii")), "ascii");
  writeOctalField(header, 100, 8, params.mode);
  writeOctalField(header, 108, 8, params.uid);
  writeOctalField(header, 116, 8, params.gid);
  writeOctalField(header, 124, 12, params.size);
  writeOctalField(header, 136, 12, params.mtime);
  header.fill(0x20, 148, 156);
  header[156] = params.typeflag.charCodeAt(0);
  header.write("ustar", 257, 5, "ascii");
  header[262] = 0;
  header.write("00", 263, 2, "ascii");
  header.write("node", 265, 4, "ascii");
  header.write("node", 297, 4, "ascii");
  writeOctalField(header, 329, 8, 0);
  writeOctalField(header, 337, 8, 0);
  if (params.prefix) {
    header.write(params.prefix, 345, Math.min(155, Buffer.byteLength(params.prefix, "ascii")), "ascii");
  }
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i]!;
  const chkOctal = checksum.toString(8).padStart(6, "0");
  header.write(chkOctal, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

interface TarEntrySpec {
  archivePath: string;
  fsPath: string;
  isDirectory: boolean;
  mode: number;
  size: number;
}

async function collectTarEntries(
  fsDir: string,
  archivePrefix: string,
  out: TarEntrySpec[],
): Promise<void> {
  out.push({
    archivePath: `${archivePrefix}/`,
    fsPath: fsDir,
    isDirectory: true,
    mode: 0o700,
    size: 0,
  });
  const names = (await readdir(fsDir)).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const childFs = join(fsDir, name);
    const childArc = `${archivePrefix}/${name}`;
    const info = await lstat(childFs);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      await collectTarEntries(childFs, childArc, out);
    } else if (info.isFile()) {
      out.push({
        archivePath: childArc,
        fsPath: childFs,
        isDirectory: false,
        mode: 0o600,
        size: info.size,
      });
    }
  }
}

async function writeTarGzArchive(
  sourceBundleDir: string,
  bundleFolderName: string,
  destinationTarGzPath: string,
): Promise<void> {
  const entries: TarEntrySpec[] = [];
  await collectTarEntries(sourceBundleDir, bundleFolderName, entries);
  const mtime = Math.floor(Date.now() / 1000);
  const tempPath = `${destinationTarGzPath}.${randomUUID()}.tmp`;
  const gzip = createGzip({ level: 6 });
  const outStream = createWriteStream(tempPath, { mode: 0o600 });
  const pipeDone = pipeline(gzip, outStream);

  const writeChunk = async (chunk: Buffer): Promise<void> => {
    if (!gzip.write(chunk)) {
      await new Promise<void>((resolveDrain, rejectDrain) => {
        const onDrain = () => {
          gzip.off("error", onError);
          resolveDrain();
        };
        const onError = (err: Error) => {
          gzip.off("drain", onDrain);
          rejectDrain(err);
        };
        gzip.once("drain", onDrain);
        gzip.once("error", onError);
      });
    }
  };

  try {
    let paxCounter = 0;
    for (const entry of entries) {
      const split = splitUstarNameAndPrefix(entry.archivePath);
      if (split.needsPax) {
        const paxPayload = formatPaxRecord("path", entry.archivePath);
        const paxHeader = buildUstarHeader({
          name: `PaxHeaders.0/entry-${++paxCounter}`,
          mode: 0o600,
          uid: 1000,
          gid: 1000,
          size: paxPayload.length,
          mtime,
          typeflag: "x",
        });
        await writeChunk(paxHeader);
        await writeChunk(paxPayload);
        const paxRemainder = paxPayload.length % 512;
        if (paxRemainder !== 0) {
          await writeChunk(Buffer.alloc(512 - paxRemainder, 0));
        }
      }

      const header = buildUstarHeader({
        name: split.name,
        prefix: split.prefix,
        mode: entry.mode,
        uid: 1000,
        gid: 1000,
        size: entry.isDirectory ? 0 : entry.size,
        mtime,
        typeflag: entry.isDirectory ? "5" : "0",
      });
      await writeChunk(header);

      if (!entry.isDirectory && entry.size > 0) {
        let written = 0;
        for await (const chunk of createReadStream(entry.fsPath)) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          written += buf.length;
          await writeChunk(buf);
        }
        if (written !== entry.size) {
          throw new Error(`Size changed while archiving ${basename(entry.fsPath)}`);
        }
        const remainder = written % 512;
        if (remainder !== 0) {
          await writeChunk(Buffer.alloc(512 - remainder, 0));
        }
      }
    }

    await writeChunk(Buffer.alloc(1024, 0));
    gzip.end();
    await pipeDone;
    await chmod(tempPath, 0o600).catch(() => {});
    await rename(tempPath, destinationTarGzPath);
  } catch (error) {
    gzip.destroy();
    outStream.destroy();
    await pipeDone.catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** Create an online read-only snapshot of a Desktop Solo SQLite database and package a non-root UID 1000 Docker Compose bundle. */
export async function exportDockerMigrationArchive(
  input: ExportDockerMigrationInput,
): Promise<ExportDockerMigrationResult> {
  let stagingDir: string | undefined;
  try {
    const rawSourceDb = (input.sourceDbPath ?? "").trim();
    if (!rawSourceDb) {
      throw new DockerMigrationExportError(400, "invalid_source_db", "未指定个人空间数据库路径");
    }
    const resolvedSourceDb = resolve(rawSourceDb);
    if (!existsSync(resolvedSourceDb)) {
      throw new DockerMigrationExportError(
        404,
        "solo_db_not_found",
        "未找到本机个人空间数据库，请先进入个人空间完成初始化",
      );
    }

    const rawOutputDir = (input.outputDir ?? "").trim();
    if (!rawOutputDir) {
      throw new DockerMigrationExportError(400, "invalid_output_dir", "未指定迁移包导出目录");
    }
    const resolvedOutputDir = resolve(rawOutputDir);
    await mkdir(resolvedOutputDir, { recursive: true, mode: 0o700 });
    await cleanupStaleStagingDirs(resolvedOutputDir);

    const adminUsername = validateAdminUsername(input.adminUsername);
    const adminPassword = validateAdminPassword(input.adminPassword);
    const { origin: publicUrl, hostPort, isPrivateHttp } = validatePublicUrl(input.publicUrl);

    stagingDir = join(resolvedOutputDir, `.staging-${randomUUID()}`);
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
          "个人空间尚未完成房主账号初始化，无法导出迁移包",
        );
      }

      const duplicateUser = sourceDb
        .prepare("SELECT 1 FROM users WHERE id != ? AND lower(username) = lower(?) LIMIT 1")
        .get(ownerRow.id, adminUsername);
      if (duplicateUser) {
        throw new DockerMigrationExportError(
          409,
          "username_already_taken",
          "该管理员用户名已被空间内其他成员占用，请换一个用户名",
        );
      }

      const escapedTarget = copiedDbPath.replace(/'/g, "''");
      sourceDb.exec(`VACUUM INTO '${escapedTarget}'`);
    } finally {
      sourceDb.close();
    }

    const passwordHash = await bcrypt.hash(adminPassword, 12);
    const copiedDb = openDatabase(copiedDbPath);
    try {
      copiedDb.exec("BEGIN IMMEDIATE");
      try {
        const companyExists = Boolean(
          copiedDb.prepare("SELECT 1 FROM company_initialization WHERE singleton = 1").get(),
        );
        if (!companyExists) {
          copiedDb
            .prepare(
              "UPDATE agent_profiles SET collaboration_scope = 'owner_only' WHERE owner_id = ? AND collaboration_scope != 'owner_only'",
            )
            .run(ownerRow.owner_id);
          copiedDb
            .prepare(
              "UPDATE pa_binding_scopes SET collaboration_scope = 'owner_only' WHERE binding_id IN (SELECT binding_id FROM personal_agent_bindings WHERE owner_id = ?)",
            )
            .run(ownerRow.owner_id);
        }

        copiedDb
          .prepare(
            "UPDATE users SET username = ?, password_hash = ?, membership_status = 'active', is_company_admin = 1 WHERE id = ?",
          )
          .run(adminUsername, passwordHash, ownerRow.id);

        const activeHumanRows = copiedDb
          .prepare(`SELECT u.id FROM users u WHERE ${humanUserSql("u")} AND u.membership_status = 'active'`)
          .all() as Array<{ id: string }>;
        const activeIds = [...new Set([ownerRow.id, ...activeHumanRows.map((row) => String(row.id))])].sort();
        const encodedActiveIds = serializeIdentityJson(activeIds);

        copiedDb
          .prepare("INSERT OR REPLACE INTO company_initialization(singleton, admin_id, active_ids) VALUES (1, ?, ?)")
          .run(ownerRow.id, encodedActiveIds);

        if (!companyExists) {
          const insertMemberEvent = copiedDb.prepare(
            "INSERT INTO company_member_events(actor_id, user_id, action) VALUES ('local_operator', ?, 'initialize')",
          );
          for (const memberId of activeIds) {
            insertMemberEvent.run(memberId);
          }
        }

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

    const sourceDataDir = dirname(resolvedSourceDb);
    for (const mediaDir of MEDIA_DIRECTORIES) {
      await copyMediaDirectory(join(sourceDataDir, mediaDir), join(seedDataDir, mediaDir));
    }

    let fileName = `crewden-im-migration-${formatArchiveTimestamp()}.tar.gz`;
    let archivePath = join(resolvedOutputDir, fileName);
    if (existsSync(archivePath)) {
      fileName = `crewden-im-migration-${formatArchiveTimestamp()}-${randomBytes(2).toString("hex")}.tar.gz`;
      archivePath = join(resolvedOutputDir, fileName);
    }

    const composePath = join(bundleRoot, "docker-compose.yml");
    await writeFile(
      composePath,
      renderDockerComposeYaml({ publicUrl, hostPort, isPrivateHttp }),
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

    await input.onBeforeArchive?.();
    await writeTarGzArchive(bundleRoot, "crewden-im-migration", archivePath);
    const archiveStat = await stat(archivePath);

    return {
      ok: true,
      archive_path: archivePath,
      file_name: fileName,
      size_bytes: archiveStat.size,
      admin_username: adminUsername,
      public_url: publicUrl,
    };
  } catch (error) {
    throw mapExportError(error);
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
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
