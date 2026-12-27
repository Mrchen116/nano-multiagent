# bugfix-1068-proxy-ws-upgrade-and-upgrade-migrations: Review

## 范围与版本

- 本次问题与修复文档：[fix.md](fix.md)
- 基线分支：`origin/develop`
- Reviewed HEAD：`4bb68ba7d21fc18b4f9855d775db1c94d5abaf1c`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. Desktop 本地代理保留 `Upgrade` 与 `Connection: Upgrade` 并支持 Direct / SOCKS5 / 上游 HTTP 代理双向转发及 407 鉴权捕获 | `change-code-review`（独立 `research` subagent `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3`，`full`） | `pass` | 核对 `apps/desktop/src/network_proxy/broker.rs` 的 `is_upgrade_request`、`format_upgrade_connection_header`、`format_origin_form_request`、`format_upstream_http_proxy_request` 与 `handle_plain_http` 全部分支；`cargo test --manifest-path apps/desktop/Cargo.toml network_proxy` 12/12 通过（含新增单测与 Direct/上游 HTTP 代理 `ws://` 101 升级双向流集成测试）。 |
| 2. 非升级 HTTP GET 访问 `/im/ws/*` 返回 404 而非 500 | `change-code-review`（独立 `research` subagent `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3`，`full`） | `pass` | 核对 `apps/im-server/src/json-response.ts` 仅放行 `/im/ws/*` 路由空体 404，不影响任何 API 错误校验；`apps/im-server/tests/http-error-contract.test.ts` 覆盖全部 4 条 `/im/ws/*` 路由并通过。 |
| 3. `node.agent.role` 及其他非配置型迟到 Node RPC 回执正常消费，不再返回 400 `unsupported_message_type` | `change-code-review`（独立 `research` subagent `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3`，`full`） | `pass` | 核对 `apps/im-server/src/node-rpc.ts` 由 `nodeCommands` 自动派生非 inspection、非配置型 `CONSUMED_LATE_REPLIES`，严格保留 4 个配置型命令与未知帧的拒绝语义；`apps/im-server/tests/node-rpc.test.ts` 12/12 通过。 |
| 4. 旧版节点升级后 `cron_scheduling` 工具白名单幂等归一化与 Node/IM 指纹一致 | `change-code-review`（独立 `research` subagent `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3`，`full`） | `pass` | 核对 `packages/product-contracts/src/capabilities.ts`、`configuration.ts`、`apps/node/src/configuration.ts`、`apps/im-server/src/control.ts` 与 `agent-settings.ts`；仅替换旧工具名并保持不完整白名单被拒，双端指纹一致；`capabilities.test.ts`、`configuration.test.ts` 与 `upgrade-migrations.test.ts` 全绿。 |
| 5. 旧版 IM 数据库升级补齐 `agent_profiles.execution_mode` 并同步 `schema.sql` | `change-code-review`（独立 `research` subagent `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3`，`full`） | `pass` | 核对 `apps/im-server/src/db.ts` 新增不可变迁移 `agent-execution-mode-v1` 及 `schema.sql` 列同步；`apps/im-server/tests/upgrade-migrations.test.ts` 验证旧库重开后 `POST /im/v1/nodes/n1/agents` 返回 201 且新库列完整。 |
| 规范与契约偏差校对 | `change-code-review`（独立 `research` subagent `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3`，`corrected-delta`） | `no spec delta` | 5 项均为故障修复与升级兼容补齐，未改变对外客户端协议、UI 或长期架构契约；28 份契约与库存测试 119/119 通过。 |

## Findings 与关闭

无存活 findings（独立代码审查 `f922f58d-8522-4ca9-a64b-ad04a0f2d2f3` 确认 0 项阻塞或需修缺陷）。

## 流程收口

- 重要目标和关键修复覆盖：全部 5 项 P0/P1/P2 缺陷均已落地修复、补齐自动化回归测试并通过构建与独立代码审查。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（无需改动 `docs/specs/`）。
- 交付范围与剩余事项：分支 `unit/bugfix-1068-proxy-ws-upgrade-and-upgrade-migrations` 完成全部 5 项门禁校验后推送远端并创建目标为 `develop` 的 PR，保留开发 worktree 待合入后按规则清理。
