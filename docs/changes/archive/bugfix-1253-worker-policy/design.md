# bugfix-1253 Worker 有效策略与审批身份

## Changelog

## 现状分析

见 incident。配置投影、IM 撤销计算、Web 与 Swift 表单主动加入主引擎，CLI local workers 校验传空目录，审批合并显示名时跨层回落。DSH 已使用 resolveWorkerDispatch 和真实目录。复用现有后台选择器、校验反馈与审批卡，无新增布局或交互设计。

## 架构总览

节点开放列表决定资格，主引擎决定兼容性，用户策略进一步收窄。product-contracts 的 worker-runtimes 暴露纯函数给 TS 各生产层，同语义 Swift 投影。派工共用 cli-runtime 的策略解析，审批由各申请者提供身份。本单不重写交互提示、不增权限。

## 关键决策

可用指配置允许且兼容的 harness，瞬时登录、探测故障由派工可用性处理，不改变持久偏好。DSH 可使用开放项，外部主只可使用开放的外部项，不能补回自己。动态继承首选交集内同款，否则按既有节点顺序。显式首选被撤销不换人，原来仅 DSH 的显式策略不能切换外部后静默变为跟随全部。新建、切换及启用 Super 无候选拒绝并说明，存量节点收缩不打断在途或阻止启动，后续新派工重验。Native 不验后台可用性。单线程不变。

## 接口与数据流

1. 将节点有序开放集合与主引擎传给兼容集合和继承首选函数。Node configuration、热更新、IM agent-settings 及切换校验、Web worker-policy-field、iOS AgentModels 与 AgentWorkerPolicyView 用同样规则。首改策略快照当前生效默认值，显式修改或主动恢复继承才重算。保留已有结构、兼容缺失旧目录，区分已知无候选。沿创建、编辑、PA 及节点权威校验核对，拒绝无效提交，避免把无效策略归空。
2. CLI 主会话传当前 workerCatalog 读取器给 LocalCliWorkers，派工用最新开放项、策略和目录调 resolveWorkerDispatch，沿用主引擎兼容限制。显式或继承均校验，向实际启动传解析出的模型和强度，白名单缺省时不能臆测未知默认。拒绝不启动。目录热更新与冷启动一致，核对 DSH 路径和自定义 ACP。既有续派生命周期不改。
3. WorkerApprovals 按 request.worker 分支取自身名称，缺失按自身 runtime 的既有客户端映射。主申请保留主名称。原路由和权限不变。

## 模型上下文

Consumer 为发起委派的主 Agent。原 CLI 可能得到错误模型拒绝，修复后真实默认通过、禁用项仍拒绝。动态目录、调用结果、后续恢复不应复活撤销资格。只改派工判断及相关错误事实，保留工具接口、静态前缀和存量会话。核查随包 nano-agent-creation / management 与现有设置说明，矛盾处同步。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | native-sync | 设置继承与首改、创建、审批 |
| Desktop (macOS) | shared | WebView 相同设置 |
| Desktop (Windows) | shared | WebView 相同设置 |
| iOS | native-sync | Swift 表单与请求、撤销、审批 |
| Node (macOS / Windows / Linux) | shared | 共用 TS 策略与实际启动参数 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 保存、热变更、派工、审批能否保持同一事实 | change-code-review 实施、agent-context-review 设计与实施 | 同一受审版本的模型输入、工具决策与启动实参 |
| A | 首改不变、空集和真实身份能否看懂 | frontend-experience-review 设计与实施、product-journey-review 实施 | 相同配置下界面、请求及回执 |

## 契约层增量 (delta-spec)

见 specs/gateway/agent-capabilities.md、specs/im/agents-nodes.md，细化 gateway/agent-capabilities、global-agent 和 im/agents-nodes 的继承首选、资格与编辑，审批遵循实际执行者。收尾同步相关 current 条款，避免复制。

## 风险与回退

既有依赖隐式开放的配置可能无可用 Worker，明确提示开启兼容引擎或改 Native，无配置重写。保留进程，回退整单。无一次性迁移。

## Runbook for Reviewer

先按包跑策略、配置、CLI、PA 审批、Web Vitest，类型检查和依赖测试，iOS 仅涉及既有设置绑定及默认值，按 frontend-experience.md 用 Swift 回归与编译验证，无新增布局，Windows 无 Xcode，Apple 编译保留给 macOS CI。按 worktree-runtime.md 隔离身份、配置、端口和数据，真实模型用同一白名单在 DSH 和 CLI 主引擎省略模型派工，检查实际请求、工具返回、启动参数、禁用拒绝与审批卡，包含冷启动与热撤销。Web 1280×800 录制首改、保存重开、无候选及异名审批旅程。保留脱敏定位，缺真实平台或模型标为 inconclusive，回收本轮资源。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一策略与身份 | 无 | A | 上述 TS 包、节点、IM、Web、Swift 与测试 | [reviewer] incident 四组场景、真实旅程与模型证据。[worker] 覆盖同款/异款、空集、热撤销、白名单、身份、首改回归及权限边界。 |

### 资源与命令

Windows 有 Git Bash、Node 24、已登录 Codex CLI。pnpm -r --if-present build，npm --prefix src/IM/frontend run build。Git Bash 运行 ./scripts/e2e-up.sh --profile daily --wt "$PWD"，按 .e2e-daily.json 取隔离用户，curl -f 检查 IM /health。仅使用测试身份、测试工作区，DSH 用模板 Codex OAuth 配置，外部主用 Codex，异名审批可用本地受控 ACP 对照。结束 ./scripts/e2e-down.sh --wt "$PWD" 并检查端口释放。
