# IM Specification

> 对齐: feat-883
>
> 写法与归并规则见 [长青行为契约编写规范](../CONTRIBUTING.md)。

## Purpose

`IM` 是多人协作的即时通讯中心服务:提供账号体系、会话/消息持久化、浏览器 Web IM、Agent / Node 配置中心, 并通过 Gateway 主动建立的 WebSocket 连接把用户消息中继到本地 Agent、把回复与过程事件实时推回浏览器。

它对外承担的可观察职责:① 新注册用户可立即使用个人空间，加入公司须申请并获批；有效公司成员可查找公司内的人、设为「团队公开」的 Agent 与 PA，以及与本人共同处于未解散私密群的「项目级」普通/全局 Agent；聊天读取遵循会话公开范围、成员及只读观察资格，写入要求成员资格且受对端私有或项目级助手范围约束；有效公司成员名下的普通全局 Agent 在「团队公开」下对有效公司成员开放 Work 与原生轨迹、在「项目级」下对主人及当前同项目私密群成员开放 Work 与原生轨迹、在「私有」下对其他成员隐藏且不开放外部通信与 Work，PA 私人配置与 Work 按 [Personal Agent](personal-agent.md) 始终保持仅主人可见；完整多档能力对照以 [统一权限矩阵](auth-tenancy.md#requirement-agent-与个人助手按统一权限矩阵控制发现会话轨迹与披露审核) 为准；② direct/group 会话与消息历史稳定持久化; ③ 浏览器实时收发消息、展示工具/思考过程和响应指标，全局 Agent 的内部轨迹在工作视图呈现;④ 用户管理自己所属的 Agent 配置与多个 Node 绑定;⑤ Gateway 在线时双向中继、离线时明确降级;⑥ 外部 channel 会话可镜像为 shadow conversation;⑦ 按运营者配置的服务凭据为已认证成员主动提交的语音草稿提供文件语音转写。

**显式不负责**:不执行 Agent、不承担 Agent 推理调用、不读取 Gateway 本地 workspace、不直接接飞书等外部 channel; 这些由 `personal_assistant` 承担。与 Gateway 的通信使用 HTTP/WebSocket，跨包依赖边界见[仓库架构](../../../SPEC.md)。

**Web 前端的体验方向是[活泼亲和](../../product/web-im-principles.md#crewden-的视觉风格)。** 为降低第一次接触 Agent 协作的陌生感，访客能从[一件具体的团队工作](auth-tenancy.md#scenario-协作示例与真实工作明确区分)看懂谁在协作；开始设置后，用户只需理解眼前这一步。进入[首次私聊](personal-agent.md#首次建立合作约定)就可以尝试一件自己的小事，介绍背景和商量长期职责都由用户选择时机。

## Canonical Areas

本包长青行为契约按 area 拆分维护。`spec.md` 是入口索引;具体 Requirement/Scenario 以同目录下的 area 文档为准。

| Area | Covers | Requirements |
|---|---|---|
| [Auth and Tenancy](auth-tenancy.md) | Crewden 官网（含多端客户端智能下载入口）与能力驱动认证入口、持久 JWT 会话、Google/GitHub 登录与安全关联、邮箱密码注册验证与找回、注册策略与邀请码、公司准入与停用、认证限流、成员可见性、资源管理归属、Agent 与 PA 多档协作权限统一矩阵、真人自定义图片头像管理与受保护读取、账号安全设置与系统策略预设 | 22 |
| [Conversations and Messages](conversations-messages.md) | 会话/消息 CRUD、回执、卡片预览、受保护附件与累计容量、配置边界、outbox、群聊与私有/项目级助手治理及跨私密群互通确认、外部历史私聊只读与可逆恢复、外部 Worker 主人私聊审批、分页、fork、限定公网入口、私聊交互背景与群聊明确提交、通用草稿仅填入输入框、成员共享语音草稿转写、群聊与私聊逐话题未读及定位元数据 | 44 |
| [Web Chat UX](web-chat-ux.md) | 应用内新消息来源提醒、聊天日期与时间分隔、聊天搜索、会话切换与阅读位置恢复、历史加载、配置边界、滚动、输入、主聊天与话题 0ms 乐观发送与失败恢复、未发送内容按会话隔离、slash 控制命令、消息操作、Agent 正文换行与内联图片、图片 attachment 预览、conversation skill 蒸馏入口、响应式体验、真人自定义照片头像与 Agent 角色剪影全站统一身份展示、自进化提示及摘要本地化、页面入口缓存、连续交互探索、面板自适应消息布局、Open Intelligent UI 表达与发布前诊断、逐话题未读区分与聊天内定位 | 41 |
| [iOS Client](ios-client.md) | 原生业务与权限、第三方登录与邮箱验证/找回及账号安全同步、通用交互与私人状态、本地聊天首绘与离线阅读、按账号和服务隔离（含真人受保护头像仅内存缓存）、主聊天与话题 0ms 乐观发送与失败恢复、未确认发送迁移、持久发送恢复与退出隔离、媒体与提醒、安装维护、聊天阅读连续性与 Agent 停用、首次交办与助手团队公开/项目级/私有权限设置、Global/PA 后台执行引擎与模型设置同步、设备详情在线管理后台执行引擎与工具审批模型、原生个人资料头像选图裁剪与移除、引用定位、话题未读区分与定位、分段口述可编辑草稿（按住/锁定/取消与追加）、原生 Work 与助手管理、全局 Agent 事件源管理与聊天提案降级卡、全普通会话顶栏本会话任务快捷 Sheet | 28 |
| [Desktop Client](desktop-client.md) | macOS Apple Silicon 与 Windows 10/11 x64 桌面客户端零命令行首次接入（含默认桌面快捷方式与运行中覆盖升级、首启即时准备反馈与单实例唤醒）、已有后台节点平滑接管、登录自启与常驻菜单栏/托盘、纯聊天或已绑定电脑从当前受信发布源自动准备、保留草稿的热更新与回退、原生安装包升级、原生与屏幕角落通知直达、官方公网严格 HTTPS 与受控私有化预设/跨服唤起确认、按服务与账号隔离、桌面视口一屏化认证与首次引导、本机原生轨迹与工作区文件直读、本机节点状态/日志/代理/多 Worker 开放与模型刷新/审批模型及日常 Chrome 引导配对图形化管理 | 8 |
| [Tool Timeline](tool-timeline.md) | single_thread 消息内过程、真实后台返回、群回复复核与两种模式共享展示边界 | 9 |
| [Agent Work](agent-work.md) | 按团队公开/项目级/私有与主人权限控制的全局主工作轨迹、关联子执行、明细与持久回看、增量恢复、按 Agent 确认并刷新工作状态、只读原生轨迹及父子执行范围导航、独立 Dreaming 整理回执与历史复盘用途、卡片内关联入口、回复定位展开且保留完整列表、关联执行与轮次按需分页 | 20 |
| [Workflows](workflows.md) | Workflow 在既有 tool、permission、slash 与普通消息 surface 中的呈现和开关 | 2 |
| [Response Metrics](response-metrics.md) | 墙钟耗时、气泡指标、缓存命中率 | 3 |
| [Agents and Nodes](agents-nodes.md) | 固定版本安装、主动更新电脑、电脑页按需管理与日常 Chrome 引导配对、节点详情在线管理后台执行引擎与工具审批模型（含 Desktop 热更新分流）、首次助手引导与模型服务管理、Agent 配置与独立停用/重新启用、已停止 Agent 永久删除、创建工作模式与团队公开/项目级/私有权限档位、Global/PA 渐进披露式后台执行引擎与单引擎模型配置、Feature依赖联动与轻提示（含全局模式主动筹划开关与电脑操作特性及专属 Skill 联动管理）、Dreaming 自动整理控制、能力选择、公开/项目级联系人发现与私有助手隐藏、停用摘要与管理入口、节点绑定、设备归属标注、Workflow tool pill、Goal 显式开启、workspace 插件管理及真实概览/关联会话、群成员执行节点身份、全局 Agent 外部事件源管理与公网 Webhook / 对话提案 / Gmail OAuth 2.0 授权闭环 | 65 |
| [Gateway Relay](gateway-relay.md) | 消息中继与回执、更新切换时持久等待、配置边界、两种工作模式的投递与过程归属、后台返回持久化和重放去重、事件源加密调和与带代际校验的持久事件投递队列 | 16 |
| [Task Graphs](task-graphs.md) | 会话归属与访问、全普通会话伴随式本会话任务栏与就地详情、行动焦点台与北极星全景图、渐进式单卡与多层细分、创建者与负责人、领取和明确删除、通知与聊天活卡片、依赖与衍生、九状态与可选定时/静默等待及原生统一编辑 | 20 |
| [Personal Agent](personal-agent.md) | 固定主人、创建与配置团队公开/私有两档、双身份历史、消息协助与私有静默旁观、同主人助手内部转发、用户主身份代发与外部隔离边界、来源限制与对外披露边界、主动筹划开关、双端本人配置入口、按主人明确要求聊天创建独立 Agent；通用能力复用 Global | 8 |

## Maintenance Rule

- 新增或修改契约时,优先落到语义最窄的 area 文档;只有包级职责、边界或 area 索引变化才改本入口。
- 同一事实只在一个 area 写全,其他文档通过链接指向 canonical 落点。
- delta-spec 归并时可以修改本入口或任一 area 文档,但每条 Requirement 仍必须保持 `Purpose + Requirement/Scenario` 形态。
