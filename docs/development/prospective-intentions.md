# Prospective Intentions

Design and implementation note for the prospective-intention engine on branch
`muse-dev`. This note ships with the code so future feature work can build on
the same concepts and invariants instead of re-deriving them.

## Why this exists

Before this change, every proactive mechanism in the node was either
time-based (Heartbeat file tasks, native Schedule wake-ups, the
ProactiveCoordinator quiet/nightly passes) or a steer on already-arrived
content (Inbox background awareness, task-graph waiting states forcing a
Schedule re-check). The system could not hold an **event-conditional future
commitment** — "when X happens, do Y" — as durable state.

The design follows two papers:

- *Prospective Memory for Proactive LLM Agents* (Pro-Memory): an intention
  stores a goal plus its evidence chain, never a pre-bound action; the
  concrete action is bound late, at trigger time (Cue-Guided Initiation);
  the lifecycle is consumed only by actions actually issued, so stale or
  duplicate firing (commission errors) is a first-class failure mode.
- *Proactive AI for Superintelligent Agents* (6A framework: Awareness,
  Anticipation, Agenda, Arbitration, Action, Adaptation): proactivity may
  widen the scope of what the agent watches and prepares, but must not widen
  its authority; agenda items surface with their reasons.

## What was implemented

### Intention store — `packages/personal-assistant/src/intentions.ts`

`IntentionStore` persists intentions in a dedicated SQLite file
(`intentions.sqlite3`, WAL + `synchronous=FULL`), following the repo's
persist-first-then-execute, reconcilable pattern (`writeTransaction`).

An intention record holds:

- `goal` — natural-language goal. There is deliberately **no action field**.
- `cue` — structured trigger condition (see Cue types below).
- `evidence` — references to the context in which the intention was formed.
- `repeat` — one-shot by default; repeating intentions must opt in.
- `expires_at` — optional expiry; expiry is evaluated **before** cue
  matching, so an expired intention never fires.
- `sourceSessionId` — the session that created the intention.

Three tables: `intentions`, `intention_firings` (the trigger evidence for
each firing), and `intention_log` (audit trail of every lifecycle
transition: created / ready / issued / retired / completed_repeat /
cancelled / expired).

Pure helpers live alongside the store: `parseIntentionCue` (validation — an
external-event cue must carry at least one filter, so an intention can never
match *every* event), `cueMatchesExternalEvent`, and `renderIntentionWake`.

### Engine — `packages/personal-assistant/src/intention-engine.ts`

`IntentionEngine` mirrors the shape of `ProactiveCoordinator` (per-agent
serial promise chains, injectable `binding` / `available` / `onError`, and a
`useClock()` logical-clock mode for tests and E2E).

Trigger paths — no new polling channel for events:

- **External events** are evaluated synchronously at ingest time, inside
  `GlobalAgent.ingestExternalEvent`, after de-duplication and **before** the
  `delivery_mode` split. A `silent_inbox` event can therefore fire an
  intention: the intention is an explicit prior commitment by the owner,
  which outranks the source's default delivery tier.
- **Time cues and expiry** are evaluated on the engine's 5-second tick
  (unref'd interval in production; folded into
  `LogicalClockController.tickNode` under a logical clock, on the same beat
  as Heartbeat / ProactiveCoordinator).
- **Surfacing retry**: when a root session transitions to idle, ready
  intentions are retried.

### Lifecycle

```
pending ──cue match──▶ ready ──wake accepted──▶ issued ──one-shot──▶ retired
   │                     │                        │
   │                     │                        └──repeat──▶ pending (cycles + 1)
   ├──▶ cancelled        ├──▶ cancelled           └──▶ cancelled
   └──▶ expired          └──▶ expired
```

Invariants:

- Only `pending` intentions can match a cue. `ready` / `issued` intentions
  never re-fire.
- A cue match only records firing evidence and moves the intention to
  `ready`. It executes nothing.
- Surfacing submits a `<prospective-intention>` wake via
  `session.submit(mode: 'followup', onlyIfIdle: true)`, reconciled with
  `session.lookup` first (crash-safe, no duplicate wakes). The intention
  moves to `issued` **only when the runtime accepts the submission**. If the
  session is busy, the intention stays `ready` and is retried on a later
  beat — a cue moment is durable, unlike a heartbeat boundary.
- `complete` accepts only `issued` intentions; an intention that never
  surfaced cannot be completed away.
- `expired` applies only to `pending` / `ready`; an already-surfaced
  intention is not revoked.

### The wake text

`renderIntentionWake` renders the goal, a "why now" summary of the firing
evidence, the formation-time evidence chain, and an explicit notice that the
wake **grants no permission**: the action is decided by the model in the
current context, and external sends and sensitive actions go through the
usual approval paths. All existing presence/approval rules (unattended
default-deny, independent review for PA outbound sends, approval routing)
apply unchanged. The engine adds no send channel of its own.

### Tool surface and guards

- A root-only `intentions` tool (global mode) with `create / list / cancel /
  complete / history / update` actions, registered next to `events` in
  `packages/dsh-integration/src/global-mode.ts`; the root prompt carries a
  "Prospective intentions" guidance section.
- Sub-agents and global work roles cannot use it (denylists in
  `packages/dsh-integration/src/capabilities.ts`, same treatment as
  `events`).
- **Intentions cannot be created or revised during an external-event
  turn** (guard reuses the `propose_event_source` pattern; error codes
  `intention_creation_forbidden_in_external_event_turn` and
  `intention_update_forbidden_in_external_event_turn`, enforced both at
  the approval layer and at execution time). External content must not be
  able to plant or rewrite future intentions for itself — proactivity
  authority comes from the principal, not from the environment.
- Wiring lives in `apps/node/src/main.ts`: store/engine construction,
  attach to `GlobalAgent`, logical-clock tick integration, busy guard,
  start/stop ordering, purge on agent deletion, close on shutdown.

### Tests

`packages/personal-assistant/tests/intentions.test.ts` (24 tests): store
lifecycle (one-shot retirement, repeat re-arm, cancel, expiry scope), cue
validation and matching, engine firing on external-event and time cues,
ready persistence and retry while busy, `session.lookup` reconciliation
after a crash, no surfacing while the runtime is unavailable, wake-text
rendering, and `GlobalAgent` integration (root-tool creation, sub-session
guard rejection, silent-inbox firing) — plus the feat-852 coverage listed
below. The dsh-integration scripted-LLM security suite
(`external-event-security.test.ts`) covers the approval position of
create/update in owner and external-event turns.

## Evolution (feat-852): revision, occurrence dedup, quiet-hours arbitration

The external proactivity evaluation set (53 L1 samples, kept outside the
repo) converted three semantic-layer gaps into deterministic behaviour:

- **Revision (`update` action).** Plans change after an intention is
  formed, so pending and ready intentions can be revised in place
  (goal / cue / expires_at / repeat / urgent). Revising a ready intention
  voids its unaccepted firing and re-arms it under the new cue; issued and
  terminal intentions refuse revision (`intention_not_updatable`, naming
  the current state). Every revision writes a before/after audit entry.
  `markIssued` revalidates that its firing still exists unaccepted, so a
  wake submission that was in flight during a revision cannot issue the
  intention under its old condition.
- **Occurrence dedup.** The same story reported again by another source
  (same normalized title, same occurred-at moment) must not refire an
  intention that already surfaced for that occurrence. The fingerprint
  (`normalizeOccurrenceTitle` + `occurrenceFingerprint`) is recorded in
  the `intention_occurrences` table inside the `markReady` transaction;
  duplicates are suppressed with a `duplicate_suppressed` audit entry and
  survive restarts. Known misses: reworded titles, ingest-defaulted
  timestamps, and cross-source timestamp-precision differences.
- **Quiet-hours arbitration + busy backoff.** All surfacing paths
  converge on `IntentionEngine.surface()`, which now applies two rules:
  during owner-local quiet hours (22:00–08:00, `isQuietHoursAt` shared
  with `ProactiveCoordinator`) only intentions the owner explicitly
  marked `urgent` are submitted — the rest stay ready (one
  `quiet_deferred` audit entry per firing) and surface after the window,
  unless they expire first (deferral never extends a deadline); and a
  busy rejection backs the next attempt off exponentially per intention
  (5 s base, 5 min cap, reset on acceptance) instead of retrying every
  tick. The `urgent` flag is only ever set from an explicit owner
  instruction via create/update — the engine never infers urgency.

## Paper ideas deliberately not implemented

- **Agenda generation.** Ready intentions *surface* with evidence (the
  Agenda step), but the system does not invent new intentions on its own.
  New intentions are created explicitly by the owner or the model in a
  normal turn. Per the survey, agenda-generative proactivity is the highest
  rung and the riskiest; it is also a safety boundary against
  environment-driven self-replication of intentions.
- **Task-graph and Schedule cues.** Only `external_event` and `time` cues
  exist. Task-graph and Schedule changes have no unified change-event
  funnel in the current event surface; adding one just for cues would mean
  a new polling loop. When those subsystems grow change notifications, the
  synchronous evaluation point used by `onExternalEvent` can be reused
  as-is.
- **A proactivity evaluation set in-repo.** The papers' symmetric
  treatment of false positives and misses informed the design
  (anti-duplicate firing, expiry-before-trigger). A PM-Bench-style
  evaluation set now exists outside the repo
  (`~/workspace/proactivity-eval/`, 53 deterministic L1 samples plus a
  semantic L2 layer); feat-852 converted its three mechanism-level gaps
  (revision, occurrence dedup, quiet hours) into L1 assertions, all
  passing. It is deliberately not shipped in-repo.

## Extension guide for future features

- **New cue source**: add a cue variant in `intentions.ts` (type +
  `parseIntentionCue` validation + matcher), then call the engine's
  synchronous evaluation from the source's single ingest point. Keep the
  rule that a cue must carry at least one discriminating filter.
- **New lifecycle state**: extend the state machine in the store, add the
  transition to `intention_log`, and add a store-level test before wiring
  engine behaviour.
- **Feature flag**: gating is currently "global mode only", mirroring the
  `events` tool. If a product-contracts feature flag is wanted later, it
  will also need config validation and client (iOS) codegen updates.
- **Agenda generation** (if ever attempted): generate *candidate*
  intentions in a `proposed`-like state that requires owner approval
  before becoming `pending`; never let an external-event turn create them
  (the existing guard already forbids this).

## Commits (on `muse-dev`, based on `develop` @ 99266df4)

1. `32bbb3c8` feat(personal-assistant): add prospective intention store and cue evaluation engine
2. `a01da725` feat(dsh-integration): register global-only intentions tool
3. `c638eb98` feat(node): wire intention engine into startup, logical clock, and lifecycle
4. `87a54f6b` test(personal-assistant): cover prospective intention lifecycle and surfacing
5. feat-852 (change unit `docs/changes/feat-852-prospective-intention-evolution/`):
   `437c13cc` feat(dsh-integration): intentions update action with F1-grade guards (M1);
   `c8036557` feat(personal-assistant): intention revision, occurrence dedup, quiet-hours arbitration (M1–M3)
