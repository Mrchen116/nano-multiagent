# bugfix-875 审查与验证记录

## 审查结论

- **独立代码与契约审查**：通过（复审 `findings: []`）。
- **初审发现与闭环**：
  1. **P0（已修复）**：`apps/im-server/src/conversation-actions.ts` 在提交常规审批时无理由会写入 `reason: null`；原 `fullPermission.reason: string.optional()` 会拒绝 `reason: null`。已改为 `reason: text`（`string.nullish()`）、同步更新 `ChatPermission.reason?: string | null` 与 `permission-card.tsx` 参数类型，并重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
  2. **P1（已修复）**：`src/IM/frontend/src/styles/global.css` 中 `.chat-permission-hint--invalidated` 原先写在 `.chat-permission-hint` 之前会被级联覆盖。已移至 `.chat-permission-hint` 之后并提升选择器为 `.chat-permission-hint.chat-permission-hint--invalidated`。
  3. **P1（已修复）**：`src/IM/ios/Tests/ChatStateTests.swift` 补齐对 `IMNativeValidator.shared.accepts(payload, operation: .chatListMessages, reply: true, status: 200)` 的直接断言，同时覆盖 `invalidated`（`reason: "agent_disabled"`）与 `submitted`（`reason: null`）卡片解码。
  4. **P2（已修复）**：`src/IM/frontend/src/features/chat/chat-stream-reducer.ts` 中 `permission.submitted` 增加 `prior.status === "invalidated"` 保护，避免迟到提交事件将失效态回退，并在 `chat-stream-reducer.test.ts` 补齐回归用例。
  5. **P2（已修复）**：`apps/im-server/tests/agent-lifecycle.test.ts` 补充覆盖真实审批提交 `reason: null` 通过 `chatHttp.listMessages` 与 `Gateway.handle('pa.observations.read')` 校验，以及 `collaboration_scope_restricted` 清理事件不写入 `pa_source_events`。

## 自动化验证证据

| 检查项 | 命令 | 结果 |
|---|---|---|
| 契约生成与校验 | `pnpm --filter @nano/product-contracts build && pnpm exec tsx scripts/generate-client-contracts.ts && pnpm run check:client-contracts` | 通过 |
| 全仓构建与类型检查 | `pnpm build && pnpm typecheck && pnpm inventory:contracts && pnpm check:ios-runtime` | 通过 |
| 服务端与共享契约测试 | `pnpm exec vitest run packages/product-contracts/tests/ apps/im-server/tests/agent-lifecycle.test.ts apps/im-server/tests/collaboration-scope.test.ts apps/im-server/tests/personal-agent*.test.ts apps/im-server/tests/threads.test.ts apps/im-server/tests/messaging.test.ts apps/im-server/tests/gateway-request-inventory.test.ts` | 21 files / 123 tests 通过 |
| Web 前端测试与类型检查 | `cd src/IM/frontend && npx vitest run src/features/chat/components/permission-card.test.tsx src/features/chat/chat-stream-reducer.test.ts src/features/chat/chat-workspace.integration.test.tsx && npx tsc --noEmit` | 3 files / 140 tests 通过 |
| iOS 契约投影测试 | `pnpm exec tsx src/IM/ios/scripts/tests/native-http-projections.ts` | 通过 |
| iOS 模拟器单元测试 | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination "id=1CE31893-672F-495A-B2B5-3ACF39A7A257" -only-testing:NanoIMTests/ChatStateTests/testInvalidatedPermissionRequestDecodesReasonAndPassesNativeHTTPValidation test` | 1 test 通过 |
| 运行时依赖边界契约 | `pytest tests/contract/test_runtime_dependency_contract.py -q` | 15 passed |
| 文档与空白检查 | `./scripts/docs-check && git diff --check` | 通过 |
