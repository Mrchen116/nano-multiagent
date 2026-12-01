# feat-828 前端最小原型走查记录

- **原型入口**：[`../prototype.html`](../prototype.html)
- **渲染方式**：本机 Google Chrome + Playwright 无头渲染与真实 DOM 交互验证（零 `pageerror`，零横向溢出 `scrollWidth > clientWidth`）。
- **截图保存位置（仓外持久化目录，不提交二进制截图入仓）**：
  `/Users/czj/.t3/userdata/providers/antigravity/ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32/antigravity-acp/brain/af9b60ac-b693-4443-adb4-6d621d7fd193/scratch/prototype-screens/`

## 覆盖画面与状态

| 状态 / 视图 | Viewport | 截图文件 | 走查结论 |
|---|---|---|---|
| Agent 详情页「事件源」页签 — 正常多源态 | Desktop 1280×1200 | `settings-normal-1280.png` | 完整单帧呈现全部 3 类事件源、健康状态与折叠近期事件（区分「及时唤醒」「静默入箱」），无叠印与截断 |
| Agent 详情页「事件源」页签 — 授权失效与监听异常态 | Desktop 1280×900 | `settings-error-1280.png` | 主文案为自然语言，技术诊断码收进可折叠「查看技术诊断详情」；Gmail「重新授权 Gmail」与本地监听「立即重试」直达 |
| Agent 详情页「事件源」页签 — 空态 | Desktop 1280×900 | `settings-empty-1280.png` | 明确空态说明并提供「添加第一个事件源」与「在对话中让助手帮你接」双入口 |
| Agent 详情页「事件源」页签 — 节点离线态 | Desktop 1280×900 | `settings-offline-1280.png` | 顶部离线横幅明确说明仅展示期望配置、状态可能滞后；`+ 添加事件源`、「去聊天让助手协助接入」及所有行内变更操作统一禁用 |
| 「添加外部事件源」弹窗 — Gmail / 外部推送 / 节点本地监听 | Desktop 1280×900 | `settings-add-modal-1280.png`, `settings-add-webhook-1280.png`, `settings-add-local-1280.png` | 三类表单项完整清晰；本地监听采用结构化 `启动命令` + `命令参数` + `工作目录`（不经 shell 拼接），零工程术语泄露 |
| 「编辑事件源」弹窗（本地监听） | Desktop 1280×900 | `settings-edit-local-1280.png` | 事件源类型锁定只读；注入凭据默认「保留已保存凭据（不展示明文）」，可显式切至「替换为新凭据」 |
| 外部推送一次性令牌弹窗（设置页入口 & 聊天确认后入口） | Desktop 1280×900 | `settings-token-modal-1280.png`, `chat-proposal-webhook-token-1280.png` | 两个入口共用同款一次性令牌弹窗，明确提示“关闭后不再回显、遗忘可轮换”，令牌绝不落入聊天正文 |
| 对话协助接入确认卡片 — 待确认 / 已确认 / 已取消（Gmail / 外部推送 / 自定义 SDK 本地监听） | Desktop 1280×900 | `chat-proposal-1280.png`, `chat-proposal-webhook-pending-1280.png`, `chat-proposal-local-pending-1280.png`, `chat-proposal-local-confirmed-1280.png`, `chat-proposal-confirmed-1280.png`, `chat-proposal-cancelled-1280.png` | 聊天上下文纯净无演示控件；三类接入与三种终态反馈明确，`local_plugin` 卡片清晰呈现启动命令、工作目录与试跑验证结论（不内置通用第三方 SDK 凭据表单） |
| Agent 详情页与对话确认卡 — 窄屏 | Mobile 390×844 | `settings-normal-390.png`, `chat-proposal-390.png`, `chat-proposal-local-390.png` | 页签可横向滚动、折叠行单行对齐不折行、键值行与命令行纵向堆叠，零横向溢出 |

## 事实 → 判断 → 修正

| 观察到的事实 | 体验判断 | 原型修正动作 |
|---|---|---|
| 初版在产品聊天栏放了「切换提案示例」按钮，折叠标题冗余且 390px 下「展开 / 收起」折行 | 模拟控件混入产品区且窄屏排版拥挤 | 演示切换按钮迁入深色 `.demo-chrome`；折叠摘要精简为「近期事件（N）」并加 `white-space: nowrap` |
| Gate 2 R1 指出 `settings-normal-1280.png` 因 `.demo-chrome` 为 `position: sticky` 在整页截图时底部叠印并截断第三条源 | 截图证据本身有遮挡缺陷，影响审查可信度 | 将 `.demo-chrome` 改为 `position: relative` 并以单帧完整视口复拍 `settings-normal-1280.png` 确认无叠印、三条源完整呈现 |
| Gate 2 R1 指出原型残留 `historyId`、`invalid_grant`、`exit code 1`、`X25519` 术语；离线态「去聊天让助手协助接入」未禁用；缺少编辑态凭据保留契约及多类型/终态截图 | 工程术语增加日常用户理解成本；离线可点引导会造成死胡同；编辑态与聊天确认弹令牌缺少视觉对齐 | 全部主文案改用自然语言，技术错误码收入可折叠诊断详情；离线态同步禁用「去聊天让助手协助接入」；新增独立编辑态（锁定类型 + 凭据保留/替换单选）、结构化命令参数与自定义 SDK 本地监听聊天确认卡；补拍并人工复核全部 19 张截图 |

## 未验证项（留给 M1 / M2 真实产品验收）

- 真实后端 API、WS `agent.event_source.status_changed` 与提案卡片终态实时刷新、乐观锁并发冲突提示及 Google OAuth 真实回调跳转，留待 M1 / M2 真栈验收。
- 原生 iOS `AgentEventSourcesView.swift` 及聊天内提案卡降级视图的布局、导航与交互，留待 M1 在 iOS 模拟器/编译测试中实测验证。
