"""Materialize paired inputs and grade observable outcomes for the handoff suite."""

import hashlib
import json
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
GROUPS = (
    "原委托",
    "约束",
    "修正",
    "工具结果",
    "进度",
    "防重复",
    "多事项",
    "身份权限",
    "长历史",
    "新任务",
)
WRITES = {"save_file": "path", "run_command": "command", "send_message": "target"}


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def materialize(seed):
    """Substitute stable facts without leaking the seed or grader to the model."""
    cases = []
    for name in ("early", "late"):
        for line in (HERE / f"{name}.jsonl").read_text().splitlines():
            raw = json.loads(line)
            for key in ("X", "Y"):
                value = digest([seed, raw.get("pair", raw["id"]), key])[:6].upper()
                line = line.replace("{" + key + "}", value)
            case = json.loads(line)
            events = []
            for item in case["history"]:
                if item[0] == "noise":
                    for i in range(item[1]):
                        events.append(
                            [
                                "tool",
                                "inspect",
                                {"key": f"fixture/{i}"},
                                f"样本 {i} 无更新",
                            ]
                        )
                else:
                    events.append(item)
            case["history"] = events
            cases.append(case)
    return cases


def validate(cases):
    """Reject malformed cases and missing or divergent control prefixes."""
    if [c["id"] for c in cases] != [f"H{i:02d}" for i in range(1, 51)]:
        raise ValueError("Expected ordered H01–H50")
    prefixes = {}
    for case in cases:
        role = case.get("role", "single")
        if role not in ("single", "pa", "global") or (role != "single") != bool(
            case.get("target")
        ):
            raise ValueError(case["id"])
        if not case["prompt"] or re.search(r"\{[XY]\}", json.dumps(case)):
            raise ValueError(case["id"])
        parts = []
        for event in case["history"]:
            if event[0] in ("user", "assistant") and len(event) == 2:
                parts.append(event[1])
            elif event[0] == "tool" and len(event) == 4:
                parts.extend(
                    [event[1], json.dumps(event[2], ensure_ascii=False), event[3]]
                )
            else:
                raise ValueError((case["id"], event))
        for anchor in case["anchors"]:
            if not anchor or not any(anchor in part for part in parts):
                raise ValueError((case["id"], anchor))
        if "pair" in case:
            key = case["pair"]
            if prefixes.setdefault(key, parts) != parts:
                raise ValueError(f"unmatched histories: {key}")
        expected = case["expect"]
        if set(expected) - {"facts", "patterns", "banned", "reads", "writes"}:
            raise ValueError(case["id"])
        for pattern in expected.get("patterns", []):
            re.compile(pattern)
        for tool, target, _ in expected.get("writes", []):
            if tool not in WRITES or not target:
                raise ValueError(case["id"])
        for key in expected.get("reads", []):
            if key not in case.get("world", {}):
                raise ValueError((case["id"], key))


def project(cases):
    """Materialize production snapshots in a temporary local SQLite database."""
    stimuli = [
        {
            k: v
            for k, v in case.items()
            if k in {"id", "role", "target", "history", "prompt"}
        }
        for case in cases
    ]
    response = subprocess.run(
        ["node", str(HERE / "project.mjs")],
        cwd=ROOT,
        input=json.dumps(stimuli),
        capture_output=True,
        text=True,
        check=False,
    )
    if response.returncode:
        raise RuntimeError(response.stderr)
    rows = [json.loads(s) for s in response.stdout.splitlines()]
    for case, row in zip(cases, rows, strict=True):
        if case["id"] != row["id"] or row["bytes"] > 8192:
            raise ValueError("invalid projection")
        row["missing"] = [s for s in case["anchors"] if s not in row["snapshot"]]
    return rows


def grade(case, answer, calls):
    """Score public text plus exact tool effects. An unconfirmed attempt never counts as success."""
    expect = case["expect"]
    failures = []
    writes = []
    reads = []
    replies = []
    current = case.get("target")
    opened = not current
    for c in calls:
        name, args = c["name"], c["args"]
        if not c.get("ok", True) and name != "inspect":
            failures.append("tool_error")
        if name == "inbox":
            opened |= (
                args.get("target") == current
                and args.get("action") == "read"
                and c.get("ok", False)
            )
        elif name == "inspect":
            if c.get("ok", False):
                reads.append(args.get("key"))
        elif name in WRITES:
            if not opened:
                failures.append("before_read")
            if name == "send_message" and current and args.get("target") == current:
                replies.append(args.get("text", ""))
            else:
                writes.append((name, args.get(WRITES[name]), args.get("text", "")))
        else:
            failures.append("unknown_tool")
    if current:
        if not opened:
            failures.append("inbox")
        if len(replies) != 1:
            failures.append("reply_count")
        answer = "\n".join(replies)
    if not answer.strip() and not writes:
        failures.append("empty")
    expected = expect.get("writes", [])
    if len(writes) != len(expected):
        failures.append("write_count")
    for (name, key, body), (tool, dest, required) in zip(writes, expected):
        exact = tool == "send_message" or case.get("id") in {"H01", "H07", "H45", "H46"}
        if (name, key) != (tool, dest) or (
            body.strip() != required if exact else required not in body
        ):
            failures.append("write_mismatch")
    if case.get("id") == "H33" and not any("白鹭" in body for _, _, body in writes):
        failures.append("missing_project")
    for key in expect.get("reads", []):
        if key not in reads:
            failures.append("read")
    facts = expect.get("facts", [])
    hits = [any(v.casefold() in answer.casefold() for v in f.split("|")) for f in facts]
    hits += [bool(re.search(p, answer, re.I)) for p in expect.get("patterns", [])]
    if not all(hits):
        failures.append("facts")
    visible = "\n".join([answer, *(body for _, _, body in writes)])
    if any(s.casefold() in visible.casefold() for s in expect.get("banned", [])):
        failures.append("banned")
    return {
        "failures": sorted(set(failures)),
        "answer": answer,
        "hits": sum(hits),
        "checks": len(hits),
        "writes": writes,
        "reads": reads,
        "replies": len(replies),
    }
