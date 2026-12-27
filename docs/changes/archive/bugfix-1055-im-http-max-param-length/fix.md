# bugfix-1055: 将 IM HTTP 路径参数长度上限统一提升至 512

Platform-Parity-Exempt: Route parameter length ceiling raised uniformly from 100 to 512 across shared contracts, Fastify routerOptions, and generated iOS HTTP validation artifacts; no UI or feature delta.

## Relations

- Related: `refactor-840-cross-boundary-contracts`

## 原始报告

审计项 `CONTRACT-1`：`packages/product-contracts/src/im-http-routes.ts:5` 定义 `imHttpMaxParamLength = 100`，且 `apps/im-server/src/server.ts:270` 初始化 Fastify 时沿用默认 `maxParamLength: 100`，导致：

1. `DELETE /im/v1/personal-agent/blocked-contacts/:actorId` 在解除屏蔽微信/飞书等外部通道复合联系人 ID（格式 `external:<conversation_uuid>:<external_sender_id>`，总长度常达 101+ 字符）时被路由层直接拒绝（`404`），出现“可以屏蔽但无法解除屏蔽”的死锁。
2. `GET /im/v1/agents/:agent_id/work/sessions/:session_id/turns/:turn_id/items/:item_id` 在读取长度超过 100 字符的嵌套子执行/工具步骤 `item_id` 时同样被路由层拒绝。

## 现象 / 复现

1. Personal Agent 对外部通道会话中的陌生发送者触发屏蔽时，`pa_contact_blocks.actor_id` 写入形如 `external:3f2504e0-4f89-41d3-9a0c-0305e82c3301:<wechat_or_feishu_id>` 的复合标识（超过 100 个 UTF-16 码元）。
2. 用户在设置页调用 `DELETE /im/v1/personal-agent/blocked-contacts/:actorId`（URL 编码后传入该复合 ID）解除屏蔽，或查看长 `item_id` 的 Work 条目详情时，`matchImHttpRoute`（以及 iOS 客户端预检 `IMHTTPRoute.maxParamLength` / `NativeHTTPValidation.js`）与服务端 Fastify 路由器均因单段解码长度 `> 100` 判定路由不匹配并返回 `404`。

## 根因

`refactor-840-cross-boundary-contracts` 为保证共享路由表（`@nano/product-contracts`）、iOS 原生请求编码校验（`GeneratedContracts.swift` + `NativeHTTPValidation.js`）与 IM Server Fastify 路由器的路径段匹配边界一致，引入了单点常量 `imHttpMaxParamLength` 并将其设为 Fastify 默认值 `100`，同时 `apps/im-server/src/server.ts` 未显式向 `Fastify({ routerOptions })` 注入该常量。

原始设计意图要求**客户端请求校验器与服务端 HTTP 路由器共享同一份解码后命名路径参数长度上限**，防止客户端放行而服务端 404 或反之；但 `100` 的默认值未考虑外部通道复合联系人标识 `external:<uuid>:<sender>` 与长 Work `item_id` 的合法业务长度。

修复必须保住的不变量：
1. `@nano/product-contracts`（`imHttpMaxParamLength`）、Fastify `routerOptions.maxParamLength` 与生成的 iOS `GeneratedContracts.swift` / `NativeHTTPValidation.js` 必须继续保持单一真源同步（统一为 `512`），不破坏异常超长路径段（`> 512`）的边界拒绝。
2. 仅调整路径参数长度上限与对应生成产物，不改变任何接口方法、查询参数或响应结构。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1 代码与跨端生成契约审查 | 1. `imHttpMaxParamLength = 512` 是否在 `@nano/product-contracts`、IM Server `Fastify({ routerOptions })` 与 iOS 生成契约（`GeneratedContracts.swift`、`NativeHTTPValidation.js`）之间完全同步且通过全部契约门禁？<br>2. 101..512 字符的外部复合 `:actorId` 与长 `:item_id` 是否正常路由处理，且 `> 512` 字符参数仍被拒绝？ | `change-code-review` | 审查 diff，运行 `tsx scripts/generate-client-contracts.ts --check`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`apps/im-server/tests/im-http-max-param-length.test.ts` 与全仓 `pnpm typecheck` |

**关键旅程录屏**: 不录：纯 HTTP 路由单段参数长度阈值从 100 统一上调至 512 并同步生成校验产物，无界面布局或交互变化。

## 修复

1. `packages/product-contracts/src/im-http-routes.ts`：将 `imHttpMaxParamLength` 从 `100` 提升至 `512`。
2. `apps/im-server/src/server.ts`：在 `Fastify({ ... })` 初始化配置中显式传入 `routerOptions: { maxParamLength: imHttpMaxParamLength }`，与共享契约保持单一真源绑定。
3. 运行 `tsx scripts/generate-client-contracts.ts` 重新生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`（`static let maxParamLength = 512`）与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
4. 新增 `apps/im-server/tests/im-http-max-param-length.test.ts`，覆盖 `> 100` 字符复合外部联系人 `:actorId`、`512` 字符边界值、`> 512` 字符拒绝，以及长 `:item_id` Work 详情路由回归验证；同步更新 `src/IM/ios/Tests/SessionTests.swift` 预检参数长度断言至 `IMHTTPRoute.maxParamLength + 1`（`513` 字符拒绝、`150`/`512` 字符放行）。

## 验证

- `pnpm --filter @nano/product-contracts build && pnpm exec tsx scripts/generate-client-contracts.ts`
- `pnpm check:client-contracts && pnpm inventory:contracts && pnpm check:ios-runtime`
- `pnpm exec vitest run packages/product-contracts/tests/im-http-routes.test.ts apps/im-server/tests/im-http-max-param-length.test.ts`
- `pnpm typecheck && ./scripts/docs-check && python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1055-im-http-max-param-length`
