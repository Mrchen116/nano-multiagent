# bugfix-1005：聊天和设置反馈

## Changelog

## 现状分析

见 incident.md。沿用 feat-596 投递门禁、feat-926 健康分类和 feat-939 先验证后应用。三个问题共用本次 IM 与客户端反馈验收，单一 M1，不改变布局、权限、调度、配置生效或重试策略。

## 架构总览与关键决策

1. 投递安全以 relay_gated 为准，聊天等待另看已确认的切换阶段。准备时工作仍可继续，不能把每次准备都告诉用户。保持持久投递、重放和恢复，不用客户端定时器掩盖变化。
2. 共用 classifyAgentFailure 新增 memory_exhausted，匹配明确的内存分配失败、OOM 等，不把上下文过长、磁盘满或普通失败误分。已有错误码和诊断按原权限处理。Web、原生、存储的脱敏内容均显示内存不足，管理者可继续查看诊断和更换模型。
3. 只传可信的固定失败原因。沿用 verification、rejected 的 error_code 与重连 message。可确认停用时返回 agent_disabled，版本不一致或一般不可用不冒充停用。节点识别明确连接/验证错误，IM 允许对应安全码，客户端复用验证原因，补足 cli_runtime_unready、recovery_failed 等已知拒绝和下一步。保留原模型与草稿，无法判断的提交继续提示刷新核实。不显示服务端任意异常文本。

## 接口与数据流

- 更新：update-worker 的 prepare/resume 只影响准入与投递。IM NodeUpdates 的 messageWait 在 gated 且 waiting 时不产生更新提示；claim_switch 后 switching、verifying、rolling_back 显示 updating，终态仍 gated 显示 recovery_required。撤销与恢复解除后清除。publish 维持电脑进度，避免准备循环重复触发逐条消息刷新，保持多节点与普通离线语义。
- 模型：节点 Global 回执、IM 无分类回执使用同一产品分类，Zod 与原生生成物同步。Consumer 为聊天、预览、健康记录及既有协作 Agent。Context Lifecycle 仍是失败回执写入、原会话系统提示、同故障期一次脱敏回流及受权读取。此前 execution_failed 改为 memory_exhausted，交互和提示字段不扩张，管理者以外不得见技术细节。验证真实模型消费的脱敏输入并对照原始投影。
- 设置：覆盖 Node 自动验证、应用准备与重连，IM 配置拒绝白名单及重连前置，Web 和原生的确认失败及重连提示。验证失败不隐式重试，未知码安全兜底，超时/断线结果未知保留。

## 前端原型

沿用聊天气泡下的更新状态、失败系统消息的更多菜单、助手设置保存栏和重置结果，仅替换状态时机与中英文文案，无新视觉决策。Web 和桌面同源，iOS 沿用原生组件。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | native-sync | 聊天和设置实际界面、组件测试 |
| Desktop (macOS) | shared | 主窗口共享 Web，宿主更新器不变 |
| Desktop (Windows) | shared | 主窗口共享 Web，宿主更新器不变 |
| iOS | native-sync | 原生错误映射、校验资源、Swift 测试；更新提示沿用现有消费范围 |
| Node (macOS / Windows / Linux) | shared | 共享 TS 分类、验证与重连，无系统分支 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 反馈 | 等待是否只在切换出现、重放和恢复是否完整，错误能否指导处理，是否泄露诊断或误判生效 | Gate 4 change-code-review、frontend-experience-review、product-journey-review、agent-context-review | 按下方 Runbook 核验真实页面、IM 回执、模型输入、单测及契约增量 |

关键旅程录屏采用桌面宽度 Web 的同场景前后对照，覆盖更新准备循环与切换、内存失败及设置拒绝。原生同步文案和解析用原生测试验证。

## 契约层增量 (delta-spec)

见 specs/im/gateway-relay.md 和 specs/im/agents-nodes.md。其余保持当前契约，包括原消息完成、独立失败提示及等待行收口。工具参数和授权不变。PA 的 agent_management 与 node_management 通过共享分类自动返回新值。同步 dsh-integration/src/personal-security.ts 工具描述和 personal-assistant/assets/personal-skills 的 nano-agent-management、nano-node-management 说明，明确新分类的含义。只应主人私聊管理查询披露，不主动巡检，离线省略原因。

## 风险与回退

以共享分类枚举和原生产物同步避免解码失败。保留对未知异常的脱敏，测试兜底。无需历史迁移，回退以整套版本为单位。

## Runbook for Reviewer

使用本 worktree 隔离 IM 临时库及随机端口、独立浏览器和合成节点。通过真实 Web、IM API 与节点协议注入准备忙碌、内存错误和应用拒绝，核对刷新、取消、恢复和诊断权限。服务入口与录屏、测试日志存于交接的仓外证据目录，复用 E2E helper，退出时关闭服务并移除临时库。协议注入负责更新器阶段、确定性对照和稀有分支。另按下列步骤验证真实节点，不用预设节点回执代替。
1. 冻结版本 pnpm build 后执行 ./scripts/e2e-up.sh --profile daily --wt "$R"（本轮独占临时目录），检查 .e2e-ports.env、.e2e-daily.json 与 /im/v1/nodes 在线，临时用户 nano，Web 为该 IM_URL。保留提交、节点身份和实际角色清单。
2. 在隔离栈为测试 Global 选择可控模型上游，正常完成验证后使其在聊天中返回明确内存分配错误。通过真实 Web 发消息，核对真实 Node 处理、IM 失败回执和历史、页面即时与刷新结果及等待行。用真实 PA 主人私聊询问该助手状态，核对 agent_management 或 node_management 的结果后实际模型请求及回复，确认仅说明内存不足。保留原始请求供独立审查，禁止生产注入。
3. 实际 Web 经 IM 与受审 Node 执行设置，触发确认失败（如验证与重连之间停用或使节点验证上游连接失败），核对真实原因、下一步、配置与草稿，另用集成测试覆盖无显式凭据自动验证拒绝和回收失败。结束时 ./scripts/e2e-down.sh --wt "$R" 并检查进程和端口。iOS 用独立模拟器及构建目录。审查完再停服。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-feedback | 准确反馈节点更新与模型失败 | 无 | 单组 | product-contracts、IM server、node、Web、iOS、DSH 的 PA 管理工具描述和两个随包管理 Skill 与对应测试 | [reviewer] 忙碌不闪、切换及恢复可辨；明确内存不足及应用拒绝有指引、技术详情受限，草稿与当前配置保留。[worker] 负例、回执与重放、双端展示、真实请求和录屏证据，生成物及构建检查。 |
