# M2 实施记录

## 准入与范围

M1 G1/G2/G3 已收口，详见 [M1 review](../M1/review.md)。M2 按设计 D6–D8 补齐全端加入体验，随后统一归并 canonical。已授权持续实施，无待 owner 操作。

## 当前状态

客户端与服务端实施完成；G1/G2/G3 已 Approved，最终包自然驻留16分13秒后的真实新申请通知与点击审批通过。15份canonical已归并且逐字节匹配G1独立审查预览。以下保留各阶段原始记录。

## 首轮实施

- Web、iOS、Desktop 首轮独立实施并行推进；各自拥有互不重叠的客户端文件，root 管理共享合同、后端、随包手册和集成。
- root 增加真实 HTTP + WebSocket admission 回归，验证申请数量只发管理员、普通成员不能列出/处理申请、pending 不能获取 WS ticket、关闭公开申请保留已有申请、拒绝后有效邀请恢复及限次邀请用尽预览失效。既有后端能力已在 M1 实施，此项为 M2 链路保护，非新产品功能。
- Desktop 上游成员列表入口从 identityHttp 合同派生并生成 Rust endpoint，用于原生常驻通知读取 pending 身份和去重，避免硬编码路由。
- 手册目标同步为实际 M2 聊天内审批、自动等待、拒绝邀请恢复和跨服务链接引导；尚未更新活实例，待客户端实现完成后集中构建/刷新并做真实模型复验，不能使用 M1 实测回复证明 M2。

## 资源与证据

- 保留共享 daily IM52829、隔离 Desktop 本机 IM18011、专属 iOS simulator 与 M1 原始证据。不会触及生产。
- M2 后端窄测日志 `/tmp/feat934-m2-admission-events.log`。
- 完整回归与最终三条旅程录屏在集成冻结版本执行；界面原型 1280/390 与真实安装包/iOS 必须独立观察。

## 集成检查进展

- Desktop library 测试首次 59 passed / 1 failed / 2 ignored。失败为旧 LAN 模拟服务测试在 M1 真实隔离桌面仍运行时初始化碰到 bootstrap secret 不匹配；关闭本轮已完成验收的 Desktop 实例并明确使用 Node24 后，原用例不改源码复跑通过（`/tmp/feat934-m2-rust-lan-isolated.log`）。原始全库日志 `/tmp/feat934-m2-rust-full.log`，没有降低断言或跳过失败项；2 ignored 为原有显式 CI 场景，后续按项目入口执行。
- M1 隔离 Desktop PID98729 及其本机 IM98956 已退出；daily IM52829 保持运行，证据和数据仍保留；最终 M2 重新打包后启动同一隔离根继续验收。iOS worker 正使用专属模拟器执行原生测试。
