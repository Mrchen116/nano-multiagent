# Delta: IM / conversations-messages

> Target: `docs/specs/im/conversations-messages.md`
> Change: `refactor-991`

## MODIFIED Requirements

### Requirement: 真人客户端可以在一个会话内批量核对已读消息的可见文字

#### Scenario: 恢复连接时核对已读主消息和话题回复

- **WHEN** 已认证的真人客户端提交同一会话内至多 50 个已读消息标识
- **THEN** 服务端按当前读者的历史读取资格，逐个返回仍可见的最小文字投影及所属话题，或已不可用，并在同一快照中返回读者当前成员/访客/观察者身份、群解散状态及执行清理版本；操作不产生已读回执
- **AND** 撤回、不存在、属于别处或所属话题已不可见的记录均不返回内容；其他会话的 ID 不透露其是否存在

#### Scenario: 已失权或超过单次范围

- **WHEN** 调用者没有当前会话的读取权限，或请求的标识数量超过上限
- **THEN** 整个请求被拒绝，不返回任何消息或其他会话的信息

#### Scenario: 按需核对文字作者身份

- **WHEN** 支持作者身份的桌面客户端使用 x-crewden-history-author 头值 1 核对已读文字
- **THEN** 仅对可见且身份可确定的消息返回公开作者的稳定用户标识和类型。外部未映射署名不冒用本地身份。未声明支持时保持原有响应字段。
