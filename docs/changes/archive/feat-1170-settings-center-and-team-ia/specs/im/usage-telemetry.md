# Delta Spec: IM - Usage Telemetry

> Target: `docs/specs/im/usage-telemetry.md`

## MODIFIED Requirements

### Requirement: 发行方显式配置使用统计和受信来源

#### Scenario: 选择发行统计能力
- **WHEN** 正式发行选择开启统计
- **THEN** Mac 和 Windows 官方包须携带同一有效 HTTPS 接收地址、渠道和发行写入令牌，缺失时阻止发行。关闭时不携带统计参数。配置不授予任何用户同意或私有更新来源权限。
- **WHEN** 管理员部署标准或导出 Compose
- **THEN** 可分别配置发送和接收，默认关闭。IM 未配置发行写入令牌时不提供发送授权。导出不得携带原部署的统计令牌或统计库。

#### Scenario: 经受信代理上报
- **WHEN** 统计请求的直连对端为明确受信代理，且提供单一有效的 CF-Connecting-IP
- **THEN** 不同来源分别限速，其余情况按直连来源限速，不采信任意转发链。写入鉴权和请求体限制仍然有效。

#### Scenario: 仅当服务端配置集中统计接收端且写入就绪时向管理员暴露看板入口
- **GIVEN** 客户端携带 `Accept: application/json; usage=2` 请求 `GET` 或 `PATCH /im/v1/usage/consent`
- **WHEN** 当前 IM 服务未配置集中统计接收端（`IM_USAGE_ACCEPT_TOKEN` 为空或统计接收未就绪，如 Solo 本机团队或普通自部署团队）
- **THEN** 服务端返回 `summary_available: false`（未携带 `usage=2` 的旧严格客户端仍不返回该新增字段）
- **AND** Web、Desktop 设置中心「团队管理」、移动端「我的」、以及 Web 与原生 iOS 的「隐私与使用统计」卡片均不向管理员展示「产品使用统计」看板入口；Web 直接访问 `/settings/usage` 展示明确提示且不发起注定失败的统计查询
- **WHEN** 当前 IM 服务配置了集中统计接收端且接收写入就绪（无论当前用户是团队所有者还是普通团队管理员，也无论本服务是否同时配置对外上报地址）
- **THEN** 服务端返回 `summary_available: true`，Web、Desktop 与原生 iOS 均向团队管理员展示「产品使用统计」看板入口
