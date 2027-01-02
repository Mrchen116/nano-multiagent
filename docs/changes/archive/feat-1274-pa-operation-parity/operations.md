# 1274 给主 PA 的操作清单与调用方式

本单原编号 1270，因 [#1071](https://github.com/Mrchen116/nano-multiagent/pull/1071) 先登记而改为 1274。操作清单按 `e6e614e70` 核实，改号时未改变 PA 能力。这里的 PA 指与主人绑定的主个人助手。普通助手、子 Agent 和后台 Worker 不因此获得主人的代办权限。

**`crewden` 这一个工具共登记 106 个不同的业务操作名。** 其中 37 项查信息，56 项可由 PA 在满足条件后执行，13 项只把主人带到需要亲自完成的步骤。另有 4 个专用管理工具共 20 个动作入口，与这 106 项有交集。日常读消息、发消息、建任务等还沿用原工具。

## 一眼看清权限

| 权限 | 项数 | 什么时候可以用 | 例子 |
|---|---:|---|---|
| A 自主查询 | 37 | 有当前访问权就能按需查，不要求主人先开口 | 查未读话题、助手定时计划、工作进度 |
| D 明确交办后直办 | 14 | 目标和条件明确，执行后告诉主人结果 | 置顶、改名、暂停一条监听 |
| D 或 C 按实际影响分级 | 12 | 同一个操作名，根据参数、对象和当前状态决定 | 私有助手用新目录直接建，要读写已有目录先确认 |
| C 明确交办后逐项确认 | 30 | 在主人私聊展示对象和影响，主人点卡同意且复核仍有效才执行 | 删除助手、停用成员、重试原消息 |
| H 本人接手 | 13 | PA 受托发起，主人到设置或指定电脑完成关键步骤 | 扫码、授权、导出迁移包 |
| **合计** | **106** | **37 个 `query`，69 个 `request`，每个操作名只计一次** | |

**仍然只有 A、D、C 三档可执行权限。** 12 个条件项在调用时落入 D 或 C。H 表示交接，PA 没有最后一步的决定权。按可能走的路径看，26 项可以直办，42 项可能发确认卡，两者重叠 12 项。PA 可以主动提出建议，建议、闲聊、历史消息、第三方消息、外部事件和沉默都不构成委托，不能据此写入或发审批卡。

### 不同主人能看到多少

| 相关工具都已开启时的目录 | A | 固定 D | D 或 C | 固定 C | H | 合计 |
|---|---:|---:|---:|---:|---:|---:|
| 普通团队成员 | 30 | 13 | 10 | 24 | 13 | **90** |
| 团队管理员 | 35 | 14 | 12 | 28 | 13 | **102** |
| 全部操作名并集，含本机托管团队主人专属项 | 37 | 14 | 12 | 30 | 13 | **106** |

- 管理员多 12 项，含全部 11 个 `team.*` 和 `account.update_policies`。本机托管团队主人另有 4 个 `solo.*`。本文表格中的这些前缀均按此限定。
- 目录是发现入口。还要按目标、成员资格、来源权限、当前版本、设备和在线状态复核。例如从本机团队导入要在目标团队发起，导出则要求本机团队所有者。不能把 106 理解成某个账号随时能成功执行 106 项。
- 关闭 `agent_creation` 会去掉 `agent.create`。关闭 `agent_management` 会去掉其他 `agent.*`。关闭 `task_graph` 会去掉 `task.*`。关闭 `node_management` 会去掉 `node.*`、`desktop.*`、`solo.*`。关闭 `crewden` 后不能通过它代办。

## 能力怎样交给 Agent

**主 PA 得到工具定义和简短的使用指引，遇到具体问题时再读 Skill、查实时目录。** 比如主人问“你能帮我配一位研究助手吗”，PA 可以用产品说明书解释边界，用创建 Skill 对齐职责，用工具查真实可用的电脑和模型。加载 Skill 不会增加权限。

| 层次 | 主 PA 拿到什么 | 代码或随包资料 |
|---|---|---|
| 常驻指引 | 区分代表主人和以自己身份行动，哪些能自主查，何时先确认，如何处理多步目标 | [共享工具说明与指引](../../../../packages/product-contracts/src/crewden-tool.ts) |
| 按需读取的 Skill | [产品说明书](../../../../packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md) 回答用法，另有 [新建助手](../../../../packages/personal-assistant/assets/personal-skills/nano-agent-creation/SKILL.md)、[管理助手](../../../../packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md)、[管理电脑](../../../../packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md) 三份主 PA 专用指引 | 按问题加载相应资料，操作清单和实时权限以服务端为准 |
| 工具注册 | 内置 DSH 和外部 CLI 主引擎使用同一份 `crewden` 工具定义，由各自的宿主注册和过滤 | [DSH 注册](../../../../packages/dsh-integration/src/personal-security.ts)、[CLI 提示](../../../../packages/cli-runtime/src/runtime/prompt-builder.ts)、[CLI 工具网关](../../../../packages/cli-runtime/src/mcp/host-gateway.ts) |
| 实际执行 | PA 侧解析消息、用户等短引用，保留绑定和请求键。IM 按主人资格复用业务操作，保存实际执行 PA、目标和回执。需要节点或客户端时交由对应一端完成 | [引用转换](../../../../packages/personal-assistant/src/tool-references.ts)、[PA 转发](../../../../packages/personal-assistant/src/personal-assistant.ts)、[IM 目录、授权与回执](../../../../apps/im-server/src/pa-operations.ts) |

### 一个通用工具，五种调用方式

模型调用的是固定工具 `crewden`。`action` 表示调用方式，`operation` 选择业务动作，`args` 是该动作的参数。通用工具的外层结构固定，各业务处理器分别校验自己的参数。模型不传权限档位，也没有代替主人点同意的 `confirm` 动作。

| `action` | 用途 | 关键输入与结果 |
|---|---|---|
| `describe` | 发现当前可见操作 | 优先用 `operation` 传领域名（如 `chat`）或完整操作名。留空返回完整可见目录。`queries` 只含本次范围内的查询。执行时再核权 |
| `query` | 读取业务事实 | `operation` 和对应的 `args`。例如查团队成员、公开群、正在运行的轮次 |
| `request` | 提交一个明确受托的动作 | `operation`、`args`、主人原话的 `source_message_id`、该动作稳定的 `request_key`。可用 `wait_for_decision` 等待决定，它不授予权限 |
| `status` | 找回原请求结果 | 用 `operation_ref`，或原始 `source_message_id` 加 `request_key`。不重新提交业务动作 |
| `cancel` | 按主人新的叫停指示取消可取消的请求 | 原 `operation_ref` 加新的主人消息 `source_message_id`。不自动回滚已完成部分 |

**平时怎样减少上下文占用**。日常写作无需先列操作。若要处理群聊，先用 `{"action":"describe","operation":"chat"}` 只取群聊相关说明。已知动作名时，传 `chat.set_preferences` 只取该项。完整目录仍可按需取得。用同一管理员目录的紧凑 JSON 按 `o200k_base` 估算，各次调用的结果如下，不含协议封装和其他消息。

| 查询范围 | 操作名数 | 结果约占 tokens |
|---|---:|---:|
| 全目录 | 102 | 3,288 |
| `chat` | 22 | 509 |
| `team` | 11 | 426 |
| `chat.set_preferences` | 1 | 26 |

例如主人说“把项目群置顶”，PA 先消除同名歧义，再提交下面的参数。示例中的引用须替换为实际取得的值。

```json
{
  "action": "request",
  "operation": "chat.set_preferences",
  "args": { "conversation_id": "c_123456", "pinned": true },
  "source_message_id": "m_123456",
  "request_key": "pin-project-01"
}
```

1. **先找授权依据。** 受托写入须能对应到当前轮 PA 作为参与者收到的主人指令。内置引擎检查本轮实际读取的 Inbox 消息，外部 CLI 检查本轮已验证的主人请求引用。IM 再复核发送者、绑定与可见性。普通唤醒文本、旁观记录和 PA 代发的消息不能充当主人原话。是否准确理解了主人意图仍需要 PA 判断。
2. **再按影响走分支。** D 可直接执行。C 生成 `pending` 卡，锁定具体目标、版本和影响，决定后再复核。H 返回 `needs_owner`，展示接续入口。待决定和待接手的卡初始有效期均为 30 分钟。批准、已提交、已打开设置都不能当作操作完成。
3. **按原回执核实。** 同一绑定下，同键换参数、操作或来源会冲突。同一来源、相同操作和相同参数换键也会复用原记录。遇到 `unknown` 先查原请求，核实实际结果再汇报。不要跨工具重试，也不要把同一个动作当成新的委托再发一次。

### 专用入口仍承担哪些事

以下四个管理工具共有 **20 个 `action` 值**，其中 8 个可自主读取，12 个是写入入口。这里按“工具名 + 动作”统计。创建助手和修改配置等在不同入口重叠，不能把 20 加到 106 上当作不同业务能力数。

| 工具 | A 自主读取 | 明确交办后的写入入口 | 何时改用 `crewden` 或本人入口 |
|---|---|---|---|
| `agent_creation` | `options`、`status` | `create` | 普通创建可以直接办。已有目录或额外敏感授权走 `agent.create` 的确认流程 |
| `agent_management` | `list`、`get`、`get_role` | `update`、`update_role`、`set_enabled`、`reconnect` | 可自主看其他自有助手的配置、工作目录路径和职责。扩大权限、不可恢复改写或未验证重连走对应的确认卡。看见路径不授予文件访问权 |
| `node_management` | `list`、`get` | `rename`、`refresh_workers`、`update_runtime_settings`、`upsert_acp_worker`、`delete_acp_worker` | 查电脑、改别名、管理后台引擎用原工具。转发设置、试答与节点升级见 `node.*` |
| `personal_sources` | `list` | `exclude`、`include` | 依据主人原话与当前策略版本修改来源。排除来源不抹除已读上下文 |

其他日常工作也有自己的工具。读消息走 `inbox`、`read_messages`，以 PA 身份发送走 `send_message`，只有主人明确委托用其身份发言时才用 `send_user_message`，新建、编辑和推进任务走 `task_graph`，新增或修改监听走 `propose_event_source` 的原有审批流程。它们仍受各自的身份、范围、工具开关和披露规则约束。

**例子一，组队。** 主人说“建两位助手，拉一个私密群并置顶”。PA 自己查现有助手和可用配置，分别提交两次 `agent.create`，核实两位助手的实际 ID，再提交 `chat.create_group` 和 `chat.set_preferences`。这是一次交办、四次写入、三个不同操作名。主人是群主，PA 不自动入群。普通条件下零张审批卡。若两位都需要已有目录，分别确认两次。没有专用的 `team.assemble`，也不用主人逐步下令。

**例子二，邀请。** 期限和次数缺一就先问。管理员交办“生成 7 天、1 次的邀请”可直办，默认在主人私聊返回邀请码和完整链接，成员页仍能查。超过 7 天、长期或不限次数时进入审批分支。没有“指定收件人领取邀请”的专用动作，另行分享按发送规则处理。

**例子三，任务。** 主 PA 在自己有写权的纯主人私域里，用 `task_graph` 正常管理自己创建的任务。若删除范围全部由自己创建，沿用原权限，无需逐次点卡。共享任务、代主人删除或子树含其他创建人的任务，需走 `task.delete` 并核对整棵受影响子树。

## 逐项清单

下列各表使用可直接传给 `operation` 的完整名称。按名称前缀查找可以看到同一业务在不同权限下的操作。

### A · 可自主查询（37 项）

| 操作名 | 用途与边界 |
|---|---|
| `chat.people` | 搜索人员及可见助手 |
| `chat.person` | 查看指定人员及其可见助手 |
| `chat.contacts` | 搜索联系人，按真人或助手过滤 |
| `chat.contact` | 查看联系人详情 |
| `chat.public_groups` | 发现公开群，不读取群历史 |
| `chat.unread_threads` | 查主人未读话题，不代标已读 |
| `chat.thread` | 查话题标题和主人关注状态 |
| `message.retry_status` | 用失败通知和重试次数核实原处理结果 |
| `work.active_turns` | 找正在运行的主会话与轮次 |
| `work.history` | 查看有权访问的工作、轮次、产出与工具状态 |
| `task.focus` | 查任务看板、分区与数量 |
| `task.activity` | 查聊天关联的近期任务卡 |
| `task.nodes` | 按任务图和节点查指定任务 |
| `task.runtime` | 查负责人运行情况，不能据此断定任务正在执行 |
| `agent.schedules` | 查助手定时任务及其 ID |
| `agent.plugins` | 查已安装插件包 |
| `agent.skill_usage` | 查当前工作区的技能使用情况 |
| `agent.heartbeat` | 查心跳指令，内容不构成委托 |
| `agent.capability_usage` | 查活跃任务、计划及占用中的能力 |
| `pa.profile` | 查主 PA 自身配置和职责 |
| `pa.incidents` | 查可见安全事件及状态 |
| `pa.blocks` | 查受限联系人，不能代解除 |
| `account.profile` | 查昵称、签名、账号语言、电脑与默认入口 |
| `account.policies` | 查团队兼容策略存档值，不保证运行时采用 |
| `account.usage_consent` | 查统计同意状态和可用性，同意由本人决定 |
| `team.overview` | 查团队概况和准入设置 |
| `team.members` | 查成员及申请人 |
| `team.invites` | 查与成员页相同的邀请码、链接、期限、次数和状态 |
| `team.storage` | 查团队和成员容量 |
| `team.usage` | 查可用的团队汇总统计 |
| `node.update_status` | 查电脑运行节点的版本及升级状态 |
| `solo.devices` | 查已配对设备与客户端会话 |
| `solo.hosting` | 查本机团队长期邀请开关、邀请码和可用链接 |
| `channels.list` | 查外部渠道配置与实际连接状态，不返回凭据 |
| `events.list` | 查监听列表和已生效版本 |
| `events.recent` | 查最近投递时间、方式和结果 |
| `events.proposal_status` | 查事件源提案状态，不代替主人决定 |

### D · 明确交办后直办（14 项）

| 操作名 | 用途与边界 |
|---|---|
| `chat.create_direct` | 以主人身份打开私聊，不自动发消息 |
| `chat.set_preferences` | 为主人置顶、取消置顶、设置或取消免打扰 |
| `chat.rename` | 修改聊天名称 |
| `chat.hide` | 从主人列表隐藏聊天并清除未读提示 |
| `chat.join_as_owner` | 以主人身份加入有资格加入的公开群 |
| `chat.follow_thread` | 为主人关注或取消关注话题 |
| `chat.rename_thread` | 修改话题标题 |
| `agent.restore_role` | 按版本恢复另一助手上一版可恢复的职责 |
| `pa.restore_role` | 按版本恢复主 PA 上一版可恢复的职责 |
| `agent.remove_schedule` | 移除明确选定的一条定时计划，不撤销过去的执行 |
| `account.update` | 修改昵称、签名、账号语言或默认入口电脑 |
| `team.revoke_invite` | 撤销指定团队邀请，已加入的成员不受影响 |
| `channels.reconnect` | 按原账号和范围重连已启用的渠道 |
| `events.pause` | 暂停一条明确指定的监听，期间可能漏收事件 |

### D 或 C · 看这次改变了什么（12 项）

| 操作名 | 用途 | D 直办条件 | C 确认条件 |
|---|---|---|---|
| `chat.create_group` | 以主人身份新建群 | 私密群且成员都属于主人 | 建公开群，或邀请其他真人或其助手 |
| `chat.set_visibility` | 改群可见性 | 改为私密 | 改为公开，团队可查看历史并加入 |
| `chat.add_participants` | 给已有群加成员 | 只加自有助手且没有右列影响，已在群内则不重复添加 | 实际新增真人或他人助手、开放私密群已有消息或任务、产生项目访问关系 |
| `agent.create` | 创建一位长期助手 | 默认新目录、无额外敏感授权，默认私有 | 指定已有工作目录，或相对默认值新增敏感工具、MCP 工具、电脑操作或插件管理 |
| `agent.update` | 改其他助手配置 | 一般改名、换模型、收窄范围等 | 扩大协作范围或新增敏感能力 |
| `pa.update` | 改主 PA 自身配置 | 改名、简介或心跳 | 改主引擎、默认模型、备用模型或推理强度。不能给自己增权 |
| `agent.update_role` | 改其他助手职责 | 追加或有上一版保护的非空改写 | 清空职责，或在无法恢复、原文超过 2,000 字符这两种情况下覆盖原文 |
| `pa.update_role` | 改主 PA 自身职责 | 追加或有上一版保护的非空改写 | 清空职责，或在无法恢复、原文超过 2,000 字符这两种情况下覆盖原文 |
| `work.interrupt_turn` | 中断指定工作轮次 | 一位助手的指定轮次 | 多个有效目标一次提交，整批一张卡，不能拆单 |
| `task.delete` | 删除任务或子树 | 纯主人私域且整个删除范围都由主 PA 创建 | 代删、共享范围或包含其他创建人的子任务，还要满足写权和披露要求 |
| `team.settings` | 修改团队设置 | 改名称、欢迎语或不扩大准入 | 开放申请、开启免审批加入、放宽生效中的免审批人数限制 |
| `team.invite` | 生成团队邀请 | 期限不超过 168 小时且次数有限 | 超过 168 小时、长期或不限次数 |

### C · 明确交办并由主人点卡同意（30 项）

| 操作名 | 用途与边界 |
|---|---|
| `chat.remove_participant` | 从群中移除指定成员 |
| `chat.leave` | 以主人身份退出群 |
| `chat.delete` | 解散群或永久删除符合条件的私聊 |
| `chat.fork` | 复制截至指定回复的历史和附件，创建私聊分支 |
| `chat.distill` | 用指定聊天生成技能提炼草稿，交回原卡，不自动发送 |
| `message.send` | 代作重大承诺或向新受众披露私密内容，仍需披露审核 |
| `message.retry` | 按失败通知重投原消息，先前的外部效果可能重复 |
| `work.stop` | 停止指定工作并跨群暂缓任务，影响大于只中断一个轮次 |
| `agent.plugin` | 启用、停用或移除另一位助手的插件包 |
| `agent.reconnect` | 验证超时或不支持后，另行请求未验证重连 |
| `agent.restart` | 重启其他已启用的全局助手 |
| `agent.delete` | 永久删除其他自有助手，默认保留工作目录 |
| `account.set_avatar` | 将主人选定的站内图片设为公开头像 |
| `account.clear_avatar` | 移除自定义头像 |
| `account.update_policies` | 修改团队兼容策略存档 |
| `team.approve` | 通过一位入队申请人 |
| `team.reject` | 拒绝一位入队申请人 |
| `team.suspend` | 停用一名有效成员，不得停用所有者或最后一名管理员 |
| `node.configure` | 修改消息转发或状态上报 |
| `node.verify_runtime` | 用指定引擎实际试答一次，可能计费 |
| `node.update` | 安装指定版本的运行节点 |
| `node.cancel_update` | 在版本切换前请求取消升级 |
| `solo.revoke_device` | 撤销某台配对设备或登录会话，不可撤销主机 |
| `solo.update_hosting` | 开启、关闭或轮换本机托管团队的长期邀请 |
| `channels.set_enabled` | 启用或停用已有连接 |
| `channels.remove` | 移除外部账号连接，保留历史 |
| `channels.retry_removal` | 重试尚未完成的连接清理 |
| `events.enable` | 恢复已暂停的监听 |
| `events.retry` | 按原配置重试已启用的监听 |
| `events.remove` | 删除监听及其配置 |

### H · PA 发起，本人接手（13 项）

| 操作名 | 用途与边界 |
|---|---|
| `channels.connect` | 在设置中新连飞书或微信，由本人登录 |
| `channels.authorize` | 为已有连接重新提交凭据或扫码 |
| `events.rotate` | 在事件源设置轮换并领取 Webhook 令牌 |
| `events.authorize` | 在设置里完成 Gmail 授权 |
| `desktop.import_models` | 在目标团队从本机团队导入模型服务 |
| `desktop.clone_agent` | 在目标团队从本机团队克隆助手 |
| `desktop.export` | 导出本机团队迁移包 |
| `desktop.enable_lan` | 开启本机团队局域网访问 |
| `desktop.disable_lan` | 关闭本机团队局域网访问 |
| `desktop.enable_tailscale` | 开启本机团队 Tailscale 访问 |
| `desktop.disable_tailscale` | 关闭本机团队 Tailscale 访问 |
| `desktop.retry_lan` | 重试局域网连接 |
| `desktop.manage_workspaces` | 管理指定电脑上的团队工作区 |

## 哪些仍须本人操作

上面的 13 项有受托接续入口。另一些事完全保留在原入口，不占这 106 项。典型例子有登录和设备配对、输入模型密钥、领取账号重置链接、决定独立审批、同意统计采集、删除主 PA 自身，以及本地窗口缩放、界面语言、侧栏偏好、桌面应用更新、代理设置和本地下载。PA 可以讲操作步骤，不能改走电脑操作、命令或文件工具绕过限制。

`account.update` 可以改账号语言，单个客户端的界面语言由本人选。`node.update` 可以升级运行节点，桌面应用更新由本人操作。团队邀请码和链接可以按主人要求在私聊给出，设备配对码、登录凭据和 Webhook 令牌仍由本人处理。

## 数字怎么复核

- **106** 来自 [PaOperations.handle](../../../../apps/im-server/src/pa-operations.ts) 的 `describe`。按 [目录测试](../../../../apps/im-server/tests/pa-catalog.test.ts) 的配置启用 `crewden`、`agent_creation`、`agent_management`、`node_management`、`task_graph`，分别取普通成员、管理员、本机托管团队主人返回的 `operations` 键并集。按 `queries` 区分查询，其余按实际执行计划的 `requiresConfirmation`、`ownerStep` 和桌面接手分支分类。多参数、多次执行和同一入口的不同结果不重复计数。这是该版本的目录快照，不代表新增了 106 个独立工具，也不代表全部已在真实账号下逐一执行。
- **20** 来自四个专用工具各自的动作枚举。自主读白名单见 [capabilities.ts](../../../../packages/product-contracts/src/capabilities.ts)。主人消息的校验见 [DSH](../../../../packages/dsh-integration/src/policy/approval.ts)、[CLI](../../../../packages/cli-runtime/src/mcp/security-gate.ts) 和 [IM](../../../../apps/im-server/src/personal-agent.ts)。
- **374** 是 [接口覆盖清单](../../../../scripts/contract-inventory/pa-coverage.ts) 的 72 组 IM 和桌面接口键总数，包含本人限定 H、内部传输 I 和共用接口。界面的一次操作可能调用多个接口，同一接口也可能按参数分档。不能用 106 除以 374 算覆盖率。
- 分级实现可查 [群聊](../../../../apps/im-server/src/pa-chat-operations.ts)、[创建助手](../../../../apps/im-server/src/pa-create-agent.ts)、[修改助手](../../../../apps/im-server/src/pa-agent-operations.ts)、[助手设置](../../../../apps/im-server/src/pa-settings-operations.ts)、[任务删除](../../../../apps/im-server/src/pa-task-deletion.ts)、[工作中断](../../../../apps/im-server/src/pa-work-operations.ts)、[高影响发言](../../../../apps/im-server/src/pa-publication.ts)、[账号与重试](../../../../apps/im-server/src/pa-account-operations.ts)、[团队管理](../../../../apps/im-server/src/pa-admin-operations.ts)、[外部连接与节点](../../../../apps/im-server/src/pa-connection-operations.ts)、[本机团队](../../../../apps/im-server/src/pa-solo-operations.ts)、[桌面接手](../../../../apps/im-server/src/pa-desktop-operations.ts)。验证范围和未实测条件见 [1274 审查记录](review.md)。
