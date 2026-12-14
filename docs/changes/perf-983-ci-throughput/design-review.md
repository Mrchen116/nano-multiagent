# Design review

## Round 1

- reviewer: Codex /root/design
- target: 63f1b2a25（base fa46c369f）
- review_mode: full
- mode_reason: Gate 2 首轮，覆盖全部方案
- started_at: 2026-12-15T02:21:26+09:00
- completed_at: 2026-12-15T02:22:23+09:00
- duration: 0:00:57
- Verdict: Issues Found · 0 CRITICAL / 2 WARNING

### Coverage 与证据

- 现状与连续合入：核对 .github/workflows/ci.yml:7-56、scripts/ci_change_scope.py:644-670,847-878。已有按 ref 分组、完整 checkout 和 Git 差异，非 PR 当前全选。以同 workflow 成功 develop push 的严格祖先为基线，失败和被替换的 pending 不推进基线，后续 diff 仍含未通过的净变化。跨十位边界补全量与无可信历史全量可闭合突发场景。保留 main、merge_group、tooling。非 PR 关闭包输出能恢复 ci.yml:343-382 受这些输出反向控制的原生检查。
- 职责与有效 PR：workflow 持有事件和只读凭据，scope 复用 Git 差异和影响面并集，避免引入外部状态。现有路径列表丢弃状态，M1 需保留 M 与 A/D/R 的区别。两种打包脚本均调用 desktop_archive_graph.tracked_release_assets。保留共享契约全测试、混合输入独立判断 archive 与未知兜底合理。build.sh:24 要求设备 ID，先创建、后启动可行。
- 用户目标及 M1：单组无写冲突，需加强规模收益验收，见 W1。仅调整开发调度，无产品 delta、迁移、交互原型、录屏或模型上下文变化。发行物与原生测试断言保持，现有 code review 加真实托管工作流和差异回放适用。文档范围见 W2。
- 历史问题：首轮无。

### Issues

- R1-W1 · design.md「验收」、M1。纯文档 100 次与单次低于 22.1 分钟不足以判断主要瓶颈。独立取 fa46c369f 起 git rev-list --first-parent -101 逆序，以相邻树差调用现有 classify_changed_paths(PR)，100 批命中 65 次 iOS test、43 次 archive，单独移除两类契约 TS 后仍有 25 次 archive。每四条合批后 25 批中命中 24 次 test、21 次 archive，移除后仍有 18 次 archive（未计周期兜底）。合批本来就存在。ci-test.sh:10-14 原先将启动与安装编译重叠，后移可能延长测试前等待。请明确同一真实负载按相同批次比较优化前后，含周期兜底，分别给出 PR 和 develop 的原生作业数、估算分钟及关键路径判据。远端按相同 journey 范围分步对照，明确缺证或变慢时如何处理 boot 调整，避免以少量并行作业节省代替关键路径收益。
- R1-W2 · design.md「验收」与 M1 只列 testing.md。docs/development/change-workflow.md:107 明示归档与后端测试并行，改为 archive → changes → backend 后失实。将该处同步纳入范围，避免维护者误判后端跳过。

### Recommendations

无。

### Author Resolutions
- R1-W1 accepted，design 同负载验收补足双基线、同旅程分步比较和回退条件。
- R1-W2 accepted，纳入 change-workflow.md 同步。

## Round 2

- reviewer: Codex /root/design
- target: 62ee70ed4（base fa46c369f）
- review_mode: delta
- mode_reason: 两项验收与文档范围修订，另核新增五端矩阵
- started_at: 2026-12-15T02:22:53+09:00
- completed_at: 2026-12-15T02:23:28+09:00
- duration: 0:00:35
- Verdict: Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1。核对 63f1b2a25 至 62ee70ed4，设计只追加同负载验收及五端矩阵，累计基线、兜底、产品范围、职责与单组 M1 不变。
- 依 change-workflow.md:52-64 核对，docs_check.parse_platform_parity_matrix 实际解析五端、零问题。范围限 CI，各端验证投影与平台豁免一致。

### 历史问题闭环

- R1-W1 · Author Resolution accepted · closed。design.md 同负载验收固定百条历史、逐项 PR 与逐项及四项合批 develop，含周期兜底，按同一中位数比较原生开销。明确逐项 develop 降幅目标、同 journey 托管分步和总耗时、缺证或回退取消 boot 调整。收益留待实施验证。
- R1-W2 · Author Resolution accepted · closed。同段明确同步 change-workflow.md 后端依赖，覆盖该文档第 107 行原并行描述。

### Issues

无。

### Recommendations

无。

### Author Resolutions
R2 无新问题，接受复审。
