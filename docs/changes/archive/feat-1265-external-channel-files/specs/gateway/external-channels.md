# Delta Spec: gateway / external-channels

> Target: `docs/specs/gateway/external-channels.md`
> Change Unit: `feat-1265-external-channel-files`

## MODIFIED Requirements

### Requirement: 飞书富文本与图片在飞书、内部 IM 和模型输入间保持语义

Gateway 必须把 Agent Markdown 作为飞书可渲染富文本发送，并把飞书 text、Post、standalone image 与通用 file 入站还原为用户可读内容。内部 IM 展示投影与模型多模态输入分别构建：影子会话显示适合人阅读的正文、图片附件与通用文件附件，模型输入保留飞书原始 text/image 顺序且不接收 UI 占位符，通用文件以带短 `attachment_id` 的受保护附件交由 Agent 按需下载处理。Gateway 必须支持在合规飞书私聊与「团队公开」飞书群聊中出站发送本地通用文件（单文件 ≤ 25 MiB、拒绝 0 字节、单条发送合计最多 5 个附件）及显式本地图片，并同步至内部 IM 影子会话；单次多附件发送在飞书以正文消息紧跟原生图片/文件消息呈现，在内部 IM 影子会话合并为同一条带附件消息。

#### Scenario: Agent Markdown 在飞书中按富文本渲染
- **WHEN** Agent 回复包含 Markdown 粗体、列表、链接或代码
- **THEN** 用户在飞书中看到平台原生富文本效果
- **AND** 气泡不把 `**` 等 Markdown 标记原样显示为普通文本

#### Scenario: Agent Markdown 图片在飞书中显示
- **WHEN** Agent 回复包含可获取的 Markdown 图片
- **THEN** Gateway 将图片上传为飞书消息资源并在同一富文本回复中显示

#### Scenario: 飞书 Post 入站不向用户或模型泄漏 wire JSON
- **WHEN** 用户从飞书发送包含样式、链接、代码或段落的 Post
- **THEN** 内部 IM 显示等价的可读 Markdown 文本，Agent 也基于该文本作答
- **AND** 两者都不把序列化 Post JSON 当作消息正文

#### Scenario: 飞书独立图片在 IM 直接显示并作为纯图片输入模型
- **WHEN** 用户从飞书发送一条 standalone image 消息
- **THEN** 内部 IM 的对应用户消息直接显示图片 attachment，不额外显示 `[图片]` 文本
- **AND** 模型收到一个 image part，不人为增加占位 text part

#### Scenario: 飞书 Post 内嵌图片分别生成展示投影和模型投影
- **WHEN** 用户从飞书发送内容顺序为“前文 → 图片 → 后文”的 Post
- **THEN** 内部 IM 显示 `前文[图片]后文` 或等价位置标记，并同时显示实际图片 attachment
- **AND** 模型按 `text("前文") → image → text("后文")` 的顺序收到多模态 parts
- **AND** 模型的 text parts 不包含 `[图片]` 占位符

#### Scenario: JPEG 结束标记后存在附加数据
- **WHEN** 用户从飞书发送大小允许、可正常解码且结束标记后带附加数据的 JPEG 与文字
- **THEN** Agent 能基于图文继续回复，不因尾随数据误报图片损坏

#### Scenario: 飞书群历史中的纯图片消息可作为后续上下文
- **GIVEN** 飞书群中存在一条没有正文的 standalone image 消息
- **WHEN** 后续消息触发 Agent 处理群背景上下文
- **THEN** 该图片消息不会仅因正文为空而在历史采集阶段被丢弃

#### Scenario: 飞书私聊与团队公开群聊双向收发通用文件并同步影子会话
- **GIVEN** Gateway 已连接绑定 Agent 的飞书 Bot（群聊场景要求该普通或 Global Agent 处于「团队公开」）
- **WHEN** 用户在飞书私聊或群聊发送非空通用文件（≤ 25 MiB），Agent 下载读取后通过 `send_message` 附带本地成品文件（或群聊本地图片）回复
- **THEN** 入站文件同步至内部 IM 影子会话并可由 Agent 通过 `download_attachment(attachment_id)` 逐字节下载（镜像落定后释放节点本地暂存字节），单文件消息不插入 `[图片]` 占位词
- **AND** 出站正文与原生飞书文件/图片消息发回原飞书会话并同步至内部 IM 影子会话；若触发源为内部 IM 影子会话，则不回写飞书
- **AND** 当入站文件超 25 MiB、为 0 字节或因平台资源权限拒绝无法下载时，向原飞书对话与内部 IM 影子会话同步返回可读失败提示且不泄漏凭据或本机路径

### Requirement: 飞书权限诊断只依据可信租户授权并允许降级

飞书 runtime 启动后执行 provider-owned probe。权限项只有在开放平台返回已授权且为 tenant identity 时才算满足；每项 capability 可接受 current 或明确列出的 legacy 等价 scope set。完整 probe 证明所有等价集合都不满足时才标 missing；网络/API/解析失败、grant 字段缺失或只有 user identity 时标 unknown。当运行期在飞书消息资源上传或下载明确遭遇开放平台权限拒绝（如缺少 `im:resource`）时，runtime 保持基础消息连接可用，并上报 `limited` 诊断与 `im:resource` 修复指引（后续资源收发成功后自动恢复）。基础链路可用但权限不完整不停止 channel，而以上报的 structured checks 让 IM 显示 limited、raw scope、影响和修复方向。

#### Scenario: tenant grant 满足 current 或 legacy 等价权限
- **WHEN** scope probe 对某 capability 返回任一 accepted set，且所需 scope 均为 tenant granted
- **THEN** 该 capability 标为 satisfied，不因另一个等价 scope 名缺失而误报 limited

#### Scenario: 确定缺普通群消息权限时仍保留基础连接
- **GIVEN** 私聊和 @Bot 基础链路可用，但完整 probe 证明普通群消息 accepted sets 均未授权
- **WHEN** runtime 上报诊断
- **THEN** connection 保持可用、diagnostics 标 limited，并指出群背景上下文不完整及应补的 scope

#### Scenario: 权限 probe 失败时返回 unknown
- **WHEN** 飞书权限接口失败、响应字段不足或只返回 user identity grant
- **THEN** diagnostics 标 unknown 并建议重试，不生成确定的 missing scope 列表

#### Scenario: 同一配置代次的状态保持因果顺序
- **GIVEN** 某 channel 当前 runtime incarnation 已上报较新 status sequence
- **WHEN** 旧 runtime、较小 sequence 或已被新 desired 淘汰的 cache barrier 迟到
- **THEN** Gateway/IM 以 terminal stale/removed 结果释放上行 owner，不让旧状态覆盖当前状态或阻塞后续 manifest/result

#### Scenario: 飞书消息资源收发缺失 `im:resource` 权限时保持连接并上报明确诊断
- **GIVEN** 飞书 Bot 基础文字收发连接可用，但应用未授予消息资源读写权限
- **WHEN** 飞书入站下载文件或出站上传文件/图片遭遇开放平台权限拒绝（含随后通道重连）
- **THEN** 通道基础连接保持可用、diagnostics 上报 `limited` 及符合客户端强契约的 `im:resource` 缺失检查项与修复方向（重连不冲刷，直至后续消息资源收发成功或配置重建后恢复），同时向调用方或原会话返回可读原因且不泄漏凭据

### Requirement: 个人微信 channel 扫码连接、仅本人准入与富内容收发

Gateway 支持通过个人微信官方机器人通道（`wechat:<agent_id>`）收发 1:1 私聊消息，不要求用户在第三方开放平台预先手动创建应用。节点受控执行二维码获取、长轮询状态确认、受控官方域名切换与手机数字验证码校验；确认后仅接收扫码绑定者本人的私聊消息，非绑定微信账号发来的消息仅返回受频控拒绝提示，不进入内部 IM 影子会话、Agent 上下文或长期记忆。

微信入站消息自动同步至内部 IM 独立影子会话 `<agent名> · wechat`（沿用外部通道影子会话命名规则），遵循既有触发源决定回复去向、可见回复镜像、运行信息页脚（微信在开启运行信息页脚时以最终回复末尾的紧凑纯文本信息区呈现模型显示名与 context 占用百分比）及 `/new`、`/stop`、`/compact` 跨端会话控制契约。目标 Agent 为 Personal Agent 时，已绑定主人的微信私聊具有与主人内部 IM 私聊及飞书主人单聊相同的本人私聊身份、交办权限与定时提醒投递语义。

入站与出站内容保持如下可观察保证：
- **文章链接、分享卡片与合并聊天记录**：直接发送的链接及微信送达的分享卡片提取可读标题、摘要与来源链接；微信送达的合并转发聊天记录递归展开子消息的发送者、时间、正文及内嵌媒体/链接/嵌套记录说明，以明确的被转发引用结构呈现且不泄漏原始标记结构；遇到未携带可解析正文的特殊微信条目时，向微信与影子会话同步返回明确可读提示与替代发送建议，绝不静默丢弃。
- **双层语音、原图、通用文件、视频与引用还原**：语音在微信侧附带现成转写文本时直接呈现转写文本供日常对话理解，并在语音媒体存在时同步保留转码后的原声附件（`voice-raw.wav`/`voice-raw.mp3`）及按需下载说明，供需要处理原始音频文件的场景通过 `download_attachment` 取用（原声拉取异常不阻断已有转写文本）；缺失转写时自动下载解密并还原音频附件（`voice.wav`/`voice.mp3`）交给 Agent 处理（无法直接识别音频时给出明确可读反馈）；16 MiB 以内原图/截图经方向归一化与合规尺寸收敛后在影子会话直接展示为图片附件且不插入多余 `[图片]` 文本；合规通用文件与视频附件同步至影子会话并可供 Agent 在受控目录读取，超限或获取失败双向给出明确原因；全文引用与局部选中文字引用自动还原被引用原文片段或媒体摘要，本地引用索引仅限本机当前绑定可读且随解绑/删除一并清除。
- **正在输入状态、格式净化、长文切分与图片/文件出站**：运行期间维持微信“正在输入…”状态并在完成、中止或报错后停止；出站文本清理微信不支持的排版标记，超长文本按单条上限安全分段且不截断代码块围栏；Agent 回复或显式发送附带的受控图片（≤ 10 MiB）与通用本地文件（≤ 25 MiB、拒绝 0 字节、单条合计 ≤ 5 个）经加密上传至受控微信官方 CDN 后分别作为原生微信图片或文件消息发出，并在内部 IM 影子会话同步保留；缺少活跃会话上下文令牌或超限时发送前明确拒绝，不发残缺消息。

#### Scenario: 绑定者微信私聊同步影子会话并拦截非绑定者消息
- **GIVEN** Gateway 已连接绑定某微信主人的 `wechat:<agent_id>` 通道（普通 Agent 或 Personal Agent）
- **WHEN** 绑定者本人在微信发送消息并获得回复，同时另一非绑定微信用户向该机器人发送消息
- **THEN** 绑定者的消息与 Agent 回复同步呈现在微信原对话与内部 IM `<agent名> · wechat` 影子会话中（Personal Agent 按本人私聊身份处理）
- **AND** 非绑定用户的消息仅收到受频控提示，不进入内部 IM 影子会话或触发 Agent 执行

#### Scenario: 分享卡片、合并转发记录与不支持特殊卡片分别可读或明确提示
- **WHEN** 绑定者在微信发送公开文章链接/分享卡片、微信已送达记录负载的合并转发聊天记录，或无有效负载的表情包/特殊卡片
- **THEN** 分享卡片展示标题、摘要与链接并由 Agent 通过受控网页工具按需读取正文；合并转发记录展开各条子消息发言人、时间、文字与内嵌附件说明且与绑定者本轮直接指令分层区分；不支持的特殊条目在微信与影子会话均返回明确提示而不静默丢弃

#### Scenario: 语音双层兜底、原图/文件/视频入站、引用还原与图文分段出站
- **WHEN** 绑定者在微信发送带转写或无转写的语音、16 MiB 内原图、合规文档/视频附件，或对历史消息做全文/局部文字引用提问，且 Agent 生成含代码块的长回复与图片
- **THEN** 有转写语音日常直接按文本理解且同步保留原声附件供需要原音频的任务按需下载，无转写语音自动还原音频附件处理或给出明确说明；原图直接作为图片附件展示并进入多模态输入；文件/视频可在受控目录读取（超限明确报错）；引用上下文准确还原；长回复分段不破代码块且图片作为微信图片消息送达并在影子会话同步可见

#### Scenario: 微信本人私聊显式发送通用文件并遵守上下文与影子触发边界
- **GIVEN** 绑定者已在微信私聊与绑定 Agent（普通、Global 或 PA）建立活跃会话上下文
- **WHEN** Agent 通过 `send_message(local_files)` 向该微信私聊发送合规通用文件（≤ 25 MiB，非空）
- **THEN** 文件经 AES-128-ECB 加密上传后作为原生微信文件消息发回原私聊，并同步至内部 IM `<agent名> · wechat` 影子会话（双端收敛后释放本地暂存）
- **WHEN** 尚无绑定者入站上下文令牌、文件为 0 字节/超过 25 MiB，或触发源为内部 IM 影子会话
- **THEN** 缺上下文或超限在发送前明确拒绝，影子会话触发时仅写入内部 IM 影子会话而不回写微信
