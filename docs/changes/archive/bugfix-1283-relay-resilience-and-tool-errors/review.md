# bugfix-1283-relay-resilience-and-tool-errors 独立审查报告

- **受审版本**：`9d11349f622b4e6b7b59937bf9c4a3822f8ddef3`（初审 `5af337541`，基线 `origin/develop` `8f013da75`）
- **审查范围**：`packages/channels/src/index.ts`、`packages/personal-assistant/src/{work-sync,personal-assistant,global-agent,external,runtime-assembly,presentation}.ts`、`packages/dsh-integration/src/web.ts`、`apps/node/src/{relay-session,relay-inbound,im-http,node-updater,lifecycle}.ts`、`apps/im-server/src/{gateway,task-graphs,pa-task-deletion}.ts` 及配套测试与 `fix.md`
- **整体结论**：Approved

## 审查结果

| 审查维度 | 判断 | 证据与说明 |
|---|---|---|
| `WorkSync` HTML/非 JSON 防护与断连暂停 | pass | 先校验 `response.ok` 与 `content-type` 并取消响应体，非 JSON/Cloudflare 5xx 转标准可重试 `SyncError` 且 60s 节流日志；`relay-session.ts` 公网与 LAN 断连均同步暂停 `WorkSync` 并在 `ready` 恢复，保留 `lan.disconnect()` 既有不变量 |
| `waitUntilReady` 宽限窗、外部渠道与 `not-sent` 语义 | pass | 复审确认 Round 1 两项高优问题均已闭环：① `GlobalAgent.send` 仅在 `!isExternalChannel` 时等 `waitUntilReady`，不阻断离线 IM 下的飞书/微信直发；② `waitUntilReady` 与 `signal.throwIfAborted()` 前移到 `settlePublication(..., 'sending')` 之前，纯文本与 `local_images` 在 `owner` / `pa.action.commit` 下取消均保留 `cancelled_by_disable` 不误标 `unknown`，且恢复循环遇 `!relay.ready` 提前退出 |
| 私网/Tailscale `SEARXNG_URL` 绕过代理 | pass | `lifecycle.ts` 在桌面托管模式下自动合并私网 `SEARXNG_URL` 主机进 `NO_PROXY`；`web.ts` 使用单例直连 `undici.Agent` 绕过 `NODE_USE_ENV_PROXY=1` 代理并释放非 2xx 响应体，独立测试验证 `http://100.88.34.122:8888` 零代理命中 |
| RPC 延迟回包、`task_graph` 冲突与 `computer_use` 错误摘要 | pass | `gateway.ts` 返回明确的 `400 uncorrelated_rpc_reply` 且保留未知帧 `unsupported_message_type`；`task-graphs.ts` 与 `pa-task-deletion.ts` 冲突信息含 `base_revision`/`current_revision`；`presentation.ts` 提取单行错误摘要同时严守 `args.input` 隐私不变量 |
| 规范与 Delta 校对 | no spec delta | 属于断连容错、私网代理绕过与内部错误诊断修复，未改变产品对外交互契约 |

## 历史问题闭环

1. **Finding 1（`global-agent.ts:2248` 外部渠道误等 IM `waitUntilReady`）**：`closed` — 已限定 `if (!isExternalChannel)` 并补离线 IM 发飞书回归测试。
2. **Finding 2（`settlePublication('sending')` 前置导致取消误标 `unknown` / 破坏 `cancelled_by_disable`）**：`closed` — 已将 `waitUntilReady` + `signal.throwIfAborted()` 前移至 `settlePublication('sending')` 之前并补齐纯文本与图片 × owner/commit 4 组回归测试。

## 流程收口

- **最终结论**：Approved
- **开放问题**：无
- **验证状态**：`pnpm build && pnpm typecheck`、`test_runtime_dependency_contract.py`（17 passed）、全量相关套件（111 文件 892 用例）及复审实跑 6 文件 167 用例全部通过
