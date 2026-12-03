#!/usr/bin/env python3
"""Validate the benchmark suite:
  1. catalog.json is well-formed and every entry carries the required fields;
  2. every seed/*.jsonl and benchmarks/*/data.jsonl line validates against
     schema/unified-entry.schema.json;
  3. cross-checks: label == positive iff gold.should_surface; every bundled
     benchmark slug exists in the catalog; catalog `converted_items`, when
     present, equals the bundled data.jsonl line count.

Usage: python3 validate.py [--suite-dir DIR]
Exit code 0 iff everything passes.
"""
import argparse
import json
import pathlib
import sys

import jsonschema

HERE = pathlib.Path(__file__).resolve().parent
DEFAULT_SUITE = HERE.parent

REQUIRED_CATALOG_FIELDS = [
    "id", "name", "type", "mentioned_in", "source_paper", "task_type",
    "domain", "scale", "metrics", "official_url", "paper_url", "license",
    "availability", "inclusion", "verification",
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--suite-dir", default=str(DEFAULT_SUITE))
    args = ap.parse_args()
    suite = pathlib.Path(args.suite_dir)
    errors = []

    catalog = json.loads((suite / "catalog.json").read_text(encoding="utf-8"))
    ids = set()
    for entry in catalog["benchmarks"]:
        for field in REQUIRED_CATALOG_FIELDS:
            if field not in entry:
                errors.append(f"catalog entry {entry.get('id')}: missing field {field}")
        if entry["id"] in ids:
            errors.append(f"catalog: duplicate id {entry['id']}")
        ids.add(entry["id"])
        if entry["verification"] == "verified" and entry["id"] != "nano-proactivity-eval":
            if not entry["official_url"] and not entry["paper_url"]:
                errors.append(f"catalog entry {entry['id']}: marked verified but has no link")
    print(f"catalog.json: {len(ids)} benchmarks")

    schema = json.loads((suite / "schema/unified-entry.schema.json").read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema)

    def check_jsonl(path, label):
        n = 0
        # Iterate the file object (splits on \n only). Do NOT use
        # str.splitlines(): it also splits on \x0b/\x0c/\u2028/\u2029,
        # which legitimately occur inside JSON string values and would
        # corrupt otherwise valid JSONL lines.
        lines = path.open(encoding="utf-8")
        for lineno, line in enumerate(lines, 1):
            if not line.strip():
                continue
            item = json.loads(line)
            n += 1
            for err in validator.iter_errors(item):
                errors.append(f"{label}:{lineno}: schema: {err.message}")
            if item.get("benchmark") not in ids:
                errors.append(f"{label}:{lineno}: benchmark slug not in catalog: {item.get('benchmark')}")
            gold = item.get("gold", {})
            if (gold.get("label") == "positive") != bool(gold.get("should_surface")):
                errors.append(f"{label}:{lineno}: label/should_surface mismatch")
        print(f"{label}: {n} items")
        return n

    total = 0
    for path in sorted((suite / "seed").glob("*.jsonl")):
        total += check_jsonl(path, f"seed/{path.name}")
    print(f"seed total: {total} items")

    bench_total = 0
    bench_dir = suite / "benchmarks"
    if bench_dir.is_dir():
        by_id = {e["id"]: e for e in catalog["benchmarks"]}
        per_bench = {}
        # data.jsonl, or data-0001.jsonl, data-0002.jsonl, ... when a
        # benchmark's converted data is split into parts (see the
        # per-benchmark README assembly notes).
        for path in sorted(bench_dir.glob("*/data*.jsonl")):
            slug = path.parent.name
            n = check_jsonl(path, f"benchmarks/{slug}/{path.name}")
            bench_total += n
            per_bench[slug] = per_bench.get(slug, 0) + n
        for slug, n in sorted(per_bench.items()):
            entry = by_id.get(slug)
            if entry is not None and entry.get("converted_items") is not None:
                if entry["converted_items"] != n:
                    errors.append(
                        f"catalog entry {slug}: converted_items={entry['converted_items']} "
                        f"but bundled data files have {n} lines")
        print(f"benchmarks total: {bench_total} items")

    if errors:
        print("\nVALIDATION FAILED:")
        for e in errors:
            print(" -", e)
        sys.exit(1)
    print("\nAll checks passed.")


if __name__ == "__main__":
    main()
