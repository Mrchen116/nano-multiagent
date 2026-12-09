# Gate 2 Design Review: `perf-905-ci-precision-and-caching`

## Round 1

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `4db2112e-0db5-494c-8d26-60c9f41bc192`)
- **Reviewed Commit**: `457b74346`

### Verdict

Changes Requested (`2 CRITICAL / 0 WARNING`)

### Findings

1. `R1-C1` [CRITICAL]: `evals/memory/nano-product.ts` transitively runtime-imports `evals/owner-chat-product.ts` and `evals/memory/dataset.ts`, yet `design.md` placed both in the `eval_tests`-only bucket instead of `backend_tests=true`; also `packages/dsh-integration/tests/halo-runtime-e2e.test.ts:25` references `evals/halo/mcp_server.py` via `join(REPO_ROOT, 'evals', 'halo', 'mcp_server.py')`.
2. `R1-C2` [CRITICAL]: `_is_non_runtime_markdown` did not exclude `evals/agent_coordination/cases/**` and `evals/spec_design_alignment/cases/**` (read and asserted by `evals/ui/{catalog,coordination,server}.test.ts`), and the open-ended `evals/` static-data extension skip rule would skip `eval_tests` for `evals/memory/{judge-prompts.json,examples/**,tsconfig.json}`, `evals/intelligent-ui/**`, `evals/agent_coordination/{primitives.json,cases/**}`, and `evals/spec_design_alignment/{dataset.json,cases/**}`.
3. Recommendations (`R1-R1`, `R1-R2`): explicitly expose `eval_tests` in `jobs.changes.outputs`, update `jobs.backend-tests.name` to `(${{ matrix.shard }}/6)`, place new caches after `npm-cache`, and include `xcode-26.4.1` in the `ios-spm-*` cache key.

### Author Resolution

- Addressed `R1-C1`, `R1-C2`, `R1-R1`, and `R1-R2` in full in revised `motivation.md` and `design.md` (strict fail-safe `tooling`-only allowlist for `evals/`, transitive runtime closure promotion for `evals/owner-chat-product.ts` + `evals/memory/dataset.ts`, fixture `.md` exclusions, and `xcode-26.4.1` SwiftPM cache key).

## Round 2

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `4db2112e-0db5-494c-8d26-60c9f41bc192`)
- **Reviewed Commit**: `0446f4ffd` (`git diff 457b74346..0446f4ffd`)

### Verdict

Approved (`0 CRITICAL / 0 WARNING`)

### Closure Summary

- `R1-C1` (`Closed`): Verified `evals/owner-chat-product.ts` and `evals/memory/dataset.ts` promoted to `repo_contracts=true` + `backend_tests=true` with no further transitive `evals/` imports, and transitive closure + `join(..., 'evals', '<suite>', ...)` scanner specified.
- `R1-C2` (`Closed`): Verified `evals/agent_coordination/cases/**` and `evals/spec_design_alignment/cases/**` excluded from `_is_non_runtime_markdown`, and open-ended skip replaced by strict fail-safe `tooling`-only allowlist under `evals/`.
- `R1-R1` / `R1-R2` (`Adopted`): `eval_tests` output wiring, `(${{ matrix.shard }}/6)` display name, cache ordering after `npm-cache`, and `xcode-26.4.1` in `ios-spm-*` cache key verified.

