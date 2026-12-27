# 桌面配置拆分设计审查

## Round 1

- reviewer target 为独立审查者 /root/design，审查 8bc9e4167a7c214fbb968eec171759610867de2a 的 motivation.md v1、design.md 和 M1-config/.gitkeep。
- review_mode 为 full。mode_reason 为首次 Full Gate 2，覆盖整个单元。
- started_at 2026-12-24T01:40:32+09:00
- completed_at 2026-12-24T01:41:04+09:00
- duration 0:00:32

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- 从 apps/desktop/src/main.rs 的 run_from_env 和错误出口核对，正常启动和失败诊断都使用 config 入口。原 config.rs:84–352 的来源授权、深链与通知解析应共用 origin 规则。paths 使用工作区标识和来源，defaults 使用路径和来源，workspace 保留 serde 默认值及旧配置迁移。此划分让两端共用规则，且按名导出可以保留 parse_notification_link 等 crate 内入口的可见性。日志与对话框归 diagnostics，底层私有写入和实例锁归 storage，沿用 file_io，无需引入第二套发布机制。
- lib.rs:748、705、190 显示两端共用锁竞争、读取状态与请求路径。config.rs:1515 的 Unix flock 和 Windows share_mode(0) 仅决定锁结果。接受前每轮重新读取，单请求最长 1 秒，轮间最多等待 100ms。slow-publish-control.log 的第二个令牌为 stale，与 lib.rs:969 起夹具提前返回 403 的时序一致。
- M1 只在该测试内安排有界等待。逐条记录并核对 stale 后，等 config.rs:1285 的临时写入与 rename_with_retry 成功再放行拒绝，下一条必须是 live。这样仍能发现错误缓存、误把拒绝当成功、成功后继续请求和提前结束。保留持锁静默及释放后退出检查。验证副本延迟 250ms 跨过原重试间隔，须与无延迟原用例分别留证。
- docs/specs/im/desktop-client.md 对应现有连接、工作区、停止与失败处理，无行为增量。替换为其他有界同步原语也符合既有场景。无部署迁移、界面决定、模型输入或交付载体变化，无需原型、旅程专项或录屏。
- 单一串行 M1 与骨架一致，退出条件覆盖基线定义及测试清单、800 行限制、平台接线与真实回环和文件锁。实施后独立代码审查应区分本机与 Windows CI 实测范围。本轮仅核对设计及已有证据，未构建。

### 历史问题闭环

首次审查，无历史问题。

### Issues

无。

### Recommendations

无。

### Author Resolutions

核对共享停止入口与请求期限，无待处理问题。
