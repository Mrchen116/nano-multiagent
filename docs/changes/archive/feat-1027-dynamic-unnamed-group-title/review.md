# feat-1027-dynamic-unnamed-group-title: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1027-dynamic-unnamed-group-title/spec.md`、`docs/changes/archive/feat-1027-dynamic-unnamed-group-title/design.md`、`docs/changes/archive/feat-1027-dynamic-unnamed-group-title/design-review.md`（Gate 2 Round 2 `Approved`）、`docs/changes/archive/feat-1027-dynamic-unnamed-group-title/specs/im/{conversations-messages,web-chat-ux,ios-client}.md`
- 实际 `executed_base` / `validated_at`：`5b20eeaa4` / `d18561b12`
- 最终 `effective_base` / `effective_through` 与保留依据：`a8eed40a0`（最新 `origin/develop`） / `e78e7a13b`；`5b20eeaa4..a8eed40a0` 仅合入 `perf-1026`（工具 schema 瘦身）、`refactor-1025`（Edge-first Work 存储与中继）与 `feat-1022`（聊天右侧只读 Agent Work 流），与站内未命名群聊动态命名无业务交集；变基后 `apps/im-server/src/gateway.ts` 与 `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` 无冲突自动合并且双方语义完整保留，仅生成文件 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 经 `pnpm exec tsx scripts/generate-client-contracts.ts` 重新生成并通过 `pnpm run check:client-contracts`，同时已在 `e78e7a13b` 补跑 `pnpm build`、`pnpm typecheck`、前后端 Vitest（30/30 + 129/129）、前端构建与契约 pytest（27/27）全绿，原 `d18561b12` 的独立实操与 iOS 模拟器测试证据有效沿用
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R1-S1/S2/S3：留空建群（2/3/4+ 人）包含建群人首位、顿号拼接、4 人及以上前 3 人加「等」，跨成员一致 | `change-code-review` + `product-journey-review`，独立审查者 `db2f674d`（full） | pass | `packages/product-contracts/src/client-parity.ts:607-646`、`apps/im-server/src/messaging.ts:574-649`、`src/IM/shared/group-title-vectors.json`；`dynamic-unnamed-group-title.test.ts`（30/30）、iOS `UnnamedGroupTitleTests`（4/4）与实操双浏览器/HTTP/SQLite 校验（非首位 creator 入参生成 `张三、李四、王五`、`张三、李四`、`张三、李小明、王五等`）全通过 |
| R1-S4/S5：Web/Desktop 与 iOS 建群输入框占位预览与实际创建一致；手填修剪锁定、仅空白视同留空 | `change-code-review` + `product-journey-review`，独立审查者 `db2f674d`（full） | pass | Web `new-group-modal.tsx:90-105,265`、`chat-workspace-page.tsx:1905-1912`、`chat-api.ts:374`；iOS `UnnamedGroupTitle.swift`、`NewChatView.swift:46-51,67,173-178`、`ChatAPI.swift:16-22`；实操确认空白提交省略 `title` 键、手填自动修剪并置 `title_is_custom=1`，Web 预览顺序与提交顺序一致 |
| R2-S1/S2/S3：拉人、公开群加入、移出/退群（含退至仅剩 1 人）自动重算群名并实时推送 | `change-code-review` + `product-journey-review`，独立审查者 `db2f674d`（full） | pass | `conversation-name.ts`（`captureDynamicGroupTitles`）挂载于 `messaging.ts`（`joinConversation`/`addParticipants`/`removeParticipant`）、`control.ts`、`gateway.ts`；双浏览器实操验证拉人/公开群 `/join` 不刷新实时更新至 `张三、李四、王五等`，移出递补至 `张三、王五、赵大六`，退至 1 人保留 `张三` 不为空 |
| R2-S4：真人或助手修改公开显示名后全服务端读路径与客户端缓存同步更新且抑制无关噪音 | `change-code-review` + `product-journey-review`，独立审查者 `db2f674d`（full） | pass | `identity-routes.ts:927-939`、`configuration-assembly.ts:22`、`control.ts`、`control-routes.ts:468-483`、`gateway.ts:608-612,733`；全读路径核对覆盖列表/详情/同步/搜索/通知/引用预览/任务图 `conversation.title` 与 `nodes[].last_chat_title`（`task-graphs.ts`）/PA 证据与授权（`personal-actions.ts`、`personal-agent.ts`）/Agent Work；客户端覆盖 Web `use-global-message-toast.ts:342-346` 与 iOS `ChatStore.swift:2211`、`ChatInfoView.swift:33-41,158-164,252-257`；实操确认第 4 人改名与已解散群均 0 误广播 |
| R3-S1/S2/S3/S4：手填/改名永久锁定、空改名拒接、历史存量群原名不动、外部影子群与 1:1 私聊不受影响 | `change-code-review` + `product-journey-review`，独立审查者 `db2f674d`（full） | pass | `conversation-name.ts:120-128,164-175`、`messaging.ts:576-578,1937-1943`；实操确认历史静态群 `c_kd7s1i`（`title="李四, 王五"`, `title_is_custom=0`）跨改名与增删成员完全不变；手动改名后锁定不再变动；空白 PATCH 返回 400；私聊留空返回 422 且正常私聊保持 `title_is_custom=0` |
| 架构红线、浏览器安全子路径、原生契约与 iOS 向量符号链接 | `change-code-review`，独立审查者 `db2f674d`（full） | pass | `formatUnnamedGroupTitle` 位于 `@nano/product-contracts/client-parity`；`pytest tests/contract/test_client_contract_parity.py tests/contract/test_runtime_dependency_contract.py` 27/27 通过；`pnpm run check:client-contracts` 通过；iOS 模拟器 `xcodebuild test` 32/32 通过 |
| Delta-Spec 校对（`conversations-messages.md`、`web-chat-ux.md`、`ios-client.md`） | `change-code-review`，独立审查者 `db2f674d`（full） | aligned | 三份 delta-spec 与 `d18561b12` 实现及长青规范逐条对齐，无冲突、无遗漏、无过时措辞 |
| 关键旅程录屏核验 | `product-journey-review`，独立审查者 `db2f674d`（full） | pass | 核验 `01-dynamic-unnamed-group-title.mp4`（31.96s，1440×900，H.264）与 9 张关键帧及总览图，全部章节画面与 `README.md` 描述一致 |

### 平台对等保留核验（`check_platform_parity.py`）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本次仅将 `im-chat-http.ts` 中 `createConversation` 的 `title` 放宽为可选以支持留空建群；Web 同事目录与成员主页仅发起带显式对方显示名的 1:1 私聊（`people-directory-page.tsx:129`、`agent-profile-page.tsx:88-90`），不涉及群创建或目录 UI 变更，回归单测全绿 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 触发源于共享契约 `im-chat-http.ts` 放宽 `createConversation.title` 为可选；iOS `PeopleView.swift:185` 仅发起带 `contact.display_name` 的 1:1 私聊，原生同事目录/搜索/个人资料交互与解码契约均未改动 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 触发源于 `control-routes.ts:468-483` 在节点配置收敛前后挂载 `captureDynamicGroupTitles` 差量广播；Agent 设置页请求体、响应结构、版本冲突与表单交互均无变更，`agent-edit.test.tsx` 56 项测试全绿 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 触发源于 `control-routes.ts` 服务端内部补发 `conversation.updated` 事件；不改变 Agent 配置接口契约与原生 `AgentConfigView` 交互，`AgentContractsTests` 27 项测试在模拟器全部通过 |
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 触发源于 `identity-routes.ts:927-939` 在 `PATCH /im/v1/me` 修改显示名时追加差量广播未命名群 `conversation.updated`；账号设置页表单、接口 schema 与返回体未变更，`account-page.test.tsx` 回归测试全绿 |
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 触发源于 `identity-routes.ts` 服务端在显示名变更后额外广播 `conversation.updated`；iOS `MeView` / `SettingsModels` 个人资料读写契约与 UI 逻辑无改动，且实时改名后群名更新已在 `ChatStore` 与 `ChatInfoView` 同步覆盖 |

## Findings 与关闭

无存活 findings（Gate 4 独立审查 `0 CRITICAL / 0 WARNING`，`0 open findings`）。实现阶段的成员名称优先级回归（`COALESCE(NULLIF(u.display_name,''), ap.display_name, u.display_name)`）已记录在 `design.md` `## Changelog` 并经 `conversation-query-hot-path.test.ts` 与 `conversation-search.test.ts` 全绿关闭。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `spec.md` 全部 3 项 Requirement / 13 项 Scenario 与 `design.md` 全部读写路径、零迁移三态存储、跨端黄金向量、客户端缓存同步及历史群保护约束。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已由独立审查者逐文件校对为 `aligned`，并归并入长青规范 `docs/specs/im/{conversations-messages,web-chat-ux,ios-client,spec}.md`。
- 版本变化后保留 / 补验的判断与依据：已由 `5b20eeaa4` 变基至最新 `origin/develop`（`a8eed40a0`），重新生成 `NativeHTTPValidation.js` 并在 `e78e7a13b` 补跑构建、类型检查、契约校验、前后端核心与 retained 回归测试全绿；`5b20eeaa4..a8eed40a0` 仅含 `perf-1026`/`refactor-1025`/`feat-1022`，与本单无业务交集，故沿用 `d18561b12` 的实操、录屏与 iOS 模拟器审查结论。
- 关键旅程录屏（适用时）：已交付 `01-dynamic-unnamed-group-title.mp4`（0:32，1440×900，基于 `d18561b12` 录制）及总览图与章节说明，本机保存路径为 `~/.cache/nano-evidence/journeys/feat-1027-dynamic-unnamed-group-title/01-dynamic-unnamed-group-title.mp4`（含同目录 `README.md` 与 `01-dynamic-unnamed-group-title-contact.png`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离 IM Server 进程（port 19427）已终止并核实端口释放；临时目录 `/tmp/feat-1027-im` 与 `/tmp/feat-1027-ios-build` 已删除并核实不存在；独立开发 worktree `.worktrees/feat-1027-dynamic-unnamed-group-title` 按项目规范在 PR 合入前保留，PR 合入后由合入或接手 Agent 清理。
- 交付范围与剩余事项：已完成实现、双端自动化测试、实操与录屏、Gate 4 独立审查、长青规范归并及 change unit 归档，待用户确认后可推送分支并创建目标为 `develop` 的 PR。
