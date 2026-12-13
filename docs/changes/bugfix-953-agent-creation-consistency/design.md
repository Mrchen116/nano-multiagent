# bugfix-953 · Agent 创建与配置一致性技术方案

> 对齐 incident.md，基线 de596407

## Changelog

## 现状分析

- 涉及范围见 incident.md。IM 的 agent-creation 统一接收手动、代建和克隆，personal-agent 单独创建绑定。NodeConfiguration.resolve 在写工作区前解析运行时，但缺失外部目录时会放行。
- 既有约束沿用 IM → product-contracts、Node 与 PA 的正式边界。复用节点能力目录、连接代际、配置操作收据、审批锁、签名后台任务、Web 的运行时切换清理及 useSoloWorkspaceState。保留个人助手授权、原消息和配置版本校验。
- 相关历史为 feat-925 的代管、feat-929 的团队托管和 refactor-947 的 Preview 集成。面向首发，无旧版迁移。

## 关键决策与接口数据流

1. 在 product-contracts/worker-runtimes 用纯选择规则共享目录判断。API 通过目录模型名匹配显式模型或平台默认，缺少有效默认而有可用模型时选具体模型；外部只认 ready_for_main，含无模型列表但握手成功的 ACP。默认优先 API，再按节点目录顺序。明确指定失效就拒绝。仅推荐和新写入依赖目录，不改变恢复指纹或已受理操作。普通新建、首次 PA 及 PA 切换主引擎在 IM 读取目标节点能力并校验，再提交操作；保留原请求来源与节点归属检查，异步后重验权限。Node 以本机配置、当前探测兜住目录过期，拒绝缺失或未就绪引擎。克隆沿用导入、映射、权限和个人助手禁令，保留源主引擎，不能降级。
2. PA 的 options.defaults.main_runtime 改为就绪值或 null，按该运行时生成 Feature 和工具闭包。无就绪项指导配置或主动换机。主 PA 通过现有 options → create/status 与 get → update 消费目录；切换清除未明确指定的旧模型与推理，保留锁、版本和权限。同步 DSH 工具字段、外部工具描述、创建/管理 Skill 和 nanoassistant-docs，说明审批只读和暂只建全局。核对真实模型看到的工具、Skill、选项、调用和结果。
3. 签名由 IM 在普通创建事务中决定默认，不依赖各客户端传参。DSH、Claude 用现有隔离通道，其他只手填，不能把简述作为手写签名。显式 manual 才取对应输入，保留手动清空、迟到结果保护和 PA 排除。克隆不复制公开意图，保留 ROLE；PA 代建简述为私有，不将其建议为签名，说明手动提交方式。
4. Web 创建表单保留现有布局，按所选引擎阻止无效提交并就地提示恢复；首次 PA 的宿主流程与精简态分离，团队化后显示已有范围控件，精简时隐藏并私有。保留用户显式选择和待恢复绑定。无新视觉方案，无需原型。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 首次 PA、手动创建、换机、权限与无引擎反馈 |
| Desktop (macOS) | shared | 同一 Web 页面，模拟桌面宿主上下文与团队状态 |
| Desktop (Windows) | shared | 同一 Web 入口，无宿主协议变更 |
| iOS | platform-exempt | 原生界面由并行 955 承接，复用现有客户端字段，服务端统一校验 |
| Node (macOS / Windows / Linux) | shared | 共用配置校验、克隆与签名链路，受控目录和临时工作区 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 能否按目标能力安全创建和代管，签名与范围是否一致 | change-code-review、agent-context-review、product-journey-review、frontend-experience-review，设计与实施后 | 独立审查同一 diff、真实 IM 配受控节点矩阵与授权反例、实际 Web 表单截图和录屏、daily 真实 IM + Node + 模型从 PA 私聊观察工具和落盘。共享本工作树 .e2e-953 与 daily 原始轨迹，交接实际路径 |

关键旅程录屏覆盖浏览器 1440×900 普通创建换机和首次 PA，前后同状态截图对照。聊天以真实模型调用与 UI 观察为证。

## 契约层增量 (delta-spec)

- IM 见 specs/im/agents-nodes.md。specs/im/personal-agent.md 限定跨引擎切换例外，同引擎局部更新不重置。个人助手范围、审批和单线程沿用现行保证。
- gateway/personal-agent、agent-capabilities 无新增协议，继续沿用根 PA 授权与引擎就绪定义，工具补全实际字段。

## 风险与回退

切机和异步目录过期由当前连接、授权重验与节点实际配置校验约束。保留幂等恢复。可回退本单提交，不重写用户数据。

## 一次性部署迁移

无。

## Runbook for Reviewer

在本工作树使用 Node 24.22.1、项目 Python venv 和 Playwright Chromium。pnpm build、npm --prefix src/IM/frontend run build 后使用下表。先核验本机测试模型入口和 .e2e-ports.env，不接触生产。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| IM / Web / Node | ./scripts/e2e-down.sh --wt "$PWD" | ./scripts/e2e-up.sh --profile daily --wt "$PWD" | .e2e-ports.env 的 IM_URL 和 .e2e-daily.json 中 PA |

在 .e2e-953/browser.mjs 用未绑定 PA 的隔离账户，参考 .e2e-953/before/ 的基线截图。daily 已绑定 PA 供对话验收。从真实 Web 登录，查看新建、切机和无引擎反馈，桌面本机按精简与开启团队分别走首次 PA。通过隔离 PA 私聊请其用默认值创建私人助手并查改，核对真实模型轨迹、资料与签名。对不可依赖本机订阅的组合，用 Vitest 中真实 IM 处理器配受控节点核对配置派发、签名任务、无能力拒绝、越权和恢复；克隆使用 Node 临时双配置，将实际生成的 create_payload 交 IM 新建入口核对。收口前保持现场，之后回收。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-consistency | 创建和代管 | 无 | A | IM、Node、product-contracts、DSH、PA、Web 和对应测试说明 | [reviewer] incident 全部场景，真实模型代建代管、页面反馈和权限边界可复核。[worker] 目录矩阵、克隆和签名、授权和恢复测试，构建、截图、录屏、模型轨迹、契约与归档检查。 |
