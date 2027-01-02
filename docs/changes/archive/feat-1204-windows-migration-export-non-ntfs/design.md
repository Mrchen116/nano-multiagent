# feat-1204: Windows Solo Docker 迁移包支持导出到 FAT32/exFAT/SMB 与本机私有暂存隔离 — 技术设计

## 整体思路

围绕 **私有原语精准分类与零残留 → 独立打包/发布模块（私有暂存隔离 + 三档安全发布）→ 桌面协议同步与成功页提醒** 三层做根因重构，彻底消除对目标目录必须为同卷 NTFS 的隐式假设，同时严守本地 NTFS 私有 ACL 不回退：

1. **Windows 私有文件与目录原语扩展（`apps/im-server/src/windows-private.ts`）**：
   - 保持并复用既有的 `resolveWindowsSystemRoot()` 与 `unlinkWithRetry()`；将 `createWindowsPrivate(path, kind)` 的 `kind` 扩展为 `'secret' | 'export' | 'archive'`，并抽离纯函数 `mapWindowsPrivateExitCode(status, kind)` 便于跨平台单测：
     - `'secret'`：完全保持既有行为（原子 `CreateNew` + 私有 ACL + `Assert-PrivateAcl` + 写入 32 字节随机密钥；并发 `80`/`183` 返回 `0`）；
     - `'export'`：创建带 `ContainerInherit,ObjectInherit` 私有 ACL 的暂存目录并在其内创建 `archive.tmp`（`Assert-PrivateAcl` 通过后直接 `return`，不写密钥）；
     - `'archive'`：以 `CreateNew` + `FileSecurity`（仅当前用户 `FullControl`、禁用继承）创建单个空的成品目标文件，执行 `Assert-PrivateAcl` 通过后提前 `return`（绝不写入 `'secret'` 的 32 字节随机密钥）；若目标文件已存在（`FACILITY_WIN32` `80`/`183`），直接退出 `183` 映射为 `EEXIST`，绝不删除或覆盖已有导出包。
   - **校验失败零残留清理（消除 FAT32/exFAT 0 字节残留）**：
     - PowerShell 5.1 脚本显式追踪 `$createdDir = $false`、`$createdFile = $false`、`$succeeded = $false`；
     - `finally` 中先调用 `$file.Dispose()` 释放句柄，仅当 `!$succeeded` 时按标志清理：若 `$createdFile` 为 `$true` 则删除新建的 0 字节 `$filePath`，若 `$createdDir` 为 `$true` 则递归删除新建的空暂存目录 `$dirPath`；若 `CreateNew` 本身报 `80`/`183` 则 `$createdFile` 仍为 `$false`，绝不删除已有目标文件。
   - **严格退出码分类（绝不在本地 NTFS 上静默降级）**：
     - 磁盘满（`FACILITY_WIN32` `0x80070000` 且低 16 位为 `39` 或 `112`）→ 退出码 `112` → `code: 'ENOSPC'`；
     - 目标已存在（`'archive'`/`'export'` 且 `FACILITY_WIN32` 低 16 位为 `80` 或 `183`）→ 退出码 `183` → `code: 'EEXIST'`；
     - 非 NTFS / 不支持 ACL（退出码 `50` → `code: 'EACLUNSUPPORTED'`）仅限以下明确场景：
       1. `Assert-PrivateAcl` 抛出的 `'Expected private IM ACL'`（文件系统忽略了传入私有安全描述符）；
       2. `PlatformNotSupportedException` / `NotSupportedException`；
       3. 确认属于 `FACILITY_WIN32`（`($hr -band -65536) -eq -2147024896`）的明确不支持错误码：`1`（`ERROR_INVALID_FUNCTION`）、`50`（`ERROR_NOT_SUPPORTED`）、`1332`（`ERROR_NONE_MAPPED`）、`1338`（`ERROR_INVALID_SECURITY_DESCR`）；
       4. `UnauthorizedAccessException` **仅当目标路径确认位于 UNC/网络共享（`\\...` 或 `DriveType -eq 'Network'`）或明确非 NTFS/ReFS 文件系统（`DriveFormat -notin 'NTFS','ReFS'`）时**才退出 `50`；若在本地 NTFS/ReFS 卷上抛出 `UnauthorizedAccessException`，严格退出 `5`（映射 `code: 'EACCES'`）并由上层直接报错，绝不静默降级写入弱权限文件；
     - 其余未预期错误 → 退出码 `1` → 通用失败 `Error`。

2. **按职责拆出打包与发布模块（`apps/im-server/src/docker-migration-archive.ts` + `docker-migration-export.ts`）**：
   - 因 `apps/im-server/src/docker-migration-export.ts` 现状已 752 行（距 `check_source_size.py` 800 行红线仅余 48 行），将 `ustar`/PAX 归档构建、本机私有暂存准备（`preparePrivateStagingDir`）、历史残留清理与三档成品发布（`publishArchiveFile`）抽离至独立内聚模块 `apps/im-server/src/docker-migration-archive.ts`，保持两文件均远低于 800 行且职责单一。
   - **私有暂存根解析与防重叠/并发安全（`preparePrivateStagingDir`）**：
     - 候选项按顺序：`[join(dirname(resolvedSourceDb), ".migration-staging"), resolveUserTempStagingRoot()]`；
     - **防 `outputDir` 重叠**：对每个候选根检查 `relative(resolvedOutputDir, candidateRoot)`，若 `rel === ""` 或 `(!rel.startsWith("..") && !isAbsolute(rel))`（即候选根位于 `resolvedOutputDir` 内或与之相同），直接跳过，严格保证任何明文暂存目录绝不创建在 `outputDir` 内；
     - **共享 `tmpdir()` 多用户与并发安全**：`resolveUserTempStagingRoot()` 在 POSIX 上按 UID 隔离为 `join(tmpdir(), "crewden-migration-staging-<uid>")`，并通过 `lstat` 核验非符号链接且 `uid === process.getuid()`（若目录异常则回退 `mkdtemp(join(tmpdir(), "crewden-migration-"))`）；在共享临时根中仅清理 `mtimeMs` 超过保守过期阈值（2 小时）的陈旧 `.staging-*` 目录，避免误删并行导出/测试在途暂存目录；同时对 `resolvedOutputDir`（新版不再在其内建暂存）仍无条件清理遗留旧版 `.staging-*` 目录；
     - **只读与非 NTFS 候选回退**：创建候选目录或调用 `createWindowsPrivate(stagingDir, "export")` 遇到 `EACLUNSUPPORTED`、`EROFS`、`EACCES`、`EPERM` 时自动尝试下一个本地候选；遇到 `ENOSPC` 绝不回退，立即映射 `507 disk_space_exhausted`；若所有候选均无法建立本地私有暂存目录则直接报错，绝不退回明文暂存到非 NTFS 卷；
     - 导出完成或异常在 `finally` 中 `rm(stagingDir, { recursive: true, force: true })` 彻底回收。
   - **三档安全成品发布（`publishArchiveFile`）**：
     - `writeTarGzArchive` 始终先将完整 `.tar.gz` 写入私有暂存目录内的 `archive.tmp`（Windows 打开已创建的 `archive.tmp` 使用 `flags: "r+"`；POSIX 使用 `mode: 0o600`），流写完成后交由 `publishArchiveFile` 发布到 `destinationTarGzPath`：
       - **Windows 路径**：
         1. **档位 1（同卷 NTFS 硬链接）**：尝试 `link(tempPath, destinationTarGzPath)`。成功则返回 `{ storageAclProtected: true }`（O(1) 零拷贝，严格保留私有 NTFS ACL）；
         2. **档位 2（跨卷 NTFS 私有流写）**：当 `link` 抛出跨卷/无硬链接错误码（`EXDEV` / `EPERM` / `ENOTSUP` / `ENOSYS` / `EINVAL` / `EACCES` / `ENOLINK`）时，调用 `createWindowsPrivate(destinationTarGzPath, "archive")` 创建带严格私有 NTFS ACL 的目标文件；仅在 `createWindowsPrivate` 成功之后执行 `pipeline(createReadStream(tempPath), createWriteStream(destinationTarGzPath, { flags: "r+" }))`，若流写中途失败则用 `unlinkWithRetry(destinationTarGzPath)` 清理半成品再抛出；若 `createWindowsPrivate` 自身抛 `EEXIST` / `ENOSPC` / `EACCES` 则绝不删除已有目标文件，直接抛出（`ENOSPC` 映射 `507`）；
         3. **档位 3（FAT32/exFAT/SMB 非 ACL 卷降级）**：仅当档位 2 的 `createWindowsPrivate(..., "archive")` 抛出 `code === "EACLUNSUPPORTED"` 时，执行 `pipeline(createReadStream(tempPath), createWriteStream(destinationTarGzPath, { flags: "wx", mode: 0o600 }))`（非覆盖独占写入；失败时仅当 `(error as NodeJS.ErrnoException).code !== "EEXIST"` 才调用 `unlinkWithRetry(destinationTarGzPath)` 清理半成品，绝不误删同名已有归档），成功后返回 `{ storageAclProtected: false, securityNotice: NON_NTFS_SECURITY_NOTICE }`。
       - **POSIX 路径**：
         1. 尝试 `chmod(tempPath, 0o600)` + `rename(tempPath, destinationTarGzPath)`；
         2. 若遇 `EXDEV`（跨文件系统挂载点），以独占非覆盖 `flags: "wx", mode: 0o600` 写入同目录临时文件后 `rename` 原子落位，中途失败清理临时文件。
     - **可测性设计**：`ExportDockerMigrationInput` 保留 `onBeforeArchive?: (ctx: { stagingDir: string }) => Promise<void> | void` 与可选底层原语注入 `platformOps`，在 macOS/Linux 上可确定性全分支单测 Windows 三档发布、`ENOSPC`、`EEXIST` 不覆盖/不误删、NTFS `EACCES` 不降级、候选只读/重叠回退与 POSIX `EXDEV`，同时在 Windows CI 跑真实原生 ACL 测试。
   - **返回值扩展**：`ExportDockerMigrationResult` 新增可选字段 `storage_acl_protected?: boolean` 与 `security_notice?: string`（正常 NTFS/POSIX 导出不附带 `security_notice`；降级写入非 NTFS/SMB 卷时附带明确中文清理提醒）。

3. **Desktop 协议同步与成功页提醒（`desktop-http.ts`、`desktop-shell-protocol.json`、`node-update.ts`、`solo_export.rs`、`solo-docker-export-dialog.tsx`）**：
   - 采用 **选项 A（同步递增双端 `shell_protocol`）**：
     - `packages/product-contracts/src/desktop-http.ts` 在 `soloDockerExportResult` 新增可选字段 `security_notice: z.string().nullable().optional()`；
     - 同步递增双端 `shell_protocol`（`desktop-darwin-arm64: 8 -> 9`，`desktop-win32-x64: 9 -> 10`）于 `packages/product-contracts/src/desktop-shell-protocol.json` 与 `packages/product-contracts/src/node-update.ts`；
     - 运行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol`（及 `scripts/generate-client-contracts.ts` 如需）重新生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`，保证原生宿主透传与协议门禁 100% 一致；
   - `apps/desktop/src/host_server/solo_export.rs`：将 CLI stdout JSON 中的非空 `security_notice` 透传到响应 JSON 并通过 `desktop_http::valid_solo_docker_export_reply` 校验；
   - `src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx`：在导出成功视图中，当 `result.security_notice` 非空时展示带清晰温和警示层次的状态条（`data-testid="docker-export-security-notice"`，`role="status"`，琥珀色提示卡与下方既有 `.desktop-bridge-privacy-note` 明确区隔），中文展示 `result.security_notice`，英文展示对等的清理安全提醒。

## 五端对齐矩阵

| 端 | 处置状态 | 说明 |
|---|---|---|
| `Web` | `platform-exempt` | Solo Docker 迁移包导出仅在 Desktop 本机托管团队内提供，纯浏览器 Web 端无此能力 |
| `Desktop (macOS)` | `native-sync` | 同步受益于本机私有暂存隔离与 POSIX 跨卷 `EXDEV` 导出兼容，共享 `solo_export.rs`、递增的 `shell_protocol` 与 `solo-docker-export-dialog.tsx` |
| `Desktop (Windows)` | `native-sync` | 核心目标端：本机 NTFS 私有暂存、`windows-private.ts` `archive` 原语与严格退出码分类、三档发布与非 NTFS/SMB `security_notice` 提醒 |
| `iOS` | `platform-exempt` | iOS 客户端不托管 Solo IM 服务，无 Docker 迁移包导出功能 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次仅改动 IM Server 导出子命令（`apps/im-server/`）、Desktop 原生宿主（`apps/desktop/`）、共享契约与前端弹窗，不涉及 `apps/node/` 节点运行时 |

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`（锚点：`### Requirement: Desktop 本机托管团队支持一键导出 7×24 Docker 自部署迁移包` 下的 `#### Scenario: 在线导出事务一致性 Docker 迁移归档并按官方容器契约无锁死登录与保留业务数据`）：
  - **MODIFIED**：保留既有全部条款，补充跨卷与非 NTFS 导出隔离约束：导出全过程的明文数据库快照与会话密钥暂存必须限制在本机私有暂存目录内（Windows 强制受 NTFS 私有 ACL 保护、POSIX 权限 `0o700`），绝不在目标导出目录留下明文暂存碎片；最终 `.tar.gz` 成品支持导出至跨盘符或 FAT32/exFAT/SMB 等不支持 NTFS ACL/硬链接的目标目录（同卷与跨卷 NTFS 均保持成品私有 NTFS ACL；目标卷不支持 NTFS ACL 时安全独占写入成品并在导出成功视图附加清晰的安全清理提醒）。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：私有暂存隔离、Windows 三档发布、协议版本同步与成功页提醒审查 | 1. `windows-private.ts` 是否在 ACL 校验失败时彻底清理已建 0 字节文件/空目录（不留残留阻塞档位 3 `wx`），且 `UnauthorizedAccessException` 在本地 NTFS/ReFS 严守 `EACCES` 绝不静默降级、`EEXIST` 绝不删已有文件；<br>2. `docker-migration-archive.ts` 暂存准备是否严格排除 `outputDir` 重叠、处理只读回退与共享 `tmpdir()` 并发/符号链接安全；三档发布是否覆盖同卷 NTFS / 跨卷 NTFS / 非 NTFS 降级 / `ENOSPC` / `EEXIST` / POSIX `EXDEV` 且两文件均低于 800 行；<br>3. `desktop-http.ts` / `desktop-shell-protocol.json` / `node-update.ts` / `generated_desktop_*.rs` / `solo_export.rs` / `solo-docker-export-dialog.tsx` 同步更新并通过全部契约、文档与对齐门禁。 | `change-code-review`（Gate 4） | 核查完整 git diff、`apps/im-server/tests/docker-migration-export.test.ts`（含退出码映射单测、三档发布、NTFS `EACCES` 不降级、`ENOSPC`、`EEXIST` 不误删、候选重叠/只读回退与 POSIX `EXDEV`）、`apps/desktop` `docker_export` 测试、前端新建 `solo-docker-export-dialog.test.tsx`、`check:client-contracts`、`contract-inventory --check`、`check_source_size.py`、`check_platform_parity.py`、`docs_check.py`。 |

**关键旅程录屏**：不需要（本单前端仅在既有导出成功视图增加一行可选 `security_notice` 状态提示条，未新增交互流程或弹窗层级，由单元与组件测试完整验证渲染与文案即可）。

## 风险与回退

- **风险 1**：递增 `shell_protocol`（macOS `8 -> 9`、Windows `9 -> 10`）会使已安装旧版桌面壳走原生安装包升级而非仅前端热切；这是确保原生 `solo_export.rs` 同步透传 `security_notice` 且遵守仓库不可变壳协议门禁的预期行为。
- **风险 2**：`windows-private.ts` PowerShell 5.1 清理逻辑必须先 `$file.Dispose()` 再删文件，避免 Windows 共享锁阻断删除；`unlinkWithRetry` 为档位 2/3 半成品清理提供杀毒锁重试兜底。
- **回退**：改动严格限定在迁移导出模块、壳协议递增与成功页提示条，无数据库 schema 变更，可整包安全回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

- IM Server 导出测试：`pnpm --filter @nano/im-server build && pnpm exec vitest run apps/im-server/tests/docker-migration-export.test.ts`
- Desktop Rust 宿主与契约测试：`cargo test --manifest-path apps/desktop/Cargo.toml docker_export`
- 壳协议单测：`pnpm exec vitest run packages/product-contracts/tests/desktop-shell-protocol.test.ts`
- 前端导出弹窗测试：`cd src/IM/frontend && npx vitest run src/features/settings/remote-access/__tests__/solo-docker-export-dialog.test.tsx`
- 契约与仓级门禁：`pnpm run check:client-contracts && pnpm exec tsx scripts/contract-inventory/index.ts --check && python3 scripts/check_source_size.py && python3 scripts/check_platform_parity.py && python3 scripts/docs_check.py`

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 本机私有暂存隔离、Windows 三档发布、壳协议同步与导出成功页安全提醒 | — | A | `apps/im-server/src/windows-private.ts`、`apps/im-server/src/docker-migration-archive.ts`（新建）、`apps/im-server/src/docker-migration-export.ts`、`apps/im-server/tests/docker-migration-export.test.ts`、`packages/product-contracts/src/desktop-http.ts`、`packages/product-contracts/src/desktop-shell-protocol.json`、`packages/product-contracts/src/node-update.ts`、`apps/desktop/src/generated_desktop_http.rs`、`apps/desktop/src/generated_desktop_local.rs`、`apps/desktop/src/host_server/solo_export.rs`、`apps/desktop/src/host_server/tests/asset_transfer.rs`、`src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx`、`src/IM/frontend/src/features/settings/remote-access/__tests__/solo-docker-export-dialog.test.tsx`（新建）、`docs/specs/im/desktop-client.md` | `[reviewer]` 1) `windows-private.ts` ACL 校验失败零 0 字节残留、本地 NTFS `UnauthorizedAccessException` 不静默降级、`EEXIST` 不删已有文件；2) `docker-migration-archive.ts` 暂存防重叠/只读回退/并发安全且两文件均 < 800 行，三档发布覆盖全部路径与错误码；3) 双端 `shell_protocol` 与 `generated_desktop_*.rs` / `solo_export.rs` / `SoloDockerExportDialog` 完整透传并清晰展示 `security_notice`；`[worker]` IM Server、Desktop Rust (`docker_export`)、壳协议单测、前端 Vitest 及全部契约/源码行数/五端对齐/文档门禁全绿且独立审查 `Approved` |
