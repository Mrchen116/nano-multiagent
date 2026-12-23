# feat-1118 桌面本机运行提示设计

对应 [spec](spec.md)。

## Changelog

## 现状分析

### 涉及范围
本机卡和 nodes-page 共用十秒 localInspect 查询，当前 running 会隐藏监督错误。Desktop 本地会话读取和经 IM 核验的生命周期操作分离。Node 管理 CLI 在 owner 校验和进程出生时间核对后才能读取本机信息。local.ping 仅有粗状态，无 owner 请求参数。重连状态、WorkSync 和能力调用目前分散。

### 既有约束
沿用 SPEC.md 依赖方向与 desktop-client、service-lifecycle、gateway-relay 的身份和投递保证。无修改聊天核心、重试、IM 权限、自动写入、其他大文件拆解和常驻 CI。用现有 desktop-local-wire 及生成链，不增加公网或内部 HTTP 服务。

### 可复用能力
复用 relay-session、CapabilityRequests、WorkSync 与持久隔离账本。保留本机卡现有冲突与启停、节点详情与助手设置、连接提示、离线和代理入口。日志只在原有专用页面，诊断不解析、不附带原文。

### 相关历史
1111/1113/1114 已合入 ccb5c8d88。保留 1078 的宽限、删除顺序、隔离后滚动和持续退避。1117 可能同步调整注册后的调度，不共享其计时器。

## 架构总览

领域提供结构化事实 → 进程内只读快照 → 有 owner 的 Node 管理桥 → local-admin inspect → 原 Rust 本机检查 → 电脑卡。用户流由已有 UserStreamConnectionStatus 驱动，不经 Node，不新增订阅。无跨端统一健康库。

## 关键决策

- 将 Node Relay 非 ready 连续时长与注册后连接恢复区分。瞬时重试连续十秒才展示，明确 revoked、upgrade_required 立即可见，不假设换连接等于撤权。依据当前连接代次及注册恢复结果清理，不以累计次数代替时间。
- WorkSync 本地记录连续失败起点、暂停，依据实际同步成功或重置清除，不因 signal/一次重连清暂停。只读 COUNT 查询当前隔离表，不取 raw_event，删除清退后按库反映。隔离历史不冒充当前阻塞。
- 以能力读取、提示预览、配置校验最终结果为准。按有效目标和操作独立记录最近一次 timeout/busy，代次屏蔽迟到结果，取消、预热或内部回退不生成错误。只关联有效本机 Agent，移除目标时清理；进行中不等于失败。卡片只呈现白名单原因并回到设置，重读沿原入口，配置不自动提交。
- 用户流连续策略拒绝冷却由原分支标识，沿用原重试按钮门控和离线优先级。电脑卡复用现有内联提醒样式与启停控件，提供真正的重新读取、网络设置、节点或助手设置入口。刷新只读取，连接指引仅标作指引。正常无额外块，明确风险时不仍宣称运行正常。中英随当前语言。延续现有布局与操作，无新页面或需选择的原型方案。

## 接口与数据流

- 新增类型化 nodeAdminBridgeRequests 只读诊断方法与回复，仅受管同配置、已核实存活的完整 inspect 调用，约束 owner/node/pid、请求标识与操作时限，旧版本不支持或读取失败可缺省。禁止扩展 ping、supervisionOnly、context 和内部状态权限。只传受限枚举、计数与必要的本机选定目标，不返回凭据、正文或异常、文件路径。复用原生成校验，保持版本交叉兼容。
- 保留回环 Origin、capability cookie、Seed、已缓存身份与有效成员检查、没有本地会话时才回退 IM Bearer、epoch 前后复核。界面展示复核账号、存储键、上下文代次和 PID，旧查询或变更结果不得跨域显示。诊断缺失不宣称成功。启停继续走原强鉴权，离线不开放新写路径。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 共用用户流时序与连接提示，不获取桌面本机数据 |
| Desktop (macOS) | native-sync | 原生宿主、真实本机检查、交互及授权 |
| Desktop (Windows) | shared | 同一前端和管理契约，已有命名管道边界与 Windows wire CI |
| iOS | platform-exempt | 原生用户流和 IM 协议未改 |
| Node (macOS / Windows / Linux) | shared | 真实桥、生命周期及授权，旧节点缺省 |

## 本次审查安排

| 分组 | 能力与阶段 | 决定性证据 |
|---|---|---|
| S1–S5 | change-code-review 独立 full | 前后行为、反例、真实 IPC、生成契约、权限及状态清除 |
| 桌面真实入口 | product-journey-review 与 frontend-experience-review 联合 | 隔离 macOS 原生窗口、真实桌面与节点、状态匹配截图、关键恢复操作录屏；两语言及窄宽布局补充 WebView/浏览器观察 |

## 契约层增量 (delta-spec)

归并至 docs/specs/im/desktop-client.md，明确本机诊断、恢复与隔离；沿用原 IM、Gateway、模型与随包 Skill 契约。无数据迁移或新模型上下文。

## 风险与回退

禁止仅从日志推断、泄漏旧账号、重播隔离项、冷却抢连和把业务错误升为 IM 健康态。可回退本变更，新增读取为可选，无持久格式变更。

## Runbook for Reviewer

临时测试账号、独立 HOME、配置、端口、节点、DB、WebView 数据和工作区，禁止真实业务外网或生产。Node 24、pnpm 冻结安装、Web 构建、低并发无调试信息的 Rust。macOS 实际交互展示故障和真实恢复，记录同一入口前后及关键旅程。可控注入补充罕见错误与旧协议；不得把截图夹具当作实际恢复。执行现有平台和证据门禁、类型、生成、inventory 和归档检查，保留 Windows 实测边界。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-diagnostics | 诊断与恢复入口 | 无 | G1 | 上述只读链路 | [worker] 反例、窄测、真实现场与门禁。[reviewer] S1–S5 和实际恢复，不改变原退避与权限。 |
