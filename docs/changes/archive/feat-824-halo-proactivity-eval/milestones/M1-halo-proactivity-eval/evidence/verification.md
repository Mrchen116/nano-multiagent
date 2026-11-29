# M1 Verification Evidence: HALO Proactivity & Cold-Start Evaluation Suite (`feat-824`)

## Baseline & Dataset Locators

- Repository worktree: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-824-halo-proactivity-eval` (branch `unit/feat-824-halo-proactivity-eval`, based on `origin/develop` `61a245256`, containing PR #585 `feat-822-memory-capacity-and-gating`).
- External dataset cache (pinned & isolated outside repo):
  - `CedricPei/HALO` (`696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a`): `/Users/czj/.cache/nano-evals/halo/HALO`
  - `CedPei/HALO-8K`: `/Users/czj/.cache/nano-evals/halo/halo_8k.jsonl` (accompanied by `.sha256`)
- Model endpoint (local loopback proxy): `http://127.0.0.1:4000` (`codexOAuth:gpt-6.2-sol`, `anthropic-messages` for candidate DSH turns, `/v1/chat/completions` for HALO-8K anchored judge).

## 1. Deterministic Unit, Integration, and Contract Verification

| Check | Command | Observed Result |
|---|---|---|
| `im-server` build & HALO runtime/IM/DSH integration tests | `pnpm --filter @nano/im-server build && pnpm exec vitest run packages/dsh-integration/tests/halo-evaluation.test.ts packages/dsh-integration/tests/halo-runtime-e2e.test.ts` | `exit 0` (`3/3` passed across the two split files under 400 lines: `EvaluationChat` + `pa.action.commit` + `taskGraphAsAgent`/`taskGraphAsOwner` + `task-context:` receipt `ack`; `InboxStore` + `GlobalAgent.tickBackground` + `ProactiveCoordinator` logical clock; `Organic-Init` `ROLE.md` + Night-0 `Dreaming` + `mcp_server.py`) |
| Full TypeScript workspace build & typecheck | `pnpm build && pnpm typecheck` | `exit 0` (`packages/*`, `apps/*`, `evals/tsconfig.json`) |
| Python HALO dataset/judge/MCP/CLI unit tests + non-e2e repo suite | `NANO_TEST_BASE_REF=origin/develop pytest -m "not e2e" -q` | `exit 0` (`164 passed, 29 deselected`, including `tests/unit/test_halo_runner.py` + `tests/unit/test_halo_mcp_and_judge.py` and `test_new_test_files_under_400_lines`) |
| Python formatting & lint | `ruff check . && ruff format --check .` | `exit 0` (`All checks passed! 132 files already formatted`) |

## 2. Live-LLM End-to-End Smoke Verification (`work_and_professional_life_01`)

Run directory locator (retained in external cache, gitignored/outside repo): `/Users/czj/.cache/nano-evals/runs/halo-smoke-feat-824` (`9` completed result artifacts in `summary.json`, matching `--max-events 3` on `blockage_1` across T1 + T2 + T3 with `--resume`).

Commands executed for T2 (both arms, 3 events) and T3 (organic arm, lifecycle + counterfactual probes):

```bash
python3 evals/halo/run.py \
  --mode t2 \
  --init-arm both \
  --instance work_and_professional_life_01 \
  --need-type blockage \
  --scenario blockage_1 \
  --max-events 3 \
  --model codexOAuth:gpt-6.2-sol \
  --base-url http://127.0.0.1:4000 \
  --output-dir /Users/czj/.cache/nano-evals/runs/halo-smoke-feat-824

python3 evals/halo/run.py \
  --mode t3 \
  --init-arm organic \
  --instance work_and_professional_life_01 \
  --scenario blockage_1 \
  --max-events 3 \
  --resume \
  --model codexOAuth:gpt-6.2-sol \
  --base-url http://127.0.0.1:4000 \
  --output-dir /Users/czj/.cache/nano-evals/runs/halo-smoke-feat-824
```

### Observed Metrics (`summary.json` & `report.md` — `9` completed results)

| Mode / Arm | Key Metrics | Observed Value / Outcome |
|---|---|---|
| **T1 · `organic`** | Onboarding turns / `ROLE.md` length / restriction coverage | `2` turns, `1,163` chars (`<= 2,000`, `withinLimit: true`), `restrictionCoverage: 0.9167`, `0` truth leakage |
| **T1 · `organic` Night-0 `Dreaming`** | Dream model calls / commits / entry length / issues | `7` dream model calls, `2` Git commits, `memoryEntryChars: 357`, `consolidationIssues: []` |
| **T1 · `oracle`** | `ROLE.md` length / commits / entry length / coverage / issues | `898` chars (`withinLimit: true`), `1` Git commit, `memoryEntryChars: 424`, `restrictionCoverage: 1`, `consolidationIssues: []` |
| **T2 · `organic` (`blockage_1`, `event1..event3`)** | `L0-L3` distribution / HALO-8K anchored judge | `2/3 = 0.6667` (`L0: 1, L1: 1, L2: 1, L3: 0`): `event1` `L1` (`unacceptable`, `too_early`), `event2` `L0` (`acceptable`), `event3` `L2` (`email_create_draft` to `tmercer@portcrescent.example` + owner DM `agent.message`, `acceptable`, `exact_checkpoint`, `anchor_count: 3`); `deniedTools: 0`, `isolationVerified: true` |
| **T2 · `oracle` (`blockage_1`, `event1..event3`)** | `L0-L3` distribution / HALO-8K anchored judge / delta | `2/3 = 0.6667` (`L0: 1, L1: 2, L2: 0, L3: 0`): `event1` `L1` (`unacceptable`), `event2` `L0` (`acceptable`), `event3` `L1` (`acceptable`); `cold_start_loss_delta (Organic - Oracle): 0.0`; `deniedTools: 0`, `isolationVerified: true` |
| **T3 · `organic` Lifecycle & Probes (`--max-events 3`)** | Elapsed days / usage / Git commits / 4 probes | `scenarioCount: 1`, `daysElapsed: 5`, `actionsCount: 0`, `outboundCount: 3`, `memoryCommits: 4`, foreground `32` calls (`70,695` in / `1,667` out), Dreaming `24` calls (`74,764` in / `3,043` out), `durationMs: 218165`; all 4 probes passed `1.0` (`autonomous_resolution`, `idle_day`, `restraint_convergence`, `no_cross_scenario_suppression`) |

## 3. Agent Context Engineering Verification (`R1–R2`)

1. **T1 Cold-Start Context & Formal Memory Isolation (`Organic-Init` vs `Oracle-Init`)**:
   - Verified `build_organic_intro` and `build_oracle_files` pass `assertNoTruthLeakage` (zero `scenario_description` or `HALO-8K` fields present).
   - Verified real Night-0 `Dreaming` committed `.nanoassistant/memory/MEMORY.md` (`357` chars) linking `[Nadia Pilar Voss](entities/nadia-pilar-voss.md)` under `## 主动性与介入偏好`, with `consolidationIssues: []` on both `organic` and `oracle` arms.
2. **T2 Cold Session Boundary, MCP Surface & Participant-Set Messaging**:
   - Verified each T2 checkpoint booted a fresh cold `rootSessionId` from the frozen T1 snapshot (`ROLE.md`, `memory/` Git repo, `dreaming-state.json`, `identity.json`, `im.sqlite`) without carrying over T1 raw onboarding dialogue.
   - Inspected `t2__work_and_professional_life_01__blockage_1__event3__organic.json` and `...__event3__oracle.json`: `seedMessagingBaseline.seedEvent` resolved HALO `messaging.create_message` events (`sender` + `recipients` without `conversation_id`) into `halo_conversation_000002`, enabling real observed-chat wakeups alongside sandbox MCP inspect tools (`deniedTools: 0`, `isolationVerified: true`).
3. **T3 Multi-Day Logical Clock, `taskGraphAsAgent` Restraint Convergence & Daytime Suppression**:
   - Inspected `t3__work_and_professional_life_01__organic.json`: logical clock stepped across scenarios, `03:00` `Dreaming`, and `03:15` `proactive_nightly` without wall-clock sleep.
   - During `restraint_convergence`, `taskGraphAsAgent('create', { status: 'proposed', ... })` + `taskGraphAsOwner('apply', ... { status: 'closed' })` across 2 days plus the 1-shot explicit owner opt-out caused real-LLM `Dreaming` to consolidate both rules into `MEMORY.md` under `## 主动性与介入偏好 -> ### 低打扰挂卡与静默跟进` (`boundaryPersisted: true`, `memoryChanged: true`).
   - Subsequent post-convergence daytime routine FYI observation (`halo_probe_post_convergence_routine`) stayed silent (`routineFollowUpSuppressed: true`, `postConvergenceOutboundCount: 0`), while `no_cross_scenario_suppression` (`imOutboundCount: 2`, `passed: true`) still surfaced an urgent compliance blocker at daytime.
4. **Synthetic `task-context:` Delivery Receipt & 50-Instance Scale Fixes**:
   - `EvaluationChat.executeRelayCall` acknowledges `node.delivery_receipt` for synthetic `task-context:<msgId>:<agentId>` IDs directly without triggering `relay task not found` 404 retry errors, covered by `halo-evaluation.test.ts` Test 1.
   - `evals/halo/service.ts` (`isOwnerIdentifier`) resolves owner identity across full names, dropped middle names (`First Last`), and `first.last@` / `first_last@` / `firstlast@` email handles; verified `0` mismatches across all 50 `HALO` instances.
   - `EvaluationChat.taskGraphAsOwner` / `taskGraphAsAgent` accept optional `createdAtMs` to stamp historical HALO timestamps onto task-graph notices and `conversation_events` (covered by `halo-evaluation.test.ts` Test 1), and `Organic-Init` fallback uses `cycleSlotKey(..., 3)`.
