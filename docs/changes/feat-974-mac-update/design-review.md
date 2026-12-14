# Mac 客户端更新设计审查

## Round 1

- reviewer / target 为 Codex /root/design，feat-974-mac-update @ 87d5c1650
- review_mode 为 full，mode_reason 为首次独立 Gate 2，覆盖 spec、design、delta 和 M1
- started_at 2026-12-14T16:00:31+09:00
- completed_at 2026-12-14T16:00:59+09:00，duration 28s

**Issues Found · 1 CRITICAL / 2 WARNING**

### Coverage

apps/desktop/src/updater.rs:30,395–414,2606–2640 与 tray.rs:821、host_server.rs:1283 证实宿主协议分流和共用安装命令。保留原生可信下载与复核，独立进程仅在宿主退出后交换应用，职责合理。M1 单组无并行冲突，Mac 限定、简中措辞、Windows 不改和旧宿主过渡符合 spec。原按钮换动作与指引无新布局，无需原型。实际画面与操作留待实施验收。无一次性运维迁移或模型输入。无历史问题。

### Issues

- **R1-C1** design.md Runbook。虽选 product-journey-review，却以测试进程触发实现、启动标志和组件测试判定成功，无法证明用户点击后真正重开和保态。要求在隔离的实际打包客户端从受信测试发布源取得完整更新，录屏点击至新版界面可用，核对版本、登录、工作区与设置，再观察失败后手动入口和指引。故障注入可补充内部回退证据。
- **R1-W1** specs/im/desktop-client.md 全文。MODIFIED 未锚定 canonical 的「Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新」及第 104–109 行宿主升级场景，归并可能丢失受信校验、进度、未公证首次打开、保态及 Windows 规则。明确原场景修改范围并保留其余约束，补齐简中措辞及校验失败禁止打开。
- **R1-W2** design.md M1。generated_desktop_http.rs:433–455 无手动模式信号，desktop-update-presentation.tsx:45–53 仅按平台与 installer_ready 选动作。摘要标记如何经快照传给各入口、重开后如何恢复未明确，可能显示「立即更新并重启」却打开安装包。明确共用状态表达、重开恢复与换包重置，纳入 M1 契约与测试。

### Recommendations

无。

### Author Resolutions
- R1-C1 accepted，Runbook 增加真实隔离客户端及录制。
- R1-W1 accepted，delta 定位原场景，保留其他条款。
- R1-W2 accepted，M1 补齐快照组合与恢复规则。

## Round 2

- reviewer / target 为 Codex /root/design，feat-974-mac-update @ 29ca2fe83
- review_mode 为 delta，mode_reason 为既有快照状态组合、场景文本及验收计划局部修订
- started_at 2026-12-14T16:01:47+09:00
- completed_at 2026-12-14T16:02:01+09:00，duration 14s

**Approved · 0 CRITICAL / 0 WARNING**

### Coverage 与历史问题闭环

retained_from: Round 1。原生替换职责、协议升级、用户约束及 M1 分工未变。

- R1-C1 accepted → closed。design.md 末段明确打包客户端、受信发布源、真实点击与重开录屏、保态和失败指引。config.rs:34 支持隔离根目录，重开时沿用须在实际验收中验证。测试进程仅补充回退证据。
- R1-W1 accepted → closed。核对 docs/specs/im/desktop-client.md:104–109，delta 精确定位并保留下载校验、进度、首次迁移、未公证指引、保态与 Windows 行为，补齐简中和失败约束。
- R1-W2 accepted → closed。generated_desktop_http.rs:438,454 允许 installer_ready 与 installer_launch_failed 组合，设计明确其与 failed 重试的区别、同包恢复、换包重置和托盘转电脑页。无需新增接口。

### Issues 与 Recommendations

无。本轮仅裁决设计。
