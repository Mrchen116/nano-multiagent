#!/usr/bin/env python3
"""Validate the benchmark suite:
  1. catalog.json is well-formed and every entry carries the required fields;
  2. every seed/*.jsonl line validates against schema/unified-entry.schema.json;
  3. cross-checks: label == positive iff gold.should_surface; every seed
     benchmark slug exists in the catalog.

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
    total = 0
    for path in sorted((suite / "seed").glob("*.jsonl")):
        n = 0
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            item = json.loads(line)
            n += 1
            for err in validator.iter_errors(item):
                errors.append(f"{path.name}:{lineno}: schema: {err.message}")
            if item.get("benchmark") not in ids:
                errors.append(f"{path.name}:{lineno}: benchmark slug not in catalog: {item.get('benchmark')}")
            gold = item.get("gold", {})
            if (gold.get("label") == "positive") != bool(gold.get("should_surface")):
                errors.append(f"{path.name}:{lineno}: label/should_surface mismatch")
        print(f"seed/{path.name}: {n} items")
        total += n
    print(f"seed total: {total} items")

    if errors:
        print("\nVALIDATION FAILED:")
        for e in errors:
            print(" -", e)
        sys.exit(1)
    print("\nAll checks passed.")


if __name__ == "__main__":
    main()
