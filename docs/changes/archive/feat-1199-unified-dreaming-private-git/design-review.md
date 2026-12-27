# feat-1199: Gate 2 独立设计审查记录

## Round 1

- **Reviewer**: independent `change-design-reviewer` (`0f01fade-e8c9-4495-bdea-5e8cae74ebe4`, with `agent-context-review` design-mode)
- **review_mode**: `full`
- **Verdict**: `Changes Requested` (**3 CRITICAL / 5 WARNING / 3 Recommendations**)

### Round 1 Issues
- **R1-C1 (CRITICAL)**: `private-git.ts` 打包态 fail-closed 判定若仅凭 `.nano-release.json` 或 `runtime/layout.mjs`，会误伤 `build-headless-archives.py`（Headless Linux/macOS）与 `build-node-release.mjs`（`nano-node.tgz`）。
- **R1-C2 (CRITICAL)**: `packaging/desktop/layout.mjs` 在 Windows 上若无条件断言 `runtime/git/git.exe`，会打挂 `apps/node/tests/desktop-update-publication.test.ts`（该测试在 Windows CI 加载真实 `layout.mjs` 但合成 `app` 不含 `apps/im-server/lib/main.js` 且 `runtime` 不含私有 Git）；同时 Windows 验真需仅置空 `PATH`（保留 `SystemRoot`/`TEMP`/`TMP`）。
- **R1-C3 (CRITICAL)**: 审查安排缺少代表性真实模型端到端 Dreaming 交互观察（`agent-context-review` 不得降级为受控桩测试）及 macOS 真实解包 `runtime` 在隔离 `PATH` 下跑通 `MemoryDocuments` / Dreaming / `solo-bridge` 的实测路径（`product-journey-review`）。
- **R1-W1 (WARNING)**: `dreaming-prompts.ts` L205 与 `memory-anchors.ts` L94 残留 `"commit message"` 矛盾引导；跨修复轮次仅取最后一轮助手文本会丢失早轮硬锚点撤回理由；提示词须显式说明平台 Shell 仅用于前台文件操作且禁止运行 `git`。
- **R1-W2 (WARNING)**: `MemoryDocuments.commitPendingChanges()` 边缘语义未收口（`command()` 支持 `Buffer` + `hash-object -w --no-filters --stdin`、以磁盘真实状态为准处理混合暂存/删除/unborn HEAD、无净变更跳过空提交、`read-tree --reset <commit>` 清暂存态、基础设施错误直接抛错不退回模型）。
- **R1-W3 (WARNING)**: 禁 hooks 应使用平台空设备 `-c core.hooksPath=/dev/null`（Windows `NUL`）而非空串，并补 `GIT_ATTR_NOSYSTEM=1`、`solo-bridge` 加 `--no-verify` 且保留 `options.gitBinary` 测试覆写；`GIT_EXEC_PATH` 仅在 `source === 'bundled'` 时设置，避免破坏系统 `git`。
- **R1-W4 (WARNING)**: `cli-dreaming-runner.ts` 在现状分析与决策/接口/Milestone 之间前后不一致。
- **R1-W5 (WARNING)**: `delta-spec` 锚点过粗，需精确锚定 `docs/specs/gateway/agent-capabilities.md` 中 `### Requirement: Dreaming 按交流与任务经历组织记忆` 下两个具名 `MODIFIED` Scenarios 并保留既有不变量；`min_macos` 须从 `apps/desktop/tauri.conf.json` 动态读取。
- **R1-R1..R3 (Recommendations)**: `write_tar_gz` 补 `"bin/git"` 可执行位、`distribution.py` `verify_archive` 补 `found_git`、`scripts/contract-inventory/external.ts` 登记新下载 URL、可选呼应 `docs/specs/im/desktop-client.md`。

### Author Resolutions (Round 1 → Round 2)
- **R1-C1 → Resolved**: 改为在 `build-desktop-archives.py`（`desktop-darwin-arm64` / `desktop-win32-x64`）与 `build-windows-archives.py`（`win32-x64`）的 `.nano-release.json` 显式写入 `"bundled_private_git": true`（并在 `runtime/git/` 写入 `private-git-manifest.json`）。`resolvePrivateGitBinary()` 仅在存在 `.nano-release.json` 且显式声明 `bundled_private_git === true`（或设置了无效的 `NANO_MEMORY_GIT_PATH`）时 fail-closed；Headless Linux/macOS、`install.sh`（`nano-node.tgz`）与开发态均按预期回退系统 `git`（保持全量配置隔离）。
- **R1-C2 → Resolved**: `packaging/desktop/layout.mjs` 在 macOS 与 Windows 两侧统一按真实 Desktop 产物门控（`existsSync(join(stage, 'apps/im-server/lib/main.js'))`），仅对真实 Desktop 包强验 `runtime/git/bin/git` / `runtime/git/git.exe`；`packaging/windows/layout.mjs` 无条件强验 `runtime/git/git.exe`。验真执行子进程时仅剥离大小写无关的 `PATH`/`Path` 变量，完整保留 `SystemRoot`/`TEMP`/`TMP` 等系统环境；并新增 `layout.mjs` 单元测试覆盖 Desktop 有/缺私有 Git 的正反用例。
- **R1-C3 → Resolved**: 在 `## 模型可见上下文变化`、`## 本次审查安排` 与 `## Runbook for Reviewer` 补齐：（1）`agent-context-review` 依托本机 `config/e2e/gateway.yaml` 配置的真实 LLM 执行代表性端到端 DSH Dreaming 整合（含硬锚点撤回场景），独立读取真实 LLM 请求/响应轨迹原件验证模型仅编辑 Markdown、未调用 `git` 且宿主完成原子提交与 `_index.md` 刷新；（2）`product-journey-review` 在 macOS 本机真实编译并打包/解包 `desktop-runtime-darwin-arm64.tar.gz`，在剥离 `git` 的受限 `PATH` 下跑通 `layout.mjs verify` + `MemoryDocuments` 初始化/提交/回滚 + `copyCleanMemorySnapshot`，Windows 侧本地验真 MinGit SHA-256 + PE 闭包并由 PR GitHub Actions Windows CI（`desktop-contracts`、`windows-candidate`、`desktop-candidate`）闭环实机 `git.exe` 与 `pwsh`。
- **R1-W1 → Resolved**: 纳入 `packages/cli-runtime/src/knowledge/memory-anchors.ts` 到设计与 `M1`；同步更新 `dreaming-prompts.ts` L205 与 `memory-anchors.ts` L94 为 `"in the updated page or your final response"`；明确平台 Shell 仅用于前台文件操作且严禁运行 `git`；`dreaming-agent.ts` 聚合整批会话中全部助手文本块作为 `extraCommitMessages`（跨修复轮次不丢撤回理由）并生成有界 commit message。
- **R1-W2 → Resolved**: 细化 `command()` 支持 `string | Buffer`、`hash-object -w --no-filters --stdin`、以磁盘真实状态为准处理新增/修改/删除/unborn HEAD、无净变更跳过空提交、`read-tree --reset <commit>`（不带 `-u`）清暂存态、基础设施错误直接抛错中止。
- **R1-W3 → Resolved**: 改用平台空设备（POSIX `/dev/null`、Windows `NUL`）作为 `GIT_CONFIG_GLOBAL` 与 `-c core.hooksPath=<nullDevice>`；补充 `GIT_ATTR_NOSYSTEM=1`；限定 `GIT_EXEC_PATH` 仅在 `source === 'bundled'` 时注入（非 bundled 场景清除继承值）；`solo-bridge.ts` 保留 `options.gitBinary` 优先权并在 `git commit` 追加 `--no-verify`。
- **R1-W4 → Resolved**: 明确将 `cli-dreaming-runner.ts` 纳入 `M1`，将 L1780-1786 手工过滤 `'Uncommitted change'` 收敛为 `stageDocs.repositoryIssues({ allowUncommitted: true })`，并删除现状分析中与沙箱无正式 `.git` 历史不符的“透传最终总结”表述。
- **R1-W5 → Resolved**: 在 `## 契约层增量 (delta-spec)` 精确锚定 `docs/specs/gateway/agent-capabilities.md` 的 `### Requirement: Dreaming 按交流与任务经历组织记忆` 下两个 `MODIFIED` Scenarios，明确保留全部既有不变量；明确 `min_macos` 从 `apps/desktop/tauri.conf.json` 动态读取。
- **R1-R1..R2 → Adopted**: 同步纳入 `write_tar_gz` 的 `"bin/git"`、`distribution.py` `verify_archive` 的 `found_git`、`scripts/private_git_bundle.py` 复用 `download_url_to_file()` 与 `scripts/contract-inventory/external.ts` 登记新下载 URL。

## Round 2

- **Reviewer**: independent `change-design-reviewer` (`0f01fade-e8c9-4495-bdea-5e8cae74ebe4`, with `agent-context-review` design-mode)
- **review_mode**: `closure` (with targeted codebase verification of `.nano-release.json` schema compatibility in `apps/node/src/release.ts` and `apps/desktop/src/updater/release.rs`)
- **Verdict**: `Approved` (**0 CRITICAL / 0 WARNING**)
- **Summary**: All 3 CRITICAL (`R1-C1..C3`), 5 WARNING (`R1-W1..W5`), and Recommendations (`R1-R1..R2`) verified **closed**; `.nano-release.json` optional `"bundled_private_git": true` confirmed backwards-compatible; Gate 2 cleared for Gate 3 implementation.
