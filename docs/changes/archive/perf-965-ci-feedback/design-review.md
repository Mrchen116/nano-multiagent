# Gate 2 设计审查

## Round 1

- reviewer target 为 /root/design 独立审查 b45e45ae1 的 perf-965-ci-feedback。
- review_mode 为 full，mode_reason 为首次审查。
- started_at 2026-12-14T03:50:08+09:00，completed_at 2026-12-14T03:50:49+09:00，duration 41s。
- Verdict **Issues Found**，2 CRITICAL / 0 WARNING。

### Coverage 与证据

- 对照 motivation 全部三项目标。49143181936 首轮日志在 LocalFirstLaunchUITests.swift 第 21 行明确无键盘焦点。49143160591 第 62.17 秒点 person-row，第 50 行等 Message 失败。PeopleView.swift 的搜索 task 和分页替换支持等待过滤生效，日志不能断定网络或导航故障。设计没有放宽身份、创建、503 恢复与授权断言。
- ci.yml 的 ios-test、build.sh test/journey 与 contract-server.ts 第 125–157 行确认编译复用可放在同一 job，按阶段隔离服务并执行原请求断言。启动失败白名单、未开测、仅一次干净重试及诊断方案合适。实际 scheme 环境传递和重试仍待 M1 验证。
- 从 ci_change_scope.py 的完整 git diff 到可复用候选 workflow 的布尔选择符合现有职责，能处理改名两端并保守兜底。node-release.yml 第 114–128 行独立调用，正式默认全开、保留镜像模板及统计输入和检查名影响已纳入。未独立查询远端保护规则。原生测试覆盖有缺口，见 R1-C1。
- 单 M1 无并行冲突。仅调度与测试，无产品契约 delta、原型、可见体验变更、录屏或迁移需要。审查安排见 R1-C2。

### 历史问题闭环

首轮，无历史项。

### Issues

- **R1-C1 CRITICAL** design.md 关键决策第 3–4 条仅保留原测试 scope 和候选 job 逻辑。普通 apps/node 变更关掉三包时，windows-candidate.yml 第 68–82 行的 Windows worker、更新与恢复测试、NTFS 迁移，以及 desktop-candidate.yml 第 78、189–192 行的原生平台与文件 URL 测试一起消失。ci.yml 的 desktop-contracts 只覆盖其他原生检查，Linux shard 不能替代 Windows。须把适用轻量原生检查与完整打包解耦，明确承载 job，并用普通 Node 路径验证不打包仍有相应测试。
- **R1-C2 CRITICAL** design.md 本次审查安排、Runbook 和 M1 仅选 change-code-review。改动跨 iOS UI 与 IM 旅程并控制三种安装产物执行，按 change-design-reviewer 要求补选 product-journey-review，要求独立核读受审版本真实旅程及产物运行证据。可复用 Draft Actions 的模拟器及服务端断言、desktop-candidate.yml 第 94–96、222–226 行和 windows-candidate.yml 第 86–88 行既有冒烟，不需要发布或部署。

### Recommendations

无。

### Author Resolutions

- R1-C1 accepted。现有 Desktop wire contracts 承接未打包侧原生验证，见关键决策。
- R1-C2 accepted。审查安排与 Runbook、M1 增加同版真实运行证据。

## Round 2

- reviewer target 为 /root/design 独立复审 41659fe5f 的 perf-965-ci-feedback。
- review_mode 为 delta，mode_reason 为新增原生测试承载决策和真实证据要求，未改目标、接口或 M1 分工。
- started_at 2026-12-14T03:51:17+09:00，completed_at 2026-12-14T03:51:35+09:00，duration 18s。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

retained_from: Round 1。原始日志、iOS 同机复用、故障分类、候选分流及正式输入、无产品契约变化的依据均未变。此次核对设计新增决策、审查安排、Runbook 及 M1 退出条件。

### 历史问题闭环

- R1-C1，Author Resolution accepted，closed。scripts/ci_change_scope.py 第 519–534 行对普通 Node 和包源码打开 desktop。ci.yml 第 284–341 行已有双平台 runner、Node 构建及原生测试。修订明确由该矩阵承接未打包侧 platform-conformance、Windows UNC、worker、更新、恢复、绑定、plugin 与 NTFS 验证，保留候选内对应检查，并要求验证普通 Node 路径。
- R1-C2，Author Resolution accepted，closed。新增 product-journey-review 独立复核同 SHA 模拟器到 IM、DMG 启动、Windows 安装生命周期与 Node 迁移目录启动。ci.yml 的 archive 和 changes 相互独立，允许先在 Draft 收集真实运行证据。M1 要求三包运行通过，归档后再跑最终 CI。实际运行结果留待实施验收。

### Issues

无。

### Recommendations

无。
