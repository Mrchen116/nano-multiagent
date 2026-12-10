# IM - iOS Client Delta Specification

> Unit: `feat-929-desktop-solo-multidevice-and-team-hosting`
> Target: `docs/specs/im/ios-client.md`

## ADDED Requirements

### Requirement: iOS 客户端支持受控私网局域网连接与一次性配对码免密接入本机空间

原生 iOS 客户端在继续拒绝公网明文 HTTP 的前提下，允许连接受控私网局域网 HTTP（RFC1918 私网 IPv4 与 `.local` 主机）及 Tailscale HTTPS（`https://*.ts.net`）的桌面本机个人空间，并支持通过配对深链或一次性配对码免密建立登录会话。

#### Scenario: 通过配对深链或配对码免密接入桌面个人空间，公网明文 HTTP 继续拒绝
- **GIVEN** 用户的桌面个人空间已开启 Tailscale HTTPS 或同网段局域网访问并生成了 10 分钟一次性手机配对码
- **WHEN** 用户在 iOS 上通过 `crewden://pair?im=<origin>&code=<code>` 唤起客户端，或在登录页填入对应服务器地址与一次性配对码提交
- **THEN** 客户端校验目标地址属于合法 HTTPS 或受控私网 HTTP 后调用 `POST /im/v1/auth/pair-redeem` 兑现配对码，持久化程序会话令牌并免密码直接进入主聊天界面；若目标地址为公网明文 HTTP 则在本地直接拒绝连接
