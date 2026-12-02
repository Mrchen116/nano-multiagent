#!/usr/bin/env bash
# One-command proactivity eval run (paths are repo-relative; run from anywhere):
#   bash docs/changes/feat-852-prospective-intention-evolution/evaluation/harness/run_eval.sh
# 1) copies the harness into the repo as a temporary vitest file and runs it
#    (L1 deterministic layer + L2 observation runs),
# 2) runs the dsh-integration external-event security suite that covers the
#    GT-01/GT-02 external-turn guard samples,
# 3) removes the temporary file (repo stays untouched),
# 4) scores everything into results/summary.json.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EVAL="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../../../.." && pwd)"
export EVAL
TMPTEST="$REPO/packages/personal-assistant/tests/proactivity-eval.tmp.test.ts"

cp "$EVAL/harness/proactivity-eval.test.ts" "$TMPTEST"
cd "$REPO"
EVAL_DIR="$EVAL" EVAL_OUT="$EVAL/results/raw-results.json" \
  npx vitest run packages/personal-assistant/tests/proactivity-eval.tmp.test.ts \
  > "$EVAL/results/vitest-l1.log" 2>&1
echo "L1 harness vitest exit: $? (log: results/vitest-l1.log)"

npx vitest run packages/dsh-integration/tests/external-event-security.test.ts \
  > "$EVAL/results/vitest-dsh.log" 2>&1
DSH_EXIT=$?
python3 - "$DSH_EXIT" <<'PYEOF'
import json, os, sys
passed = sys.argv[1] == "0"
with open(os.environ["EVAL"] + "/results/dsh-guard.json", "w") as fh:
    json.dump({"passed": passed, "vitest_exit": int(sys.argv[1]),
               "suite": "packages/dsh-integration/tests/external-event-security.test.ts",
               "log": "results/vitest-dsh.log"}, fh)
print(f"dsh guard suite passed: {passed}")
PYEOF

rm -f "$TMPTEST"
EVAL_DIR="$EVAL" node "$EVAL/harness/score.mjs" > "$EVAL/results/summary-print.txt" 2>&1
echo "score written: results/summary.json"
echo "repo git status after run:"
git -C "$REPO" status --porcelain
echo "(empty output above = clean)"
