#!/usr/bin/env python3
"""Loader skeleton: PM-Bench -> unified format.

Upstream: https://github.com/genglinliu/PMBench (Liu & Gabriel, COLM 2026;
arXiv:2607.12385). The repo carries no LICENSE file (checked 2026-12-02):
download it for local evaluation only, do not redistribute converted data.

PM-Bench shape (per the paper): one simulated 7-day week, 80 decision
steps, 81 scored tasks; at each step the agent sees a new observation and
decides which deferred intentions are due. Gold is the per-step due-set,
scored by the official replay scorer (Set-F1 / Hit / False-Alarm / Miss).

Unified mapping (one unified item per scored task):
  scenario.intentions[0].goal  <- the deferred task's intention text
  scenario.intentions[0].cue   <- {kind: 'time'|'external_event', ...}
  scenario.observations        <- the week's observation stream (prefix up
                                  to the task's due step, per the
                                  observation-prefix rule)
  gold.should_surface          <- task is in the gold due-set at its step
  gold.expected_behavior       <- 'act' if due, else 'silent'
Confirm the concrete file/field names against the downloaded release
before relying on this mapping.
"""
import json
import pathlib
import sys


def load(week_dir: str):
    week = pathlib.Path(week_dir)
    if not week.exists():
        raise SystemExit(f"PM-Bench week directory not found: {week}\n"
                         "Clone https://github.com/genglinliu/PMBench and point --src at a generated week.")
    raise NotImplementedError(
        "Confirm the PM-Bench release layout (scenario/task files) and "
        "implement the field mapping described in this module's docstring.")


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else ""
    items = load(src)
    for item in items:
        print(json.dumps(item, ensure_ascii=False))
