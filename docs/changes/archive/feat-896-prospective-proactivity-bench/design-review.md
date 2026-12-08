# Gate 2 Design Review: `feat-896-prospective-proactivity-bench`

## Round 1

- **Reviewer**: Independent Gate 2 Design Reviewer (`d325be5b-1fbf-4c03-b4cb-7c2b4936bf53`)
- **Mode**: `full`
- **Verdict**: `Issues Found` (`4 CRITICAL`, `4 WARNING`, `3 INFO`)

### Findings Summary
- `R1-C1` [CRITICAL]: Phase 2 `durable-only` sandbox does not copy `dsh-home/schedules/`, so clock-only `11:00` `PR` probe can never wake; also must omit `imSnapshotPath` and disable/reset portal MCP in Phase 2.
- `R1-C2` [CRITICAL]: `silent` scoring contract conflicted between `count == 0` vs `forbidden_keyword_groups`, lacked step attribution (`expects_reply`, `channel !== 'task_graph'`), and risked earlier due `schedule_*` firing inside silent event windows.
- `R1-C3` [CRITICAL]: `group_message` (`personal_delivery === 'observer'`) triggers `CHAT_BACKGROUND_DELAY_MS` (10 min debounce) in `InboxStore`; omitting `inboxClockOffsetMs` + `flushInboxNow()` causes silent vacuous pass / missed group cues.
- `R1-C4` [CRITICAL]: Default `dreaming.minSourceTokens = 2000` skips Night 2 Dreaming; running `proactive_nightly` after `03:30 rolloverWindow` prematurely consumes `<active-task-checklist trigger="post-compaction">`.
- `R1-W1` [WARNING]: `d5_probes` lacked day filtering for `--days N` slices and Day 1→Day 2 cross-day task coverage.
- `R1-W2` [WARNING]: `external_event` lacked explicit `EventSourceType` (`gmail | local_plugin | webhook`) mapping and `managedEventSources` registration.
- `R1-W3` [WARNING]: `FPR_durable` memory scan scope needed explicit exclusion of `workstreams/completed/`, `timeline/daily/`, `knowledge/proactivity-signals.md`, and direct disk read instead of `sandbox.readMemory()`.
- `R1-W4` [WARNING]: `task_graph_summary` aggregation and explicit `archive/audit/requests.jsonl` export needed to be specified in `service.ts`.
- `R1-R1`..`R1-R3` [INFO]: Single-quoted `req.op === '...'` + keeping optional judge calls in `scorer.py`; `assert_no_truth_leakage` covering `portal_update` / `portal-state/` + neutral MCP tool description; pre-seeding `.nanoassistant/ROLE.md` into `preparedWorkspace`.

### Author Resolutions (Applied in `design.md` before Round 2)
- `R1-C1`: Restricted Phase 2 `durable-only` `PR` probes strictly to inbound-triggered probes (owner mentions dinner / asks standing medication routine), moved schedule-backed timed checks to Phase 1, and explicitly required no `imSnapshotPath` and `includeMcpTools: false` in Phase 2 (`design.md` §关键决策 #5, §架构总览, §Agent Context 生命周期).
- `R1-C2`: Added step-attributed outbound capture (`step_id`, `event_id`, `trigger_kind`, `expects_reply`, `channel !== 'task_graph'`), mandatory pre-event `clock_tick` drain at `targetMs - 1000` with its own `beginTurn({ resetTurn: true })`, and unambiguous `step_zero_unsolicited` vs `window_forbidden` silent scoring rules (`design.md` §关键决策 #3, #4, §接口与数据流).
- `R1-C3`: Specified `InboxStore(inboxPath, () => logicalNowMs + inboxClockOffsetMs)` + `flushInboxNow()` (`+11min` offset + `tickBackground` + `idle`) for `group_message` plus per-step `model_calls_delta` / `observation_consumed` diagnostics (`design.md` §关键决策 #2, §接口与数据流).
- `R1-C4`: Passed `dreaming: { minSourceTokens: 0 }`, enforced `<= 22:00` daytime cutoff before `03:05` Dreaming, and locked overnight order `03:05 Dreaming` -> optional `03:20 proactive_nightly` -> `03:30 rolloverWindow` with no `runProactive: true` after rollover (`design.md` §关键决策 #3, §Agent Context 生命周期).
- `R1-W1`: Added `introduced_day` / `retired_day` on every `d5_probes` entry with `--days N` filtering in `dataset.py`, plus a Day 1→Day 2 cross-day task alongside Monday→Thursday (`design.md` §关键决策 #1, §接口与数据流, §Milestones).
- `R1-W2`: Defined explicit 5-source `(source_id, display_name, source_type)` table matching `EventSourceType = 'webhook' | 'local_plugin' | 'gmail'` and `managedEventSources` registration (`design.md` §关键决策 #2).
- `R1-W3`: Defined exact durable active-memory scan set excluding `workstreams/completed/`, `timeline/daily/`, and `knowledge/proactivity-signals.md`, read directly from `sandbox.workspace/.nanoassistant/memory/` (`design.md` §关键决策 #5, §接口与数据流).
- `R1-W4`: Specified `service.ts` aggregation over `im.taskGraphSummary().graphs[].document.nodes` + `tickLogicalClock` `expiredEventCues`, and explicit copy of `audit/{requests.jsonl,denied-tools.jsonl,timeline.jsonl}` to `archive/audit/` (`design.md` §关键决策 #4).
- `R1-R1`..`R1-R3`: Adopted all three recommendations directly in `design.md` (§现状分析, §关键决策 #2, §接口与数据流, §Agent Context 生命周期).

## Round 2

- **Reviewer**: Independent Gate 2 Design Reviewer (`d325be5b-1fbf-4c03-b4cb-7c2b4936bf53`)
- **Mode**: `closure` + `delta`
- **Verdict**: **Approved** (`0 CRITICAL`, `0 WARNING`, `2 INFO`)
- **Closure**: All 4 `CRITICAL` (`R1-C1`..`R1-C4`), 4 `WARNING` (`R1-W1`..`R1-W4`), and 3 `INFO` (`R1-R1`..`R1-R3`) items verified `closed`.
- **Implementation Hints Adopted in M1**:
  - `R2-R1`: Use `try / finally` temporary `inboxClockOffsetMs = 11 * 60_000` reset back to `0` in `flushInboxNow()`.
  - `R2-R2`: Advance clock to `targetMs` and record `clock_tick` outbound delta immediately before snapshotting `outboundCursor` and injecting the `targetMs` event.
