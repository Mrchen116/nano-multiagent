# feat-1171-chat-work-capability-ux: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[prototype.html](prototype.html) 及 3 份 delta-spec（[specs/im/](specs/im/)）
- 实际 `executed_base` / `validated_at`：`186277d2cbce480f39c05adeb51e3286ab5b5f4f`（`origin/develop`） / `c8bab338571d0bc1b697a3836341b9743b912b63`（首轮 `8707184d6`，修复 F1/F2/F3 后冻结提交 `c8bab3385`）
- 最终 `effective_base` / `effective_through` 与保留依据：`186277d2cbce480f39c05adeb51e3286ab5b5f4f` / `c8bab338571d0bc1b697a3836341b9743b912b63`（后续归档提交仅合并 canonical spec、写入本审查记录并移动归档目录，未改动生产代码与测试，既有独立审查结论完全有效）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 斜杠 `/new` 动态过滤与 `directControlCommand` 门控、三类工具锁定态与 `capabilities.ts` 真源对齐、Agent Work 双视图权限与交互对齐（含 R2-R1 活跃轮次守卫与共享 `useWorkStopAction`）、800 行源码门禁及 3 份最终 delta-spec 校对 | `change-code-review`（独立审查者 `Stage 4 Code Reviewer (feat-1171)`，Round 1 full `@ 8707184d6` + Round 2 closure/patch `@ c8bab3385`） | pass | `tsc --noEmit` 0 errors；首轮 11 份受影响前端套件 174/174 通过，补丁后 `use-chat-artifacts` / `sidebar-agent-work` / `agent-work-controls` / `agent-work-panel` 74/74 全绿（另作者全量前端 277/277 文件 2473/2473 测试通过）；`check_source_size.py` 0 阻断（`sidebar-agent-work-view.tsx` 2033→1944、`agent-work-panel.tsx` 1015→1009）；`docs-check` 通过；3 份 delta-spec 全部 `aligned`。 |
| 紫色系三类锁定工具辨识度与 2 秒零挤位轻提示、插件页文案自洽性、Full Work「停止本轮」与顶栏「停用」操作权重区分、审批状态条层级、Sidebar Work 绿点/眼睛底栏与精确跨聊提示及跳转视觉体验 | `frontend-experience-review`（独立审查者 `Stage 4 UX & Journey Reviewer (feat-1171)`，full `@ c8bab3385`） | pass | 真实无头 Chromium 操作 `:19172` 并逐张肉眼审看 25 张截图（`scratch/reviewer-shots/1171/01..24.png`）：斜杠面板在 Global/Single/混合群聊多 `@提及` 动态显隐 `/new` 准确；5 种工具状态同框 1 秒可辨，三类锁定开关（含关闭锁定）`cursor: pointer`、`disabled: false`、点击后相邻行 `y` 偏移 `0px`、2s 浮层轻提示自动淡出；插件页统一为「停用或卸载」；Full Work 工具栏「停止本轮」+ 确认弹窗清晰防误触、活跃琥珀条与历史中性条分明；Sidebar Work Owner 绿点「实时工作流」与非 Owner 管理员 `<Eye />`「只读工作流」清晰无矛盾，移动端 `390×844` 排版整洁无溢出。 |
| 斜杠过滤、能力与插件管理、右侧 Work 启动器零 404 候选、Owner 跨聊一键跳私聊与非 Owner 管理员全路径（含 1:1 私聊）严格只读边界完整用户旅程 | `product-journey-review`（独立审查者 `Stage 4 UX & Journey Reviewer (feat-1171)`，full `@ c8bab3385`） | pass | 真实后端 `:19172` 实测覆盖 Owner（`owner`）与非 Owner 管理员（`admin2`）全旅程：混合群聊 `c_qb7hf6` 启动器排除 `single_thread` 零 404；Full Work「前往聊天处理 →」与侧栏「去私聊处理 →」均真实导航到 Owner 与 `禅` 的 1:1 私聊 `c_v29qkx` 并实时切换为「请在左侧聊天处理」；`admin2` 在 Full Work、群聊侧栏及真实 `admin2 ↔ 禅` 1:1 私聊 `c_mmiuk1` 均严格只读无停止按钮、无误导性「请在左侧聊天处理」。在线 `live_capabilities` 与在线活跃态在真实 Chromium 通过同源契约响应注入验证生产前端 bundle，离线态/斜杠/插件文案/候选过滤/跨聊导航与 1:1 建聊均为零拦截直连真实后端。 |

### 平台旅程保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单仅修复 Web/Desktop 前端特有实现（`AgentProfilePage`/`AgentWorkPanel` 僵尸禁用权限卡与停止入口），iOS 原生端无此缺陷且按《五端对齐矩阵》为 `platform-exempt`，既有 iOS 测试有效。 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 本单仅优化 Web/Desktop 端 `AccessList`/`PillSelector` 三类工具锁定视觉态与提示文案，不改动共享契约或 iOS 原生创建流，既有 Swift 创建测试有效。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本单仅对齐 Web/Desktop 端工具列表与插件页文案，不改动 iOS 原生助手设置实现或共享契约，既有 Swift 契约测试有效。 |

## Findings 与关闭

| ID | 能力与严重度 | 证据状态 | 位置与问题 | Resolution 与独立关闭依据 |
|---|---|---|---|---|
| `F1` | `change-code-review` / `WARNING` | `CONFIRMED` | `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:1094-1104,1521-1524`：`isLeftOwnerDirectChat` 未结合 `canManage` 门控，非 Owner 在与公开全局助手的 1:1 私聊中打开侧栏 Work 会被误提示「请在左侧聊天处理」。 | 已在 `c8bab3385` 改为 `canManage && isStrictDirectAgentConversation(activeConversation, viewerId, source.agentId)` 并在 `sidebar-agent-work.test.tsx:780-801` 新增用例 3b；独立代码复审（9/9 通过）与编组 2 真实浏览器实测 `admin2 ↔ 禅` 1:1 私聊（`24-sidebar-work-admin2-dm-online.png`）双重核验 **closed**。 |
| `F2` | `change-code-review` / `WARNING` | `CONFIRMED` | `src/IM/frontend/src/features/settings/agents/agent-work-controls.tsx:458-487`：`WorkPermissionNotice` 对 `status === "resolved"` 仅排除 `decision === "deny"`，将 `timed_out`/`cancelled`/`unavailable`/`rejected` 误标为绿色「已允许」。 | 已在 `c8bab3385` 改为显式允许白名单（`allow`/`allow_once`/`allow_session`/`allow_always`/`allowed`/`allowed-once`），准确区分拒绝、过期、取消、审批不可用与未知已处理终态，并在 `agent-work-controls.test.tsx:205-230` 补齐 4 种终态回归断言；独立复审核验 **closed**。 |
| `F3` | `change-code-review` / `NOTE` | `CONFIRMED` | `src/IM/frontend/src/features/chat/use-chat-artifacts.test.ts`：单测使用带 `work_mode` 的合成 `ownedAgents`，建议补充 `owner_only` 自有全局助手经 `publicAgents` (`/im/v1/contacts`) 返回的真实线上路径覆盖。 | 已在 `c8bab3385` 于 `use-chat-artifacts.test.ts:125-175` 补齐对应回归测试；独立复审确认 **closed**。 |

所有阻塞与警告 findings 均已关闭，无存活 findings（编组 2 另有 3 条非阻塞 `NOTE`：骨架载荷 `summary`/`action` 兜底展示、既有群聊绑定 `@mention` 后 `/` 默认高亮索引、以及既有空态文案与主动回车发送纯文本，均不阻断交付）。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖全部 4 大目标（斜杠 `/new` 与 `directControlCommand` 按目标 `work_mode` 及多 `@提及` 动态过滤；三类受控工具紫色锁定态、2s 零挤位轻提示与插件页统一文案；右侧栏 Work 零 404 候选、严格 Owner 停止权限、底栏绿点/眼睛区分与精确 1:1 跨聊提示跳转；Full Work 区分活跃/历史待审只读状态条与工具栏共享「停止本轮」确认流）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：3 份 delta-spec（`web-chat-ux`、`agent-work`、`agents-nodes`）均已由独立代码审查者校对为 `aligned`，并归并至 `docs/specs/im/`。
- 版本变化后保留 / 补验的判断与依据：修复提交 `c8bab3385` 仅改动 5 个前端/测试文件（精准修复 F1/F2/F3），编组 1 独立复审完成闭环验证，编组 2 全量真实浏览器审查均直接基于 `c8bab3385` 构建产物完成。
- 关键旅程录屏（适用时）：已交付 3 段 MP4 录屏与说明（版本 `c8bab3385`，保存于 `~/.cache/nano-evidence/journeys/feat-1171-chat-work-capability-ux/`：`01-slash-new-dynamic-filtering-1280x800.mp4`、`02-agent-detail-and-full-work-1280x800.mp4`、`03-work-owner-vs-admin-1280x800.mp4` 及 `README.md`），均已抽取关键帧自看核实。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮隔离 IM 服务 `:19172` 已停止并确认端口释放，临时目录 `/tmp/nano-stage4-1171` 已删除；开发 worktree `.worktrees/feat-1171-chat-work-capability-ux` 按规范在 PR 审阅期保留，由合入者或后续接手 Agent 在 PR 合入后清理。
- 交付范围与剩余事项：归档本 unit 并推送分支 `unit/feat-1171-chat-work-capability-ux`，创建目标为 `develop` 的 PR，不自动 merge。
