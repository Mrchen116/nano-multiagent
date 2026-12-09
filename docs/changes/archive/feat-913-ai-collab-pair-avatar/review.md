# feat-913-ai-collab-pair-avatar: Review

## 范围与版本

- 本次问题与需求/设计位置：
  - 编组：`code-and-experience-review`（`change-code-review` + `frontend-experience-review` 实施模式，独立审查者）
  - 需求与设计：`docs/changes/feat-913-ai-collab-pair-avatar/spec.md`、`docs/changes/feat-913-ai-collab-pair-avatar/design.md`
  - 契约增量：`docs/changes/feat-913-ai-collab-pair-avatar/specs/im/web-chat-ux.md`、`docs/changes/feat-913-ai-collab-pair-avatar/specs/im/ios-client.md`
  - 受审范围：`git diff ff592558130b1ee8baa0ca473455ffbf70b4f682..781ff3a7742fae341be5b39b33b8f0ff9b429384`（19 个变更文件，涵盖 Web/Desktop 共享前端与 iOS 原生同步实现、单测及变更文档）
- 实际 `executed_base` / `validated_at`：`ff592558130b1ee8baa0ca473455ffbf70b4f682`（`origin/develop`） / `781ff3a7742fae341be5b39b33b8f0ff9b429384`（`unit/feat-913-ai-collab-pair-avatar` 冻结 HEAD）
- 最终 `effective_base` / `effective_through` 与保留依据：`dbfcd87ed`（rebase 同步最新 `origin/develop`） / 归档收口提交；与 `validated_at`（`781ff3a77`）相比，代码实现零冲突、逐字节保留，仅在 `docs/specs/im/{web-chat-ux,ios-client}.md` 首部合并 `> 对齐: feat-913` 标记，全部代码与体验结论有效保留。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. Web 与 iOS 实现完整覆盖 `spec.md` 全部 Scenario、保持 `[A, B]` 与标题同序、保护单聊/群聊/单参与者降级边界且无遗漏调用点 | `change-code-review`（独立审查者，full diff） | pass | 核对全量 diff 及跨仓库调用方扫描：<br>- Web `pairAvatarIds` 与后端 `apps/im-server/src/conversation-name.ts` 同样按 `participants.filter(actor => !self \|\| ((actor.user_id ?? actor.id) !== self && actor.id !== self))` 取序，限定 `type === "direct"` 且 `(is_observer \|\| direct_kind === "agent-agent")` 且 `others.length >= 2`；`ConversationAvatar` 收口全部 4 处会话头像入口（`conversation-sidebar.tsx` 列表行与消息搜索行、`message-pane.tsx` 桌面顶栏、`pending-conversation-pane.tsx` 加载占位顶栏），并对 `!chat`、`type === "group"` 和 `< 2` 参与者安全降级，移动端顶栏保持隐藏会话头像。<br>- iOS `AvatarIdentity.conversation(_:selfID:)` 使用同源过滤与顺序逻辑返回 `.pair(.actor(others[0]), .actor(others[1]))`；`ChatListView`（含会话搜索命中）、`ChatInfoView`（64pt 详情头替换原横向 `HStack(spacing: -15)`）、`NanoIMApp`（横幅）与 `TaskEditorView` 均走统一 `.conversation` 入口，同时保留 `ChatStore` 观察会话零横幅静默与 `TaskEditorView` `can_write == true` 筛选边界。<br>- 独立复跑结果：Vitest 4 文件 158 用例全绿（`pair-avatar.test.tsx` 4、`person-avatar-consistency.test.tsx`、`conversation-sidebar.test.tsx` 25、`message-pane.test.tsx` 119），`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过，Xcode iPhone 17 Pro Simulator `NanoIMTests/AvatarTests` 11/11 通过，`tests/contract/test_runtime_dependency_contract.py` 15/15 通过。 |
| 2. 观察会话顶栏解除单 Agent 活动触发器误绑，且真人受保护头像加载/回退/动态刷新在双头像槽内正常 | `change-code-review`（独立审查者，full diff） | pass | - Web `message-pane.tsx` 计算 `directAgent` 增加 `!conversation.is_observer && conversation.direct_kind !== "agent-agent"` 守卫，桌面与窄屏标题均不再误绑单 Agent `agentActivityTrigger`；`PairAvatar` 复用 `AvatarFaceSlot` 完整保留 `useUserAvatarUrl`、`markAvatarBlobBroken` 失败回退与 `AvatarIdentities` 实时订阅刷新，且不叠加单点状态绿点。<br>- iOS `ChatModels.swift` 新增 `Conversation.directActivityAgentID`（守卫 `type == "direct", is_observer != true, direct_kind != "agent-agent"`）并接入 `ConversationView.directContact`；`AvatarIdentity` 持有 `pairMembers: [AvatarIdentity]?` 并在 `AvatarDirectory.resolve(_:)` 中递归解析两子项，确保联系人改名、切换形象或更新 `avatar_version` 时双头像同步刷新；`AvatarView` 中 `.pair` 分支按子面独立计算 `swatch.foreground` 并屏蔽 `online` 绿点。<br>- `pair-avatar.test.tsx` 与 `AvatarTests`（`testConversationIdentityResolvesPairForObserverAndAgentAgentChats`、`testPairAvatarRendersDistinctDiagonalOutputAndCutout`）已独立复跑验证通过。 |
| 3. Web 真实渲染画面（列表普通/悬停/选中态、顶栏、搜索命中、6 类会话与置顶 PA 对齐）与 iOS `ImageRenderer` 2× 渲染验证达到清晰、协调、无硬边穿帮的体验标准 | `frontend-experience-review`（独立审查者，implementation 模式） | pass | 直接审阅三份真实渲染截图并核对驱动脚本 `/Users/czj/.gemini/antigravity/brain/8e2053e6-c1ba-47a1-a611-bffe9f6e5fa8/scratch/verify-web-pair-avatar.cjs`：<br>- Web 列表与顶栏图 `/Users/czj/.gemini/antigravity/brain/8e2053e6-c1ba-47a1-a611-bffe9f6e5fa8/web-pair-avatar-real-list-header.png`：置顶 `Personal Agent` 单头像行与下方「AI 协作」列表中 6 条双人协作行及 `多 Agent 巡检群` 群头像行的标题左缘垂直对齐；`Personal Agent ↔ 家庭健康助手`（`#f1f1f1` 选中态）、`Personal Agent ↔ 禅`（`#f5f5f5` 悬停态）与白底常规态下的前景轮廓隔断均随 `--im-pair-cutout` 与所在行背景无缝融合，无白边/硬边穿帮；`jennywei ↔ Personal Agent`、`Personal Agent ↔ 林夏`（22px 紧凑中文双字首字母清晰可读，2px 白环隔断干净）、`林夏 ↔ Personal Agent`（受保护照片左上）与 `Personal Agent ↔ 林夏（照片前景）`（照片右下）在 0.72 Agent / 0.62 真人配比下视觉重心均衡；桌面顶栏（34px）与当前打开会话双头像同序一致且无状态绿点或误绑弹窗触发，时间线消息仍保持各自发送者单头像与「Agent 协作 · 只读」底栏。<br>- Web 搜索命中图 `/Users/czj/.gemini/antigravity/brain/8e2053e6-c1ba-47a1-a611-bffe9f6e5fa8/web-pair-avatar-real-search.png`：搜索「报告」时「会话」与「聊天记录」两类命中行均正确呈现按标题排序的对角组合双头像，无裁切或错位。<br>- iOS 2× 渲染验证图 `/Users/czj/.gemini/antigravity/brain/8e2053e6-c1ba-47a1-a611-bffe9f6e5fa8/ios-pair-avatar-verify.png`：白底 `#FFFFFF` 与选中灰底 `#F1F1F1` 上，42pt（圆形 PA+凹角四角星、水滴 PA+凹角四角星、`JE`+PA、PA+`林夏`、PA+真人照片）与 64pt 详情头尺寸均通过 `.compositingGroup()` + 8 向 `.destinationOut` 透明镂空透出真实底色，凹角与尖端轮廓均匀自然，字号与体量协调。<br>- 限制说明：iOS 视觉核验采用真实 SwiftUI `AvatarView` + `ImageRenderer` 2× 渲染图（符合 `design.md` 审查安排与 Runbook），未额外拉起实机后端联调全页滚动，核心列表/详情头已统一经由同一 `AvatarView(id: .conversation(...))` 入口并有单测保护。 |
| 4. delta-spec 与五端对齐矩阵准确闭合 | `change-code-review`（独立审查者，corrected-delta） | pass | - 逐段比对 `docs/changes/feat-913-ai-collab-pair-avatar/specs/im/web-chat-ux.md` 与现行 `docs/specs/im/web-chat-ux.md`（`Network 展示 Agent 私聊并标识只读`），以及 `specs/im/ios-client.md` 与现行 `docs/specs/im/ios-client.md`（`iOS 独立客户端保持 IM 业务与权限契约`）：两者均完整保留既有全部 Scenario，新增条款与最终 Web/iOS 实现及测试一一对应，未泄露内部类名或可替换实现细节，判定 `aligned`。<br>- 独立复跑 `./scripts/docs-check`（252 Markdown sources, 75 required routes）与 `python3 scripts/check_platform_parity.py --base origin/develop --head-ref unit/feat-913-ai-collab-pair-avatar`（19 changed files verified）全部通过。 |

## Findings 与关闭

无存活 findings（0 blocking，0 non-blocking）。

## 流程收口

- 重要目标和关键设计覆盖：`spec.md` 全部 3 项 Scenario 与 `design.md` 3 项关键决策（统一 `[A, B]` 取序与回退边界、固定槽位方案 1 对角叠放与双端轮廓隔断、观察会话顶栏解除单 Agent 活动触发器与禁叠状态绿点）及 `M1` 全部退出标准均已实现并经独立测试与视觉画面核实。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对（适用时）：`aligned`（`specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md` 均与现行 canonical specs 及冻结实现 `781ff3a7742fae341be5b39b33b8f0ff9b429384` 一致，无遗漏或冲突条款）。
- 版本变化后保留 / 补验的判断与依据：rebase 至最新 `origin/develop`（`dbfcd87ed`，合入无关的 `bugfix-911` 站内链接变更）时代码提交零冲突，仅解决两份 canonical spec 的 `> 对齐:` 行冲突并在 rebase 后补跑前端单测/构建与全部仓库门禁脚本复核通过，原独立代码与体验审查结论有效保留。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮未启动任何常驻后台服务或新工作区临时进程；`npm --prefix src/IM/frontend run build` 仅输出 gitignored 的 `src/IM/frontend/dist/`，`git status --short` 除本审查报告外无额外脏文件；既有渲染截图存放于会话 artifact 目录未进入仓库。
- 交付范围与剩余事项：受审分支 `unit/feat-913-ai-collab-pair-avatar`（`781ff3a7742fae341be5b39b33b8f0ff9b429384`）代码、测试、契约增量与前端体验均达到合入标准；本独立审查已仅写入 `docs/changes/feat-913-ai-collab-pair-avatar/review.md`，未修改受审代码或提交，交由 orchestrator 完成后续归档与 PR 交付。
