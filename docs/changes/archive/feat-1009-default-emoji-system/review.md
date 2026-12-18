# Review — `feat-1009-default-emoji-system`

## 范围与版本

- **Change Unit**: `feat-1009-default-emoji-system`（商业 IM 默认表情包体系：64 个 Crewden 内联默认表情 + 24 张「Crewden 团子 / Crewden Buddies」无框贴纸；人类可发、Agent 仅读不发）
- **Branch**: `unit/feat-1009-default-emoji-system`（基线 `origin/develop`）
- **validated_at**: `ffa4d4d5dc78b00d14193804b39d38dd9b86cf84`
- **整体结论**: **Approved**

## 独立审查结果

| 能力 | 范围 | 受审版本 | 结果 | 摘要 |
|---|---|---|---|---|
| `change-code-review` | `@nano/product-contracts`、`apps/im-server`、`packages/personal-assistant`、`src/IM/frontend`、`src/IM/ios`、共享资产生成器与 4 份 delta-spec（含 Round 3 双端所见即所得输入框升级） | `398cd2ab5857b8f865493ea836c0789bbc796a04` | **Approved** | Round 1 的 5 项发现与 2 项可选建议在 Round 2 全部闭环；Round 3 双端所见即所得输入框增量补审通过，4 份 delta-spec 全部 `aligned`，无存活缺陷。 |
| `product-journey-review` | 独立 worktree 真实服务栈（IM + Gateway + 真实 LLM `codexOAuth:gpt-6.2-sol`）完整产品旅程与录屏验收 | `398cd2ab5857b8f865493ea836c0789bbc796a04` | **Approved** | 真实浏览器验证表情面板、所见即所得输入框图形插入/退格/方向键插字/复制粘贴/多行刷新恢复、1–3 个放大、保留含图形草稿一键发贴纸、引用贴纸回复，以及 SingleThread (`e2e`) 与 Global (`e2e-global`) 真实模型读懂贴纸/引用/`[狗头]` 并自然文本回复。 |
| `frontend-experience-review` | Web 桌面（1440×900）与移动视口（390×844）实机截图与样式体验审查 | `001aab3e72f6e8ba81db4480688fa8f5921ade4b` | **Approved** | Round 2 修复搜索框双清除按钮与己方引用贴纸右对齐（`deltaRight = 0`）；Round 3 实机复验双端视口所见即所得输入框（全角 `\u3000` 槽 + `1em` `img` 约束，实测 `14.4px` 零重叠）、复制粘贴与多行换行无溢出。 |
| `agent-context-review` | SingleThread、Global Inbox、PA observation、tool-references 与真实 DSH `session.v4.jsonl.zstd` / `global.sqlite3` 轨迹核查 | `e123334f60cf1f9bd2fd32fde610a6116bf741d7`（Round 3 零后端/契约变更沿用） | **Approved** | 普通纯文本消息零多余字段膨胀；纯贴纸/引用贴纸/内联表情语义清晰投射；`interaction_contexts` 与贴纸并存不丢失；全部 44 个工具零贴纸发送参数。 |

> **iOS 验收边界说明**：本次在 macOS 主机通过 Xcode Simulator (`iPhone 17 Pro`) 完整编译 `NanoIM`（含 88 张 `@3x` PNG 资产集、GRDB v14 迁移与 `InlineEmojiTextAttachment` 所见即所得输入）并通过 `xcodebuild test` 76/76 单元测试（`DefaultEmojiTests` 6/6、`ComposerTaskLinkTests` 10/10、`ChatRepositoryTests` 52/52、`OptimisticSendTests` 8/8）；未执行原生 iOS 模拟器交互式 GUI 点击录屏，已按 `design.md` 五端对齐矩阵如实记录边界。

## 问题与关闭（Round 1 → Round 2 闭环）

| 编号 | 来源 | 摘要 | 修复提交 | 状态 |
|---|---|---|---|---|
| CR-1 | `change-code-review` | Web WS 实时事件与侧边栏缓存需识别 `payload.sticker` 并在后续文本/卡片消息时清空旧 `last_message_sticker` | `e123334f6` | `closed` |
| CR-2 | `change-code-review` | iOS 复制纯贴纸消息时写入本地化 `[贴纸: ...]` / `[Sticker: ...]` 文本 | `e123334f6` | `closed` |
| CR-3 | `change-code-review` & `agent-context-review` | `SingleThread`、`InboxStore`、`GlobalAgent` 保留纯贴纸的 `directHumanText` 与 `interaction_contexts`，并同步 PA observation 贴纸字段与 `extractEvidenceText` / `reviewBatchSlice` 贴纸投影 | `e123334f6` | `closed` |
| CR-4 | `change-code-review` | Web 与 iOS 消息引用卡片、转发弹窗本地化展示贴纸与内联表情摘要；iOS 英文内联预览统一为 `[Celebrate]` | `e123334f6` | `closed` |
| CR-5 | `change-code-review` | iOS `MarkdownView` / `TaskTagUITextView` 支持任务链接/Markdown 链接与内联表情混排渲染（保留代码与链接免误判） | `e123334f6` | `closed` |
| CR-OPT-1/2 | `change-code-review` | `sendInteraction` 显式拒绝 `sticker`（HTTP 422）；Web `ThreadEntry` 本地化 `recent_replies` 内联表情预览 | `e123334f6` | `closed` |
| UX-1 | `frontend-experience-review` | 隐藏 WebKit `search` 输入框原生清除 `×`，保留唯一自定义清除按钮 | `e123334f6` | `closed` |
| UX-2 | `frontend-experience-review` | 己方带引用贴纸气泡设为右对齐列容器（`.chat-bubble--user .chat-bubble-card--sticker`），桌面与移动端贴纸均紧贴头像右侧（`deltaRight = 0`） | `e123334f6` | `closed` |
| CTX-E2E | `agent-context-review` | 补齐 `e2e-global` 真实模型 `inbox(read)` 轨迹（普通消息零膨胀 + 纯贴纸/引用贴纸/`[狗头]` 结构化读取与纯文本回复） | `e123334f6` | `closed` |
| UX-R3 | 用户体验反馈 | Web/Desktop 与 iOS 输入框升级为所见即所得 Crewden 小表情图形（Web 使用全角 `\u3000` 槽 + `1em` `img` 约束实现 `14.4px` 零重叠，iOS 使用 `InlineEmojiTextAttachment`，支持复制转 token、粘贴自动还原与刷新持久） | `409e6114c` / `001aab3e7` | `closed` |
| EXP-64-24 | 用户需求扩充 | 按用户确认扩充默认目录至 64 枚内联小表情（8×8 网格）+ 24 张「Crewden 团子」官方大贴纸（4×6 网格），逐枚渲染视觉巡检并精修 8 枚矢量细节，同步重建 88 枚双端资产与客户端契约 | `ffa4d4d5d` | `closed` |

## 跨端场景对齐检查

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | `src/IM/frontend/src/features/people/people-directory-page.test.tsx` | 本单仅在 Chat 会话列表、消息流与表情贴纸体系中扩展 `last_message_sticker` 及表情渲染，未改动 People 通讯录页面或交互契约，复用现有 Web People 测试。 |
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | 本单仅在 iOS Chat 模块中扩展默认表情面板、内联表情与无框贴纸消息，未改动 People 通讯录界面或冷启动路径，复用现有 iOS 测试。 |

## 自动化验证与证据汇总（`ffa4d4d5d`）

- 共享资产与元数据一致：`node scripts/generate-default-emoji-assets.mjs --check` 通过（64 内联表情 + 24 贴纸，摘要 `fdaa7f3cf3be9e95`），全量 88 枚矢量图均经 Playwright 渲染总览图逐枚视觉巡检确认无裁切或错位。
- 契约与后端 / PA 测试：`packages/product-contracts/tests/default-emojis.test.ts`（7/7）、`apps/im-server/tests/default-emoji-stickers.test.ts`（1/1 端到端全链路）、`packages/personal-assistant/tests/default-emoji-reading.test.ts`（4/4）全部通过。
- Web 构建与测试：`tsc -b`、`vite build`、`default-emoji.test.tsx`（6/6）、`composer-task-links.test.tsx`（9/9）、`composer-draft-persistence.test.tsx`（3/3）、`message-pane-composer-draft.test.tsx`（20/20）、`optimistic-send-recovery.test.tsx`（3/3）、`use-global-message-toast.test.tsx`（27/27）、`message-content-policy.test.ts`（24/24）全部通过。
- iOS 编译与测试：`xcodebuild test`（`iPhone 17 Pro`）76/76 全部通过（`DefaultEmojiTests` 6/6、`ComposerTaskLinkTests` 10/10、`ChatRepositoryTests` 52/52、`OptimisticSendTests` 8/8）。
- 客户端契约与依赖红线：`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`（17/17）通过。
- 旅程录屏证据（独立于仓库的本地缓存目录）：`/Users/czj/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/01-default-emoji-and-agent-read.mp4`（`1440×900` H.264，23.6s，附 `README.md` 章节索引）。

## 流程收口

- **开放问题**: 无
- **delta-spec 校对**: 4 份 delta-spec 全部 `aligned`，可合并进 `docs/specs/` 并归档本 change unit。
