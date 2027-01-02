# feat-1204: Windows Solo Docker 迁移包支持导出到 FAT32/exFAT/SMB 与本机私有暂存隔离

## 背景与问题

当前 `apps/im-server/src/docker-migration-export.ts` 在导出本机托管团队（Solo）7×24 Docker 迁移包时存在两处 Windows 跨文件系统缺陷：
1. **明文暂存目录直接建在目标 `outputDir` 下**：在 Windows 上对 `join(outputDir, ".staging-<uuid>")` 调用 `createWindowsPrivate(..., "export")` 强制设置并断言严格 NTFS 私有 ACL；当用户把数据/导出目录设在 FAT32/exFAT U 盘、NAS/SMB 共享盘或不支持 NTFS ACL 的卷上时，导出直接失败（`Windows private file creation failed`），且将未打包的明文数据库与 `.im_jwt_secret` 暴露在移动盘/共享盘或云同步目录的风险面上。
2. **成品发布强依赖同卷硬链接**：`writeTarGzArchive` 在 Windows 上直接执行 `link(tempPath, destinationTarGzPath)`（POSIX 上直接 `rename`），跨盘符（`EXDEV`）或不支持硬链接的 FAT32/exFAT/SMB 卷（`EPERM` / `ENOTSUP` / `EINVAL` / `EACCES` / `ENOLINK`）均会导致发布失败。

用户已明确拍板产品决策 **DEC-05（方案 A）**：
- 允许用户顺滑直出到 FAT32/exFAT/SMB 或跨盘符目标目录；
- 所有临时明文数据库（`im_service.sqlite3`）、会话密钥（`.im_jwt_secret`）、附件副本与打包暂存严格限制在**本机本地 NTFS 私有临时目录**内完成，不在目标非 NTFS 卷留下任何明文碎片；
- 最终仅将单一 `.tar.gz` 成品安全写入目标目录：同卷 NTFS 保留 O(1) 硬链接与私有 ACL；跨卷 NTFS 仍保留目标文件私有 ACL；仅当目标卷不支持 NTFS ACL（如 FAT32/exFAT/SMB）时优雅降级写入成品，并在导出完成结果与桌面弹窗中展示清晰的安全清理提醒。

## 范围与目标

### In Scope
1. **本机私有暂存隔离（`apps/im-server/src/docker-migration-export.ts`、`apps/im-server/src/windows-private.ts`）**：
   - 将导出暂存目录从 `outputDir` 迁出至本机私有暂存根（优先本机数据库同目录 `.migration-staging`，Windows 下若其所在卷不支持 NTFS 私有 ACL 则自动回退至本机系统临时目录 `os.tmpdir()/crewden-migration-staging`；POSIX 下对应 `0o700` 私有目录，只读时回退 `os.tmpdir()`）；
   - 同时保留对旧版残留 `outputDir/.staging-*` 以及本机暂存根下残留 `.staging-*` 的启动前清理与 `finally` 清理；
   - `windows-private.ts` 新增 `kind: "archive"`（以 `CreateNew` + 严格私有 NTFS ACL 创建单一目标成品文件，不覆盖已有文件），并规范化 `ENOSPC` / `EEXIST` / `EACLUNSUPPORTED` 错误码及 `SystemRoot`/`WINDIR` 兜底。
2. **三档安全成品发布策略（`apps/im-server/src/docker-migration-export.ts`）**：
   - **档位 1（同卷原子发布）**：Windows 优先 `link(tempPath, destinationTarGzPath)`（O(1) 零拷贝且继承私有 NTFS ACL）；POSIX 优先 `chmod(0o600)` + `rename`；
   - **档位 2（跨卷私有 NTFS / POSIX 跨挂载点）**：Windows 遇跨卷/不支持硬链接错误时，先尝试在 `destinationTarGzPath` 上以 `createWindowsPrivate(..., "archive")` 创建带严格私有 NTFS ACL 的目标文件再流式写入（`flags: "r+"`），保持私有权限不降级；POSIX 遇 `EXDEV` 时流式写入目标目录临时文件（`0o600`）再原子 `rename`；
   - **档位 3（非 NTFS / 无 ACL 卷平滑降级）**：Windows 仅当档位 2 因目标卷不支持 NTFS ACL（`EACLUNSUPPORTED`，绝不含 `ENOSPC` 或 `EEXIST`）失败时，以独占非覆盖方式（`flags: "wx"`）安全流式写入 `.tar.gz` 成品（失败或 `ENOSPC` 时清理半成品），并在返回值中标记 `storage_acl_protected: false` 与清晰中文 `security_notice`。
3. **契约透传与导出成功页安全提醒（`desktop-http.ts`、`solo_export.rs`、`solo-docker-export-dialog.tsx`）**：
   - `packages/product-contracts/src/desktop-http.ts` 在 `soloDockerExportResult` 新增向后兼容可选字段 `security_notice?: string | null`，同步生成 `apps/desktop/src/generated_desktop_http.rs` 与 `packages/product-contracts/src/desktop-shell-protocol.json`；
   - `apps/desktop/src/host_server/solo_export.rs` 将导出结果中的可选 `security_notice` 透传给前端；
   - `src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx` 在导出成功页收到 `security_notice` 时展示醒目、温和的安全清理提示条（中英文均支持）。

### Out of Scope
- 不改变迁移包内部 `ustar`/PAX 格式、`uid/gid=1000`、`docker-compose.yml`、SQLite 快照表清理或非 root 容器契约；
- 不新增前端选择任意外部导出目录的文件选择器（当前桌面端沿用 `paths.exports_dir()`，当用户将数据目录安装到非 NTFS 卷或通过 CLI `--output-dir` 指向 U 盘/SMB 时均可直接生效）；
- 不修改 `createWindowsPrivate(..., "secret")` 的 JWT 密钥创建强约束语义。

## 验收标准

1. **零明文落入目标卷**：无论目标 `outputDir` 是 NTFS、FAT32/exFAT、SMB 还是 POSIX 跨挂载点，暂存目录（含 `im_service.sqlite3`、`.im_jwt_secret`、`archive.tmp`）绝不创建在 `outputDir` 内，导出完成或异常后均彻底清理，不残留 `.staging-*` 或半成品文件。
2. **NTFS 权限不回退**：Windows 同卷 NTFS 与跨卷 NTFS 导出后的最终 `.tar.gz` 均保持严格当前用户私有 NTFS ACL，不触发 `security_notice`。
3. **非 NTFS / SMB 平滑成功与安全提醒**：Windows 导出至不支持 NTFS ACL/硬链接的目标目录（FAT32/exFAT/SMB）不再失败，完整写出合法 `.tar.gz` 归档，不覆盖同名已有文件，返回 `security_notice`；Desktop 成功弹窗清晰展示该安全清理提醒。
4. **`ENOSPC` 与边界守卫**：暂存阶段、跨卷私有流写或非 NTFS 降级流写遇到 `ENOSPC` 均统一映射为 `507 disk_space_exhausted` 并彻底清理临时文件与半成品目标文件，绝不静默降级或留下截断归档。
5. **契约与测试全绿**：`apps/im-server/tests/docker-migration-export.test.ts`、Desktop Rust 测试、前端 `SoloDockerExportDialog` 单测、`check:client-contracts`、`contract-inventory --check`、`check_platform_parity.py`、`docs_check.py` 全部通过。
