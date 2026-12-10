# Baseline Falsification Evidence (`feat-920`)

> Purpose: Prove that `apps/im-server/tests/messaging-model-invariants.test.ts` + `apps/im-server/tests/messaging-model-oracle.ts` catch real historical/audited regressions and shrink them to minimal counterexamples (not tautological tests).

## Experiment Setup
- **Command**: `FC_SEED=20261210 FC_NUM_RUNS=30 pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts`
- **Baseline (unmutated `refactor-919` HEAD)**: PASS (`2/2` tests, 100-run stress check PASS in `2.42s`).
- **Protocol**: Apply one isolated single-point mutation at a time, run the exact model test command, capture the failure + `fast-check` shrunk counterexample, then immediately restore the source file and verify `git diff --stat apps/im-server/src/` is empty.

## Mutation Results

| # | Mutated Target | Simulated Defect Class | Violated Invariant | `fast-check` Shrunk Counterexample | Observed Failure |
|---|---|---|---|---|---|
| 1 | `apps/im-server/src/chat-streaming.ts` (`message_completed` skips `ports.groupReply`) | Single-Thread agent-to-agent DM silent relay drop | **I1** (Relay Completeness) | `[StreamST(c_dm_pa_st)]` (failed run #2, shrunk 1 time) | `AssertionError: I1 missing relay for ... -> pa: expected 0 to be greater than or equal to 1` |
| 2 | `apps/im-server/src/schema.sql` (`personal_observation_event` drops `AND NEW.delivery_status != 'running'`) | Streaming `turn_start` empty placeholder poisons PA observation inbox | **I2** (No `running` Poisoning) | `[StreamST(c_obs)]` (failed run #1, shrunk 1 time) | `AssertionError: I2 running observation poisoning: expected { n: 1 } to deeply equal { n: +0 }` |
| 3 | `apps/im-server/src/messaging.ts` (`relayEligible` bypasses `canDeliverRelayToNode` while `gateway.ts:send` keeps it) | `RelayDelivery.drain` vs `Gateway.send` eligibility drift wedges node delivery queue | **I3** (Queue Liveness / No HOL Wedge) | `[SwitchScope(pa->owner_only)]` (failed run #3, shrunk 2 times) | `AssertionError: I3 HOL drain wedge: expected 'queued' to be 'sent'` |

## Restoration Verification
- After all 3 mutations completed, all mutated files were restored immediately; `git diff --stat apps/im-server/src/` returned empty and `apps/im-server/tests/messaging-model-invariants.test.ts` returned green.
