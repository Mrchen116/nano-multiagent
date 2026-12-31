# Gateway、节点与外部渠道（飞书 / 微信）

## Gateway 与节点状态

Gateway 是本地常驻进程，同一 config 同一时刻只允许一个实例。start、stop、restart 由 config-scoped lock 串行化。

- 后台状态写入 config 同目录的 `.gateway-state.json`，日志写入 `gateway.log`。
- `STOPPED` 表示目标实例已关闭；`NOT RUNNING` 表示没有可管理实例；PID 身份冲突会保留证据并报错，不向无关进程发信号。
- Gateway 主动连接 IM；IM 暂时不可达时会指数退避重连。
- IM 离线期间，已经接入的外部渠道尽可能保持本地自治；Web/Desktop/iOS IM 需等连接与节点 online 恢复。
- 判断 Gateway 可用性时，同时核对存活进程、process birth、当前日志、节点 online 和一次真实消息往返。旧 PID、历史日志或“start 没报错”都不能单独证明可用。
- 设备移交需先停节点，再执行 `pnpm pa bind --config <path>`；目标账号在浏览器接受，本机终端确认后才生效。中断可凭同目录操作记录恢复。旧 owner 的运行数据原样归档，不把未决外发操作交给新 owner 自动重发。

## 托管外部渠道的共性规则

飞书与个人微信均在 IM 中对应助手的[外部通道设置页](/settings/agents/<agent_id>?view=channels)托管配置。同一 Agent 可按 provider 同时托管独立的 `feishu:<agent_id>` 与 `wechat:<agent_id>` 实例。

- 先让目标 Gateway 至少上线一次、完成节点绑定并登记凭据公钥；敏感凭据（飞书 App Secret、微信连接令牌）经节点公钥加密 envelope 下发并本地密文缓存，不写入 `config.yaml`、日志或普通 HTTP 响应。
- 保存成功只表示 desired state 已提交；以通道页 runtime 状态和 diagnostics 判断是否真正连接。
- Gateway online 时，新增、编辑、停用、重连和删除会热调和，不要求改本地 YAML 或重启 Gateway；已应用配置支持重启和 IM 暂离期间本地自治。
- 外部消息的收件与回复同样受 Agent 协作范围（`team` / `project` / `owner_only`）约束：仅「团队公开」（`team`）允许在飞书群聊或非绑定主人的外部单聊中收发；处于「项目级」（`project`）或「私有」（`owner_only`）的助手，外部渠道严格仅服务于绑定主人的 1:1 私聊，会跳过外部群消息与非主人单聊，并预拦截发往飞书群聊或非绑定主人外部单聊的 `send_message` / `send_user_message`。

## 飞书渠道

### 配置

1. 在 Agent 的“通道”页添加飞书，填写飞书 App ID 和 App Secret；飞书应用启用 Bot、长连接和消息收发权限。
2. 需要把群内未 @Bot 的普通消息作为后续上下文时，额外授予 `im:message.group_msg`。

### 运行行为

- 私聊消息触发绑定 Agent 回复；「团队公开」群聊中 @Bot 或回复 Bot 触发及时提醒（`@所有人` 不算 @Bot），普通群消息按背景或批次提供。
- 普通 Global Agent 的飞书 Bot 在应响应消息入箱后添加「泣不成声」表情反应，完整读取后换为「了解」；其他模式使用待响应时添加、回复后移除的 THINKING 反应。
- 支持飞书富文本渲染与图片双向传递；飞书对话会镜像为 IM 中的独立 shadow conversation（IM 离线时主路径不阻塞）。
- 多个 Agent/Bot 在同一节点或同一外部群保持独立 runtime、影子会话和上下文。
- 接通飞书消息渠道不会预装飞书办公技能，也不代表已获文档、云盘或日程等权限。Global / PA 主 Agent 可通过 `nano-ecosystem` 检查 `lark-cli` 与登录状态，经用户确认后按需接入，在当前 Agent 私有目录安装官方 `lark-*` Skills，按实际授权使用。

## 个人微信渠道

### 配置与准入

- 在 Agent 的“通道”页通过扫码登录绑定个人微信连接，每个 Agent 最多托管一个 `wechat:<agent_id>` 单活动轮询实例。
- 严格采用**仅绑定本人私聊准入**：只有绑定者本人在微信私聊中发出的消息会被接收并回复，非绑定微信用户消息会被拦截。
- 若微信上游返回凭据失效或已在别处重新绑定，Gateway 会立即停止轮询、清理本地受保护游标与引用缓存并上报可重绑状态，不无限重试。

### 运行行为

- 绑定者消息与回复同步呈现在微信原对话与内部 IM `<agent名> · wechat` 影子会话中；目标为 PA 时具有与主人私聊相同的本人身份、交办权限与定时提醒语义。
- 支持文章链接与分享卡片解析、合并转发聊天记录递归展开、语音（优先现成转写并保留原声附件按需下载，无转写则还原音频）、16 MiB 内原图、合规文件/视频附件以及全文/局部文字引用还原；不支持的特殊条目会双向给出明确提示而不静默丢弃。
- 运行中维持“正在输入…”状态，长回复按单条上限安全分段且不截断代码块，支持原生图片出站及可选紧凑纯文本运行信息页脚。
- 可用 `/stop` 中断，内置引擎支持 `/compact`。`/new` 仅对 `single_thread` 切换会话，不能重置全局助手或 PA。仅 `single_thread` 支持基于文本的工具权限审批（仅允许本次/拒绝，与内部 IM 权限卡互斥同步，先确认者生效）。
