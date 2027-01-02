# Gate 2 Design Review — feat-1278-pa-product-events

## Round 1 (`d020f3ce2`)
- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` Design Mode)
- **Verdict**: `Changes Requested` (4 CRITICAL / 5 WARNING / 2 INFO)
- **Summary of Findings**:
  - `R1-C1` (CRITICAL): `## 五端对齐矩阵` missed the 5 canonical platform rows and valid `处置方式` values required by `scripts/docs_check.py`.
  - `R1-C2` (CRITICAL): `## 本次审查安排` and `## Runbook for Reviewer` omitted `product-journey-review` and pre-authorized controlled stubs instead of the real-model E2E evidence bar.
  - `R1-C3` (CRITICAL): Needed explicit `eligible_at` push + `retryObservations` `notified_version` guard, PA-busy/idle/recovery urgent wake state machine, piggyback wiring outside `InboxStore.notification()` cache + `ProactiveCoordinator` (`accepted && durable`) + `syncObservations()`, late-assigned task re-evaluation, and PA-own-node/revoked/degraded exclusions.
  - `R1-C4` (CRITICAL): Needed clean `<product-event-clues>` format (dropping host internals, disambiguating `computer_node_id` vs task `ref`, adding `local_time` + `owner_target`, exact tool args filtered by `toolAllowlist`, sample for `team.join_requests`, nightly/review silence deferral, and always-on PA system guidance).
  - `R1-W1`–`R1-W5` (WARNING): Pending applicant set fingerprint, disabled/stale/deleting agent & `wait.next_check_at` bounds, `schema.sql` DDL + `ON DELETE CASCADE` + PA deletion cleanup + server `ctx.now` + `tickLogicalClock()` default drain, `nanoassistant-docs` sync + concrete `ADDED` delta-spec, and `lifecycle.desired === 'enabled'` guard + multi-episode state table.

## Round 2 (`2b36f77d7`)
- **Reviewer**: Independent Gate 2 Design Reviewer (`delta` mode)
- **Verdict**: `Approved` (**0 CRITICAL / 0 WARNING**)
- **Closure Verification**: All 4 CRITICAL (`R1-C1`–`R1-C4`) and all 5 WARNING (`R1-W1`–`R1-W5`) findings verified closed; `python scripts/docs_check.py` passes with 0 errors on `feat-1278-pa-product-events`.
- **Non-Blocking Implementation Notes**:
  - `R2-R1`: Widen `<schedule-observation-sync>` guard in `packages/dsh-integration/src/index.ts` to `if (synced?.unread_conversations?.length || synced?.product_clues)`.
  - `R2-R2`: Keep `pa_product_signals` out of `getAuthInputTracker` triggers in `apps/im-server/src/personal-agent.ts`.
