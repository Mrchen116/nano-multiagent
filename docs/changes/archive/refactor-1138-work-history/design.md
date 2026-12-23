# refactor-1138 Work 历史轨迹能力归一 — 技术方案

## Changelog

## 现状分析
#922 后 IM work-summaries 的递归 lineage 连接和 PA node-work-store 的左连接各自 COALESCE，IM trajectory 另解析 JSON。主会话 local-work-projection 与 work-records 使用当前配置回退，有别于已知历史。保留其主会话逻辑。

## 架构总览
product-contracts 导出纯函数供两个存储投影与 IM 授权调用。无平台差异、数据库或权限依赖。

## 关键决策
保留现有大文件，仅原位替换直接相关表达式，不拆分无关职责。各存储保留索引、递归、分页、缓存与作用域约束。无父会话时保持 IM 不列出、授权 404、节点能力 false。未同步及非维护会话仍走原路径。

## 接口与数据流
resolveMaintenanceRuntime(childRuntime, parentRuntime) 仅接受已经确认父子关系的历史字段，返回 runtime 与 nativeTrajectorySupported。按空值合并子、父、旧版 dsh，只有精确 dsh 为真，保留未知字面值。IM timeline 投影两列，work-records 仅为维护行写能力。节点 sessionMeta 在 parent 存在时调用。trajectory 在节点与父 scope 检查后使用同一结果，保留 409 原始值和显示名。无新增查询。

## 五端对齐矩阵
| 平台 | 处置方式 | 依据与验证投影 |
|---|---|---|
| Web | shared | IM 列表和授权测试核对逐条布尔值 |
| Desktop (macOS) | shared | 节点本地分页测试，宿主不变 |
| Desktop (Windows) | shared | 同一节点投影测试，不涉及系统调用 |
| iOS | platform-exempt | 原生客户端字段及语义不变，无 Swift 变更 |
| Node (macOS / Windows / Linux) | shared | 同一 SQLite 查询与纯函数，真实本地服务测试 |

## 本次审查安排
| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 历史能力 | 历史与权限是否保持 | change-code-review 实施后独立审查 | 对照三处消费者与 M1 测试日志 |
内部重构，无界面、模型输入或用户流程变化，无需原型或录屏。

## 契约层增量 (delta-spec)
无，保留 agent-work 现行语义。

## 风险与回退
缺父与缺字段混淆可能扩大授权，保留原有检查并验证负例。整体回退。

## 一次性部署迁移
无。

## Runbook for Reviewer
无常驻服务。使用工作树 pnpm 依赖和 Node SQLite，运行 apps/im-server 的 cli-main-runtime、work-edge-relay 与 apps/node 的 local-node-service 测试。共享测试向量覆盖双向切换、父子冲突、缺失和未知，结合真实服务用例检查分页、退役、跨节点与助手、授权及未同步。无需外部凭据。

## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 历史轨迹能力 | 无 | 单组 | product-contracts、IM、PA、节点测试及共享样例 | [reviewer] 历史入口与授权、身份边界不变。[worker] 三处使用同一规则，共享样例与相关真实后端测试通过。 |
