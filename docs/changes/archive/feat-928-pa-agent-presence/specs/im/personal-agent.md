# Delta Spec: im / personal-agent

> Target: [`docs/specs/im/personal-agent.md`](../../../../../specs/im/personal-agent.md)
> Change Unit: `feat-928-pa-agent-presence`

## MODIFIED Requirements

### Requirement: PA 查看与修改主人名下其他独立 Agent 遵守主人来源与既有配置边界

#### Scenario: 列出与查看主人名下其他独立 Agent
- **WHEN** 可信主 PA 查询主人名下已有独立 Agent 的列表或单个 Agent 的配置与职责详情
- **THEN** IM 服务端仅返回归属该主人、非 stale 且非个人助手的独立 Agent，包含真实运行电脑、当时实时连接是否可用、与界面一致的三态 `presence`（`online`、`offline`、`degraded`）、已声明的工作目录路径（`workspace_root`）与常规配置；不返回 PA 自身，也不返回其他成员名下的 Agent
- **AND** `presence` 使用界面头像和发送回执相同的节点状态记录（`nodes.status`，缺失视为离线），再与该 Agent 的运行健康按同一合并函数计算：记录不是在线时为 `offline`，即使健康记录仍为 `degraded` 也不附带失败类别；记录为在线且健康为 `degraded` 时为 `degraded`，并只附带合法失败类别；其余为 `online` 且不附带失败类别。实时连接布尔仍只表示此刻能否读取或写入，可以与 `presence` 短暂不一致；本条款不改变节点状态记录的维护方式
- **AND** 该结果不包含失败记录中的模型名、上游报错原文、内部轮次、连续失败次数或失败时间；常规配置中的默认模型、备用模型和能力目录仍返回
- **AND** 目标电脑在线时同步返回实时能力目录与最新 `ROLE.md` 正文及版本（未设置时明确为空且已加载）；目标电脑离线时返回离线只读配置信息，明确标明 `ROLE.md` 离线不可读，不将其误报为未设置

#### Scenario: 按主人原始指令更新已有独立 Agent 配置与职责
- **WHEN** 可信主 PA 携带主人直接发给 PA 的原始消息来源及当前版本号，提交对主人名下某个在线独立 Agent 的局部常规配置修改或 `ROLE.md` 更新
- **THEN** IM 服务端在校验主人原始消息、PA 有效代际、目标 Agent 归属且非 PA 自身、节点在线与版本一致后，复用既有配置应用与角色写入链路完成落盘并回报生效结果及设置页入口
- **AND** 仅更新显式提供的常规配置项，保留未提及字段不变；尝试修改 `workspace_root`、`work_mode`、超出 2,000 UTF-16 码元的 `ROLE.md` 或非法模型/特性依赖时明确拒绝且原配置不变

#### Scenario: 离线、并发冲突与越权请求保护
- **WHEN** 目标电脑离线、配置或 `ROLE.md` 版本已发生并发变化、来源非主人直接发给 PA 的合法消息（如他人消息、旁观对话或 PA 代发消息），或目标为 PA 自身/他人 Agent
- **THEN** IM 服务端明确拒绝写入，不静默覆盖较新版本，也不泄露他人名下 Agent 的私有配置、工作目录或职责
