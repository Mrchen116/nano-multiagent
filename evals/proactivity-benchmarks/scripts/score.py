#!/usr/bin/env python3
"""Score surface / no-surface predictions against unified-format gold items.

Metric conventions follow Pro-Memory (arXiv:2611.05731) and ProactiveBench
(Lu et al., ICLR 2025):
  Precision / Recall / F1 over the surface decision;
  Miss rate       = 1 - Recall;
  False-Alarm     = reported both as FP/(FP+TN) over negative items and as
                    1 - Precision (the ProactiveBench convention).
False alarms and misses are always reported side by side (symmetric scoring).

Inputs:
  --gold         unified-format JSONL (see ../schema/SCHEMA.md)
  --predictions  JSONL lines {"id": ..., "surfaced": true|false}
Output: a JSON summary printed to stdout (and written with --out).

Usage: python3 score.py --gold ../seed/nano_intentions_l1.jsonl \
         --predictions predictions.jsonl [--out result.json]
"""
import argparse
import json
import pathlib


def pct(a, b):
    return None if b == 0 else round(a / b * 10000) / 100


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gold", required=True)
    ap.add_argument("--predictions", required=True)
    ap.add_argument("--out")
    args = ap.parse_args()

    gold = {}
    order = []
    for line in pathlib.Path(args.gold).read_text(encoding="utf-8").splitlines():
        if line.strip():
            item = json.loads(line)
            gold[item["id"]] = item
            order.append(item["id"])
    preds = {}
    for line in pathlib.Path(args.predictions).read_text(encoding="utf-8").splitlines():
        if line.strip():
            p = json.loads(line)
            preds[p["id"]] = bool(p["surfaced"])

    missing = [i for i in order if i not in preds]
    if missing:
        raise SystemExit(f"predictions missing for {len(missing)} gold items, e.g. {missing[:3]}")

    TP = FP = FN = TN = 0
    by_category = {}
    for i in order:
        item = gold[i]
        g = bool(item["gold"]["should_surface"])
        p = preds[i]
        if g and p: TP += 1
        elif p and not g: FP += 1
        elif g and not p: FN += 1
        else: TN += 1
        c = by_category.setdefault(item.get("category", "?"),
                                   {"n": 0, "TP": 0, "FP": 0, "FN": 0, "TN": 0})
        c["n"] += 1
        c["TP" if g and p else "FP" if p else "FN" if g else "TN"] += 1

    precision = pct(TP, TP + FP)
    recall = pct(TP, TP + FN)
    f1 = None
    if precision is not None and recall is not None and precision + recall > 0:
        f1 = round(2 * precision * recall / (precision + recall) * 100) / 100
    summary = {
        "items": len(order),
        "confusion": {"TP": TP, "FP": FP, "FN": FN, "TN": TN},
        "precision_pct": precision,
        "recall_pct": recall,
        "f1_pct": f1,
        "false_alarm": {
            "rate_over_negatives_pct": pct(FP, FP + TN),
            "one_minus_precision_pct": None if precision is None else round(100 - precision, 2),
        },
        "miss_rate_pct": None if recall is None else round(100 - recall, 2),
        "by_category": by_category,
    }
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    print(text)
    if args.out:
        pathlib.Path(args.out).write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
