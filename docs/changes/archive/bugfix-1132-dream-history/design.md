# Dreaming 历史与轨迹设计

## M1 历史与授权

IM WorkSummary 与 NodeWorkStore 的 combined 从已授权当前主沿 supersedes_session_id 去重向前，仅同 root、同节点、已因 runtime_switch 退役的主（节点以本地永久替换关系与退役标记为准）。不跨恢复、撤回或断链。只扩展 Dreaming 子执行，保持当前主与独立压缩范围，统一原 seq 排序后截页。沿用原详情授权与撤回过滤。无迁移。

Dreaming 新事件携带执行 runtime，缺标时查同节点同 Agent 的直接主父级，保留历史主缺标的既有 DSH 语义，无法确认的维护会话关闭入口。prepare 和 authorize 在原权限检查后共享判定，CLI 沿用结构化 409，不改 Worker、普通子会话与 WebSocket。测试双向、角色、旧记录、分页及隔离。

## M2 页面与联验

既有 Work turn 加可选 native_trajectory_supported 布尔值，IM 留存与节点在线读取（含 Desktop 本机）均由执行事实投影。两页只接受该行 true，保持主开关用于主轨迹。沿用已有按钮和明细，无新视觉。current spec 已规定逐条能力，无行为 delta。

## 五端对齐矩阵

| 平台 | 处理 | 验证 |
|---|---|---|
| Web | shared | 两处混合记录和真实查看器 |
| Desktop (macOS) | native-sync | 复用前端并测本机读取和 authorize |
| Desktop (Windows) | native-sync | 同一逻辑，实机由调度方联验 |
| iOS | platform-exempt | 本次仅 WebView 与浏览器 Dreaming 按钮，增量可选字段无需 Swift 消费 |
| Node (macOS / Windows / Linux) | shared | SQLite 投影和历史链测试 |

## 审查与 Runbook

独立代码审查核对 M1/M2、权限和回归，同组 product-journey-review 与前端观察。隔离合成历史和真实 DSH viewer，浏览器桌面视口录制修复后从混合 Work 打开 DSH 并检查 CLI 明细无入口。共享工作树外证据目录、现场命令和测试输出。Windows 实机另由调度方负责。无模型输入、生产数据或部署变更。

## 旧投影和本机路径补充

M1 新 Dreaming link 直接创建缺失子行。已有节点库仅从尚存可信 journal 的同 root 同父 maintenance link 补齐缺行，限定仍有子 turn 和主记录，不从名称推断，无有效证据不补。重启回归不预注册子行。不需人工迁移。
M2 local-node-service snapshot 和主续页均用 combined，full 保留 inline items 和长明细拼接。sidebar local_direct 经 Desktop stream、Rust work 转发和 local-bridge 显式传 beforeSeq，Node 使用 before_seq，普通子页仍用 beforeTurn。验证本机首屏、跨页、详情和转发。两桌面端因 IPC 增量按 native-sync。
