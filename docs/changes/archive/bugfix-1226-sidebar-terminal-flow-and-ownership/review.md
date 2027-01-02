# bugfix-1226-sidebar-terminal-flow-and-ownership — 审查记录与验收证据

- **Reviewed HEAD**: `b018e5e9c801a5d95d20affc3dae5c9514427b26`
- **最终结论**: `Approved`
- **覆盖问题**: 审计项 **R2-P05**（高输出终端防静默丢日志，采纳决策 D3 终端流内暗色分隔提示）与 **R2-P06**（终端初始化、重启与工作区切换代次所有权）
- **Findings**: `0 CRITICAL / 0 WARNING`

## 审查结果

| 审查维度 | 判断 | 证据摘要 |
|---|---|---|
| R2-P05 混合背压与终端流内暗色省略提示 | `pass` | `DesktopTerminalStream` 仅对 `JSON.parse` 做 `try/catch` 不吞 `onOutput`/`onResync` 异常，透传 `skipped` 并提供幂等 `pause()`/`resume()`；`sidebar-terminal-runtime.ts` 实现 `64 KiB` 分片写入、`2 MiB` / `512 KiB` 写入回调水位背压、`8 MiB` 队列上限与异常截断保护，仅在 `resync(skipped > 0)` 或极端前端队列溢出时在终端正文流内写入一行暗色 ANSI 分隔提示（连续溢出合并单行），`sidebar-terminal-view.tsx` 不渲染顶部截断横幅；后端 `TerminalFlowControl` + RAII `TerminalSubscriberGuard` 在断连/退出时立即释放暂停计数，不卡死后台子进程。 |
| R2-P06 单飞串行化与代次所有权 | `pass` | `SidebarTerminalManager` 引入 `Weak` per-tab 异步单飞锁与单调 `teardown_generation`；`handle_sidebar_terminal_create` 在 `resolve_terminal_cwd().await` 后及 `create_session_checked` 入表前双重核验 `context_epoch`/归属/代次，变更即返回 `409 desktop_session_changed`；支持 `force_new: true` 原子替换与 `reattached` 标记；前端迟到响应仅回收未复用且非当前采纳的新建会话，`handleRestart` 具备卸载与 `tabId` 守卫。 |
| 契约、单测与多端门禁 | `pass` | `packages/product-contracts/src/desktop-http.ts` 可选字段与 `desktop-shell-protocol.json`（macOS `12` / Windows `13`）、`generated_desktop_http.rs`、`generated_desktop_local.rs` 完整同步；Rust 11+5+1+5 项单测与宿主集成测试、前端 3 组 12 项 Vitest、`npm --prefix src/IM/frontend run build`、`check:client-contracts`、`check_source_size.py`、`check_platform_parity.py`、`test_test_naming_and_size_contract.py` 全绿；全部单测文件均严格 `<= 400` 行。 |

## 自动化验证记录

- Rust 终端与流控集成测试：`cargo test --lib sidebar_terminal` (`11 passed, 0 failed`)、`cargo test --lib host_server::tests::terminal` (`5 passed, 0 failed`)、`cargo test --lib host_server::tests::http_contract` (`5 passed, 0 failed`)、`cargo test --lib updater::tests::validates_manifests` (`1 passed, 0 failed`)
- 前端终端单测与生产构建：`npx vitest run src/desktop/desktop-terminal-stream.test.ts src/features/chat/artifacts/sidebar-terminal-runtime.test.ts src/features/chat/artifacts/sidebar-terminal.test.tsx` (`3 files, 12 passed`)、`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过
- 契约与仓级门禁：`pnpm run check:client-contracts` 通过、`python scripts/check_source_size.py` 阻断 `0` 份、`NANO_TEST_BASE_REF=origin/develop python -m pytest tests/contract/test_test_naming_and_size_contract.py` (`2 passed`)、`python scripts/check_platform_parity.py --base-ref origin/develop` 通过、`python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1226-sidebar-terminal-flow-and-ownership` 通过

## 流程收口

- **开放问题**: 无
- **归档路径**: `docs/changes/archive/bugfix-1226-sidebar-terminal-flow-and-ownership/`
