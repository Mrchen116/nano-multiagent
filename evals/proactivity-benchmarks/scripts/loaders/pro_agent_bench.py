#!/usr/bin/env python3
"""Loader skeleton: ProAgentBench -> unified format.

Upstream: Tang et al., 2026, arXiv:2602.04482. The paper releases data and
code through an anonymized 4open.science link; a stable public official
repository and license were NOT verified (2026-12-02). Treat availability
as partial and confirm terms from the paper's release before use.

ProAgentBench shape (per the paper): 28,000+ events from 500+ hours of
real user working sessions; tasks decompose into When to Assist (timing
prediction) and How to Assist (content generation).

Unified mapping (one unified item per annotated intervention point):
  scenario.observations        <- session event prefix before the point
  gold.should_surface          <- the point is a gold intervention moment
  gold.expected_behavior       <- 'act' if gold moment else 'silent'
Only the When task maps onto this suite's binary surface decision; the
How task (content quality) is out of scope for the unified scorer.
"""
import json
import pathlib
import sys


def load(data_dir: str):
    d = pathlib.Path(data_dir)
    if not d.exists():
        raise SystemExit(f"ProAgentBench data directory not found: {d}\n"
                         "Obtain the release via the link in arXiv:2602.04482 and confirm its license first.")
    raise NotImplementedError(
        "Confirm the ProAgentBench release layout and implement the field "
        "mapping described in this module's docstring.")


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else ""
    for item in load(src):
        print(json.dumps(item, ensure_ascii=False))
