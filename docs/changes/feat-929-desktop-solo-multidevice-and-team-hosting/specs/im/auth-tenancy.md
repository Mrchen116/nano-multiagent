# IM - Auth and Tenancy Delta Specification

> Unit: `feat-929-desktop-solo-multidevice-and-team-hosting`
> Target: `docs/specs/im/auth-tenancy.md`

## ADDED Requirements

### Requirement: 受管本机模式支持一次性免密配对兑现、设备吊销与原地开启受邀团队注册

在桌面受管本机模式（`IM_SOLO_MODE=1`）下，服务端仅在宿主显式允许局域网或本机 `tailscale serve` 反代时接受受控非回环请求，提供仅限唯一本地 Owner 签发的 10 分钟单次有效配对码与原地团队邀请托管能力，并保持回环自举零越权。

#### Scenario: 开启局域网或本机反代访问后回环宿主自举仍严格防越权
- **GIVEN** 受管本机 IM 以 `IM_SOLO_ALLOW_LAN=1` 或本机 `tailscale serve` 反向代理对外提供服务
- **WHEN** 任何未携带当前宿主进程内存随机密钥的请求，或携带反向代理转发头的请求访问 `POST /im/v1/auth/solo-bootstrap`
- **THEN** 服务端一律返回 `403` 拒绝，未持有有效会话或一次性配对码的局域网/tailnet 访客无法获取本地 Owner 身份

#### Scenario: 10 分钟单次配对码分别兑现客户端免密会话与第二节点加密绑定并支持即时吊销
- **GIVEN** 本地 Owner 已签发 `client` 或 `node` 类型的 10 分钟一次性配对码
- **WHEN** 客户端调用 `POST /im/v1/auth/pair-redeem` 兑现有效 `client` 配对码，或待绑定节点在完成 X25519 挑战证明后调用 `POST /im/v1/device-binding/accept-pairing` 兑现有效 `node` 配对码
- **THEN** 配对码在单事务内原子消费，`client` 获得带设备标识的独立登录会话，`node` 推进至目标 Owner 的本地提交确认并完成运行时令牌注册；过期、伪造或二次重放配对码均被拒绝并受速率限制保护
- **WHEN** 本地 Owner 调用吊销接口吊销已配对客户端会话或外部节点
- **THEN** 被吊销的客户端会话立即无法通过令牌校验，被吊销的外部节点运行令牌立即失效且活跃网关连接断开

#### Scenario: 本地 Owner 动态开启或关闭邀请制团队托管且受邀注册成员直入激活
- **GIVEN** 受管本机 IM 默认处于 `registration_mode: "closed"`
- **WHEN** 本地 Owner 开启团队邀请托管
- **THEN** 服务端幂等初始化组织并将本地 Owner 设为管理员与有效成员（保留其 `personal:<owner_id>` 私人空间与所有已有助手的 `owner_only` 默认私有边界），`GET /im/v1/auth/config` 动态反映 `registration_mode: "invite"` 与 `team_hosting_enabled: true`
- **AND** 受邀同事凭有效邀请码完成 `POST /im/v1/auth/register` 后自动成为 `membership_status: "active"` 的有效团队成员；本地 Owner 关闭团队邀请托管后注册模式立即恢复 `"closed"` 并吊销活跃邀请码
