# feat-1250 主人观察 Global 私聊
## Changelog

## 现状分析
auth-tenancy 仅向 PA 主人和双 Agent 主人开放观察。conversation-access.ts 的 observerOwners 在真人分支仅返回 pa_owner。messaging.ts 列表和 readable IDs 已初筛名下助手，详情再检查成员与观察资格。Work 使用独立 canViewAgentWork。
## 架构总览与关键决策
扩展服务端同一观察判定，动态读存量，单 M1。保留双 Agent、PA 优先逻辑。仅限恰一站内真人与一同空间可用 work_mode=global 非 PA、无 external_source 的 direct，按真实 owner 解析有效真人账号。保留交接移出参与者与历史读者规则。本人是成员时优先原权限。不给观察人添加成员、未读或写权。资格撤销后重新读取与推送按现有实时复核。既有 Agent 可见范围不扩展，核查依赖真人权限的代理读取路径。
## 接口与数据流
列表、搜索、消息、实时读者和受保护附件共享上述判断。检查独立筛选 SQL 和文件鉴权；只读者不得写入或删除共享记录。保持 is_observer / can_write，沿用静默与双头像。use-chat-artifacts.ts 已按 participants 枚举全局候选和 canManage，sidebar-launcher 打开 Work，沿用 owner stop 冻结目标及确认、反馈，保留本人 DM 判定。复用 artifact-panel 的消息附件预览。若只读入口被挡只修该展示条件，不放宽控制或文件写权。无新界面设计，不需原型。
## 本次审查安排
|审查编组|必须回答的问题|能力与使用阶段|证据方法、范围与共享定位|
|---|---|---|---|
|权限和使用旅程|历史可读且不扩大写权？能看附件和停止？|change-code-review、product-journey-review、frontend-experience-review 实施后|同一隔离 Web 现场、录屏与服务端回归；iOS 复核既有分类|
## 契约层增量 (delta-spec)
IM auth-tenancy、conversations-messages 增加上述站内只读例外，web-chat-ux 与 ios-client 补 AI 协作范围，Web 复用侧栏语义。无 Work API、模型工具或数据迁移变动。
## 风险与回退
重点排除影子、跨主人误读和观察者写入。撤回新增判定即收回新增读取资格，已被读取内容无法撤回。
## Runbook for Reviewer
独立 worktree 用 scripts/e2e-up.sh --profile daily，按 .e2e-ports.env 的 IM_URL 验证，结束 scripts/e2e-down.sh。隔离同事向 nano 名下全局助手私聊，带可预览文件。Web 1440×900 录制主人从 AI 协作打开历史、文件和 Work，真实运行中确认停止并核对结果。检查普通列表、无输入和无关用户拒绝，复核历史无需新事件。证据在工作区外 feat-1250 目录。
## Milestones
|ID|标题|依赖|并行组|范围|退出标准|
|---|---|---|---|---|---|
|M1-observation|观察与处置|无|单组|apps/im-server、必要的 IM 客户端、IM specs|[reviewer] 全部三场景成立，侧栏可操作和只读边界清晰。[worker] 新测试先红后绿，覆盖历史、成员、旁人、影子、失权、附件和写拒绝；相关构建、真实 Web 录屏与停止结果可复核。|

## 五端对齐矩阵
| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 真实 Web 验证历史、静默只读、右栏附件及 Work 停止。 |
| Desktop (macOS) | shared | 主窗口共用 Web 分类、预览和控制，用 Web 证据，不涉及宿主。 |
| Desktop (Windows) | shared | 同一前端主窗口，复用 Web 验证，不涉及原生文件操作。 |
| iOS | platform-exempt | 仅服务端返回已有 is_observer 形态，无新增协议或原生交互。复核 ChatModels、ChatListView 与 ChatEventProcessor 的分类、只读与静默逻辑，配合服务端契约回归，不引入桌面右栏。 |
| Node (macOS / Windows / Linux) | platform-exempt | 未变更节点执行和控制协议，隔离现场验证原停止链路。 |
