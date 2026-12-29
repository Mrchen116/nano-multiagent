# bugfix-1244: Windows CUA 驱动探活 Fail-Closed、旧系统驱动自动回退与损坏修复重解压 — 技术方案

> 对齐: [spec.md](spec.md)

## 根因与方案总览

1. **Fail-Closed Doctor 解析器（`packages/cli-runtime/src/computer/desktop-windows-doctor.ts`）**：
   - 新增 `evaluateWindowsDoctorResult()` 返回 `{ status, isSessionZero }`，并保持 `evaluateWindowsDoctorOutput()` 对外签名兼容。
   - 仅当 stdout 经 `trim()` 以 `{` 开头且解析为非空普通 JSON 对象、不含 Session 0（顶层 `session_id === 0` 或 `interactive session` 非 ok / Session 0 探针）、不含 `error|fail|failed` 探针、`probes` 为非空数组、`ok !== false` 且至少存在一个 `ok|pass|passed` 探针时，才返回 `state: 'ready'`。
   - 空输出、非法 JSON、空探针、全 `warn` 或纯文本报错一律返回 `state: 'start_failed'`，并在文本匹配 Session 0 时保留 `isSessionZero: true` 与 Session 0 提示。
2. **候选校验、内置自动回退与已验证二进制绑定（Decision D3）**：
   - `packages/cli-runtime/src/computer/desktop-status.ts`：
     - 移除 `doctor --json` 报 `unexpected argument|unrecognized|unknown option` 后执行 `--version` 盲判 `ready` 的捷径。
     - Windows 系统候选（除显式覆盖 `CREWDEN_CUA_DRIVER_APP` / `NANO_CUA_DRIVER_APP` / `CREWDEN_CUA_DRIVER_PATH` 外）必须同时存在 `cua-driver.exe` 与同目录 `cua-driver-uia.exe`。
     - `probeWindowsDesktopStatus()` 按优先级逐个探测候选：任一通过则记录 `lastVerifiedDriver` 并立即返回；命中 Session 0 则立即返回 Session 0 `start_failed`（不回退掩盖）；其余失败则继续回退到内置 0.87.0 候选。
     - `runEnsureDesktopDriver()` 在 Windows 非 Session 0 失败且无显式覆盖时，传入 `{ force: opts?.repair === true, allowBundledOverSystem: true }` 解压或修复内置 0.87.0 并重新探活。
   - `packages/cli-runtime/src/computer/desktop.ts`：
     - `DesktopBackend.client()` 通过 `getLastVerifiedCuaDriver(status.install_source) ?? resolveCuaDriverApp()` 获取已通过探活的二进制，避免回退内置成功却在启动 MCP 时再次选中损坏/旧版系统 exe。
   - `apps/desktop/src/local_node/desktop_driver.rs`：
     - `resolve_existing_system_cua_driver_excluding()` 在 Windows 上要求系统候选同时具备 `cua-driver.exe` 与同目录 `cua-driver-uia.exe`（并排除 `<helpers>` 目录本身），确保残缺系统驱动不会跳过冷启动内置驱动解压。
3. **提取文件 SHA-256 完整性标记与强制原子重解压（R3-21）**：
   - 拆出独立模块 `packages/cli-runtime/src/computer/desktop-driver-extract.ts` 承接锁、Windows 瞬态重试、压缩包与文件 SHA-256 校验、原子替换与 `.cua-driver-ready.json` 原子写入，保持 `desktop-status.ts` 精简在 800 行以内。
   - Node 与 Rust 的 `.cua-driver-ready.json` 均新增 `files: Record<string, string>`（Windows 为 `cua-driver.exe`、`cua-driver-uia.exe`；macOS 为 `Contents/MacOS/cua-driver`），向下兼容旧版缺失 `files` 的标记（视作过期触发一次修复升级）。
   - `extractBundledCuaDriverIfSeedPresent(signal, { force?, allowBundledOverSystem? })`：常规路径逐项核对 `marker.files` 非空与实际文件 SHA-256；`force: true` 跳过标记短路并强制原子重解压；macOS 在 `repair: true` 重解压前先执行一次 `stop` 清理卡死守护进程。
   - `apps/desktop/src/local_node/desktop_driver.rs` 在 Windows 与 macOS 解压路径同步执行 `verify_ready_marker_files()` 与 `hash_required_driver_files()`，冷启动即可自愈损坏二进制。
4. **修复超时预算对齐**：
   - `packages/cli-runtime/src/computer/desktop-status.ts` 在 `opts?.repair === true` 时将内部预算下限提升至 `12_000ms`；`apps/node/src/node-command-handlers.ts` 将 `node.desktop_control.ensure` 超时从 `10_000ms` 提升至 `12_000ms`（严格低于 15s RPC 策略上限）。

## 五端对齐矩阵

| 平台 | 处置方式 | 改动落点与验证投影 |
|---|---|---|
| Web | platform-exempt | 不触及 Web 前端 UI 或共享契约，既有设置页状态展示与一键重试直接复用 `node.desktop_control.ensure` |
| Desktop (macOS) | native-sync | 更新 `apps/desktop/src/local_node/desktop_driver.rs`，在 macOS 随包解压路径补齐 `Contents/MacOS/cua-driver` 的 `files` SHA-256 校验与写入，防损坏短路；验证投影：Cargo 编译与 `local_node::desktop_driver` 单元测试 |
| Desktop (Windows) | native-sync | 更新 `apps/desktop/src/local_node/desktop_driver.rs`，校验 Windows 系统候选必须具备同目录 `cua-driver-uia.exe`，并升级 `.cua-driver-ready.json` 按提取文件 SHA-256 自愈损坏二进制；验证投影：`cargo test --manifest-path apps/desktop/Cargo.toml --lib local_node::desktop_driver` |
| iOS | platform-exempt | 不触及 iOS 客户端与共享契约，既有恢复卡片与状态模型无协议变化 |
| Node (macOS / Windows / Linux) | native-sync | 更新 `packages/cli-runtime/src/computer/{desktop-windows-doctor.ts,desktop-driver-extract.ts,desktop-status.ts,desktop.ts}` 与 `apps/node/src/node-command-handlers.ts`，实现 fail-closed 探活、旧系统驱动自动回退内置 0.87.0、按文件 SHA-256 自愈与强制重解压及 `12_000ms` 修复预算；验证投影：`@nano/cli-runtime`、`@nano/node` 构建与 Vitest 回归测试 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码、安全与跨端驱动一致性审查 | Windows `doctor` 解析是否严格 fail-closed、旧/残缺系统驱动是否正确回退内置且不掩盖 Session 0、`DesktopBackend` 是否启动已验证二进制、Node 与 Rust 的 `.cua-driver-ready.json` 文件 SHA-256 校验与强制原子重解压是否闭环、源码与测试规模是否达标？ | `change-code-review`（交付收尾审查） | 核对最终 diff、`cargo test local_node::desktop_driver`、`@nano/cli-runtime` 与 `@nano/node` 构建、Vitest 回归测试与仓库 CI 门禁脚本（`check_source_size.py`、`check_change_unit_archived.py`、`check_platform_parity.py`） |
