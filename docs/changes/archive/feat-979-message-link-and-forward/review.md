# feat-979 · 类 Slack 消息链接展开与单条消息转发 — 审查与验证收口

- **Reviewed HEAD**：`5fa6d6780`（基于 `origin/develop` `620d2f5fb`）
- **effective_base**：`620d2f5fb`
- **effective_through**：`5fa6d6780`
- **validated_at**：`2026-12-14T19:49:44+09:00`
- **总评**：**Approved**

## 审查结果

| 编组 / 专项 | 判断 | 证据与结论 |
|---|---|---|
| `change-code-review` | pass | 独立子代理 Round 1（`60d62421`）检出 B1（Web 挂载态 `removeQueries` 不触发清空重查）、B2（iOS 挂载态卡片缺 `messagePreviewRevision` 重触发及 `membership_changed`/重连失效缺口）及 W1–W4；修复并变基 `origin/develop`（`620d2f5fb`）后经 Round 2（`81bc15a6`）独立复审确认全部闭环，**Approved（0 blocking / 0 warning）**。 |
| `frontend-experience-review` | pass | 独立核对 Web/Desktop 1280/390 响应式弹窗与底部 Sheet、引用卡片紧凑布局、`.chat-message-body` 折叠保真复制与 `data-clipboard-exclude`、附件-only 消息操作栏、iOS 原生 `.contextMenu` / `ForwardMessageSheet` / `MessageReferenceCardsView` 及 `@Environment(\.openURL)` 跨会话跳转；并补齐 Web/iOS 挂载态实时撤权回归保护。 |
| `product-journey-review` | pass | 端到端覆盖复制链接 → 端内跳转、公开/私密源转发（含私密可见性提示、失败保留草稿、幂等键复用与改稿刷新）、有权卡片展开、无权/撤权零泄露降级与切号隔离；通过 IM Server 21/21（含 15 条共享向量与实时 loopback `chat-http-contract` + 三套契约盘点 30/30）、Web 166+ 用例（含 `message-references.test.tsx` 22/22、`chat-workspace.integration.test.tsx` 90/90、`people-directory-page.test.tsx` 7/7）与 iOS 模拟器 `MessageReferencesTests` + `InAppIMLinkTests` 9/9 验证。 |
| delta-spec 归并校对 | aligned | 已将 `specs/im/conversations-messages.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md` 完整归并至 `docs/specs/im/` 并更新 `docs/specs/im/spec.md` 索引计数与 `> 对齐:` 标记，`scripts/docs_check.py` 通过。 |

## 关键场景复核（未改动入口保留核验）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本单仅在 `im-chat-http.ts` / `messaging.ts` 新增消息引用预览接口与聊天消息转发/链接能力，未修改同事目录入口、查询或交互，已在变基后实跑 `people-directory-page.test.tsx`（7/7 通过）确认无回归 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单仅改动聊天消息操作菜单、引用卡片与原生转发 Sheet，未修改 iOS 同事目录页与团队搜索入口，原生构建及 `MessageReferencesTests` / `InAppIMLinkTests` 回归通过，既有同事目录行为保持不变 |

## 流程收口

- **总评**：Approved
- **开放问题**：无
- **验证摘要**：
  - `packages/product-contracts` 构建 + `scripts/generate-client-contracts.ts` + `check-http-transports.py` + `native-http-projections.ts`：通过
  - `apps/im-server`：`tsc --noEmit` + `message-previews.test.ts`（21/21）+ `chat-http-contract.test.ts` + 三套 `contract-inventory-*.test.ts`（30/30）+ `contacts` / `chat-contracts` / `agent-privacy-visibility`（44/44）：全部通过
  - `src/IM/frontend`：`tsc -b` + `vite build` + `vite build --config vite.ios.config.ts` + `check:interactive-assets` + `message-references.test.tsx`（22/22）+ `in-app-im-link*` / `message-replies` / `message-content-policy` / `chat-public-visitor` / `chat-source-navigation`（76/76）+ `chat-workspace.integration.test.tsx`（90/90）+ `people-directory-page.test.tsx`（7/7）：全部通过
  - `src/IM/ios`：iPhone 17 Pro 模拟器 `xcodebuild test` 运行 `NanoIMTests/MessageReferencesTests`（3/3，覆盖 15 条跨端共享向量）与 `NanoIMTests/InAppIMLinkTests`（6/6）：全部通过
  - 仓库治理门禁：`scripts/docs_check.py`、`scripts/check_platform_parity.py`、`scripts/check_change_unit_archived.py`、`git diff --check`：全部通过
