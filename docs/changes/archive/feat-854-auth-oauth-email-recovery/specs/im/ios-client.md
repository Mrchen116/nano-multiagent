# Delta: IM - iOS Client Specification

> Target: `docs/specs/im/ios-client.md`
> Change Unit: `feat-854`

## ADDED Requirements

### Requirement: 原生 iPhone 客户端同步支持第三方登录、邮箱验证、邀请码与忘记密码

原生 iPhone 客户端 SHALL 按目标服务的能力发现动态呈现认证与找回入口，通过系统 `ASWebAuthenticationSession` 与自定义回调 Scheme 完成 Google / GitHub 登录，并同步支持邮箱 6 位验证码注册（显示名可选）、邀请码注册、忘记密码及账号安全设置；无邮件服务时端侧按当前界面语言仅提示联系管理员，绝不展示服务器命令行指令。

#### Scenario: 登录与注册页按服务能力动态呈现并响应服务地址切换
- **GIVEN** 用户打开未登录的 Crewden iPhone 客户端，或在连接设置中切换目标 IM 服务地址
- **WHEN** 客户端加载该服务的认证能力
- **THEN** 仅展示该服务已启用的 Google / GitHub 快捷登录、邮箱注册验证码与邀请码输入，并支持最长 254 字符邮箱/用户名登录与可选显示名注册；若服务关闭公开注册，隐藏创建账号入口；能力读取暂时失败时提供明确重试，不误报凭据错误

#### Scenario: 通过系统安全网页完成 Google / GitHub 登录并安全回跳 App
- **GIVEN** 目标 IM 服务已启用 Google 或 GitHub 登录
- **WHEN** 用户在 iPhone 登录页点击 Google 或 GitHub，在系统 `ASWebAuthenticationSession` 中完成授权
- **THEN** 系统通过自定义 URL Scheme 携带限时一次性短码返回 App，App 在完成必要的旧服务分区清理后向服务端换取令牌 pair 并安全写入 Keychain（刷新令牌不出现在回调 URL 中），随即激活该账号本地聊天分区并进入主界面；官网通过 Google / GitHub 注册的无密码账号可直接登录使用
- **AND** 用户取消系统授权页或授权失败时，App 回到登录页保持可重试状态，不破坏已填写的表单或服务地址

#### Scenario: iPhone 端完成邮箱 6 位验证码注册、邀请码注册与忘记密码
- **GIVEN** 目标 IM 服务已配置发信服务（或处于邀请码注册模式）
- **WHEN** 用户在 iPhone 注册页发送 6 位邮箱验证码并填写验证码、密码（及所需邀请码）提交，或在登录页进入忘记密码通过邮箱 6 位验证码设置新密码
- **THEN** 发送验证码呈现明确冷却倒计时，注册成功后直接进入主界面，忘记密码重置成功后可用新密码立即登录
- **WHEN** 目标 IM 服务未配置发信服务，用户点击忘记密码
- **THEN** 界面按当前界面语言仅提示实例未开启邮件找回、需联系管理员重置密码，不展示任何服务器命令行指令

#### Scenario: iPhone 账号与管理员页面同步支持安全管理、邀请码与重置链接
- **GIVEN** 用户已登录原生 iPhone 客户端
- **WHEN** 用户进入个人资料与账号安全设置
- **THEN** 可修改密码（更新后当前设备保持登录、不触发凭证失效清库，纯第三方账号可首次设置密码）、查看并验证绑定/更换邮箱、绑定或解绑 Google / GitHub（解绑最后一个登录方式时被明确阻止）
- **WHEN** 有效公司管理员进入公司成员管理
- **THEN** 可为本公司 `active`/`pending` 真人成员生成并复制限时一次性重置密码链接，并创建、查看、复制或撤销注册邀请码
