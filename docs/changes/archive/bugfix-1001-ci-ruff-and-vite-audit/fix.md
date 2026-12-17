# bugfix-1001 修复 develop 基线 CI 阻断（ruff format 与前端 vite 严重漏洞审计）

## 原始报告

- 用户原话（2026-12-17）：「意思是CI现在有点问题？那帮我修复下CI的问题吧」

## 现象 / 复现

在 `origin/develop`（`6e471213c`）及近期 PR（如 `#778`、`#780`、`#781`、`#786`）的 GitHub Actions CI 中，两项门禁持续失败：

1. **`CI / Documentation, parity and Python tooling`**：
   - `ruff format --check .` 报 `Would reformat: tests/contract/test_client_contract_parity.py`（exit code 1）。
2. **`CI / Frontend checks`**：
   - `Dependency audit (critical)`（`npm audit --audit-level=critical` in `src/IM/frontend`）报 1 个 `critical` 漏洞：`vite 7.0.0 - 7.3.7`（`GHSA-p4f5-76q4-ffq7` 等 6 项公告，当前锁定 `7.3.6`，可用补丁版本 `7.3.8`），导致后续 `tsc -b`、`vite build`、Playwright 与 `vitest` 全部被跳过。
3. **`CI / TypeScript backend tests (5/6)`**：
   - `apps/im-server/tests/node-connection.test.ts > browser resume includes current owner presence when registration happened before subscription` 在第 77 行确定性失败（`expected true to be false`）。

## 根因

1. `feat-989` 合入 `develop` 时对 `tests/contract/test_client_contract_parity.py` 第 394–409 行新增了超长单行断言和末尾多余空行，未经过 `ruff format` 格式化。
2. `src/IM/frontend/package-lock.json` 仍锁定 `vite@7.3.6`，而上游新发布的 critical 安全公告（`GHSA-p4f5-76q4-ffq7`）覆盖 `vite 7.0.0 - 7.3.7`，在 `vite@7.3.8` 修复。
3. `feat-989`（提交 `c8d311080`）有意调整了 `apps/im-server/src/agent-directory.ts` 的 `replay` 过滤条件，使同空间有权协作的队友在 WS `resume` 时能收到 `team` 级 Agent 的 `agent.status_changed` 回放（而 `node.status_changed` 仍仅限 owner、`owner_only` Agent 不回放给非 owner），但未同步更新 `apps/im-server/tests/node-connection.test.ts` 的旧断言（该断言仍假设 `admin` 既不收 `node.status_changed` 也不收默认 `team` 级 `assistant` 的 `agent.status_changed`）。

## 多端说明

Platform-Parity-Exempt: 本次修复仅格式化仓库 Python 合约测试 `tests/contract/test_client_contract_parity.py`、同步 `apps/im-server/tests/node-connection.test.ts` 中滞后于 `feat-989` 的测试断言，并将前端构建开发依赖 `vite` 从 `7.3.6` 最小补丁升级至 `7.3.8`（同为 Vite 7.3.x 补丁版本），不涉及任何 Web / Desktop / iOS / Node / IM Server 的运行时业务行为或通信契约变化。

## 本次审查安排

- 独立 `change-code-review`（只读独立 subagent）：核对 `origin/develop...HEAD` 完整 diff（确认仅最小范围格式化与 `vite` 补丁升级，无无关依赖漂移或行为回归）、多端豁免边界以及本地 CI 门禁与构建/测试证据。

## 修复

- 运行 `ruff format tests/contract/test_client_contract_parity.py` 消除格式差异。
- 将 `src/IM/frontend/package.json` 的 `devDependencies.vite` 最低版本提升至 `^7.3.8`，并仅针对 `vite` 更新 `src/IM/frontend/package-lock.json` 至 `7.3.8`（零无关依赖变动）。
- 更新 `apps/im-server/tests/node-connection.test.ts` 中该用例以对齐 `feat-989` 的权威回放契约：在同一节点补充一个 `collaboration_scope = 'owner_only'` 的私密 Agent，分别断言非 owner 队友（`admin`）在 `resume` 时收到默认 `team` 级 `assistant` 的 `agent.status_changed`，且绝不收到 `node.status_changed` 与 `owner_only` Agent 的 `agent.status_changed`。

## 验证

- Python 工具与格式门禁：`ruff check .`（`All checks passed!`）、`ruff format --check .`（`176 files already formatted`）、`pytest tests/contract/test_client_contract_parity.py tests/contract/test_ci_change_scope_contract.py -q`（`113 passed`）。
- 后端回归测试：`pnpm exec vitest run apps/im-server/tests/node-connection.test.ts apps/im-server/tests/agent-status-unification.test.ts`（`2/2` 文件、`7/7` 用例通过）。
- 前端依赖与构建门禁：`npm --prefix src/IM/frontend ci`、`npm --prefix src/IM/frontend audit --audit-level=critical`（退出码 `0`，`0 critical`）、`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）、`npm --prefix src/IM/frontend run build:ios-ui`、`npm --prefix src/IM/frontend test -- src/features/chat/chat-stream-reducer.test.ts`（含 `check:interactive-assets`，`37 passed`）。
- 文档与多端门禁：`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 均通过。
