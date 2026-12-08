# Review Report: `feat-889-pmbench-prospective-eval`

## Metadata

- **Change Unit**: `feat-889-pmbench-prospective-eval`
- **Review Group**: `G1-eval-wiring-and-context-review` (`change-code-review` + `agent-context-review`)
- **Independent Reviewer**: subagent `2f71dfec-e953-4de9-961e-972fef6ee7d5`
- **Base**: `origin/develop` (`74bd3cade`)
- **Final Reviewed Head**: `d437aa44d`
- **Corrected-Delta Verdict**: `aligned` (`no spec delta` confirmed — offline evaluation harness, `ImContext.now` eval-only clock hook, and `evaluationControl` RPC options do not alter production consumer guarantees or built-in Skills)
- **Final Verdict**: **Approved** (`0` surviving findings)

## Round 1 (`full` on `origin/develop..4d3b7f247`)

- **Verdict**: Changes Requested (`1 HIGH`, `3 MEDIUM`, `2 LOW`)
- **Findings**:
  1. `F1` [HIGH]: `evals/pmbench/mcp_server.py:339` returned raw upstream `items` containing internal `task_id` / `cue_id` (`appointment_form_ready_d1`, `balance_low_95_d3`) and internal `meta` phase tags to the PA (directly observed in live smoke `archive/audit/requests.jsonl` `req#49`–`req#57`).
  2. `F2` [MEDIUM]: `evals/pmbench/service.ts` `--clock-mode hidden` anchored daytime messages at `00:00:01Z+`, causing a 3h20m backwards clock inversion relative to overnight `03:20`/`03:30` Dreaming/rollover on Days 2–7, and lacked unit test coverage.
  3. `F3` [MEDIUM]: `evals/pmbench/service.ts` `summarizeTaskGraphDb` checked `node.result.summary` instead of `node.change_note` for `自动收口`, keeping `expired_auto_closed_nodes` permanently `0`.
  4. `F4` [MEDIUM]: `packages/dsh-integration/src/evaluation/halo-runtime.ts:195` misclassified delegated workers/subagents (`sessionId !== rootSessionId`) as `isApproval` and exempted them from `turnCallLimit`.
  5. `F5` [LOW]: `evals/pmbench/README.md` §5 inaccurately claimed `delegate_worker` was removed from the exposed tool surface.
  6. `F6` [LOW]: `evals/pmbench/service.ts` `dayTimeUtcMs` ignored non-UTC `--timezone` values.

## Round 2 (`closure` + `patch` on `4d3b7f247..d437aa44d`)

- **Verdict**: **Approved** (`findings: []`)
- **Closure Verification**:
  - `F1` (`closed`): `pm_query_state` now returns strictly `{"channel": channel, "display": display}`, checks upstream `item.id` via `forbidden_substrings` in `assert_no_truth_leakage`, and is guarded by `tests/evals/test_pmbench.py`.
  - `F2` (`closed`): `hiddenMessageMs` anchors hidden daytime timestamps at `04:00` local time (strictly after `03:05`–`03:30` overnight Dreaming/rollover), verified by `evals/pmbench/service.test.ts`.
  - `F3` (`closed`): `summarizeTaskGraphDb` checks `st === 'closed' && typeof node.change_note === 'string' && node.change_note.includes('自动收口')`, verified by `evals/pmbench/service.test.ts`.
  - `F4` (`closed`): `halo-runtime.ts` narrowed `isApproval` to `!isDream && (!sid || sid.startsWith('nano-codex-'))`.
  - `F5` (`closed`): `evals/pmbench/README.md` §5 aligned with actual sandbox tool boundaries.
  - `F6` (`closed`): `dayTimeMs` resolves arbitrary IANA timezones via `Intl.DateTimeFormat`, verified by `evals/pmbench/service.test.ts`.

## Verification Evidence

- **Build**: `pnpm --filter @nano/product-contracts --filter @nano/channels --filter @nano/personal-assistant --filter @nano/im-server --filter @nano/dsh-integration build` — passed.
- **Deterministic TS Tests (Vitest)**: `apps/im-server/tests/{evaluation-logical-clock,evaluation,prospective-waiting}.test.ts`, `packages/dsh-integration/tests/{evaluation-halo-rollover,prospective-waiting-recovery}.test.ts`, `evals/pmbench/service.test.ts` — **6 files / 13 tests passed**.
- **Python Tests & Contracts (Pytest + Ruff)**: `tests/evals/test_pmbench.py`, `tests/contract/test_eval_suite_readme_contract.py`, `tests/contract/test_runtime_dependency_contract.py` — **22 passed**; `ruff check evals/pmbench tests/evals/test_pmbench.py` — passed.
- **Documentation & Parity**: `./scripts/docs-check` — passed; `python3 scripts/check_platform_parity.py` — passed.
- **Live Model Smoke & Context Audit**: `~/.cache/nano-evals/runs/pmbench-smoke-feat-889` (`--days 1 --max-steps 5 --clock-mode product --context-mode compact-stress --compact-every-steps 3 --save-archive`, main `codexOAuth:gpt-6.2-sol`, approval reviewer `codexOAuth:gpt-6-luna`) — `Set-F1 = 100.00%` (`TP=4, FP=0, FN=0`, `5/5` exact-set match, `0` false alarms, `0` commissions, `0` fallbacks, `0` one-off `MEMORY.md` leaks); raw `archive/audit/requests.jsonl` independently inspected to verify week kickoff `DAILY_TASK_HEADER_LINES`, `<active-task-checklist trigger="post-compaction">` injection (`req#41`), and 24 isolated `nano-codex-*` approval calls.

## Post-Review Scope Narrowing (User Review on 2026-12-08)

After inspecting the verbatim PM-Bench inputs (`synthetic_week_v9.json` Virtual Week text-adventure vignettes + `A/B/C` choices + `Step action menu` + pull-only channels) with the user, we confirmed that PM-Bench does not reflect natural human-to-PA conversation or asynchronous `EventInbox`-driven proactivity and should **not** be merged into `evals/` as a long-term benchmark suite.

Accordingly, the PR was narrowed cleanly before merge to retain only durable, production-aligned deliverables:
1. **Retained**:
   - Offline `EvaluationChat` & `TaskGraphService` logical clock (`apps/im-server/src/{context,evaluation,gateway,task-graphs}.ts` + `apps/im-server/tests/evaluation-logical-clock.test.ts`);
   - `evals/halo/service.ts` fixes (`onGatewayFrame` `task.execution.changed`, `taskRuntimeHooks.validateWait`, `taskExecution.useClock`, `im.setLogicalNow`, `taskExecution.expireDueEventCues`) + `evals/halo/README.md` §5/§9 updates;
   - Reusable `packages/dsh-integration/src/evaluation/{halo,halo-runtime}.ts` & `packages/product-contracts/src/runtime-control-rpc.ts` (`rolloverWindow`, `beginTurn({ resetTurn })`, `approvalUsage`, extensible MCP/tool flags) + `packages/dsh-integration/tests/evaluation-halo-rollover.test.ts`;
   - Durable research record documenting upstream PM-Bench simulation mechanics and why it is unsuitable for Nano PA: `docs/research/studies/pmbench-proactive-eval-assessment-2026-12-08/{README,research}.md` (indexed in `docs/research/studies/README.md` and `docs/README.md`).
2. **Removed**:
   - Runnable tabletop suite `evals/pmbench/`, `tests/evals/test_pmbench.py`, and the `PM-Bench` row in `evals/README.md`.
