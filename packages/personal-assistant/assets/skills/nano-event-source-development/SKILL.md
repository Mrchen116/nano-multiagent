---
name: nano-event-source-development
description: "Use when writing, testing, proposing, or debugging a custom node-hosted local event source listener script from an external product SDK or local API for a Global Agent."
---

# Custom Node-Hosted Local Event Sources

Use this guide when the owner asks you to build a proactive event listener for an external product, device SDK, or local API that is not built into Nano.

## 1. Architecture & Responsibility Boundary

- Your listener runs as a **supervised child process** managed by the Nano node (`shell: false`, isolated from the Agent runtime).
- **Your script owns domain filtering, source-side deduplication, and delivery classification**:
  - Ignore noise completely (do not print anything to `stdout`).
  - Print `delivery: "silent_inbox"` for routine updates that should be recorded quietly in the event inbox (consumed on demand via the `events` tool when the owner asks, or via a dedicated `schedule` job you create if the owner wants a periodic digest).
  - Print `delivery: "immediate_wake"` only for urgent, explicitly watched, or script-aggregated changes that deserve an immediate wake.
- The Nano node handles process supervision, restart recovery, backoff, idempotent ingestion, and security boundaries.

## 2. Where to Put Script & State

- Save your listener script inside your workspace, e.g. `./event-plugins/<name>.py` or `./event-plugins/<name>.mjs`.
- Read persistent state/cursors from the environment variable `NANO_EVENT_STATE_DIR` (create files atomically inside it so restarts resume from the last cursor instead of replaying old events).
- Also available at runtime: `NANO_EVENT_SOURCE_ID` and `NANO_AGENT_ID`.
- Log diagnostic/debug lines ONLY to `stderr`. Reserve `stdout` exclusively for single-line JSON messages (max 64 KiB per line).

## 3. NDJSON `stdout` Protocol

Print one compact JSON object per line, flushed immediately (`flush=True` in Python):

- **Emit an event**:
  ```json
  {"type":"event","external_event_id":"sdk-evt-1042","delivery":"immediate_wake","title":"Front door left open > 3 min","summary":"SmartLock reported unlocked state persisted for 180s","payload":{"device":"front_door","seconds":180},"occurred_at":"2026-12-01T10:15:00Z"}
  ```
- **Optional heartbeat** (refreshes `last_activity_at` during long quiet periods):
  ```json
  {"type":"heartbeat"}
  ```
- **Report recoverable upstream error** (surfaces in IM status without crashing):
  ```json
  {"type":"error","code":"upstream_unreachable","message":"Local bridge timed out; retrying"}
  ```

Always use a **stable, deterministic `external_event_id`** from the upstream SDK/record so retries and restarts deduplicate cleanly.

## 4. Dry-Run Verification Before Proposing

Before calling `propose_event_source`, run a bounded local dry-run of your script (for example with a `--dry-run` or `--once` flag or against a sample payload) and verify:
1. Syntax and SDK imports succeed with the exact interpreter (`command` + `args`) you will propose.
2. `stdout` emits valid NDJSON matching the schema above and nothing else (no stray `print()` logs on `stdout`).
3. Clean exit on `SIGTERM` without leaving zombie child processes.

## 5. Proposing Activation & Diagnosing Issues

1. Call `propose_event_source` with:
   - `action: "create"`
   - `request_key`: stable idempotency key for this proposal
   - `source_message_id`: the owner's original message ID requesting this listener
   - `draft`: `{ source_type: "local_plugin", display_name: "...", local_plugin: { command: "python3", args: ["./event-plugins/<name>.py"], cwd: "<workspace>" }, summary_note: "..." }`
2. Wait for the owner to confirm on the private chat card — nothing runs until the owner clicks confirm.
3. After activation (or if the owner reports missing events), call `events({ action: "sources" })` to inspect read-only runtime status, `last_activity_at`, and sanitized `error_code`/`error_message`, then fix any script defect directly.
