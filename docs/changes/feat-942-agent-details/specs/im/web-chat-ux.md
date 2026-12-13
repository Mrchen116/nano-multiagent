## MODIFIED Requirements

### Requirement: Web IM 实时体验在连接恢复后保持一致且不重复消息或时间线边界

Web IM 的当前会话、会话列表、消息、配置边界、提醒与状态共享同一事件连续性。短暂断网后，已处理事件不再次显示；断线期间遗漏的持久消息和时间线边界经恢复或刷新与历史一致。实时连接对短暂闪断实行静默重连宽限，持续断网时以低打扰顶部条提示并支持快速自愈；已登录浏览器与 Desktop 在本地缓存最近会话列表与个人助手入口，断网刷新或重开时先呈缓存、联网后无缝校正并在退登/切号/撤权时严格清理。

#### Scenario: 恢复连接不重放已处理提醒
- **GIVEN** 用户已处理某条提醒，随后短暂断网
- **WHEN** 实时连接恢复
- **THEN** 历史提醒不再次弹出

#### Scenario: 断线期间的新消息与配置边界恢复后可见
- **GIVEN** 断线期间某聊天收到新消息并实际跨过运行配置边界
- **WHEN** 浏览器恢复网络
- **THEN** 消息与分界线最终按正确锚点顺序显示，不产生重复气泡或分界线

#### Scenario: 状态恢复到当前权威值
- **WHEN** 浏览器恢复网络并查看 Chat、Nodes 或 Agents
- **THEN** 非持久状态显示当前权威值，不永久停留在断线前快照

#### Scenario: 切换账号不展示前一账号缓存
- **WHEN** 用户退出账号 A 并登录账号 B
- **THEN** Web IM 只展示 B 的消息、配置边界、提醒与状态，且不包含账号 A 的本地会话列表或个人助手缓存

#### Scenario: 实时连接短暂闪断静默自愈，持续断网时以低打扰顶部条提示并响应恢复
- **GIVEN** 用户已在浏览器或 Desktop 主界面正常使用
- **WHEN** 实时连接发生短暂中断并在数秒宽限期内自动重连成功
- **THEN** 界面保持原样不弹出顶部断连横幅，已加载内容与输入草稿不受打断，恢复后补齐漏掉的消息与状态
- **WHEN** 实时连接持续中断超过静默重连宽限期，或应用放后台切回前台、窗口聚焦、token 续期遭遇瞬时网络/服务端故障
- **THEN** 主界面继续保留当前已加载会话内容、阅读位置与输入草稿，绝不因未完成后台复核或瞬时网络错误卸载聊天正文或误报「聊天不可访问」，仅在顶部展示轻量重连状态条与「立即重试」入口，普通网络中断不再展示容易误导的「重新登录」链接
- **AND** 断网期间切回本次会话已加载过的聊天直接展示已有记录，切到从未加载正文的聊天则诚实提示离线或网络加载失败并在联网后自动恢复；仅在服务端明确返回无权限（403/404）或推送显式成员移除/解散事件时立即收起并退出该会话
- **AND** 设备网络恢复或窗口/标签页回到前台时立即探活或发起重连，连接恢复后状态条自动消失；服务端明确要求限流冷却时则立即如实提示冷却等待并在结束后自动恢复。重连与离线缓存提示不显示逐秒倒计时，助手详情同因只读提示合并到顶部

#### Scenario: 已登录浏览器与 Desktop 离线打开优先展示本地会话列表缓存并诚实表达未缓存正文
- **GIVEN** 用户此前已在当前服务的浏览器或 Desktop 登录并浏览过会话列表与个人助手，且未主动退出
- **WHEN** 用户在断网或服务暂时不可达时刷新页面、重新打开浏览器或冷启动 Desktop
- **THEN** 页面直接呈现完整主界面与上次缓存的会话列表（最多保留最近活跃会话摘要，含标题、最后消息预览、时间与未读）及个人助手入口，顶部展示轻量离线重连条，绝不白屏或跳回登录页
- **AND** 离线点击未缓存历史消息正文的会话时保持在主界面框架内，明确提示当前离线、联网后读取历史消息，不将其误显示为「暂无消息」；首次登录尚无任何本地会话缓存时离线打开亦明确提示需联网加载而不误报空列表
- **AND** 本地缓存不保存任何受保护头像或媒体字节（真人自定义头像稳定回退首字母圆章）；网络恢复完成首次同步后无缝更新为服务端权威列表，并永久移除已解散或已失去访问权限的会话

### Requirement: Web IM 桌面与移动端个人导航按视口隔离并使用统一产品图标与通俗术语

#### Scenario: 切换移动端入口与返回「我」页面
- **WHEN** 用户在窄屏（`< 768px`）的 Chat、People、Tasks、Agents 与 Me（`/me`）之间切换，或从 Me 进入账号、我的电脑、AI 模型与 API、用量与团队规则、成员管理子页
- **THEN** 底栏各入口在不同系统上保持一致、可辨的图标和文字标签，当前路由只选中对应入口，未读提示保留在所属入口并保持可见；Me 顶部身份卡展示显示名与 `@username`（缺失用户名时不暴露内部用户 ID），各管理入口使用清晰中英文名称（用户入口称「我的电脑 / My computers」，说明可以连接运行助手的电脑与服务器，技术诊断保留节点 ID），各设置子页顶部提供 `‹ 我` / `‹ Me` 返回 `/me`。

#### Scenario: 桌面视口统一使用个人菜单且不落入移动端 `/me` 页
- **WHEN** 用户在桌面视口（`>= 768px`）打开左下角个人菜单、浏览 `/settings/{account,nodes,models,policies,company}`，或直接访问及拉宽窗口停留在 `/me`
- **THEN** 个人菜单以一致的清晰名称（账号、我的电脑、AI 模型与 API、用量与团队规则、成员管理）直达对应页面，各设置页隐藏指向 `/me` 的移动端返回链接，且访问 `/me` 自动重定向至 `/settings/account`（保留显示名修改、个人头像裁剪上传与所属团队名称、本人团队角色展示能力）。

#### Scenario: 宽窄屏账号资料更换头像
- **WHEN** 用户在桌面或窄屏进入账号个人资料
- **THEN** 头像本身是唯一可辨认的上传或更换入口，不再并列重复的文字按钮，支持键盘操作、选图裁剪、取消回焦与已有自定义头像移除，保留未保存的昵称草稿。

#### Scenario: 移动端具体聊天隐藏全局底栏
- **WHEN** 用户进入移动端具体会话
- **THEN** Chat、People、Tasks、Agents、Me 底栏隐藏，消息输入区占据底部并保留安全区留白
- **AND** 返回聊天列表后恢复底栏；返回和设置按钮各保留 44px 点击区域

### Requirement: 历史会话蒸馏 conversation 选择入口

Web 与桌面暂时关闭聊天列表加号和会话右键菜单中的整理技能入口，包括旧 Single Thread 会话。保留下述底层流程与权限约束。恢复入口后，用户可从 IM 左侧 conversation 列表选择本人参与、已完成且来源明确的 single_thread 会话生成 skill。来源和执行 Agent 保留原 owner 管理归属，均为 single_thread，按 source Agent 与其 `source_node_id` 做 idle 和同节点选择；不扫描或读取 Gateway JSONL。用户确认 execution Agent 与
scope 后，IM 保留既有 distiller/`skill_view` preflight，并向该 Gateway 请求当前格式的 distill prompt。成功才新建
固定到该 node 的 execution Agent 单聊并原样预填 prompt；后续普通 relay 优先该固定 node，不因 Agent profile
重新注册而改送其他 Gateway。用户随后按既有普通聊天发送；builtin skill 继续从 prompt fields 读取该 Gateway
本机的 JSONL paths。

#### Scenario: 选择第一个来源后锁定同一 Gateway
- **WHEN** 用户在 conversation 列表进入“生成 skill”多选模式并选择一个 idle、带 source Agent 的会话
- **THEN** IM 用该会话的 `source_node_id` 锁定本次选择
- **AND** running、无 source Agent 或其他 Gateway 的会话不可选，并显示现有可理解原因

#### Scenario: Gateway 返回当前格式 prompt 后预填普通聊天
- **GIVEN** 用户选择同 Gateway sources、execution Agent 与 target scope
- **WHEN** IM 通过该 Gateway 成功取得 distill prompt
- **THEN** IM 创建 execution Agent 的 direct conversation，并原样预填包含
  `/skill:conversation-skill-distiller`、`source_jsonl_paths`、`execution_agent_id` 与 `target_scope` 的 prompt
- **AND** 用户可按既有方式补充意图并作为普通聊天消息发送；服务端固定路由优先于任何 client node hint，消息仍到生成该 prompt 的同一 Gateway

#### Scenario: execution Agent 不具备 distiller 或 skill_view 时不创建空聊天
- **WHEN** execution Agent 缺少 `conversation-skill-distiller` 或 `skill_view`
- **THEN** dialog 显示不可执行原因，且不请求或不接受 prompt
- **AND** 不创建或导航到新的 execution conversation

#### Scenario: 取得 prompt 失败时不创建空聊天
- **WHEN** target Gateway 离线，或不能为任一 source 解析本机 path
- **THEN** IM 在 dialog 显示可理解失败原因
- **AND** 不创建或导航到新的 execution conversation，也不发送普通 relay

#### Scenario: 普通 sidebar 浏览不显示蒸馏选择状态
- **WHEN** 用户未进入“生成 skill”选择模式
- **THEN** conversation 列表保持既有普通浏览外观
- **AND** 不显示 running、different Gateway 或 checkbox 等只服务于蒸馏选择的标签

#### Scenario: Skill 写入范围与 Agent 工作模式分开
- **GIVEN** 用户选择同 Gateway 的 single_thread 来源与执行 Agent
- **WHEN** 选择 agent 或 global Skill 写入范围
- **THEN** 两个既有范围均保留；global 指该 Gateway 的全局 Skill 目录，不使全局 Agent 聊天成为本次支持的蒸馏来源或执行者。

#### Scenario: 可见聊天不自动取得 Skill 管理资格
- **GIVEN** 用户是聊天成员，但不管理其 source Agent 或 execution Agent
- **WHEN** 尝试以这些 Agent 发起本机 transcript 蒸馏
- **THEN** 不接受该组合，不创建执行聊天；正常聊天、成员 slash 候选与公开 Work 仍按各自规则使用。

## ADDED Requirements

### Requirement: Web 日常协作与个人设置按需展示细节
#### Scenario: 查找常用操作
- **WHEN** 用户浏览聊天、同事、任务和个人管理
- **THEN** 成员与名下助手分层。初始空任务先提供记录和规划，仍能进入筛选、历史和帮助。账号昵称、电脑及服务管理保留权限、选择范围和真实状态。
