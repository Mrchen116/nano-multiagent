# bugfix-1244-windows-cua-probe-and-repair: Review

## 范围与版本

- **Change Unit**：`docs/changes/archive/bugfix-1244-windows-cua-probe-and-repair/`（[`spec.md`](spec.md)、[`design.md`](design.md)、[`design-review.md`](design-review.md)）
- **Base**：`origin/develop` (`4b4e800b0`)
- **Reviewed HEAD**：`unit/bugfix-1244-windows-cua-probe-and-repair` (`HEAD`)
- **Validated At**：`unit/bugfix-1244-windows-cua-probe-and-repair`
- **整体结论**：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R3-20 Windows `doctor --json` 严格 fail-closed 解析与 Session 0 保留 | `change-code-review` · 单元测试与代码核验 | **`pass`** | `evaluateWindowsDoctorOutput()` / `evaluateWindowsDoctorResult()` 拒绝空输出、非法 JSON、空 `probes`、无通过探针、`ok: false` 及纯文本报错；保留 Session 0 诊断；`computer-cua-probe-and-repair.test.ts` 全量通过。 |
| D3 系统驱动完整性校验、移除 `--version` 盲判 `ready`、自动回退内置 0.87.0 及 `DesktopBackend` 已验证二进制启动 | `change-code-review` · Node 与 Rust 双侧回归测试 | **`pass`** | Node（`desktop-status.ts`、`desktop.ts`）与 Rust（`desktop_driver.rs`）均要求 Windows 系统候选具备同目录 `cua-driver-uia.exe`；旧版 `0.38.0` 系统驱动不再误判 `ready` 并自动回退/解压内置 `0.87.0`；系统候选报 Session 0 时绝不回退掩盖；显式环境变量覆盖保持生效；`DesktopBackend.client()` 通过 `getLastVerifiedCuaDriver()` 启动已验证二进制。 |
| R3-21 `.cua-driver-ready.json` 文件级 SHA-256 校验、损坏自愈、`repair: true` 强制原子重解压与 `12_000ms` 超时预算 | `change-code-review` · Node 与 Rust 实测回归 | **`pass`** | `desktop-driver-extract.ts` 与 `desktop_driver.rs` 均在 `.cua-driver-ready.json` 记录 `files` SHA-256 并兼容旧版无 `files` 标记；损坏二进制在常规与 `repair: true` 路径均可触发原子重解压恢复；`node.desktop_control.ensure` 与 `ensureDesktopDriverRunning` 修复预算调整为 `12_000ms`（严格 <= 15s RPC 上限）。 |
| 构建、单测与仓库门禁（源码行数、归档闭环、五端对齐、依赖边界） | `change-code-review` · 本地全量门禁执行 | **`pass`** | `cargo test --manifest-path apps/desktop/Cargo.toml --lib local_node::desktop_driver` 3/3 通过；`@nano/cli-runtime` 与 `@nano/node` 构建通过；Vitest 回归测试（`computer-cua-probe-and-repair`、`computer-desktop-upgrade-and-windows`、`computer-desktop-protocol-087`、`computer-desktop-windows-uwp`、`desktop-control-ensure`、`node-rpc-policy-contract`）全部通过；`check_source_size.py` 0 阻断；`check_change_unit_archived.py` 与 `check_platform_parity.py` 通过。 |

## Findings 与关闭

- 当前存活 Findings：无（0 项）。

## 流程收口

- **总评**：Approved
- **开放问题**：无
- **剩余事项**：推送分支 `unit/bugfix-1244-windows-cua-probe-and-repair` 并创建指向 `develop` 的 PR，保留开发 worktree 待 PR 合入后清理。
