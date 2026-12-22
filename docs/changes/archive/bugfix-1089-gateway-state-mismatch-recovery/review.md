# bugfix-1089-gateway-state-mismatch-recovery: Review

## 范围与版本

- 本次问题与修复记录：[fix.md](fix.md)
- Reviewed HEAD：`8e213f8cd5341dd9631e361655746886726caf21`
- 基线范围：`origin/develop`（`9088db43e`）.. `8e213f8cd5341dd9631e361655746886726caf21`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Node `.gateway-state.json` 路径失配死进程/PID 复用安全自愈与活外配置 fail-closed 拒绝（`apps/node/src/lifecycle.ts`、`local-admin.ts`） | `change-code-review`（独立只读 subagent `ee84e53b-d278-465b-9a35-9c23938c9679`） | `pass` | 核对 `inspectGatewayStateConflict` 的 `realpath` 归一、Windows boot filetime + `processBirth` 校验与持锁变更路径（`stop`/`restart`/`start`/`ensure-started`）才清理陈旧状态文件；`status`、`autostart-off`、`waitForStartup`、`stopForDesktopExit` 与 `inspect` 保持只读不删文件；活外配置冲突在 `inspect`/`supervisionOnly` 返回 `state_conflict`，`controlLocalNodeLifecycle` 返回 HTTP 409 `gateway_config_mismatch`。审查后已合入非阻塞加固：空白/非字符串 `process_start` 一并 fail closed。`desktop-local-admin.test.ts` 11/11、`lifecycle.test.ts` 新增及核心回归通过。 |
| 共享线契约与 Rust 校验器同步（`packages/product-contracts/`、`apps/desktop/src/generated_desktop_*.rs`） | `change-code-review`（独立只读 subagent `ee84e53b-d278-465b-9a35-9c23938c9679`） | `pass` | `state_conflict` 与 `local_node_error` 均为可选/可空增量字段，不破坏既有调用方与测试；`generated_desktop_http.rs` 与 `generated_desktop_local.rs` 校验逻辑与 Zod schema 一致，`generate-desktop-http.ts --check` 与 `generate-client-contracts.ts --check` 均通过，`desktop-local.test.ts` 10/10。 |
| Desktop Rust 宿主状态暴露、并发锁顺序、通知去重与恢复清除（`apps/desktop/src/local_node.rs`、`host_server.rs`、`lib.rs`） | `change-code-review`（独立只读 subagent `ee84e53b-d278-465b-9a35-9c23938c9679`） | `pass` | `set_node_supervision_error` / `clear_node_supervision_error` 均在释放写锁后再读 `host_config` 并调用 `ui_bridge.notify_host_context_updated()`，无死锁环；按 `storage_key` 严格隔离，仅状态实际变化且命中活动团队时通知，保留 30s→300s 退避与 WARN 去重；清除覆盖 `Ok(true)`、退出登录、切换账号、升级回滚、`handle_local_lifecycle`（`start`/`restart`/`stop`）与 `handle_local_connect` 成功；`cargo test --lib supervision_` 2/2 与 `enforces_deep_link_confirmation` 1/1 通过。 |
| 前端节点管理卡片中文可操作报错与恢复自动清除（`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`） | `change-code-review`（独立只读 subagent `ee84e53b-d278-465b-9a35-9c23938c9679`） | `pass` | `inspect.state_conflict`、`context.local_node_error` 与手动启动 HTTP 409 均展示中文可操作提示与 `role="alert"`，不暴露原始英文 stderr 堆栈；审查后已补齐 `activeStorageKey` 变化时重置 `contextError` 及 `lifecycleMutation.onSuccess` 显式同步 `state_conflict: next.state_conflict`。相关 vitest 3 个文件 22/22（含加固后复跑 `desktop-local-computer-card.test.tsx` 3/3）通过。 |
| Current Spec 核对（`docs/specs/gateway/service-lifecycle.md`） | `change-code-review`（独立只读 subagent `ee84e53b-d278-465b-9a35-9c23938c9679`） | `aligned` | `docs/specs/gateway/service-lifecycle.md:163` 已与实现同步（区分死进程/PID 复用失配的持锁安全自愈与活进程/缺 birth 失配的 fail-closed 拒绝与 UI 提示），未发现其他 current spec 冲突；同步修正 `fix.md` 对 `desktop-local-wire.ts` / `desktop-http.ts` 复用范围的表述。 |

## Findings 与关闭

- 阻塞 findings：无（0 项）。
- 审查后已顺手关闭的非阻塞建议（已并入 `8e213f8cd` 并复跑对应测试通过）：
  1. `apps/node/src/lifecycle.ts`：`process_start` 判空收紧为 `typeof state.process_start !== "string" || state.process_start.trim().length === 0`，防止受损 JSON 误判为 `dead_mismatch`。
  2. `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`：`useEffect` 监听 `activeStorageKey` 变化先清空 `contextError`，且 `lifecycleMutation.onSuccess` 显式写入 `state_conflict: next.state_conflict`。
  3. `docs/changes/archive/bugfix-1089-gateway-state-mismatch-recovery/fix.md`：修正 `desktop-local-wire.ts` 与 `desktop-http.ts` 复用的表述。
- 留作后续独立跟进的非阻塞备注：
  - `connectLocalNode`、`updateLocalNodeConfig` 及 `local-admin.ts` 其余 `gatewayState(config.path)` 调用点存在既有未统一为 `GatewayConfigMismatchError`/HTTP 409 的路径（仍保持 fail-safe 不误杀进程）。
  - `record_supervision_error` 可后续同时结合 `code == "gateway_config_mismatch"` 判断退避，并在登出/移除团队时主动清理内存中对应 `storage_key` 的残留条目。
  - 本地复用主仓 `src/IM/frontend/node_modules` 缺少最新 `develop` 依赖 `@xterm/*`，全量 `tsc -b` 仅在无关文件 `sidebar-terminal-runtime.ts` 报错；本单文件无 TS 错误，待远端 CI 在完整依赖下核验。
  - 注：独立审查者尝试读取外部 `change-code-review/SKILL.md` 受系统边界拦截，按派发清单完成完整静态 diff 审查。

## 流程收口

- 重要目标和关键修复覆盖：已完成问题 #11 的死进程 `.gateway-state.json` 安全自愈与活外配置冲突向桌面检查/上下文/UI 透出的完整闭环，补齐 Node、Desktop Rust 与 Frontend 回归单测。
- 开放问题：无
- 临时测试资源回收：所有单测使用 `mkdtemp` / `tempfile::tempdir()` 并在 `finally` / Drop 中回收，无遗留后台进程或运行目录；未提交 `node_modules/`、`target/`、`lib/` 或 `src/IM/frontend/dist/`。
- 交付范围与剩余事项：归档本 unit、推送分支 `unit/bugfix-1084-gateway-state-mismatch-recovery` 并创建目标为 `develop` 的 PR，等待用户评审与合入；开发 worktree 按合入后清理规则保留至 PR 合入。
