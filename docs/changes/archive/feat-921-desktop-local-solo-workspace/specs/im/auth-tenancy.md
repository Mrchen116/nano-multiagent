# IM - Auth and Tenancy Delta Specification

> Unit: `feat-921-desktop-local-solo-workspace`
> Target: `docs/specs/im/auth-tenancy.md`

## ADDED Requirements

### Requirement: 桌面受管本机模式提供仅限本机回环宿主密钥的免登录初始化与会话恢复

当 `apps/im-server` 由 Crewden Desktop 以受管本机模式（`IM_SOLO_MODE=1` 且携带每次启动随机生成的宿主内存密钥）在 loopback 地址启动时，提供幂等的宿主自举认证入口，使桌面端在零用户注册与零密码输入下取得受鉴权的本机个人空间会话，同时严守公网与跨站隔离红线。

#### Scenario: 受管本机模式通过宿主内存密钥幂等初始化与恢复唯一本地 Owner 会话
- **GIVEN** IM 服务处于非公网的桌面受管本机模式并配置了本次启动的宿主内存密钥
- **WHEN** 本机回环宿主携带匹配的密钥头（及可选探测到的系统用户称呼）请求 `POST /im/v1/auth/solo-bootstrap`
- **THEN** 空白数据库创建唯一本地个人空间 Owner（`personal_space_enabled: true`、`membership_status: "none"`，优先采用宿主传入称呼，缺省回退中性称呼而不使用“本机用户”占位）并返回标准认证会话令牌对；已初始化数据库直接为该唯一本地 Owner 签发新会话，仅在旧记录仍为历史默认占位名时幂等修复称呼，用户自定义称呼保持不变
- **AND** 同一模式下 `GET /im/v1/auth/config` 返回 `setup_required: false` 且标示 `solo_mode: true`，空白库不重定向 `/setup` 且拒绝 `POST /im/v1/auth/setup` 抢占初始化

#### Scenario: 非法密钥、非回环来源或公网模式严格拒绝本机自举
- **WHEN** 请求缺少或携带错误的宿主密钥头，或请求来源非本机回环地址
- **THEN** 服务端拒绝请求（403）且不创建用户或签发任何会话
- **WHEN** IM 服务运行在公网模式（`IM_PUBLIC_MODE=1`）、未启用受管本机模式或宿主密钥不满足最低高熵要求
- **THEN** 本机自举入口不可用（404）或服务在非法非回环配置下启动即 fail-closed 拒绝，既有公开/邀请/关闭注册与 `/setup` 行为保持不变
