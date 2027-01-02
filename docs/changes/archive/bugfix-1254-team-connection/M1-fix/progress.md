# M1 实施记录

## 关键决定

- 复用实时流的准入判定，单独观察准入和断线，不改变通知宽限及读取连续性。
- 在本机管理命令的统一调用处跟踪成功停机结果，桥接失败不重用快照的连接标记。

## 已完成

- 工作区响应保留 node_online，增加可选 node_state。桥接实测优先，仅本次宿主成功停止且快照已清理才确认未运行。配置路径按 storage_key 隔离，启动、重启和重连等操作发出前清除回执。
- 侧栏点跟随当前工作区与用户的实时连接，后台和认证入口不点亮。切换器节点状态改为双语文字，旧宿主否值显示未知。
- 桌面生成器将 workspaces 和 manageWorkspaces 响应变更判为需更新 shell_protocol，macOS 15→16，Windows 16→17。按 updater/release.rs 的现行分类，旧宿主升级到该版时走安装包；未修改更新策略。

## 验证

基于 codex/bugfix-1254-team-connection 7db1683dd 的 M1 工作树，Windows。

- pnpm exec tsx scripts/generate-desktop-http.ts --check --base-ref HEAD 及 pnpm --filter @nano/product-contracts build 通过。pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts 通过 6 项。
- src/IM/frontend 中 tsc -b 通过。Vitest 运行 src/realtime/user-stream/ 通过 54 项，覆盖未准入、宽限期、恢复、同一用户换团队、登出及跟随者。运行 desktop-multiworkspace-switcher、desktop-client、desktop-solo-switch 和 desktop-network-proxy 通过 33 项，覆盖节点与团队反向组合、旧响应、认证页、双语切换。
- cargo test --manifest-path apps/desktop/Cargo.toml --lib -- workspace_node_status workspace_bridge stop_requires_confirmation multiworkspace_manage_remove 通过 4 项。首次沙箱禁止回环 HTTP（10013），沙箱外重跑通过。隔离宿主使用真实命名管道和 HTTP，桥接对端与生命周期 CLI 使用测试实现，覆盖快照缺失、损坏、PID 仍存活但旧连接不可用、实时状态、拒绝伪停机及后台停止。
- 真实双团队 WebView 操作与 macOS 实机未由实施者验证，交由独立审查记录。

## 审查修订

4bba656da 结合桥接 PID 对应的生命周期快照确认就绪，再读实时连接。cargo test --manifest-path apps/desktop/Cargo.toml --offline --locked --lib workspace_node 通过，cargo build 成功。独立复核与 Windows 隔离实测见 [审查记录](../review.md)。

393bca66c 在实机复现后台保活开启后弹窗停留于启动前快照，新增用例首先失败。加入有界复查后，11 个前端文件 88 项通过，npm run build 通过。Windows 专用 DesktopGatewayHost 的开发构建复测通过，独立审查关闭 R2-C1。
