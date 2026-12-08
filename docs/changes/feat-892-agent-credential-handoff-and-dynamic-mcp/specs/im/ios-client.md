# Delta Spec: IM iOS Client (`feat-892`)

> 目标契约: `docs/specs/im/ios-client.md`

## ADDED Requirements

### Requirement: 原生 iOS 客户端同步提供聊天内统一受保护凭据卡片与端到端密封

原生 iOS 客户端 SHALL 在 PA 与普通 Agent 的一对一私聊消息中以原生 SwiftUI 渲染受保护凭据卡片，并与 Web/Desktop 保持一致的 `delivery_mode` 隐私提示、字段展示、状态流转与跨语言加密向量（CryptoKit X25519 + HKDF-SHA256 + AES-256-GCM）。密文输入使用安全输入框且不落盘到本地 SQLite 聊天缓存；422 校验失败支持原地修正；409 终态冲突或远端同步完成时收敛卡片状态并清零输入缓冲；切换账号、退出登录或撤销会话访问时同步清理相关内存状态。

#### Scenario: 在 iPhone 原生私聊内完成受保护凭据密封提交与跨端收敛
- **GIVEN** 主人在 iOS 原生端打开 PA 或普通 Agent 的一对一私聊，消息包含待填写受保护凭据卡片
- **WHEN** 用户在安全输入框填写凭据并点击提交
- **THEN** 客户端在本地通过 CryptoKit 按共享向量规范完成端到端密封并经受保护接口提交，本地消息缓存与聊天记录均不存明文
- **AND** 校验失败可在原卡修正；校验成功、取消或收到他端已完成的 409 收敛响应后，卡片状态同步收敛并清零输入状态
