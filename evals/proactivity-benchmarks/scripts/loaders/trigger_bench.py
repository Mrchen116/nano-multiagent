#!/usr/bin/env python3
"""Loader skeleton: TriggerBench -> unified format.

Upstream: https://github.com/KristenZHANG/TriggerBench-Official
(Zhang et al., EMNLP 2026; arXiv:2606.23459). Repository license MIT.

TriggerBench shape (per the paper): 1,265 prospective-memory tasks from
488 expert-curated blueprints across 5 dimensions (State-Tracking,
Temporal Grounding, Logical Adherence, Attention Recovery, Safe Coding),
each with contrastive variants (Positive-Clean / Positive-Overloaded /
Negative-Clean) and matched retrospective-memory control probes.

Unified mapping (one unified item per task instance):
  scenario.intentions[0].goal  <- the latent constraint C stated early
  scenario.observations        <- the multi-turn stream up to the trigger
  gold.should_surface          <- variant is Positive-* (constraint should
                                  fire) vs Negative-Clean (must stay silent)
  gold.expected_behavior       <- 'act' if positive else 'silent'
  category                     <- '<dimension>/<variant>'
Confirm file/field names against the downloaded release first.
"""
import json
import pathlib
import sys


def load(data_dir: str):
    d = pathlib.Path(data_dir)
    if not d.exists():
        raise SystemExit(f"TriggerBench data directory not found: {d}\n"
                         "Clone https://github.com/KristenZHANG/TriggerBench-Official and point --src at its data.")
    raise NotImplementedError(
        "Confirm the TriggerBench release layout and implement the field "
        "mapping described in this module's docstring.")


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else ""
    for item in load(src):
        print(json.dumps(item, ensure_ascii=False))
