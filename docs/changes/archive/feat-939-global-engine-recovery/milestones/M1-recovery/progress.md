# M1 主引擎恢复与真实回复验证

2026-12-12 完成。追加 F–H 后重新审查，第 4 轮通过。协议、节点接入、设置交互与回执统一集成。基线从 d88e1b320 同步到 a7445c067，最终代码 e085b5e65。

- 实现阶段分别跑过 PA / IM 70 文件 537 测，CLI / DSH 13 文件 73 测，Web 10 文件 156 测。与集成回归有重合。
- 集成阶段按实际变更重新运行 14 个后端测试文件 135 测、8 个 Web 文件 128 测，均通过。iOS 单测 XCTest 363 项含 1 项真机文件保护跳过，另 Swift Testing 64 项通过。独立模拟器在目录超时场景发现重连被禁用，按电脑在线状态修复后个人助手重连 XCUITest 通过。
- 真实协议受控实验使用临时 ACP v1 子进程模拟模型不可用、慢响应、无响应和退出。试答时无宿主工具，业务轮经真实宿主读收件箱并显式发回消息。内置模型独立试答收到有效文本。修改自定义 API 地址和密钥时，取消不保存，401 明确失败，另一次连接失败后重新进入编辑并以一次成功试答保存。
- 模型服务使用可控本地 HTTP 上游。Claude Code 2.1.332、Codex CLI 0.177.3 另有真实客户端对受控上游实验。全局 Codex 指令会进入临时请求的环境返回无法标准验证，须由用户明示接受风险。没有验证 Windows 现场或第三方真实账号。
- 回归入口为 packages/cli-runtime/tests/main-engine-recovery.test.ts、packages/dsh-integration/tests/model-setup.test.ts、apps/node/tests/global-inbox-native.test.ts、apps/node/tests/model-setup.test.ts、各端设置与健康回执测试。覆盖握手超时、长工具、等待审批、纯静默、旧轮迟到、队列、停用与复建。修复和复查见 [Review](../../review.md)。
