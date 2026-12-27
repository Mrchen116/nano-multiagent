# feat-1199: 双端轻量私有 Git 与 Dreaming 宿主统一提交 — 独立审查与收口记录

- **Change Unit**: `feat-1199-unified-dreaming-private-git`
- **Branch**: `unit/feat-1199-unified-dreaming-private-git`
- **Executed Base**: `b0d50965575bb29a4e9f3d3fd01a5794dfb57e36`
- **Validated At**: `2be8e2733defc834fe74732bc4163632a7afff65`
- **Reviewed HEAD**: `2be8e2733defc834fe74732bc4163632a7afff65`
- **Overall Verdict**: `Approved`
- **Spec Delta**: `aligned`（已归并至 `docs/specs/gateway/agent-capabilities.md` 两项 `MODIFIED` Scenario：`原生维护工具与单写者` 与 `提炼输出、宿主机防丢校验与整合批次 Git 提交`）

## 审查结果

| 审查编组 / 能力 | 审查者 | 范围与版本 | 判断 | 关键证据与说明 |
|---|---|---|---|---|
| 编组 1：`change-code-review`（代码架构、私有 Git 隔离、宿主原子提交与双端打包） | Independent Gate 4 Reviewer (`da3c3b40-ff28-4f43-8bc9-802b6530e029`) | Round 1 (`b0d509655..030183769`) + Round 2 Closure (`030183769..2be8e2733`) | `pass` | 核验 `private-git.ts`（显式 `bundled_private_git` fail-closed、Headless/在线/开发态平滑回退、`NANO_MEMORY_GIT_PATH` 覆盖、平台空设备隔离与仅 `bundled` 设 `GIT_EXEC_PATH`）、`MemoryDocuments.commitPendingChanges()`（`Buffer` + `--no-filters`、磁盘真值校验、无净变更跳过空提交、`read-tree --reset`、基础设施错误直抛）、`solo-bridge.ts`（保留 `options.gitBinary` + `-c core.autocrlf=false` + `--no-verify`）、`dreaming-agent.ts`（按平台选择 `pwsh`/`bash` 并禁后台 + 跨修复轮聚合助手回复）与双端打包/门控脚本（`private_git_bundle.py`、`build-desktop-archives.py`、`build-windows-archives.py`、`distribution.py`、`layout.mjs`、`contract-inventory/external.ts`）；Round 1 发现 F1 与非阻塞建议均于 `2be8e2733` 关闭，`corrected-delta: aligned`，0 存活缺陷。 |
| 编组 1：`agent-context-review`（真实 LLM Dreaming Context 与模型工具行为） | Independent Gate 4 Reviewer (`da3c3b40-ff28-4f43-8bc9-802b6530e029`) | Round 2 (`2be8e2733`) | `pass` | 独立直读真实 LLM（`deepseek:deepseek-v4-flash`）2 批端到端 Dreaming 原始请求与输出日志（`real-llm-requests.jsonl` 10 条请求，Batch 1/2 首轮均完整落盘 `messages[0]` 系统提示 19,443 chars 与 `messages[1]` 首轮用户提示 37,669 / 36,883 chars 及 12 个工具 schema；`real-llm-events.jsonl` 23 个输出块）：确认系统提示、首轮提示与注入的 `nano-memory/SKILL.md` 无残留 `git add`/`git commit`/`commit message` 冲突；11 次工具调用中 **0 次 `git` 命令**；Batch 1 新增 `entities/alice-chen.md` 与 `MEMORY.md` 经宿主原子提交（`b5cc962`）+ `_index.md` 刷新（`cddd54e`）；Batch 2 彻底撤回硬锚点邮箱 `alice.old@acme.io` 并在更新页与最终回复说明撤回理由，经宿主校验通过并原子提交（`c3c34a8`）+ `_index.md` 刷新（`7beb17a`），最终 `git status` 干净。 |
| 编组 1：`product-journey-review`（macOS 真实打包产物剥离 `PATH` 验真 + Windows CI 边界） | Independent Gate 4 Reviewer (`da3c3b40-ff28-4f43-8bc9-802b6530e029`) | Round 2 (`2be8e2733`) | `pass` | macOS 本机真实打包含官方 arm64 `bin/node` + 编译产物 arm64 `git/bin/git`（`minos 15.0`、仅链 5 个系统库）的 `desktop-runtime-darwin-arm64.tar.gz`，实跑 `packaging/desktop/macos/distribution.py` `verify_archive(..., "15.0", None)` 通过（`found_node` + `found_git`）；解包后在 `PATH=""` 下实跑 `packaging/desktop/layout.mjs verify` 正例通过、删 `git/bin/git` 反例拒止，并在 `PATH=""` 与恶意 `GIT_CONFIG_GLOBAL` 下跑通 `MemoryDocuments`（`open` / `commitPendingChanges` / `syncMemoryIndex` / `rollbackBatch`）与 `copyCleanMemorySnapshot`。Windows 侧本地验真 MinGit SHA-256、PE 5 文件 DLL 闭包（3.67 MiB gzip）及打包单测；实机 Windows `git.exe` 与 `pwsh` 行为按 `design.md` 由 PR GitHub Actions Windows CI（`desktop-contracts`、`windows-candidate`、`desktop-candidate`）闭环。 |

## Findings 与修复闭环

- **F1 (`CRITICAL`, `CONFIRMED` → `closed`)**：`packages/personal-assistant/assets/skills/nano-memory/SKILL.md`（L3、L44、L82、L84）未同步更新，仍指示 Dreaming 通过 Bash 执行 `git add`/`git commit` 并在提交说明中写明理由，与 `consolidationPrompt` 冲突。已在 `2be8e2733` 同步修正 `nano-memory/SKILL.md` 及关联文案（`nanoassistant-docs/references/automation.md`、`dreaming-provenance.md`、`design.md`），经 Round 2 复审关闭。
- **F2 (`CRITICAL`, `CONFIRMED` → `closed`)**：Round 1 的 `real-llm-requests.jsonl` 仅记录 `request.system`（DSH 为 `undefined`）与 `lastMessage`，未落盘首轮 `messages[0]` 系统提示与 `messages[1]` 首轮用户提示。已更新采集脚本并在修复 F1 后重跑真实 LLM 2 批 E2E（注入真实 `skillRoots` 携带 `nano-memory/SKILL.md`），完整落盘首轮全量 `messages` 且修正 `gitToolCalls` 正则，经 Round 2 独立审查者直读原始日志关闭。
- **非阻塞建议（均 `closed`）**：`apps/node/src/solo-bridge.ts` 显式加 `-c core.autocrlf=false` 与仓内 `config --local core.autocrlf false`；`packages/dsh-integration/tests/dreaming-bash-runtime.test.ts` 新增 `selectDreamingShell('win32' | 'darwin' | 'linux')` 直接单测；macOS 打包实测脚本升级为真实打包/校验/解包 `desktop-runtime-darwin-arm64.tar.gz` 并跑通 `distribution.py verify_archive` 与 `layout.mjs verify` 正反用例。

## 本地验证证据

- `pnpm build` / `pnpm --filter @nano/dsh-integration --filter @nano/personal-assistant --filter @nano/node run build`：passed
- `pnpm exec vitest run packages/cli-runtime/tests/private-git-and-host-commit.test.ts packages/dsh-integration/tests/dreaming-bash-runtime.test.ts packages/dsh-integration/tests/dreaming-incomplete-runtime.test.ts apps/node/tests/node-windows-and-ready-fixes.test.ts`：26 passed (0 failed)
- 全量 9 份 DSH Dreaming / Memory / Proactivity Vitest 套件与 `packages/cli-runtime/tests/memory-documents.test.ts`：all passed（在 `030183769` 全跑，`2be8e2733` 补跑受影响套件）
- `pytest -q tests/unit/test_desktop_packaging.py`：22 passed；`ruff check` & `ruff format --check`：passed
- `pnpm exec tsx scripts/contract-inventory/index.ts --check`：0 unmapped / 0 missing / 0 publicExportErrors
- `python3 scripts/check_source_size.py --base origin/develop`：0 blocking
- `./scripts/docs-check`：passed（261 Markdown sources, 77 required routes）
- `python3 scripts/check_platform_parity.py --base-ref origin/develop`：passed（34 changed files verified）
- `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`：19 passed
- 真实产物与真实 LLM 证据目录：`/Users/czj/.gemini/antigravity/brain/31fe76a9-71ef-4917-a7b7-eba6fa3d448f/scratch/feat-1199-evidence/`（`macos-packaged-runtime-e2e.json`、`real-llm-requests.jsonl`、`real-llm-events.jsonl`、`real-llm-summary.json`）

## 收口

- **最终裁决**：`Approved`
- **未关闭问题**：无
- **关键旅程录屏**：不适用（后台记忆存储引擎、Dreaming 维护运行时与客户端安装包运行时层改造，无 Web/Desktop/iOS 可见 UI 变化）
