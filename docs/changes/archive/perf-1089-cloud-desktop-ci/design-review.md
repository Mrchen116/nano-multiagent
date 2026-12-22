# perf-1089 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/gate2，独立审查
- target: unit/perf-1089-cloud-desktop-ci @ 97634389281a6cfeb3d831f4879017ad5a00ad52，motivation.md 与 design.md
- review_mode: full
- mode_reason: 首轮核对全部需求、现状、决策和 M1
- started_at: 2026-12-22T23:51:45+09:00
- completed_at: 2026-12-22T23:52:43+09:00
- duration: 58s

### Verdict

Approved

0 CRITICAL / 0 WARNING / 1 Recommendation

### Coverage 与证据

- **目标与基线**。核对 #864 的 Actions run 50972497075 元数据和日志。157361217133 与 157361217166 同时开始，分别用时 322 秒和 480 秒。前者日志 628、845、879 行三次编译宿主，861、880 行给出后两次构建 36.63 与 41.97 秒，867、887 行显示 ignored 实跑 1 与 2 项。减少重复编译能节省 runner 时间，不能直接把这两段相加当作 PR 墙钟收益。
- **实际入口和失败路径**。核对 .github/workflows/ci.yml:13–85、387–426、475–482，scripts/ci_change_scope.py:879–925 与 desktop-candidate.yml:3–135。候选 PR 开关和 wire 矩阵独立，保留原有平台一致性测试归属、普通 Cargo、im_auth 以及带 CREWDEN_NODE_BIN 的 lib ignored 和各自失败状态。候选额外设置 15.0 部署目标，构建前端与 release，验证真实 DMG、内置运行时与生命周期。保留独立候选入口和既有发行流程有充分依据。主干累计选路、未知路径兜底、Windows、iOS、Mini、代理均无改动。
- **选路复核**。以 d1040208c 为起点只读重放 replay.py 的 100 次第一父合并三点差异，逐项与 base.json 一致。两者均命中 49、仅 wire 35、均未命中 16。未改 Swift 仍选 iOS 的 38 次中，#872 包含共享 i18n。样本没有仅 Mac 包的案例，设计保留原入口并要求反例验证，未据此取消任何路径。
- **架构和失效**。apps/desktop/build.rs 的 macOS 分支调用 tauri_build::build()。Cargo.lock:3998–4000 锁定的 2.7.6 在 src/acl.rs:437–472 监听并扫描 capabilities。基线未跟踪该目录，实际 build 输出包含该监听路径，/tmp/perf-1089/before.log:1124 明示缺失触发 Dirty，生成的 capabilities.json 是空对象。仅在 macOS wire 临时工作区补目录，保留已有文件和 Cargo 指纹检查，职责落在准备 CI 环境的一侧。无需修改产品构建逻辑或引入跨作业缓存。
- **契约和审查安排**。对照 docs/specs/im/desktop-client.md 的分发与升级约束，五端无行为变化。no spec delta 成立。安装包和用户旅程只作为必须保留的基线，本次不改其构建、交付或交互，无模型输入、迁移或原型决策。借助 change-code-review 和真实 Cargo 执行验证，免专项旅程和录屏合理。
- **M1**。单一实施范围无并行写冲突。契约变异、普通与两组 ignored 实跑、空权限清单对比、真实输入变化使构建失效与历史反例可分别验证覆盖和复用。按 runbook 在交付时补远端排队、执行、整轮耗时。基线编译日志仅证明重编原因，本轮未验收优化实现或远端结果。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1（design.md:51、57）Runbook 指向 M1 的日志位置，当前表中仅列退出标准。建议在实施记录中给出前后日志定位、对应命令与运行链接，区分仅编译的基线和实跑测试，便于独立复核。

### Author Resolutions

- R1-R1 accepted。M1 记录本机原始日志定位、命令与历史运行，PR 创建后的运行链接在交付回复中补充。
