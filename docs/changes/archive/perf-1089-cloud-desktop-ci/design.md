# perf-1089 macOS wire 重复编译

对齐 [motivation.md](motivation.md)。

## Changelog

## 现状分析

- 涉及范围为 ci.yml 的 desktop-contracts macOS 作业和对应契约测试。d1040208c 锁定 tauri-build 2.7.6。其 src/acl.rs 在默认空 capabilities 列表下仍输出 rerun-if-changed 指向 apps/desktop/capabilities。仓库没有该目录，Cargo 会将缺失的受监视路径视为变化。可核对 target/debug/build/crewden-desktop-*/output 和 cargo test -v 的 Dirty 原因。
- 既有约束为保留触发、原生检查、失败与发行语义。复用 Cargo 自身输入指纹，每次照常执行三条测试命令。保留 perf-983 累计选路和 perf-1023 的其他调度。
- 从 d1040208c 回放最近 100 个第一父合并的两父三点差异，49 个同时命中桌面契约与 Mac 包，35 个只命中前者，16 个两者皆无。38 个未改 Swift 仍命中 iOS 测试，#872 含前端共享 i18n。无法因扩展名缩减原生覆盖。

## 架构总览与关键决策

只在 macOS wire 的第一次 cargo test 前用 mkdir -p 补齐受监听目录。不写权限文件，不清空既有输入，不跨作业共享产物，不改变 Cargo 缓存策略。空目录和缺失目录都匹配零条 capability，后续新增或修改仍由 Cargo 判断失效。

两个 macos-15 作业的 Node、pnpm 与 Rust 工具相似，但候选构建整个 workspace、前端 dist，按 tauri.conf.json 指定 MACOSX_DEPLOYMENT_TARGET=15.0，并执行 release、DMG 和生命周期验证。wire 使用默认目标及匹配的 IM/Node，独立运行两组 ignored。跨作业合并或跳测不能证明等价。保持两者、独立状态及单独候选入口，Windows、iOS、选路与发布零改动。

## 接口与数据流

changes.desktop → 原矩阵 → macOS 补目录 → 原普通测试 → 原 im_auth ignored → 带 CREWDEN_NODE_BIN 的原 lib ignored。输入未变时由 Cargo 复用本作业二进制。任何步骤失败照常阻断，未命中 wire 时无额外步骤。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不改 Web 构建和客户端 |
| Desktop (macOS) | platform-exempt | 只补 CI 空目录，核对普通与原生测试 |
| Desktop (Windows) | platform-exempt | 保持现有命令和矩阵 |
| iOS | platform-exempt | 触发和调度不变 |
| Node (macOS / Windows / Linux) | platform-exempt | 保留真实 CLI 与认证集成 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| CI | 是否消除同输入重编并保留失败、失效、所有路由与安装包保障 | change-code-review 实施后 | 对照工作流、契约变异、历史回放、同机真实 Cargo 日志和产物，按下节复核 |

无 UI 或产品交互变化，无需录屏。本单不改变安装包、跨进程旅程或模型输入。

## 契约层增量 (delta-spec)

no spec delta。仅影响临时 CI 工作目录，产品与发布契约均不变。

## 风险与回退

若缺失路径并非实际原因，或正常变更不能触发重编，撤回此步骤。无一次性部署迁移。

## Runbook for Reviewer

无常驻服务。使用本机 macOS、锁定 Node 24.22.1、pnpm 11.7.0、Rust 和现有依赖。对照 CARGO_INCREMENTAL=0 下原命令的详细编译与测试输出，复核新增文件触发失效及空目录生成的权限清单。在已准备的独立工作树内运行 pytest tests/contract/test_ci_change_scope_contract.py 和新增测试。核对历史原件和本机日志位置见 M1。PR 归档后观察真实 Actions 的独立检查、排队与执行耗时，不以本地结果替代远端。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-wire | 重用原生测试编译 | 无 | 单组 | ci.yml macOS wire、专用测试 | [reviewer] 两类检查及失败语义、全部选路不变。[worker] 本机验证两次重编归零、真实普通和 ignored 全过、输入变更仍失效，回放 100 个 PR 和反例，交付时附 Actions 实测。 |
