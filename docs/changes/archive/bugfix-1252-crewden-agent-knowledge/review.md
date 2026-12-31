# bugfix-1252 独立审查

## 范围与版本

- validated_at: `ac68bb51d23ff08a1eaa0c0e9d341ec569be4b88`

- 对照 fix.md 的产品名、操作说明、实际加载和防回归要求。executed_base 为 fe55f589a，初审 7f6769ba3，路径修复后 validated_at 为 bc5d8aa64，真实模型补验版本为 71de333b4。
- 前轮基线 e5c7f5e80，审查覆盖至 23cae84cf。目标增量仅规定正式发包先核对同版 IM 镜像并同步 latest，不改变节点如何同步已安装资产。保留该规则，产品输入与 bc5d8aa64 相同。

- effective_base 为 08aa15476，effective_through 为 ac68bb51d。补审以 13cd246e3 为旧分支锚点，核对上游新交接、Worker 策略、团队连接和检查流程。
- 代码与 Context 独立审查整体结论为 Approved。远端 CI 单独验收。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 产品名、角色和命令边界 | change-code-review，independent 独立审查 | pass | 入口和八篇专题与 DSH、CLI 主身份一致，跨包规则名及生成资产同步，机器标识和历史卡片不变。 |
| 安装、路径和插件契约 | change-code-review，independent 独立复验 | aligned | bootstrap 创建连接目录，configuration.ownerRoot 决定 Agent Home。手册、专项技能和 service-lifecycle 已覆盖隔离与默认回退。 |
| 模型实际输入 | agent-context-review，independent 独立审查 | pass | 亲读 crewden-wire-final.log 首轮 system 与发现目录，第二轮 call-0 手册，第三轮 call-1 概览。脚本化 provider 仅证明装配。 |
| 用户提问会触发正确资料并得到准确解释吗 | agent-context-review，independent 真实模型补验 | pass | 亲读 71de333b4 的 live-input.log 和 live-output.log 共四轮。模型自行选择 nanoassistant-docs、overview 和 workflows，区分产品、角色、目录与审批规则，并说明未核实具体现场。测试通道的末轮 text 为私有输出，不证明生产 IM 收到消息。 |
| iOS 交互资源同步 | change-code-review，independent 增量复核 | aligned | fd9d62c64 到 a74ef3717 的生成资源仅 ComposeMessage 说明中 Nano 改为 Crewden，独立执行 pnpm check:ios-runtime 通过。既有模型输入证据有效。 |
| 网页提取回归 | change-code-review，independent 定向复核 | retained | 23cae84cf 仅更新测试桩匹配的产品名，保留提取、原文回退、来源及非可信网页断言。web.test.ts 两项通过。 |
| 合并交接和 Worker 权限后是否仍准确 | change-code-review，integrate_review 独立集成审查 | aligned | 复核 17 个共同改动文件，确认 1251 的根只读交接、1253 的后台引擎资格与 Native 休眠策略均保留。主提示和手册边界一致，两处 IM 返回和开发 Skill 称谓已修正。 |
| 模型能否正确解释引擎切换与 Worker 限制 | agent-context-review，integrate_review 独立复验 | pass | 亲读 ac68bb51d 六轮请求及响应。先加载产品手册和管理 Skill，后读 overview、web-im-and-agents、skills-tools-memory。答复准确区分原文与摘要、补查与授权、普通后台 Worker 与外部原生子 Agent。未实际切换、派工或投递 IM。 |

## 集成补验

- 在 worktree 根执行 `pnpm exec vitest run <以下文件> --maxWorkers=2`。review-narrow.log 的 47 项覆盖 IM 的 personal-agent-creation、interactive-source 和 PA 的 sync-builtin-skills。
- review-tests.log 的 61 项来自 DSH 的 crewden-handbook、delegation-context-discipline、harness-handoff、harness-handoff-provider、agent-management-context、capabilities 以及 CLI 的 host-gateway-tools。59 项通过，两项在 Windows 达到原有 25 秒和 40 秒上限。
- review-slow.log 仅在本机临时副本放宽上述两个超时至 120 秒，`--maxWorkers=1` 定向运行两个用例，分别在 29.2 和 45.5 秒通过。未调整仓库超时或断言。PR 的 CI 使用原始上限，远端状态以 GitHub 为准。
- 六轮真实模型交互见 review-live-input.log 和 review-live-output.log。合成主人询问产品名称、切换主引擎后是否注入摘要以及 Worker 可以直接使用哪些能力。上下文和输出为本机证据，未提交真实日志。

## Findings 与关闭

F1 已关闭。初审发现旧路径会让多团队节点跨连接找错文件。bc5d8aa64 修正目录解释、生态安装与角色路径，独立复核实际请求和安装树断言通过。

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 仅纠正代建说明中的角色保存目录，原有主引擎选择和外部 CLI 清除 DSH 专属项的断言仍适用。 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 创建请求与恢复键未变化，默认 Native 和同节点恢复 pending 操作仍由现有测试覆盖。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 未改保存逻辑，原有角色保存、冲突恢复和独立 Skill 切换 PATCH 断言仍适用。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 未改序列化，原有 UTF16 角色限制、技能禁用名单和外部主引擎切换断言仍适用。 |

## 流程收口

- 重要目标和关键设计覆盖见上表。独立审查者核对创建、设置的现有 Web 组件和 iOS 契约测试，未重新执行实机 UI。
- 开放问题：无
- 最终 delta 已对齐。首轮的多团队路径问题与模型行为证据缺口均已关闭，合并发包说明后产品文件无变化。
- 关键旅程录屏不适用，本单不改变 UI 或消息投递。系统临时目录的附加 ACL 导致附件测试首次失败，改用当前用户私有临时目录后全部通过，见 private-test.log。同步 develop 后全仓文档检查通过。
- 已回收临时节点、回环服务、测试目录和依赖链接。保留本机审查证据和开发 worktree，PR 合入后清理。不合入或部署。
