# Windows 桌面端安装位置设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design_review（独立审查）
- target: 6911d08438546b69f7f4967b7277f29f4552dd64，基线 origin/develop 027726a2f
- review_mode: full
- mode_reason: Gate 2 首轮，覆盖 spec、design、delta 和 M1-install
- started_at: 2026-12-15T13:04:12+09:00
- completed_at: 2026-12-15T13:05:47+09:00
- duration: 95 s

### Verdict

Issues Found — 1 CRITICAL / 2 WARNING

### Coverage 与证据

- 已核对用户澄清。范围为首次选盘、重开、维护及卸载保留，不含历史用户跨盘迁移，无一次性部署提示词。v2.8.0 和基线的 `packaging/desktop/windows/CrewdenDesktop.iss` 共享 AppId、用户级默认目录和隐藏目录页。复用 Inno 目录页和旧目录登记、仅给自选布局加用户级记录，能区分没有该登记的旧版自定义安装。保留 PrepareToInstall 停机和临时准备、DesktopHome 预设、按归属卸载有必要。
- `apps/desktop/src/config.rs:389–465` 负责隔离和环境优先级，`tray.rs:389` 创建窗口，`updater.rs:830,1022` 使用 desktop_home 缓存。统一由 DesktopPaths 决定布局，主窗口复用解析结果，适合该职责。计划任务需独立恢复配置，`DesktopGatewayHost.cs:257–268` 卸载也要按归属定位。保留现有宿主和任务机制即可。混合新旧连接的路径决定见 R1-C1。
- delta 正确锚定 `docs/specs/im/desktop-client.md`，ADDED 未覆盖既有快捷方式、接管、升级与卸载场景。换成其他可持久查找布局的实现也能满足条款。M1-install 骨架与单组计划一致，无并行冲突。五场景中的默认、无效目录、卸载有对应计划，自选和升级的缺口如下。
- 已按 product-journey-review、frontend-experience-review 设计模式检查。采用原生标准目录页、原生错误重选，无需另建 HTML 原型。新增流程录制 Windows 首次选择至进入安装合理，只有客观录制限制才用替代材料。无模型语义变更。此轮仅审方案，未运行 Windows 或裁决实际视觉效果。

### 历史问题闭环

首轮，无历史问题。

### Issues

#### R1-C1 旧节点会把新团队的数据留在原盘

位置为 `design.md:33,37–38`，冲突条款为 `spec.md:26,48` 和 `specs/im/desktop-client.md:5`。例如用户在 C 盘只有一个远程独立节点，首次把 Desktop 装到 D 盘。沿用整棵旧树会令 `config.rs:525–559` 仍在 C 盘派生 solo-im、uploads、solo-local 和新连接，`local_im.rs:1597–1604` 按此实际启动数据库和附件，`apps/node/src/bootstrap.ts:15–32` 在连接旁新建工作区。即使用户从未有本机团队，新增长的数据仍占用原盘。

请明确旧连接原地接管与新数据选盘如何同时成立，核对 `apps/node/src/local-connection.ts:21–30` 按源选配置、`solo-bridge.ts:78–94` 查找相邻 solo-local 的假设及卸载归属。补一条已有独立节点时首次自选安装的验收，检查旧身份和工作区保留、新数据实际落点及重启复用。无需复制旧资料。

#### R1-W1 安装包覆盖部分缺少真实升级与重开的证据方法

位置为 `design.md:55,69,75`。现有 `smoke.ps1:61,157` 传隔离根，`installer-lifecycle.ps1:7–8,52–54` 指定两项环境变量并无窗口启动，都会绕过部分登记读取。新用例仅写无 /DIR 覆盖，未说明如何覆盖无新登记的旧布局，以及 `local_node.rs:1610–1645` 应用内更新并在原用户会话重开。直接调用同版安装包可能在上述路径失效时仍通过。

请在 runbook 写清用无根目录覆写的真实 Windows 客户端观察选盘、WebView 数据及重启，覆盖无登记旧版原位升级，并至少从自选安装的应用内入口走一次受控更新到重开。对照程序、缓存、登录和节点身份、工作区前后结果。可复用同一现场，缺必要证据时记录未验证。

#### R1-W2 向导提示和恢复操作缺少体验审查

位置为 `design.md:31–33,55–57`。新增选择页承担数据去向、既有节点例外、不支持目录及返回重选。安装目录断言和控件存在无法判断用户在确认前是否看清实际后果、遇错能否改选。请在同组加入 frontend-experience-review，复用原生旅程画面及连续操作观察确认前的信息和错误后重选，无需另建原型或另开审查阶段。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。关键决策和数据流改为按远端连接复用，独立保留本机团队来源及新工作区的根。测试覆盖新旧共存。
- R1-W1 accepted。Runbook 补充无覆写的窗口、旧版布局及实际升级助手与真实安装包重开证据，区分点击入口与助手执行。
- R1-W2 accepted。原生向导与错误恢复纳入共享旅程的体验审查。
