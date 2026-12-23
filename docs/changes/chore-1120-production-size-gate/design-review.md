# 生产源码尺寸门禁设计审查

## Round 1

- reviewer 为独立审查者 `/root/size_design`，target 为 `unit/chore-1120-production-size-gate@f1befe67e9a9e0acac9405af180526a2dfcd2232`，基线为 `2728d5b19`。
- review_mode 为 full。mode_reason 为首次审查，覆盖首文档、全部设计、真实接线与 M1-size。
- started_at 为 2026-12-23T14:11:26+09:00，completed_at 为 2026-12-23T14:12:48+09:00，duration 为 82 秒。

### Verdict

**Issues Found**，1 CRITICAL / 0 WARNING。

### Coverage 与证据

- 从 `.github/workflows/ci.yml` 的四种事件走到独立 tooling 作业，确认完整检出、Python 3.12、原 pytest 与两项 Ruff。独立命令可在此阻断，保留 `test_test_naming_and_size_contract.py` 的命名、A 类新增与本地新增 400 行逻辑。直接复用其三点差异无法覆盖已达标路径回长和改名。生产检查独立读 Git 对象与事件，可避免把推送后的远端分支当作推送前版本。
- 用 `git ls-tree -r --name-only` 和 `git cat-file --batch` 独立计数。基线 2,272 份中，去掉工具等目录余 1,468 份，剔除独立测试、夹具和生成物后 1,162 份、385,638 行。各语言分档与设计表一致，三级超限合计 58、36、16。对照 `5db464017`，超限 116 降至 110，恰为 host_server、main、gateway、message-pane、chat-workspace-page、ChatStore 退出，现为 589、766、642、740、669、420 行。预演树 `c4935f84c` 为 1,164 份且仍 110 项超限。复算最近 100 个第一父提交，72 个 bugfix 标题与六条高频路径的触及次数吻合。
- 核对三个生成器的八个确切输出、后端 check:client-contracts 和前端 pretest，以及 Rust 的 cfg(test) 模块、Swift DEBUG 夹具、Runtime 和 Web 夹具消费者。仅按准确例外排除，保留混合文件与看似生成的手写文件，符合生产范围。诊断能定位第 801 行并要求拆职责、定接口、补回归，未引导压行或另改通用技能。
- PR 第一父与事件基线、队列组合树、推送 before/after、手动第一父以及失败关闭均有验证安排。对照 `2a35f1559` 确有 55 个现存超限路径缺失或达标，初次接入旧主线需单独处理。连续集成快照的判断还存在下述缺口。
- 无产品契约、模型输入、交付物或界面变化，no spec delta、五端豁免、不录屏与无迁移适用。M1-size 单组无并行写冲突，实施须等通知并复核 #909。真实 Git 反例和工作流对照适合独立代码审查。本轮仅核设计，未执行未来实现或远端 CI。

### 历史问题闭环

首轮，无历史问题。

### Issues

**R1-C1 · CRITICAL · 已达标存量能在下一次推送恢复豁免。** `design.md:65,75–76,132–133`，影响 `spec.md:37–39`。以真实 A 中 3,174 行的 `apps/desktop/src/local_im.rs` 为例，设一次集成将它拆至 790 行，下一次推送回长至 801 行，检查失败或被取消。随后推送只改文档，此时 A 为 3,174，B 和 H 均为 801。按设计两端都超限，会判成存量且没有触及提示，后续 PR 也会继续放行。若达标后删除再重建，同样可能恢复旧资格。该反例来自判据推演，无须改动仓库。请明确以可核实的集成历史保留已达标或删除的事实，限定旧主线初次接入的起点，并把“原属存量 → 集成达标 → 回长失败或取消 → 无关后续推送仍应失败”及持续超限正常增长对照纳入验收。无需维护逐文件豁免清单。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。原判据只能检出 A 已达标的路径或与 B 直接相邻的回长。对于原有超限路径，只读 A、B、H 确实会丢失已集成的达标或删除记录。已在 design.md「关键决策」改用目标分支第一父历史、限定旧主线首次接入点，在 Runbook 与 M1 增加连续推送和删除复建反例。复查真实历史时，Git 第一父 raw 差异可以看到 #903 和 #906 合并引入的 host_server.rs 与 main.ts 新 blob，无须逐文件维护额度。

## Round 2

- reviewer 为独立审查者 `/root/size_design`，target 为 `unit/chore-1120-production-size-gate@3b44c1b2f6daa5bfb4dbd2aec7e86e85c96a6aee`，基线为 `2728d5b19`。
- review_mode 为 delta。mode_reason 为存量证据改用第一父回放，影响首次接入与各事件的判定，须复核算法与验收对照。首文档、共享接口和 M1 分工不变。
- started_at 为 2026-12-23T14:14:03+09:00，completed_at 为 2026-12-23T14:14:22+09:00，duration 为 19 秒。

### Verdict

**Approved**，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- `git diff f1befe67e..3b44c1b2f` 确认修订限于历史判据、Runbook、M1 退出证据与审查记录。retained_from: Round 1。生产边界、分布与六入口、原测试和生成一致性、tooling 接线、中文诊断、无产品契约或部署增量的证据继续适用。
- `design.md:65–72` 将候选的历史终点限定为目标基线，PR、合并队列和本地只另验候选最终内容。推送和手动运行回放至待验提交，覆盖同一次推送内的第一父变化。接入点自身也须检查，旧主线首次引入时只豁免其接入前历史。无须跨运行保存名单，沿用完整检出和 Git 批量读对象即可。
- 独立实查完整本地 Git 历史。以 #903 第二父 `4bad2f076` 模拟非第一父引入，`git rev-list --ancestry-path 4bad2f076..2728d5b19` 与目标第一父链相交，最早命中 #903 合并提交 `ccb5c8d88`。对 `5db464017..2728d5b19` 使用设计中的第一父 raw 差异读到 host_server.rs 和 main.ts 的新 blob `d1e7af286`、`3814151bb`，独立计数为 589、766 行。向前取 500 个第一父提交还能读到 actor-profile-popover.tsx 的 D 和零目标模式，删除信号可用。

### 历史问题闭环

**R1-C1 · closed**。Author Resolution 已接受，改为校验接入快照及全部第一父变化。按新判据复推 3174 → 790 → 801 → 无关推送，790 对应的集成记录仍在，检查失败或取消不会让存量资格恢复。删除后复建同理。3174 → 3175 → 3200 仍只提示，主题分支临时达标未合入也不收回资格。Runbook 与 M1 已覆盖连续推送、删除复建和合法对照。以上是设计推演与真实 Git 取证，后续实现仍须运行临时仓反例及原 CI 回归。

### Issues

无。

### Recommendations

无额外建议。
