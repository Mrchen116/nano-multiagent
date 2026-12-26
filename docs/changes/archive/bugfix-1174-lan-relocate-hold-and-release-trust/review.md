# bugfix-1174: 修复局域网换址空闲门控死锁与同源私有发布源信任迁移 — 交付审查记录

## 范围与版本

- **Change Unit**：`bugfix-1174-lan-relocate-hold-and-release-trust`
- **执行基线 (`executed_base`)**：`65e5b1b59`（`origin/develop`）
- **受审提交 (`validated_at`)**：`1650e5f23edf21053563246871f6895ca62bf9fa`
- **最终结论**：`Approved`

## 审查结果

| 审查编组 / 能力 | 范围与证据 | 判断 |
|---|---|---|
| `change-code-review`（含 Round 2 复审关闭） | 审阅 `65e5b1b59..1650e5f23` 全量实现与修复补丁：确认 Node 侧 `change-gate.ts` / `runtime-partitions.ts` / `local-node-service.ts` / `local-bridge.ts` / `relay-session.ts` 放行无任务冷启动、分区降级与升级前无 `lan_im_id` 空载换址，不透传 `allowUnavailablePartitions` 至子进程、不弱化常规 `NodeUpdater` 离线拒单，且 `holdLanMove` 拒单前同步 `await resumeChange` 确保准确返回 `node_busy` 并清零屏障；Desktop 侧 `lan.rs` 区分 `lan_move_node_busy` / `lan_move_node_unresponsive` / `lan_move_foreign_owner` 且 `force: true` 严格受 `Supervise` `managed_online` 归属守卫保护；同源私有发布源通过 `<desktop_home>/trusted-release-overrides.json` 保留跳链并在 Desktop（含未绑定纯聊天用户）与 Node 双端生效，官方覆盖安装自动清理且绝不提权官方包或独立发布机；`parse_desktop_release_manifest_detailed` 三步准确区分 `release_source_untrusted` 与 `manifest_verification_failed` | `pass` |
| `corrected-delta` | 校对 `specs/im/desktop-client.md` 与最终实现及 `docs/specs/im/desktop-client.md` 合并结果，两条既有 Requirement 锚点、全部保留 Scenario 及新增换址门控、强制停止兜底、同源发布源迁移与双错误提示条款完全一致 | `aligned` |
| `product-journey-review` | 在真实隔离 `apps/node` 进程（绑定与无 `lan_im_id` 旧配置直连死旧局域网 IP）+ 真实编译 `crewden-desktop --headless-host` + 真实构建 `src/IM/frontend/dist` + 真实本地 HTTP IM/清单端点（`1440×900` Chromium）核实：真实 `apps/node` 空载直通 `local.lan.hold`、并发冲突报 `node_updating`、异账号报 `foreign_owner`；真实 `crewden-desktop` 读取活节点 PID 展示换址面板、遇忙与无响应展示双语原因及「强制停止并更新地址」二次确认、取消保态、确认提交 `force: true`；真实 Rust 更新器零拦截全链路展示未信任源报 `release_source_untrusted`、损坏清单报 `manifest_verification_failed`、同源迁移后恢复发现 `v0.4.10` 并展示「下载并升级客户端」。关键旅程录屏原件位于本机证据目录 `/Users/czj/.cache/nano-evidence/journeys/bugfix-1174-lan-relocate-hold-and-release-trust/01-lan-relocate-and-release-trust-after.mp4`（8.44s，`1440×900`，h264） | `pass` |

## 历史问题闭环

| Finding | 严重度 | 状态 | 闭环核实 |
|---|---|---|---|
| `F1`：`apps/node/src/local-node-service.ts` `holdLanMove` 在 `!ready` 时未 `await resumeChange`，导致返回 `undefined` 时 `holding` 尚未清空、`local-bridge.ts` 误报 `node_updating` 且短暂残留锁 | Warning | `closed` | 在 `1650e5f23` 改为 `if (!ready && !options.stopping()) { await resumeChange(operationId).catch(reportError); }`，并在 `apps/node/tests/lan-identity.test.ts` 新增真实 `createChangeGate` + `createLocalNodeService` 联合回归测试（覆盖 `busy()` 为真与分区返回 `{ ready: false }` 均返回 `node_busy` 且 `gate.updating() === false`），并重建 `apps/node` |
| `F2`：`apps/desktop/src/lan.rs` 测试注释提及清除旧 `release_source_untrusted` 错误但未实际植入并断言 | Info | `closed` | 在 `apps/desktop/src/updater.rs` 增加 `#[cfg(test)] seed_failed_error_for_test`，并在 `lan.rs` 集成测试中植入 `release_source_untrusted` 后断言换址完成重置为 `phase == "idle"` 且 `error_code == None` |

## 验证命令摘要（基线 `1650e5f23`）

- `pnpm run check:client-contracts` — PASS
- `pnpm run inventory:contracts` — PASS（0 errors）
- `pnpm run typecheck` — PASS
- `pnpm exec vitest run apps/node/tests/lan-identity.test.ts apps/node/tests/node-release.test.ts apps/node/tests/relay-session.test.ts apps/node/tests/runtime-partitions.test.ts apps/node/tests/local-node-service.test.ts` — 5 files, 75/75 PASS
- `CARGO_TARGET_DIR=/Users/czj/Repos/nano-multiagent/apps/desktop/target cargo test --manifest-path apps/desktop/Cargo.toml --lib -- lan:: updater:: local_node::` — 37 passed, 0 failed, 1 ignored
- `npm --prefix src/IM/frontend run test -- src/desktop/desktop-lan.test.tsx src/desktop/desktop-update-entry-points.test.tsx` — 2 files, 27/27 PASS
- `npm --prefix src/IM/frontend run build` — PASS
- `PYTHON=.venv/bin/python ./scripts/docs-check` — PASS

## 流程收口

- **整体结论**：`Approved`
- **开放问题**：无
- **非阻塞局限**：当前验证宿主机 `en0` 为非 RFC1918 网段，浏览器场景 1 仅对 `/desktop/v1/lan/verify` 与 `/desktop/v1/lan/commit` 注入确定性响应，真实 Rust `lan::relocate` 归属守卫、强制停机与同源迁移逻辑由 Rust 集成测试与独立真实 `apps/node` 进程 IPC 补齐；Windows 真实运行由 CI 覆盖。
