# Delta Spec: IM Gateway Relay (`feat-892`)

> 目标契约: `docs/specs/im/gateway-relay.md`

## ADDED Requirements

### Requirement: IM 与节点之间通过通用加密通道中继受保护凭据请求与终态持久唤醒（覆盖 PA 与普通 Agent）

IM SHALL 为已绑定节点的 **PA 与普通 Agent** 提供通用受保护凭据中继契约：节点经 `credential.request.create`、`credential.request.clear_fence`、`credential.request.resume_check` 发起卡片创建、清理栅栏与续办活态核验；IM 校验节点归属、Agent 生命周期版本及目标会话为「该 Agent 主人本人的一对一非外部私聊」后持久化请求元数据，**绝不持久化凭据明文**。用户在客户端提交密文后，IM 经 `node.credential.handoff` 中继密文至目标节点验通，校验失败返回 HTTP 422（含脱敏错误说明），终态冲突返回 HTTP 409（含权威终态）。终态（`verified` / `cancelled` / `expired`）达成时，IM 原子写入持久唤醒（PA 写入 `pa_source_events`，普通 Agent 写入 `agent_credential_wakeups` 并推送轻量 `credential.handoff.resolved` 通知供节点经 `credential.wakeups.read` / `credential.wakeups.ack` 幂等拉取确认），保证断线重连后原请求只自动续办一次。

#### Scenario: 普通 Agent 与 PA 均可通过通用中继完成密文投递与持久唤醒
- **GIVEN** 某节点在线并已注册有效加密公钥，其上的 PA 或普通 Agent 在主人本人一对一私聊中创建了受保护凭据请求
- **WHEN** 主人在客户端提交加密密文并经节点验通
- **THEN** IM 不记录明文，将请求推进至 `verified` 并原子写入对应持久唤醒队列（PA 走 `pa_source_events`，普通 Agent 走 `agent_credential_wakeups`）
- **AND** 节点收到通知或重连拉取后，按去重键仅续办原会话一次并确认消费

#### Scenario: 非主人或非一对一私聊提交与越权创建被拒绝
- **WHEN** 旁观者、非 Agent 主人同事尝试提交或取消卡片，或节点尝试在多人协作群聊、已解散会话或停用 Agent 上创建凭据卡片
- **THEN** IM 明确拒绝该请求，不向节点转发密文，也不产生唤醒记录

#### Scenario: 终态冲突返回 409 权威状态且不重复触发唤醒
- **GIVEN** 某凭据卡片已在另一端提交成功、取消或过期
- **WHEN** 另一台仍停留在旧界面的客户端尝试再次提交或取消该卡片
- **THEN** IM 返回 HTTP 409 并附带权威终态，不再次向节点投递密文，也不新增唤醒记录
