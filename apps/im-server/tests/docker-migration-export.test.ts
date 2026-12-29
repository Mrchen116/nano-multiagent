import {seedDatabaseFile} from './helpers/database-file.js';
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { expectPrivateFile, grantInheritedGuestRead, expectInheritedGuestRead } from './helpers/private-file.js';
import { openDatabase } from "../src/db.js";
import {
  DockerMigrationExportError,
  NON_NTFS_SECURITY_NOTICE,
  exportDockerMigrationArchive,
} from "../src/docker-migration-export.js";
import { publishArchiveFile } from "../src/docker-migration-archive.js";
import { mapWindowsPrivateExitCode } from "../src/windows-private.js";
import { createIdentity } from "../src/identity.js";
import { createServer, resolveSecret } from "../src/server.js";

function extractArchive(archive: string, destination: string) {
  // Windows inbox tar can reject PAX paths outside the active ANSI code page.
  if (process.platform === 'win32') {
    execFileSync('python', ['-X', 'utf8', '-m', 'tarfile', '-e', archive, destination]);
  } else {
    execFileSync('tar', ['-xzf', archive, '-C', destination]);
  }
}

function parseTarHeaders(tarBytes: Buffer) {
  const entries: Array<{ path: string; uid: number; gid: number; mode: number; typeflag: string }> = [];
  let offset = 0;
  let pendingPaxPath: string | null = null;
  while (offset + 512 <= tarBytes.length) {
    const block = tarBytes.subarray(offset, offset + 512);
    if (block.every((b) => b === 0)) break;
    const rawName = block.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = block.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const mode = parseInt(block.subarray(100, 108).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    const uid = parseInt(block.subarray(108, 116).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    const gid = parseInt(block.subarray(116, 124).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    const size = parseInt(block.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    const typeflag = String.fromCharCode(block[156]!);
    const dataStart = offset + 512;
    const paddedSize = Math.ceil(size / 512) * 512;

    if (typeflag === "x") {
      const paxText = tarBytes.subarray(dataStart, dataStart + size).toString("utf8");
      const match = /^\d+ path=(.+)$/m.exec(paxText);
      if (match) pendingPaxPath = match[1]!;
    } else {
      const fullPath = pendingPaxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
      pendingPaxPath = null;
      entries.push({ path: fullPath, uid, gid, mode, typeflag });
    }
    offset = dataStart + paddedSize;
  }
  return entries;
}

async function seedSoloWorkspace(root: string) {
  const soloDataDir = join(root, "solo-im");
  const dbPath = join(soloDataDir, "im_service.sqlite3");
  await mkdir(join(soloDataDir, "uploads"), { recursive: true });
  await mkdir(join(soloDataDir, "message-images"), { recursive: true });
  await mkdir(join(soloDataDir, "user-avatars"), { recursive: true });

  seedDatabaseFile(dbPath, {soloMode: true});
  const db = openDatabase(dbPath, { soloMode: true });
  const identity = createIdentity(db, resolveSecret(dbPath), undefined, { soloMode: true });
  const ownerBoot = await identity.soloBootstrapAccount({ displayName: "Solo Founder", locale: "zh-CN" });
  const ownerId = ownerBoot.user.id;

  // Add an invited active colleague to verify case-insensitive collision check & active_ids preservation.
  const colleagueId = 'u-colleague';
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,created_at) VALUES(?, 'Teammate_Bob', 'Bob', ?, 'fixture-password-hash', 'active', ?)").run(colleagueId, colleagueId, new Date(Date.now() + 1000).toISOString());
  db.prepare("UPDATE users SET membership_status='active',is_company_admin=1 WHERE id=?").run(ownerId);
  db.prepare("INSERT OR REPLACE INTO company_initialization VALUES(1,?,?)").run(ownerId, JSON.stringify([ownerId,colleagueId].sort()));
  db.prepare("UPDATE team_settings SET name='Founder Crew',public_application_enabled=1 WHERE singleton=1").run();

  // Add owner ordinary agent (currently 'team'), PA binding ('team'), online node, conversation & message.
  const nowIso = new Date().toISOString();
  db.prepare(
    "INSERT INTO nodes(node_id, owner_id, node_name, status, last_heartbeat_at) VALUES ('node-solo-1', ?, 'MacBook', 'online', ?)",
  ).run(ownerBoot.user.owner_id, nowIso);
  db.prepare(
    "INSERT INTO agent_profiles(agent_id, space_id, owner_id, node_id, display_name, collaboration_scope, work_mode, created_at, updated_at) VALUES ('coder-1', ?, ?, 'node-solo-1', 'Coder', 'team', 'global', ?, ?)",
  ).run('company:default', ownerBoot.user.owner_id, nowIso, nowIso);
  db.prepare(
    "INSERT INTO users(id, username, display_name, owner_id, locale, created_at, membership_status) VALUES ('u_pa_1', 'agent:pa-1', 'PA', ?, 'zh-CN', ?, 'active')",
  ).run(ownerBoot.user.owner_id, nowIso);
  db.prepare(
    "INSERT INTO conversations(id, title, visibility, type, owner_id, space_id, creator_id, created_at) VALUES ('conv-pa', 'PA', 'private', 'direct', ?, ?, ?, ?), ('conv-hist', '历史研发讨论', 'private', 'group', ?, ?, ?, ?)",
  ).run(
    ownerBoot.user.owner_id,
    'company:default',
    ownerId,
    nowIso,
    ownerBoot.user.owner_id,
    'company:default',
    ownerId,
    nowIso,
  );
  db.prepare("INSERT INTO conversation_participants(conversation_id, user_id) VALUES ('conv-hist', ?)").run(ownerId);
  db.prepare(
    "INSERT INTO messages(id, conversation_id, sender_user_id, sender_type, content, delivery_status, created_at) VALUES ('msg-1', 'conv-hist', ?, 'user', '这段本机个人空间对话必须 100% 保留！', 'completed', ?)",
  ).run(ownerId, nowIso);
  db.prepare(
    "INSERT INTO personal_agent_bindings(binding_id, owner_id, owner_user_id, agent_id, node_id, node_epoch, conversation_id, display_name, request_key, status, created_at) VALUES ('bind-1', ?, ?, 'pa-1', 'node-solo-1', 1, 'conv-pa', 'PA', 'rk-1', 'active', ?)",
  ).run(ownerBoot.user.owner_id, ownerId, nowIso);
  db.prepare("INSERT OR REPLACE INTO pa_binding_scopes(binding_id, collaboration_scope) VALUES ('bind-1', 'team')").run();

  // Seed ephemeral tables that must be wiped in the exported snapshot (but kept untouched in live Solo DB).
  db.prepare(
    "INSERT INTO solo_pairing_codes(id, code_hash, kind, owner_user_id, label, expires_at, created_at) VALUES ('pc-1', 'hash-1', 'client', ?, 'iPhone', 9999999999, 1)",
  ).run(ownerId);
  db.prepare(
    "INSERT INTO solo_team_hosting(singleton, invite_enabled, share_origin, updated_at) VALUES (1, 1, 'https://solo.ts.net', 1)",
  ).run();
  db.prepare(
    "INSERT INTO bind_requests(bind_id, node_id, user_id, status, bind_token, bind_url, created_at) VALUES ('b1', 'n2', ?, 'pending', 'btok', 'http://localhost/b', ?)",
  ).run(ownerId, nowIso);
  db.exec(`CREATE TABLE IF NOT EXISTS work_sync_uploads (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, node_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
    journal_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL, sha256 TEXT NOT NULL,
    total_bytes INTEGER NOT NULL, total_parts INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    committed INTEGER NOT NULL DEFAULT 0);
    INSERT INTO work_sync_uploads VALUES ('u1', 'o1', 'node-solo-1', 1, 'j1', 1, 'e1', 's1', 10, 1, 1, 0);`);

  // Media files including long UTF-8 attachment filename (> 110 bytes) and a .tmp file that must be skipped.
  const longAttachmentName = `架构迁移方案-${"longsegment".repeat(11)}.pdf`;
  await writeFile(join(soloDataDir, "uploads", longAttachmentName), "pdf-binary-content");
  await writeFile(join(soloDataDir, "uploads", ".uploading-123.tmp"), "transient-tmp");
  await writeFile(join(soloDataDir, "message-images", "img-001.png"), "png-bytes");
  await writeFile(join(soloDataDir, "user-avatars", "av-owner.webp"), "webp-bytes");

  return { db, dbPath, soloDataDir, ownerId, ownerOriginalUsername: ownerBoot.user.username, colleagueId, longAttachmentName };
}

it("validates inputs, cleans stale .staging-* dirs, and maps ENOSPC to 507 disk_space_exhausted", async () => {
  const root = await mkdtemp(join(tmpdir(), "im-mig-validation-"));
  const seeded = await seedSoloWorkspace(root);
  try {
    const outDir = join(root, "exports");
    await mkdir(join(outDir, ".staging-stale-crash"), { recursive: true });
    await writeFile(join(outDir, ".staging-stale-crash", "leftover"), "x");

    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: join(root, "missing.sqlite3"),
        outputDir: outDir,
        adminUsername: "admin",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.com",
      }),
    ).rejects.toMatchObject({ status: 404, errorCode: "solo_db_not_found" });

    // Case-insensitive username conflict with invited colleague Teammate_Bob -> 409 username_already_taken
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "teammate_bob",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.com",
      }),
    ).rejects.toMatchObject({ status: 409, errorCode: "username_already_taken" });

    // Stale .staging-* was already cleaned up on the attempt above!
    expect(existsSync(join(outDir, ".staging-stale-crash"))).toBe(false);

    // Reserved username, weak/overlong password, and non-origin URL
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "agent: sneaky",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.com",
      }),
    ).rejects.toMatchObject({ status: 400, errorCode: "invalid_admin_username" });

    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "founder",
        adminPassword: "short",
        publicUrl: "https://im.team.com",
      }),
    ).rejects.toMatchObject({ status: 400, errorCode: "invalid_admin_password" });

    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "founder",
        adminPassword: "密码".repeat(25), // 75 UTF-8 bytes > 72 bcrypt limit
        publicUrl: "https://im.team.com",
      }),
    ).rejects.toMatchObject({ status: 400, errorCode: "invalid_admin_password" });

    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.com/subpath?x=1",
      }),
    ).rejects.toMatchObject({ status: 400, errorCode: "invalid_public_url" });

    // Simulated ENOSPC inside exportDockerMigrationArchive maps to 507 disk_space_exhausted and cleans up staging!
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.com",
        onBeforeArchive: () => {
          const err = new Error("ENOSPC: no space left on device") as NodeJS.ErrnoException;
          err.code = "ENOSPC";
          throw err;
        },
      }),
    ).rejects.toMatchObject({
      status: 507,
      errorCode: "disk_space_exhausted",
      message: "磁盘剩余空间不足，无法导出迁移包，请清理磁盘后重试",
    });
    expect((await readdir(outDir)).filter((name) => name.startsWith(".staging-"))).toEqual([]);
    expect(DockerMigrationExportError).toBeDefined();
  } finally {
    seeded.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'win32')('protects staged seeds outside outputDir and preserves private ACL on published migration archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'im 迁移 '));
  const seeded = await seedSoloWorkspace(root);
  try {
    const outputDir = join(root, 'exports');
    await mkdir(outputDir);
    grantInheritedGuestRead(outputDir);
    const control = join(outputDir, 'control');
    await writeFile(control, 'control');
    let checked = false;
    const result = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath, outputDir,
      adminUsername: 'founder', adminPassword: 'StrongPassword123!', publicUrl: 'https://crew.example.com',
      async onBeforeArchive({ stagingDir }) {
        expect((await readdir(outputDir)).filter(name => name.startsWith('.staging-'))).toEqual([]);
        const seed = join(stagingDir, 'crewden-im-migration', 'seed-data');
        expectPrivateFile(join(stagingDir, 'archive.tmp'), true);
        expectPrivateFile(join(seed, 'im_service.sqlite3'));
        expectPrivateFile(join(seed, '.im_jwt_secret'));
        checked = true;
      },
    });
    expect(checked).toBe(true);
    expect(result.storage_acl_protected).toBe(true);
    expect(result.security_notice).toBeUndefined();
    expectPrivateFile(result.archive_path, true);
    expectInheritedGuestRead(control);
    expect((await readdir(outputDir)).sort()).toEqual(['control', result.file_name].sort());
  } finally {
    seeded.db.close();
    await rm(root, {recursive:true,force:true});
  }
});

it("maps Windows private exit codes and handles 3-tier Windows publish, staging fallback, EEXIST/ENOSPC guards, and POSIX EXDEV", async () => {
  expect(mapWindowsPrivateExitCode(0, "archive")).toBeNull();
  expect(mapWindowsPrivateExitCode(112, "archive")).toMatchObject({ code: "ENOSPC" });
  expect(mapWindowsPrivateExitCode(183, "archive")).toMatchObject({ code: "EEXIST" });
  expect(mapWindowsPrivateExitCode(50, "archive")).toMatchObject({ code: "EACLUNSUPPORTED" });
  expect(mapWindowsPrivateExitCode(5, "archive")).toMatchObject({ code: "EACCES" });
  expect(mapWindowsPrivateExitCode(1, "export")).toBeInstanceOf(Error);

  const root = await mkdtemp(join(tmpdir(), "im-mig-tiers-"));
  const seeded = await seedSoloWorkspace(root);
  const altTempRoot = join(root, "local-ntfs-temp");
  await mkdir(altTempRoot, { recursive: true });
  try {
    // Helper simulating `createWindowsPrivate(..., "export")` on any OS: creates dir + empty `archive.tmp`.
    const makeFakeWinExport = (rejectDirPrefix?: string, rejectCode = "EACLUNSUPPORTED") => {
      return (targetPath: string, kind: "secret" | "export" | "archive") => {
        if (rejectDirPrefix && targetPath.startsWith(rejectDirPrefix)) {
          throw Object.assign(new Error(`injected ${rejectCode}`), { code: rejectCode });
        }
        if (kind === "export") {
          execFileSync(process.execPath, [
            "-e",
            `const fs = require('node:fs'); fs.mkdirSync(process.argv[1], { recursive: true }); fs.writeFileSync(require('node:path').join(process.argv[1], 'archive.tmp'), '');`,
            targetPath,
          ]);
          return;
        }
        if (kind === "archive") {
          execFileSync(process.execPath, [
            "-e",
            `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], '', { flag: 'wx' });`,
            targetPath,
          ]);
        }
      };
    };

    // 1. Windows Tier 2 (cross-volume NTFS): link fails with EXDEV -> private archive CreateNew + stream succeeds with storage_acl_protected=true.
    const crossNtfsDir = join(root, "drive-d-ntfs");
    let sawPrivateArchiveCreate = false;
    const tier2 = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath,
      outputDir: crossNtfsDir,
      adminUsername: "founder",
      adminPassword: "StrongPassword123!",
      publicUrl: "https://im.team.example.com",
      async onBeforeArchive({ stagingDir }) {
        expect(stagingDir.startsWith(crossNtfsDir)).toBe(false);
        expect((await readdir(crossNtfsDir)).filter((n) => n.startsWith(".staging-"))).toEqual([]);
      },
      platformOps: {
        platform: "win32",
        tempRoot: altTempRoot,
        createWindowsPrivate: (p, kind) => {
          if (kind === "archive") sawPrivateArchiveCreate = true;
          makeFakeWinExport()(p, kind);
        },
        link: async () => {
          throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
        },
      },
    });
    expect(sawPrivateArchiveCreate).toBe(true);
    expect(tier2.storage_acl_protected).toBe(true);
    expect(tier2.security_notice).toBeUndefined();
    expect(existsSync(tier2.archive_path)).toBe(true);

    // 2. Windows Tier 2 local NTFS EACCES must NOT downgrade to Tier 3!
    const deniedNtfsDir = join(root, "denied-ntfs");
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: deniedNtfsDir,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
        platformOps: {
          platform: "win32",
          tempRoot: altTempRoot,
          createWindowsPrivate: (p, kind) => {
            if (kind === "archive") {
              throw Object.assign(new Error("Access denied on local NTFS"), { code: "EACCES" });
            }
            makeFakeWinExport()(p, kind);
          },
          link: async () => {
            throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
          },
        },
      }),
    ).rejects.toMatchObject({ code: "EACCES" });
    expect(await readdir(deniedNtfsDir)).toEqual([]);

    // 3. Windows Tier 3 (FAT32/exFAT/SMB) + sourceDbDir on non-NTFS: staging falls back to altTempRoot,
    // link fails with ENOSYS, archive ACL throws EACLUNSUPPORTED -> exclusive wx write succeeds with security_notice!
    const fat32OutDir = join(root, "usb-exfat");
    let usedStagingDir = "";
    const tier3 = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath,
      outputDir: fat32OutDir,
      adminUsername: "founder",
      adminPassword: "StrongPassword123!",
      publicUrl: "https://im.team.example.com",
      onBeforeArchive({ stagingDir }) {
        usedStagingDir = stagingDir;
      },
      platformOps: {
        platform: "win32",
        tempRoot: altTempRoot,
        createWindowsPrivate: (p, kind) => {
          if (kind === "archive") {
            throw Object.assign(new Error("Non-NTFS volume"), { code: "EACLUNSUPPORTED" });
          }
          // Reject staging inside sourceDbDir so it must fall back to altTempRoot.
          makeFakeWinExport(seeded.soloDataDir, "EACLUNSUPPORTED")(p, kind);
        },
        link: async () => {
          throw Object.assign(new Error("hardlink unsupported"), { code: "ENOSYS" });
        },
      },
    });
    expect(usedStagingDir.startsWith(altTempRoot)).toBe(true);
    expect(existsSync(usedStagingDir)).toBe(false);
    expect(tier3.storage_acl_protected).toBe(false);
    expect(tier3.security_notice).toBe(NON_NTFS_SECURITY_NOTICE);
    const extracted = join(root, "extracted-tier3");
    await mkdir(extracted, { recursive: true });
    extractArchive(tier3.archive_path, extracted);
    expect(existsSync(join(extracted, "crewden-im-migration/seed-data/im_service.sqlite3"))).toBe(true);

    // 4. Staging must skip sourceDbDir when outputDir contains or equals sourceDbDir.
    let overlapStagingDir = "";
    const overlapRes = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath,
      outputDir: seeded.soloDataDir,
      adminUsername: "founder",
      adminPassword: "StrongPassword123!",
      publicUrl: "https://im.team.example.com",
      onBeforeArchive({ stagingDir }) {
        overlapStagingDir = stagingDir;
      },
      platformOps: {
        tempRoot: altTempRoot,
      },
    });
    expect(overlapStagingDir.startsWith(altTempRoot)).toBe(true);
    expect(existsSync(overlapRes.archive_path)).toBe(true);

    // 5. POSIX cross-mount EXDEV on rename falls back cleanly via temp copy in outputDir + atomic rename.
    const posixExdevDir = join(root, "posix-smb-mount");
    let renameCalls = 0;
    const { rename: fsRename } = await import("node:fs/promises");
    const posixRes = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath,
      outputDir: posixExdevDir,
      adminUsername: "founder",
      adminPassword: "StrongPassword123!",
      publicUrl: "https://im.team.example.com",
      platformOps: {
        platform: "darwin",
        tempRoot: altTempRoot,
        rename: async (src, dst) => {
          renameCalls += 1;
          if (renameCalls === 1) {
            throw Object.assign(new Error("cross-device rename"), { code: "EXDEV" });
          }
          await fsRename(src, dst);
        },
      },
    });
    expect(renameCalls).toBe(2);
    expect(posixRes.storage_acl_protected).toBe(true);
    expect(posixRes.security_notice).toBeUndefined();
    expect(existsSync(posixRes.archive_path)).toBe(true);

    // 6. `publishArchiveFile` EEXIST on Tier 2 and Tier 3 must NEVER delete or overwrite an existing archive!
    const existingTarget = join(root, "existing-export.tar.gz");
    const sampleTmp = join(root, "sample.tmp");
    await writeFile(existingTarget, "precious-existing-archive");
    await writeFile(sampleTmp, "new-bytes");

    await expect(
      publishArchiveFile(sampleTmp, existingTarget, {
        platform: "win32",
        link: async () => {
          throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
        },
        createWindowsPrivate: () => {
          throw Object.assign(new Error("exists"), { code: "EEXIST" });
        },
      }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(existingTarget, "utf8")).toBe("precious-existing-archive");

    await expect(
      publishArchiveFile(sampleTmp, existingTarget, {
        platform: "win32",
        link: async () => {
          throw Object.assign(new Error("hardlink unsupported"), { code: "ENOSYS" });
        },
        createWindowsPrivate: () => {
          throw Object.assign(new Error("non-ntfs"), { code: "EACLUNSUPPORTED" });
        },
      }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(existingTarget, "utf8")).toBe("precious-existing-archive");

    // 7. Staging ENOSPC must NOT fall back to tempRoot and must immediately map to 507 disk_space_exhausted.
    let stagingWinPrivateCalls = 0;
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: join(root, "enospc-staging-out"),
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
        platformOps: {
          platform: "win32",
          tempRoot: altTempRoot,
          createWindowsPrivate: () => {
            stagingWinPrivateCalls += 1;
            throw Object.assign(new Error("Windows disk full"), { code: "ENOSPC" });
          },
        },
      }),
    ).rejects.toMatchObject({ status: 507, errorCode: "disk_space_exhausted" });
    expect(stagingWinPrivateCalls).toBe(1);

    // 8. Read-only (EROFS) sourceDbDir staging candidate falls back cleanly to tempRoot.
    let erofsStagingDir = "";
    const erofsOutDir = join(root, "erofs-fallback-out");
    const erofsRes = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath,
      outputDir: erofsOutDir,
      adminUsername: "founder",
      adminPassword: "StrongPassword123!",
      publicUrl: "https://im.team.example.com",
      onBeforeArchive({ stagingDir }) {
        erofsStagingDir = stagingDir;
      },
      platformOps: {
        tempRoot: altTempRoot,
        mkdir: async (dirPath, opts) => {
          if (dirPath.startsWith(seeded.soloDataDir)) {
            throw Object.assign(new Error("read-only filesystem"), { code: "EROFS" });
          }
          return await mkdir(dirPath, opts);
        },
      },
    });
    expect(erofsStagingDir.startsWith(altTempRoot)).toBe(true);
    expect(existsSync(erofsRes.archive_path)).toBe(true);

    // 9. Mid-stream ENOSPC in Tier 2 (r+) and Tier 3 (wx) unlinks partial destination file and maps to 507.
    const tier2EnospcOut = join(root, "tier2-enospc-out");
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: tier2EnospcOut,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
        platformOps: {
          platform: "win32",
          tempRoot: altTempRoot,
          createWindowsPrivate: makeFakeWinExport(),
          link: async () => {
            throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
          },
          streamCopy: async (_src, dst) => {
            await writeFile(dst, "partial-tier2");
            throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
          },
        },
      }),
    ).rejects.toMatchObject({ status: 507, errorCode: "disk_space_exhausted" });
    expect(await readdir(tier2EnospcOut)).toEqual([]);

    const tier3EnospcOut = join(root, "tier3-enospc-out");
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: tier3EnospcOut,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
        platformOps: {
          platform: "win32",
          tempRoot: altTempRoot,
          createWindowsPrivate: (p, kind) => {
            if (kind === "archive") {
              throw Object.assign(new Error("non-ntfs"), { code: "EACLUNSUPPORTED" });
            }
            makeFakeWinExport()(p, kind);
          },
          link: async () => {
            throw Object.assign(new Error("hardlink unsupported"), { code: "ENOSYS" });
          },
          streamCopy: async (_src, dst) => {
            await writeFile(dst, "partial-tier3");
            throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
          },
        },
      }),
    ).rejects.toMatchObject({ status: 507, errorCode: "disk_space_exhausted" });
    expect(await readdir(tier3EnospcOut)).toEqual([]);

    // 10. When outputDir contains tempRoot and sourceDbDir is read-only, temp candidate is skipped BEFORE mkdir/mkdtemp!
    const tempOverlapOut = join(root, "temp-overlap-out");
    await mkdir(tempOverlapOut, { recursive: true });
    await expect(
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: tempOverlapOut,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
        platformOps: {
          tempRoot: tempOverlapOut,
          mkdir: async (dirPath, opts) => {
            if (dirPath.startsWith(seeded.soloDataDir)) {
              throw Object.assign(new Error("read-only filesystem"), { code: "EROFS" });
            }
            return await mkdir(dirPath, opts);
          },
        },
      }),
    ).rejects.toMatchObject({ code: "EROFS" });
    expect(await readdir(tempOverlapOut)).toEqual([]);
  } finally {
    seeded.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('upgrades only the copied legacy Solo database and keeps its application policy closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'im-mig-legacy-'));
  const seeded = await seedSoloWorkspace(root);
  try {
    // Materialize the prior Solo layout, before single-team-v1 existed.
    seeded.db.exec("DELETE FROM schema_migrations WHERE version='single-team-v1'; DROP TABLE team_settings; DELETE FROM company_initialization");
    seeded.db.prepare("UPDATE users SET membership_status='none',is_company_admin=0 WHERE id=?").run(seeded.ownerId);
    for (const table of ['conversations', 'agent_profiles']) {
      seeded.db.prepare(`UPDATE ${table} SET space_id=?`).run(`personal:${seeded.ownerId}`);
    }
    const result = await exportDockerMigrationArchive({
      sourceDbPath: seeded.dbPath, outputDir: join(root, 'exports'),
      adminUsername: 'migrated_founder', adminPassword: 'StrongPassword123!', publicUrl: 'https://crew.example.com',
    });
    const extract = join(root, 'extracted');
    await mkdir(extract);
    extractArchive(result.archive_path, extract);
    const copied = new DatabaseSync(join(extract, 'crewden-im-migration/seed-data/im_service.sqlite3'), {readOnly: true});
    try {
      expect(copied.prepare('SELECT public_application_enabled FROM team_settings').get()).toEqual({public_application_enabled: 0});
      expect(copied.prepare('SELECT admin_id FROM company_initialization').get()).toEqual({admin_id: seeded.ownerId});
      expect(copied.prepare("SELECT membership_status,is_company_admin FROM users WHERE id=?").get(seeded.ownerId)).toEqual({membership_status: 'active',is_company_admin:1});
      expect(copied.prepare("SELECT space_id,collaboration_scope FROM agent_profiles WHERE agent_id='coder-1'").get()).toEqual({space_id: 'company:default',collaboration_scope:'team'});
      expect(copied.prepare("SELECT content FROM messages WHERE id='msg-1'").get()).toEqual(seeded.db.prepare("SELECT content FROM messages WHERE id='msg-1'").get());
    } finally { copied.close(); }
    expect(seeded.db.prepare('SELECT * FROM company_initialization').all()).toEqual([]);
    expect(seeded.db.prepare("SELECT membership_status FROM users WHERE id=?").get(seeded.ownerId)).toEqual({membership_status:'none'});
    expect(seeded.db.prepare("SELECT name FROM sqlite_master WHERE name='team_settings'").get()).toBeUndefined();
  } finally {
    seeded.db.close();
    await rm(root, {recursive:true,force:true});
  }
});

it("exports online Solo DB via stdin CLI without mutating source DB, writes uid=1000 0o600 ustar/PAX archive, and boots non-Solo IM cleanly", async () => {
  const root = await mkdtemp(join(tmpdir(), "im-mig-e2e-"));
  const seeded = await seedSoloWorkspace(root);
  let migratedApp: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    const outDir = join(root, "exports");
    const adminPassword = "SuperSecretAdmin!2026";
    const cliRun = spawnSync(
      process.execPath,
      [
        "apps/im-server/lib/main.js",
        "export-migration",
        "--source-db",
        seeded.dbPath,
        "--output-dir",
        outDir,
      ],
      {
        cwd: process.cwd(),
        input: JSON.stringify({
          admin_username: "team_founder",
          admin_password: adminPassword,
          public_url: "http://192.168.1.88:18088/",
        }),
        encoding: "utf8",
      },
    );
    expect(cliRun.status).toBe(0);
    const result = JSON.parse(cliRun.stdout.trim());
    expect(result).toMatchObject({
      ok: true,
      admin_username: "team_founder",
      public_url: "http://192.168.1.88:18088",
    });
    expectPrivateFile(result.archive_path, true);

    // 1. Live Solo DB MUST remain 100% untouched (owner username, sessions, pairing codes, online node, and existing team initialization).
    expect(
      seeded.db.prepare("SELECT username, is_company_admin FROM users WHERE id = ?").get(seeded.ownerId),
    ).toEqual({ username: seeded.ownerOriginalUsername, is_company_admin: 1 });
    expect(seeded.db.prepare("SELECT count(*) AS n FROM solo_pairing_codes").get()).toEqual({ n: 1 });
    expect(seeded.db.prepare("SELECT status FROM nodes WHERE node_id = 'node-solo-1'").get()).toEqual({ status: "online" });
    expect(seeded.db.prepare("SELECT count(*) AS n FROM company_initialization").get()).toEqual({ n: 1 });

    // 2. Inspect raw tar headers for uid=1000, gid=1000, dir=0700, file=0600, and PAX long UTF-8 path.
    const rawTar = gunzipSync(await readFile(result.archive_path));
    const headers = parseTarHeaders(rawTar);
    expect(headers.length).toBeGreaterThan(5);
    for (const h of headers) {
      expect(h.uid).toBe(1000);
      expect(h.gid).toBe(1000);
      expect(h.mode).toBe(h.typeflag === "5" ? 0o700 : 0o600);
    }
    expect(headers.some((h) => h.path.endsWith(`uploads/${seeded.longAttachmentName}`))).toBe(true);
    expect(headers.some((h) => h.path.endsWith(".tmp"))).toBe(false);

    // 3. Extract the archive and verify docker-compose.yml, README (zero password leak), and SQLite state.
    const extractDir = join(root, "extracted");
    await mkdir(extractDir, { recursive: true });
    extractArchive(result.archive_path, extractDir);
    const migRoot = join(extractDir, "crewden-im-migration");

    const readme = await readFile(join(migRoot, "README-MIGRATE.txt"), "utf8");
    expect(readme).toContain("team_founder");
    expect(readme).toContain("http://192.168.1.88:18088");
    expect(readme).not.toContain(adminPassword);

    const compose = await readFile(join(migRoot, "docker-compose.yml"), "utf8");
    expect(compose).toContain('IM_SHARED_EGRESS_IPS: "${IM_SHARED_EGRESS_IPS:-}"');
    expect(compose).not.toContain("IM_REGISTRATION_MODE");
    expect(compose).not.toContain(":latest");
    expect(compose.match(/image: .*CREWDEN_IM_IMAGE:\?/g)).toHaveLength(2);
    expect(readme).toContain("CREWDEN_IM_IMAGE");
    expect(compose).toContain("crewden-im-init:");
    expect(compose).toContain('entrypoint: ["/bin/sh", "-ec"]');
    expect(compose).toContain("chown -R 1000:1000 /data");
    expect(compose).toContain("${IM_PORT:-18088}:8011");
    expect(compose).toContain('IM_ALLOW_PRIVATE_HTTP: "${IM_ALLOW_PRIVATE_HTTP:-1}"');

    expect(compose).toContain('IM_USAGE_TOKEN: "${IM_USAGE_TOKEN:-}"');
    const migratedDbPath = join(migRoot, "seed-data", "im_service.sqlite3");
    expect(existsSync(migratedDbPath + ".usage.sqlite")).toBe(false);
    expect(existsSync(`${migratedDbPath}-wal`)).toBe(false);
    expect(existsSync(`${migratedDbPath}-shm`)).toBe(false);
    expect(await readFile(join(migRoot, "seed-data", "uploads", seeded.longAttachmentName), "utf8")).toBe("pdf-binary-content");
    expect(await readFile(join(migRoot, "seed-data", "message-images", "img-001.png"), "utf8")).toBe("png-bytes");
    expect(await readFile(join(migRoot, "seed-data", "user-avatars", "av-owner.webp"), "utf8")).toBe("webp-bytes");

    const checkDb = new DatabaseSync(migratedDbPath, { readOnly: true });
    try {
      const initRow = checkDb.prepare("SELECT admin_id, active_ids FROM company_initialization WHERE singleton = 1").get() as {
        admin_id: string;
        active_ids: string;
      };
      expect(initRow.admin_id).toBe(seeded.ownerId);
      expect(checkDb.prepare("SELECT name,public_application_enabled FROM team_settings WHERE singleton=1").get()).toEqual({name: 'Founder Crew',public_application_enabled:1});
      expect(JSON.parse(initRow.active_ids)).toEqual([seeded.ownerId, seeded.colleagueId].sort());
      expect(checkDb.prepare("SELECT collaboration_scope FROM agent_profiles WHERE agent_id = 'coder-1'").get()).toEqual({
        collaboration_scope: "team",
      });
      expect(checkDb.prepare("SELECT collaboration_scope FROM pa_binding_scopes WHERE binding_id = 'bind-1'").get()).toEqual({
        collaboration_scope: "team",
      });
      expect(checkDb.prepare("SELECT status FROM nodes WHERE node_id = 'node-solo-1'").get()).toEqual({ status: "offline" });
      for (const tbl of ["solo_pairing_codes", "solo_team_hosting", "auth_sessions", "bind_requests", "work_sync_uploads"]) {
        expect(checkDb.prepare(`SELECT count(*) AS n FROM ${tbl}`).get()).toEqual({ n: 0 });
      }
    } finally {
      checkDb.close();
    }

    // 4. Boot a real non-Solo Team IM instance directly from extracted seed-data and verify login + historical messages!
    migratedApp = await createServer({
      dbPath: migratedDbPath,
      uploadDir: join(migRoot, "seed-data", "uploads"),
      publicUrl: "http://127.0.0.1:18088",
      officialReleaseFallback: false,
    });
    const cfgRes = await migratedApp.inject({ method: "GET", url: "/im/v1/auth/config" });
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.json()).toMatchObject({ setup_required: false });

    const loginRes = await migratedApp.inject({
      method: "POST",
      url: "/im/v1/auth/login",
      headers: { origin: "http://127.0.0.1:18088", "x-im-session": "browser" },
      payload: { identifier: "team_founder", password: adminPassword },
    });
    expect(loginRes.statusCode).toBe(200);
    const loginBody = loginRes.json();
    expect(loginBody.user).toMatchObject({ username: "team_founder", is_company_admin: true });

    const msgsRes = await migratedApp.inject({
      method: "GET",
      url: "/im/v1/conversations/conv-hist/messages",
      headers: { authorization: `Bearer ${loginBody.access_token}` },
    });
    expect(msgsRes.statusCode).toBe(200);
    expect(JSON.stringify(msgsRes.json())).toContain("这段本机个人空间对话必须 100% 保留！");
  } finally {
    await migratedApp?.close();
    seeded.db.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000); // Includes the compiled CLI, native permission check, extraction, second server and real login.

it("generates unique collision-safe archive filenames for concurrent same-second exports", async () => {
  const root = await mkdtemp(join(tmpdir(), "im-mig-concurrent-"));
  const seeded = await seedSoloWorkspace(root);
  try {
    const outDir = join(root, "exports");
    const [first, second] = await Promise.all([
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
      }),
      exportDockerMigrationArchive({
        sourceDbPath: seeded.dbPath,
        outputDir: outDir,
        adminUsername: "founder",
        adminPassword: "StrongPassword123!",
        publicUrl: "https://im.team.example.com",
      }),
    ]);

    expect(first.file_name).not.toBe(second.file_name);
    expect(existsSync(first.archive_path)).toBe(true);
    expect(existsSync(second.archive_path)).toBe(true);
    expect((await readdir(outDir)).filter((f) => f.endsWith(".tar.gz")).sort()).toEqual(
      [first.file_name, second.file_name].sort(),
    );
  } finally {
    seeded.db.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
