# Delta Spec: im/conversations-messages

> Target: `docs/specs/im/conversations-messages.md`

## ADDED Requirements

### Requirement: 侧边话题维护三层优先级常驻标题并按四类会话与 PA 隐私边界一次性自动提炼

原生单聊与群聊的侧边话题 SHALL 统一遵循「用户手动改名（永久锁定） > 一次性自动提炼短标题 > 0ms 根消息首句兜底」三层优先级对外投影标题（`title` 与 `title_source`），支持任何有写权限的会话成员手动改名，并在标题变更时经 `thread.title_updated` 实时同步至会话成员；外部影子会话不适用本契约。

#### Scenario: 0ms 根消息首句兜底覆盖普通文本、Markdown、前导提及与纯媒体根消息
- **GIVEN** 某原生单聊或群聊中存在尚未手动改名且尚未完成自动提炼的侧边话题
- **WHEN** 客户端读取话题详情、主时间线消息摘要、未读话题清单，或在无网络时基于本地根消息展示话题
- **THEN** 标题立即呈现由根消息派生的纯净单行首句（去除 Markdown 语法与多余前导 `@提及` 前缀并按完整字素安全截断）；纯图片、纯视频、纯文件、贴纸、交互卡片或附件批注展示对应可读标签；空或不可访问根消息在界面回退为本地化默认词「话题 / Thread」

#### Scenario: 四类会话按参与方当前 Harness 与 LLM 或经授权在线 PA 一次性提炼短标题
- **GIVEN** 某原生单聊或群聊话题尚未手动改名且尚无已就绪自动标题
- **WHEN** 人↔Agent 单聊、Agent↔Agent 单聊或有 Agent 参与的群聊话题收到首个实质性 Agent 回复；或人↔人单聊、纯真人群聊话题（未实际触发任何 Agent 路由）收到首条实质性真人回复且话题真人参与者存在在线、启用且对该会话及消息具备合法 PA 观察资格（遵循既有排除会话与联系人屏蔽边界）的 Personal Agent
- **THEN** 服务端通过所选 Agent 或授权 PA 所在节点以无工具只读隔离方式使用其自身当前 Harness 与 LLM 提炼简明短标题（携带头尾保留裁剪的根消息与近期回复、发送者角色及用于避重的会话名称），持久化后经 `thread.title_updated` 实时广播至具备会话阅读权限的在线用户（含只读观察者）
- **AND** 若首轮信息仍不足以辨识主题且模型显式返回 `needs_refinement`，服务端在下一条实质性回复到达时允许携带暂定标题执行至多一次有界精炼（不覆盖用户手动标题，失败时保留暂定标题）；最终就绪后后续回复均不再覆写该标题；同节点后台提炼受有界并发与有限重试约束，不阻塞聊天主流程

#### Scenario: PA 排除或屏蔽会话、无可用摘要方或提炼失败时静默保持根消息兜底
- **GIVEN** 某人↔人单聊或纯真人群聊话题中，所有真人参与方均无在线 PA 或该会话/联系人均被其 PA 排除/屏蔽；或参与 Agent 节点离线、超时、调用失败
- **WHEN** 该话题收到新回复
- **THEN** 被 PA 排除或屏蔽的会话不向该 PA 下发任何模型调用请求；离线或调用失败时不向用户返回错误，话题稳定展示 0ms 根消息首句兜底标题

#### Scenario: 手动改名永久锁定并跨端实时同步，只读与非法输入被拒绝
- **GIVEN** 用户对某原生会话拥有写权限（非只读观察者、非已解散会话、非 gateway 身份）
- **WHEN** 用户提交合法单行话题标题（修剪空白后 1 至 60 字素）至 `PATCH /im/v1/conversations/:conversation_id/threads/:root_id/title`
- **THEN** 服务端立即将其持久化为 `manual` 来源并广播 `thread.title_updated`，此后任何在途或后续自动提炼结果均不得覆盖该手动标题
- **AND** 空白、含换行控制符或超长输入返回 400；无写权限或外部影子会话返回 403/422 且不修改原状态

## MODIFIED Requirements

### Requirement: 会话与话题摘要暴露逐话题未读与定位元数据

会话查询与实时已读事件除保留总 `unread_count`（主时间线未读与所有未读话题回复之和）外，SHALL 为当前查看者暴露主时间线未读数（`main_unread_count`）、存在未读回复的话题个数（`unread_thread_count`）、单条根消息摘要中的查看者未读回复条数（`thread.unread_count`）与当前有效话题标题元数据（`thread.title`、`thread.title_source`），以及按根消息主时间线先后顺序排列的当前会话未读话题清单（`unread_threads`，含 `thread_title`），并在话题通知投影（`UserStreamNotificationHint`）中携带 `thread_title`，以支撑多端拆分展示、屏幕外未读话题定位与跨端通知标题复用。

#### Scenario: 会话列表与已读事件拆分返回主未读与未读话题数
- **GIVEN** 当前查看者在某会话中同时存在主时间线未读与至少 1 个有未读回复的话题
- **WHEN** 客户端读取会话列表、会话详情，或收到 `conversation.read` 实时事件
- **THEN** 响应与事件均返回准确的 `unread_count`、`main_unread_count` 与 `unread_thread_count`
- **AND** 当某条话题被读完或被取消关注时，`conversation.read` 携带对应 `thread_root_message_id` 与最新剩余未读数以便多端即时更新

#### Scenario: 根消息摘要与未读话题清单按查看者隔离并携带有效话题标题
- **GIVEN** 同一会话中用户 A 关注并有未读回复的话题与用户 B 不同，且部分话题已有手动或自动标题
- **WHEN** 用户 A 与用户 B 分别读取主时间线历史、话题详情、当前会话未读话题清单或收到话题消息通知事件
- **THEN** 每条根消息摘要的 `thread.unread_count` 与会话 `unread_threads` 清单均仅反映当前查看者自己的未读状态，且 `unread_threads` 按根消息在主时间线中的先后顺序稳定排列
- **AND** 根消息摘要（`thread.title` / `thread.title_source`）、话题详情、未读话题清单（`thread_title`）及 `UserStreamNotificationHint.thread_title` 一致返回当前有效话题标题（手动 > 自动 > 根消息首句兜底）
- **AND** 私聊话题的逐话题未读记录不改变既有 Agent 群话题关注列表（`thread_list`）的返回范围
