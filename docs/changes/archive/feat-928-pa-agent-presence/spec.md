# feat-928: 主 PA 查询名下助手时说明三态健康

## Relations

- Related: `feat-925`, `feat-926`

（关联说明：`feat-925` 让主 PA 用 `agent_management` 查看主人名下其他独立 Agent 的电脑与配置，其中“在线”只表示电脑是否连着。`feat-926` 已让界面和发消息回执区分在线、离线、运行异常。本 unit 让同一次查看与界面使用同一套状态。）

## 原始需求

用户原话：

> 主人让主 PA 用 `agent_management` 查看自己名下其他独立 Agent 时，查询结果应该带上 feat-926（PR #706）的三态健康：在线、离线、以及电脑在线但最近一轮处理最终失败的 degraded（运行异常），以及失败类别。
>
> 现状（之前的只读核对，请自己再核实）：
> - `apps/im-server/src/personal-agent-management.ts` 的 `list` 返回 `node_online`，`get` 返回 `node.online`，这些只判断节点 WebSocket 连接（`settingsConnection`），不读 `agent_health` 表。文件里没有 health / degraded。
> - 因此界面上是琥珀色 degraded 的助手，主 PA 查到的和健康的助手一样，很可能回答主人「在线」。
> - feat-926 的健康状态：`apps/im-server/src/agent-health.ts`，`agent_health` 表有 state（healthy | degraded）、failure_category、failed_model、consecutive_failures、last_failure_at。失败类别在 `packages/product-contracts/src/agent-health.ts`：model_unavailable、auth_failed、rate_limited、context_overflow、network_error、execution_failed。显示合并规则是离线 > 异常 > 在线，见 `resolveAgentPresenceStatus`。
> - 主 PA 在给别的助手发消息时，回执已经能带 `recipient_status`（offline_queued | degraded）和 `recipient_health_category`，并有主人与非主人的脱敏规则 `projectAgentHealthForViewer`。可以考虑沿用这些已有的字段名和脱敏规则，但请你自己判断最合适的设计。
> - 工具描述（`packages/dsh-integration/src/personal-security.ts`）和 `nano-agent-management` Skill 目前只说「在线状态」「电脑离线时如实说明已离线」。
>
> 设计上请注意：
> - 健康态和节点在线态要按界面同样的优先级合并，不要让 PA 看到和界面不一致的状态。
> - 不要把不该给 PA 或非主人看的失败细节泄露出去；沿用现有脱敏规则。
> - 不要改动 feat-730 / quote-reply 相关工作。
> - 测试要覆盖：健康在线、离线（即使库里记着 degraded）、在线但 degraded 并带失败类别。优先用能机械拦住回归的测试，而不是只加文档说明。

## 澄清记录

本轮没有额外追问。用户已授权在下列已收口约束内自主设计，并要求没有待拍板问题时连续做完各阶段：

- 查看结果与界面使用同一优先级：离线优先于运行异常，运行异常优先于在线。
- 失败类别要能让主 PA 向主人说明；模型名、上游原文、轮次等不该给主 PA 或非主人的排查细节沿用现有脱敏，不从这次查询漏出。
- 不改动 `feat-730` / quote-reply。
- 用测试拦住三类回归：健康在线、电脑离线（即使健康记录仍是 degraded）、电脑在线且 degraded 并带失败类别。

## 现状与依据

以下为对照当前代码与现行契约的核对，不是用户原话：

- 界面三态已由 `resolveAgentPresenceStatus` 合并：没有节点状态则无展示；节点不是 online 则为离线；节点 online 且健康记录为 degraded 则为运行异常；否则为在线。Web 与 iOS 按此显示灰点、琥珀点、绿点（`docs/specs/im/web-chat-ux.md`、`docs/specs/im/ios-client.md`）。
- 主 PA 的 `list` / `get` 只把 `settingsConnection` 收成电脑是否连着，不读 `agent_health`。电脑仍连着、最近一轮处理已失败时，查询结果与健康在线相同。
- 发消息回执已能告诉发送方对端是离线排队还是运行异常，并只附失败类别。主人在界面上还能看到模型名与脱敏后的详情；非主人与对端 Agent 看不到模型名、轮次和上游原文（`projectAgentHealthForViewer`、`projectFailureNoticeForPeerAgent`）。
- 主 PA 的常驻工具说明没有在线或离线说法。按需 Skill 只要求说明电脑离线，没有运行异常，也没有失败类别说法。

## 用户场景

主人在和自己的主 PA 聊天时，问“禅现在在线吗”或“我名下的助手都什么状态”。界面上禅的头像已经是琥珀色运行异常：电脑还连着，但最近一轮处理失败了，旁边写着和失败类别对应的人话，例如模型凭据失效。主 PA 这次查到的结果必须和这个画面一致，向主人说明禅是运行异常，并说出同一类失败原因，而不是因为电脑还连着就回答“在线”。

另一位助手的电脑已经断开。即使库里还留着上一次的运行异常，主 PA 也要先告诉主人这台电脑离线，并继续给出已经知道的离线只读信息（电脑、工作目录、上次保存的配置）。不要把已经离线的助手说成当前仍处于运行异常。

还有一位助手电脑连着，最近处理也正常，或者还没有失败记录。主 PA 把它说明为在线。一次列出多名助手时，每人按自己的电脑和健康情况分别说明，不把所有人说成同一种状态。

主人自己可以在设置页看到更细的排查信息。主 PA 从这次查看里带回来的内容，应当够它向主人说明失败类别，但不应多出模型名、上游报错原文或内部轮次。对不是主人的人，主 PA 也不转述这些运行细节。

## 验收标准

### Requirement: 主 PA 向主人说明的助手状态与界面三态一致

#### Scenario: 电脑在线且最近处理正常
- **GIVEN** 主人名下某独立助手的电脑处于连接中，且该助手当前不是运行异常（没有失败记录，或已恢复健康）
- **WHEN** 主人让主 PA 查看这名助手或列出名下助手
- **THEN** 主 PA 把该助手说明为在线，与界面绿点一致

#### Scenario: 电脑离线时先说明离线
- **GIVEN** 该助手的电脑已经断开，即使健康记录里仍保留着上一次运行异常
- **WHEN** 主人让主 PA 查看这名助手
- **THEN** 主 PA 说明电脑已离线，并仍可报告已知的离线只读信息
- **AND** 主 PA 把当前状态说明为离线，与界面灰点一致

#### Scenario: 电脑在线但最近一轮处理失败
- **GIVEN** 该助手的电脑仍连接着，但最近一轮处理最终失败，界面因此显示运行异常，并对应六类失败原因之一（模型服务暂时不可用、模型凭据失效或无权限、模型触发限流或额度不足、上下文超出模型上限、无法连接模型服务、处理过程中发生异常）
- **WHEN** 主人让主 PA 查看这名助手是否在线
- **THEN** 主 PA 说明该助手处于运行异常，并说出与界面一致的失败类别
- **AND** 主 PA 不因电脑仍连接就把该助手说成单纯在线

#### Scenario: 同一次列表里各自判断
- **GIVEN** 主人名下同时有在线、离线、运行异常的独立助手
- **WHEN** 主人让主 PA 列出这些助手的状态
- **THEN** 主 PA 按每名助手各自的三态说明，不把他们说成同一种状态

### Requirement: 查看结果不带出不该给主 PA 或非主人的失败细节

#### Scenario: 主人询问运行异常原因
- **GIVEN** 某名下助手处于运行异常，健康记录里另有模型名、上游报错原文和内部轮次
- **WHEN** 主人让主 PA 说明原因
- **THEN** 主 PA 能说明失败类别
- **AND** 这次查看没有把该次失败记录中的模型名、上游报错原文或内部轮次交给主 PA；助手配置里原本就可查看的默认模型、备用模型和能力目录仍可查看

#### Scenario: 非主人问起，或会话里还有其他人
- **WHEN** 不是主人的人向主 PA 打听主人名下助手的运行情况，或主人发问的会话里还有其他人能看见回复
- **THEN** 主 PA 不在该会话转述运行异常、失败类别、工作目录或私有配置；需要告诉主人时，改到只有主人能看见的私聊里说明

## 范围与非目标

- 在范围：主 PA 查看主人名下其他独立 Agent 的列表与单个详情时，结果与界面使用同一三态，并在运行异常时带上失败类别；常驻工具说明与 `nano-agent-management`、受影响的随包说明与此一致；用测试拦住三类状态和脱敏回归。
- 非目标：不改变界面三态的画法、发消息回执、健康记录的写入与恢复、重试处理；不把这次查看扩成修改、删除或迁移；不查看 PA 自身或其他成员名下的 Agent；不改动 `feat-730` / quote-reply。
