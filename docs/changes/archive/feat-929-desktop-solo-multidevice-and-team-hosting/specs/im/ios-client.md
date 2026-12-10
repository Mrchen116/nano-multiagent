# IM - iOS Client Delta Specification

> Unit: `feat-929-desktop-solo-multidevice-and-team-hosting`
> Target: `docs/specs/im/ios-client.md`

## ADDED Requirements

### Requirement: iOS 客户端支持受控私网局域网连接与一次性配对码免密接入本机空间

原生 iOS 客户端在继续拒绝公网明文 HTTP 的前提下，允许连接受控私网局域网 HTTP（RFC1918 私网 IPv4 与 `.local` 主机，声明本地网络访问用途）及 Tailscale HTTPS（`https://*.ts.net`）的桌面本机个人空间，并支持通过配对深链或一次性配对码安全免密建立登录会话。

#### Scenario: 通过配对深链或配对码安全免密接入桌面个人空间，保护既有服务器会话且继续拒绝公网明文 HTTP
- **GIVEN** 用户的桌面个人空间已开启 Tailscale HTTPS 或同网段局域网访问并生成了 10 分钟一次性手机配对码
- **WHEN** 用户在 iOS 上通过 `crewden://pair?im=<origin>&code=<code>` 唤起客户端，或在登录页填入对应服务器地址与一次性配对码提交
- **THEN** 若客户端当前已登录其他服务器，先弹出跨服切换确认，且仅在向目标地址调用 `POST /im/v1/auth/pair-redeem` 验码成功取得新程序会话后才切换服务器、清理旧离线缓存并免密码进入主聊天界面（配对码无效或取消确认时完整保留原服务器登录态与本地聊天库）
- **AND** 若目标地址为公网明文 HTTP，客户端在本地直接拒绝连接
