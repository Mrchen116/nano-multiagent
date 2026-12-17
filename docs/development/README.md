# Development

本目录负责改变仓库：选择变更流程，建立本地开发环境，获得测试和真实运行反馈，并遵守代码与文档约定。日常启动、观察和恢复当前系统由 [`../operations/`](../operations/README.md) 负责。

## 从哪里开始

| 任务 | 先读 |
|---|---|
| 验证上下文缓存前缀 | [检查方法](../../.agents/skills/verify-context-cache-prefix/SKILL.md) · [回放证据](../../.agents/skills/verify-context-cache-prefix/references/evidence.md) |
| 在真实网络下验证当前需求 | [跨机预览](worktree-runtime.md#跨机预览) |
| 回收测试服务、模拟器、浏览器会话和临时产物 | [测试资源回收](worktree-runtime.md#测试资源回收) |
| 判断是否建立 change unit、选择生命周期或 Full 的原流程/简化实施 | [`change-workflow.md`](change-workflow.md) |
| 查询默认开发基线与 PR 目标 | [分支规则](change-workflow.md#开发基线与-pr-目标) |
| 按需求选择能力、组合执行并统一收口 | [流程与能力组合](skill-composition.md) |
| 提报 GitHub Issue、分诊和维护标签 | [`issues.md`](issues.md) |
| 安装环境、运行常用命令、开发 Node 或前端 | [`local-development.md`](local-development.md) |
| 切换 Air/Mini、检查本机模型入口、路径与飞书能力 | [本机开发配置](local-development.md#本机开发配置) |
| 决定测什么、测试放在哪一层 | [`testing.md`](testing.md) |
| 判断某类证据能证明什么、结果保存在哪里 | [`evidence.md`](evidence.md) |
| 设计或审查前端的具体取舍 | [共同体验标准](frontend-experience.md) → [真实纠正案例](frontend-experience-cases.md) |
| 判断 unit 是否需要关键旅程录屏，录制并交付给用户 | [`journey-recording.md`](journey-recording.md) |
| 探索性试用产品，发现体验和后台运行问题并核实归因 | [Nano 场景与归因参考](product-tryout.md) |
| 设计、移动、退役或治理仓库知识 | [`documentation-system.md`](documentation-system.md) |
| 在 worktree 内启动隔离 IM、Gateway 或 Vite | [`worktree-runtime.md`](worktree-runtime.md) |
| 用固定日常团队和真实 PA 验收每个需求 | [固定日常验收模板](worktree-runtime.md#固定日常验收模板) |
| 查看必须长期守护的真实用户旅程 | [`e2e-critical-paths.md`](e2e-critical-paths.md) |
| 编写代码、docstring、注释或 TODO/FIXME | [`coding-guidelines.md`](coding-guidelines.md) |
| 设计或审查模型可见内容、选择/加载/注入与恢复链路 | [`agent-context-engineering.md`](agent-context-engineering.md) → [审查 Skill](https://github.com/Mrchen116/dev-workflow-skills/blob/main/skills/agent-context-review/SKILL.md) |
| 联调 LLM provider、本地代理或查看交互日志 | [`llm-integration.md`](llm-integration.md) |
| 创建 workspace 插件、查当前公开 API 与验证模板 | [随包插件开发 Skill](../../packages/personal-assistant/assets/skills/nano-plugin-development/SKILL.md) |
| 编写 current spec 或归并 delta-spec | [`../specs/CONTRIBUTING.md`](../specs/CONTRIBUTING.md) |
| 查 change unit 的目录、文件归属和归档规则 | [`../changes/README.md`](../changes/README.md) |

## 文档分工

| 文档 | 负责的事实 |
|---|---|
| [`change-workflow.md`](change-workflow.md) | Nano 分支、CI、验证现场与清理规则；链接通用生命周期 |
| [`skill-composition.md`](skill-composition.md) | Nano 项目入口与通用能力组合 |
| [`issues.md`](issues.md) | GitHub 提报入口、标签使用与同步维护 |
| [`local-development.md`](local-development.md) | Node/前端与 Python 辅助工具环境、本机路径/能力配置、常用命令、测试身份和提交格式 |
| [`testing.md`](testing.md) | 测试选择、分层、命名、长期回归与临时证据边界 |
| [`evidence.md`](evidence.md) | Nano 测试、CI、真栈、运行状态、LLM 日志入口和保存约束 |
| [`documentation-system.md`](documentation-system.md) | Agent-Native 仓库知识体系方法论与维护检查表；已通过本仓迁移和真实 Agent 任务验证 |
| [`worktree-runtime.md`](worktree-runtime.md) | 临时服务的端口、config、数据、进程和清理契约 |
| [`e2e-critical-paths.md`](e2e-critical-paths.md) | 用户旅程与确定性 E2E 守护测试的对账 |
| [`journey-recording.md`](journey-recording.md) | Nano 关键旅程录屏的判断样例、录制入口、保存位置与交付方式；链接通用录屏规则与方法 |
| [`coding-guidelines.md`](coding-guidelines.md) | 跨模块通用代码编写规范；当前包含 public API docstring、意图注释和 TODO/FIXME |
| [`agent-context-engineering.md`](agent-context-engineering.md) | Nano 运行时落点与场景；链接通用设计方法和取证入口 |
| [`llm-integration.md`](llm-integration.md) | 本地 LLM 代理配置、协议、日志和验证方法 |

## 开发反馈顺序

1. 从 [`../specs/`](../specs/README.md) 或当前 change unit 确认要改变的行为和退出标准。
2. 按 [`change-workflow.md`](change-workflow.md) 选择流程，在既有行为的最低有效层运行最窄反馈。
3. 代码级反馈通过后，再按风险扩大到 integration、contract、前端构建或完整测试。
4. 涉及真实进程、浏览器或用户主链路时，使用 [`worktree-runtime.md`](worktree-runtime.md) 建立隔离环境，并对照 [`e2e-critical-paths.md`](e2e-critical-paths.md) 判断是否需要长期守护。
5. 按 [`evidence.md`](evidence.md) 记录 claim、baseline、method、result、locator 和 limit；交付前把验证过的长期结论归并到唯一 owner。
