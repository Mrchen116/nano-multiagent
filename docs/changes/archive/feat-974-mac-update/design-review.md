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

## Round 3

- reviewer / target 为 Codex /root/design，feat-974-mac-update @ fd746478c
- review_mode 为 full，mode_reason 为用户扩围至 Windows，新增宿主协议和安装行为
- started_at 2026-12-14T16:02:33+09:00
- completed_at 2026-12-14T16:02:56+09:00，duration 23s

**Issues Found · 1 CRITICAL / 0 WARNING**

### Coverage

spec、delta 和 M1 已覆盖双端「立即更新并重启」。Mac 同 R2，R1-C1、R1-W1、R1-W2 保持 closed。Windows 协议提升隔离旧宿主，local_node.rs:1613–1650 已由同用户助手等待 Setup 返回 0，CrewdenDesktop.iss:13,99 使用当前用户权限并有安装前停机入口。仅改应用内传参可保留官网向导，复用原按钮无需新原型。单 M1 无并行冲突，无迁移和模型影响。

### Issues

- **R3-C1** design.md Windows 扩围。现有 installer-lifecycle.ps1:19–22,100–115 由脚本直接执行安装包，随后脚本主动启动 headless-host，绕过被修改的用户入口和助手。即使点击仍出现向导、助手没有重开，原检查也能通过。请在 product-journey-review 明确隔离 Windows 实际打包客户端从受信源获取更新、点击至目标版本同用户自动重开且保态的录屏验收，核对无向导且系统未重启。现有安装及助手测试作补充。缺 Windows 现场应标必验未决，不能据 Mac 放行。

### Recommendations

无。

### Author Resolutions
- R3-C1 accepted，Windows 实机 Runbook 补充真实更新入口录屏与证据边界。

## Round 4

- reviewer / target 为 Codex /root/design，feat-974-mac-update @ 65c98e2fe
- review_mode 为 closure，mode_reason 为仅补 Windows 实机验收计划
- started_at 2026-12-14T16:03:25+09:00
- completed_at 2026-12-14T16:03:32+09:00，duration 7s

**Approved · 0 CRITICAL / 0 WARNING**

### 历史问题闭环

R3-C1 accepted → closed。design.md 第 22 行明确由独立 Windows 用户在已登录候选版点击，经真实 Inno 包无确认安装至新版自动恢复，全程录屏并比对版本、设置、工作区及系统未重启，另验拒绝安装。原脚本只作补充。缺现场保持 active，实际平台验收仍待完成。
