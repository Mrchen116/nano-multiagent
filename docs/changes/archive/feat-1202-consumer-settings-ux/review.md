# feat-1202: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[prototype.html](prototype.html)
- 实际 `executed_base` / `validated_at`：`executed_base = 84a40a9ab`（`unit/feat-1188-calm-commercial-palette`），`validated_at = 3508d0a0aa02f6d45dffcf511f12fe09a70bf70e`（Round 1 初审 `3d9e129470a9f7e6f9c8564a543c1b71b4742fa2`，Round 2 增量闭环 `3508d0a0aa02f6d45dffcf511f12fe09a70bf70e`）
- 最终 `effective_base` / `effective_through` 与保留依据：`effective_base = 19e486e74`（`unit/feat-1188-calm-commercial-palette`，已合入 `origin/develop` `437bd3def`），`effective_through = 9217cbef0`；同步 `origin/develop`（`437bd3def`）时完整保留 `feat-1221` 新引入的三模式 `TeamSettingsCard` 加入策略卡与上游 `model-services-panel.tsx` 超时/离线状态并对齐 `consumer-settings-shell.test.tsx`，经独立集成代码与前端体验复审通过（`Approved`），无存活 findings。
- 整体结论（`Approved` / `Changes Requested` / `Blocked (Inconclusive)`）：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `Group 1`：紧凑模型编辑器、团队公开申请开关、账号卡片与 Agent 设置的代码正确性、不变量保留（乐观锁/只写密钥/离线草稿/只读 `discover` 竞态隔离/无障碍角色）与仓库门禁 | `change-code-review` · Independent Stage 4 Code Reviewer (`subagent:56b0660a-699c-4823-8756-bc67dfb36551`) · Round 1 `full` + Round 2 `patch` | `pass` | 逐行核实 `84a40a9ab..3508d0a0a` 全部源码与测试改动：`row_key` 在 `verify_save` 提交前完整剥离，`ModelIdCombobox` 仅展开行设 `required` 且空行/校验错误行锁存展开；独立复核 `tsc --noEmit`、定向 19 组 + 85 项关联 Vitest、全量 286 组（2,517 项）前端 Vitest、`check_source_size.py`（阻断 0 份）、`test_web_palette_contract.py`、`test_runtime_dependency_contract.py`、`test_test_naming_and_size_contract.py`、`check_desktop_acceptance.py`（涉及操作 无）全部通过。 |
| `Group 1`：最终契约层增量校对（`docs/specs/im/agents-nodes.md`、`docs/specs/im/auth-tenancy.md`、`docs/specs/im/web-chat-ux.md`） | `change-code-review` · Independent Stage 4 Code Reviewer (`subagent:56b0660a-699c-4823-8756-bc67dfb36551`) · `corrected-delta` | `no spec delta` | 现行契约规定配置读写协议、乐观锁、备用模型折叠、即时保存与验证生命周期，未锁定旧平铺输入框或原生 `<details>` DOM；本次分层紧凑行、品牌徽标、分段胶囊子导航与 UI 模型标签去前缀展示完全在现行契约保证范围内。 |
| `Group 2`：`M1-R1` 多模型服务分层编辑、具象按钮、紧凑单行收拢、单行展开调参保存生效、新增空白行自动展开居中聚焦及粘性保存栏 | `frontend-experience-review` · Independent Stage 4 UX Reviewer (`subagent:c6e89e5c-295a-4dee-bcd3-21ba01ef43ff`) · 实施模式 Round 1 + Round 2 `closure` | `pass` | 在隔离 `--profile daily` 活栈（`1280×800` & `900×640`）独立操作 8 模型 `Anthropic` 服务：分层结构、3 个具象按钮、8 模型默认单行收拢、单行「调参」展开全部 6 类参数并修改别名保存往返生效、首屏粘性底栏可达、点击「＋ 添加模型」自动平滑滚入视口中段并聚焦 `模型 ID` 输入框、编辑既有服务隐藏列表级订阅卡（证据目录 `/Users/czj/.cache/nano-evidence/feat-1202-stage4-ux/` `r2-02`..`r2-07`）。 |
| `Group 2`：`M1-R2` 模型服务列表页紧凑节点栏、去前缀安全把关条、首字母徽标与模型预览胶囊、精炼 ChatGPT 订阅引导卡、零原生 `▶` 三角 | `frontend-experience-review` · Independent Stage 4 UX Reviewer (`subagent:c6e89e5c-295a-4dee-bcd3-21ba01ef43ff`) · 实施模式 Round 1 + Round 2 | `pass` | 双视口实测节点栏左聚右锚无悬空白条，安全把关条显示 `gpt-6-luna`，`Anthropic` 卡展示 `A` 徽标、预览胶囊与现代展开按钮，订阅卡收起/展开无重复文案，全页 `<details>` 数量为 `0`（`04a`、`04b`、`13a`、`r2-01`）。 |
| `Group 2`：`M1-R3` 设置中心 6 子页统一 `860px` 商业骨架、左栏一致页头、账号元数据直出、存储现代展开与零原生 `▶` 三角 | `frontend-experience-review` · Independent Stage 4 UX Reviewer (`subagent:c6e89e5c-295a-4dee-bcd3-21ba01ef43ff`) · 实施模式（Round 2 `retained`） | `pass` | 双视口逐页测量 6 个子页 `<h1>` 统一 `24px/700` 且与左栏词条 100% 一致，版心统一 `860px` 零横向溢出，6 子页 `detailsCount = 0`；账号页名片直出 `@nano`、角色、`u_xj4mdj` 与加入日期（`01`–`03`、`07a`–`07b`、`10`–`12`、`15`）。 |
| `Group 2`：`M1-R4` 团队与成员页 dirty 感知保存降噪与「允许公开申请」现代胶囊拨动开关即时生效 | `frontend-experience-review` · Independent Stage 4 UX Reviewer (`subagent:c6e89e5c-295a-4dee-bcd3-21ba01ef43ff`) · 实施模式（Round 2 `retained`） | `pass` | 未改名时保存按钮置灰禁用不抢邀请链接主视觉，输入后即时激活为暖米黄主按钮；拨动「允许公开申请」胶囊开关即时保存并原位反馈绿色「已保存」（`06a`–`06c`、`14`）。 |
| `Group 2`：`M1-R5` Agent 详情与「助手设置」分段胶囊二级子导航、「模型与推理」结构化引擎/易读模型摘要条与轻量「测试模型」触发 | `frontend-experience-review` · Independent Stage 4 UX Reviewer (`subagent:c6e89e5c-295a-4dee-bcd3-21ba01ef43ff`) · 实施模式（Round 2 `retained`） | `pass` | 双视口实测 `/settings/agents/daily-zen` 的 `config` / `abilities` / `automation` 二级导航均为圆润分段胶囊，运行摘要条以胶囊清晰展示 `内置 API` 与 `gpt-6.2-sol`，点击「测试模型」正常发起实时回复验证（`08a`–`08e`、`09a`–`09b`）。 |
| 同步 `origin/develop`（`437bd3def`）后的集成代码与前端体验复审（含 `feat-1221` 三模式加入策略卡与模型超时/离线态兼容） | `change-code-review` + `change-merge`（`subagent:b65fb5cf-b168-4c4c-a6b6-bd71767670f1`）与 `frontend-experience-review`（`subagent:8e390e8d-8d41-47dc-a2c0-2965f4d55b64`） · `patch/delta` + Round 2 `closure` | `pass` | 独立核实 `3508d0a0a..9217cbef0` 保留 `feat-1221` 三模式 `TeamSettingsCard`（`仅限邀请`/`公开申请`/`开放加入` + `welcome_note`）与上游 `isTimeoutError`/`nodeOffline`/`statusFailed` 分支，全页 `<details>` 仍为 `0`；双视口（`1280×800` & `900×640`）活栈实测 `/settings/company` 在 `860px` 设置壳内协调无溢出（证据 `~/.cache/nano-evidence/feat-1207-stage4-delta-ux/`）。 |

### 五端关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift` | 本单仅重塑 Web/Desktop 共享模型服务列表与编辑器的折叠表单布局，不改节点模型接入协议或助手创建契约；iOS 原生创建与模型恢复流程保持不变，已核对 `AssistantCreationRecoveryTests`。 |
| settings/iOS | retained | `src/IM/ios/Tests/AgentContractsTests.swift` | 本单仅调整 Web/Desktop 共享 `AgentNavigation` 二级分段胶囊样式与顶部运行摘要条展示格式，不改 `/im/v1/agents/*` 配置字段或乐观锁语义；iOS 原生 `AgentConfigView` 已采用 `CrewdenFormKit` 分组卡片，已核对 `AgentContractsTests`。 |
| account/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | 本单仅调整 Web/Desktop `AccountPage` 页头词条复用与身份区元数据直出排版，不改 `/im/v1/me` 资料或头像接口；iOS 原生 `MeView` 账号编辑与保存旅程保持不变，已核对 `LocalFirstLaunchUITests`。 |

## Findings 与关闭

- **`UX-1`**（`src/IM/frontend/src/features/settings/models/model-service-editor.tsx` & `compact-model-row.tsx` · `CONFIRMED` · Blocking `M1-R1`）：Round 1 `3d9e12947` 在 8 模型服务点击顶部「＋ 添加模型」时，新展开空白行追加在 `800px` 视口外底部且未自动滚入视口或聚焦 `模型 ID` 输入框。**Resolution**（`3508d0a0a`）：新增 `pendingFocusRowKey` 一次性挂载消费钩子，点击「＋ 添加模型」后自动 `scrollIntoView({ block: 'center', behavior: 'smooth' })` 并 `.focus()` 新行 `模型 ID` 输入框，补充 `consumer-models-ux.test.tsx` 聚焦断言。**独立关闭依据**：`Group 2` Round 2 在 `1280×800` 与 `900×640` 活栈独立实测确认新行居中高于粘性底栏且焦点精准落入输入框（`closed` @ `3508d0a0a`）。
- **`UX-2`**（`src/IM/frontend/src/features/settings/models/model-services-panel.tsx` · `CONFIRMED` · Medium `M1-R1`）：Round 1 `3d9e12947` 在编辑已有模型服务时底部仍渲染列表级「登录 ChatGPT 订阅」引导卡片，且列表页展开该卡片存在重复标题文案。**Resolution**（`3508d0a0a`）：收紧条件为 `!draft?.provider`（编辑既有服务时隐藏，列表态与新建服务态保留），并移除抽屉模式下的重复内层 hero 段落。**独立关闭依据**：`Group 1` Round 2 `patch` 与 `Group 2` Round 2 活栈截图 `r2-01` / `r2-04` 核实关闭（`closed` @ `3508d0a0a`）。
- 当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：[spec.md](spec.md) 全部 3 项 Requirement / 7 个 Scenario、[design.md](design.md) 5 项关键决策、4 项原型 `must-match` 与 `M1` 全部退出标准（`M1-R1`..`M1-R5`、`M1-W1`..`M1-W5`）均已兑现并通过独立验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`（经 `Group 1` 独立核对 `docs/specs/im/agents-nodes.md`、`docs/specs/im/auth-tenancy.md`、`docs/specs/im/web-chat-ux.md` 确认）。
- 版本变化后保留 / 补验的判断与依据：`3d9e12947..3508d0a0a` 经 Round 2 独立复审闭环；随后同步 `origin/develop`（`437bd3def`）至 `9217cbef0`，原 `M1-R4` 的单开关公开申请卡按集成检查被上游 `feat-1221` 三模式加入策略表单取代并完整保留其产品语义与 `保存设置` 原子提交，模型编辑器/账号/存储/Agent 设置零回退，经独立集成代码与前端体验复审通过（`Approved`）。
- 关键旅程录屏（适用时）：已按 `1280×800` 真实运行环境录制并自检，原件保存于 `/Users/czj/.cache/nano-evidence/journeys/feat-1202-consumer-settings-ux/01-consumer-settings-journey.mp4`（时长 `0:28`，受审版本 `3508d0a0aa02f6d45dffcf511f12fe09a70bf70e`，章节说明见同目录 `/Users/czj/.cache/nano-evidence/journeys/feat-1202-consumer-settings-ux/README.md`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已在全部独立审查与录屏结束后执行 `./scripts/e2e-down.sh` 停止隔离 `im-server` 与 `gateway` 进程并清理临时运行文件（端口已释放）；开发 worktree `.worktrees/feat-1202-consumer-settings-ux` 按规范保留待 PR 合入后清理。
- 交付范围与剩余事项：unit 归档至 `docs/changes/archive/feat-1202-consumer-settings-ux/`，推送分支 `unit/feat-1202-consumer-settings-ux` 并基于 `unit/feat-1188-calm-commercial-palette`（PR #984）提交叠栈 PR；等待远端 CI 通过并交用户审查合入。
