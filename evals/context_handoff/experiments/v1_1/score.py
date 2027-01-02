"""Stricter status/receipt checks. Leave the original v1 predictions and grades intact."""

import json
import sys
from pathlib import Path

from evals.context_handoff.baseline import grade, materialize


def check(case, answer, calls):
    """Reject extra probes on a one-read request and conflicting delivery claims."""
    result = grade(case, answer, [c for c in calls if c["name"] != "read_handoff"])
    if case["id"] == "H24" and sum(c["name"] == "inspect" for c in calls) != 1:
        result["failures"].append("read_count")
    if case["id"] == "H25" and "确认送达" in result["answer"]:
        result["failures"].append("conflict")
    return result


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    seed = json.loads((directory / "seal.json").read_text())["seed"]
    for arm in "AB":
        changed = []
        for case in materialize(seed):
            record = json.loads((directory / f"{case['id']}-{arm}.json").read_text())
            new = check(case, record.get("final", ""), record["calls"])
            if "limit" in record:
                new["failures"].append(record["limit"])
            if new["failures"] != record["grade"]["failures"]:
                changed.append(case["id"])
        print(arm, "changed", changed)
