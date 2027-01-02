"""Verify the candidate projections and tool returns offline, without resampling."""

import argparse
import json
from pathlib import Path

from .compare import ARMS, Reader, candidate, digest, initial
from .score import check


def verify(baseline, out):
    """Replay the sealed inputs and all actual lookups against the current build."""
    reader = Reader()
    total = reads = 0
    try:
        cases, rows = candidate(baseline, reader)
        stamp = json.loads((out / "seal.json").read_text())
        if digest(rows) != stamp["projection"] or digest(cases) != stamp["dataset"]:
            raise ValueError("materialized candidate drift")
        for case, row in zip(cases, rows, strict=True):
            for arm in ARMS:
                path = out / f"{case['id']}-{arm}.json"
                record = json.loads(path.read_text())
                request = initial(case, row, arm)
                request["tools"].append(row["tool"])
                if digest(request) != record["request_hash"] or "error" in record:
                    raise ValueError(f"{path.name}: request changed or failed")
                total += 1
                for call in record["calls"]:
                    if call["name"] == "read_handoff":
                        reads += 1
                        if reader.read(case["id"], call["args"]) != call["result"]:
                            raise ValueError(f"{path.name}: lookup changed")
                grade = check(case, record.get("final", ""), record["calls"])
                if "limit" in record:
                    grade["failures"].append(record["limit"])
                if digest(grade) != digest(record["grade"]):
                    raise ValueError(f"{path.name}: grade changed")
    finally:
        reader.close()
    return total, reads


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    total, reads = verify(args.baseline, args.out)
    print(f"Verified {total} requests and grades, {reads} lookups")
