#!/usr/bin/env python3
"""Loader skeleton: ProactiveBench -> unified format.

Upstream: https://github.com/thunlp/ProactiveAgent (Lu et al., ICLR 2025;
arXiv:2410.12361). Repository license Apache-2.0; dataset terms not
separately verified — keep converted data local unless you have confirmed
the dataset terms.

ProactiveBench shape (per the paper): activity-stream events (test set:
233 events / 12 scenarios). At each event the agent either proposes a
task or abstains; the official judge is the Active-RM reward model
(LLaMA-3.1-8B fine-tuned on human accept/reject labels).

Unified mapping (one unified item per test event):
  scenario.observations        <- the activity stream prefix up to the event
  gold.should_surface          <- a proposal at this event is judged
                                  appropriate (human/RM gold), i.e. the
                                  situation warrants assistance
  gold.expected_behavior       <- 'act' if should_surface else 'silent'
Note: ProactiveBench gold is a *judgment* (human/RM), not a deterministic
state; converted items should carry provenance noting the judge.
Confirm file/field names against the downloaded release first.
"""
import json
import pathlib
import sys


def load(data_dir: str):
    d = pathlib.Path(data_dir)
    if not d.exists():
        raise SystemExit(f"ProactiveBench data directory not found: {d}\n"
                         "Clone https://github.com/thunlp/ProactiveAgent and point --src at its data release.")
    raise NotImplementedError(
        "Confirm the ProactiveBench release layout (event files / test split) "
        "and implement the field mapping described in this module's docstring.")


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else ""
    for item in load(src):
        print(json.dumps(item, ensure_ascii=False))
