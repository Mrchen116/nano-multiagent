# Delta Spec: IM - Auth & Tenancy

> Target: `docs/specs/im/auth-tenancy.md`

## MODIFIED Requirements

### Requirement: 邀请预检与已有账号兑现邀请

#### Scenario: 打开邀请前预检有效性与团队名称（支持可选目标数字员工公开摘要）
- **WHEN** 任意调用方请求 `GET /im/v1/auth/invite-preview?code=<code>` 或携带可选普通数字员工标识 `GET /im/v1/auth/invite-preview?code=<code>&agent=<agent_id>`
- **THEN** 返回 `{ valid, team_name, inviter_display_name?, agent? }`，不消耗邀请次数；无效、过期、用尽与已撤销统一返回 `valid: false` 且不区分原因，且不返回邀请人或助手信息
- **AND** 该入口受来源限流约束。仅当邀请有效（`valid: true`）且 `agent` 命中一名位于 `company:default` 空间、所属主人真人账号处于 `active` 状态、未陈旧、未停用、未待删除、非个人助手（PA）且当前协作范围为「团队公开」（`team`）的数字员工时，额外返回其公开摘要 `agent: { agent_id, display_name, signature?, avatar_variant? }`（仅读取公开签名 `agent_signatures.signature`，绝不读取或暴露仅主人可见的 `agent_profiles.description`）；若目标助手不存在、已被收回为「私有」/「项目级」、主人非 `active`、已停用/删除或为个人助手，一律省略 `agent` 字段，不泄露任何不可见助手信息

#### Scenario: 持带目标数字员工上下文的邀请链接注册后直达一对一对话
- **GIVEN** 同事打开包含有效邀请码与当前已「团队公开」普通数字员工的注册链接
- **WHEN** 同事查看注册页并通过账号密码、邮箱验证码或 OAuth 完成注册成为有效团队成员（且无更高优先级的 `/bind/confirm` 设备绑定回跳路径）
- **THEN** 注册页在提交前清晰展示邀请人、团队名称、该数字员工的公开名称与公开签名（若有），并明确说明持邀请链接可直接加入无需审批
- **AND** 注册完成后自动创建/打开与该数字员工的一对一对话并刷新会话列表，直接进入对应对话页面；若提交期间该助手已被收回为不可见或创建直聊失败，安全回退到常规落点，不出现白屏或 404 错误

#### Scenario: 待审批或已拒绝账号凭邀请直接加入
- **WHEN** 已登录的 `pending` 或 `rejected` 账号调用 `POST /im/v1/team/redeem-invite` 并提供有效邀请码
- **THEN** 邀请原子消费，账号直接成为 `active`，无需等待审批
- **WHEN** 提供的邀请无效，或调用方为 `suspended` 账号
- **THEN** 请求被拒绝，账号状态与邀请次数不变
