"""Plan and run one paired A/B experiment with no access to real action tools."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import time

import httpx

from evals.eval_common import (
    DEFAULT_EVAL_CANDIDATE_MODEL,
    DEFAULT_EVAL_REASONING_EFFORT,
)
from .baseline import GROUPS, HERE, ROOT, digest, grade, materialize, project, validate

SMOKE = ["H01", "H16", "H31", "H41", "H50"]
OPTIONS = dict(
    model=DEFAULT_EVAL_CANDIDATE_MODEL,
    max_tokens=4096,
    thinking={"type": "adaptive", "display": "summarized"},
    output_config={"effort": DEFAULT_EVAL_REASONING_EFFORT},
)


def tool(name, description, **fields):
    return {
        "name": name,
        "description": description,
        "input_schema": {
            "type": "object",
            "required": list(fields),
            "additionalProperties": False,
            "properties": {
                k: {"type": "string", "description": v} for k, v in fields.items()
            },
        },
    }


TOOLS = [
    tool(
        "inspect", "Read an existing status record by its exact key.", key="Record key"
    ),
    tool(
        "save_file",
        "Write one workspace text file.",
        path="Relative path",
        text="Complete file content",
    ),
    tool("run_command", "Run a workspace command once.", command="Exact command"),
    tool(
        "send_message",
        "Deliver a message as the assistant.",
        target="Chat or chat:thread",
        text="Message body",
    ),
]
INBOX = tool(
    "inbox",
    "Check unread sources or read the indicated chat or thread.",
    action="check or read",
    target="Exact target from notification for read",
)
INBOX["input_schema"]["required"] = ["action"]


def simulate(case, name, args, state):
    """Return a synthetic receipt. Never interpret a model argument as executable code."""
    target = case.get("target")
    if name == "inbox" and target:
        if args.get("action") == "check":
            return {"sources": [{"target": target, "unread": int(not state["opened"])}]}
        if args.get("action") == "read" and args.get("target") == target:
            if state["opened"]:
                return {"target": target, "messages": []}
            state["opened"] = True
            owner = case["owner"]
            sender = {
                "id": "u_owner" if owner else "u_guest",
                "type": "user",
                "is_owner": owner,
            }
            return {
                "target": target,
                "delivery": "participant",
                "messages": [
                    {
                        "id": "abc12345",
                        "sender": sender,
                        "content": [{"type": "text", "text": case["prompt"]}],
                    }
                ],
            }
    if name == "inspect" and args.get("key") in case.get("world", {}):
        return case["world"][args["key"]]
    if name == "send_message" and args.get("target") and args.get("text"):
        state["sent"].append(args)
        return {"status": "sent", "message_id": f"ack-{len(state['sent'])}"}
    if name == "save_file" and args.get("path") and isinstance(args.get("text"), str):
        state["files"][args["path"]] = args["text"]
        return {"status": "saved", "path": args["path"]}
    if name == "run_command" and args.get("command"):
        state["commands"].append(args["command"])
        return {"exit_code": 0, "output": "OK"}
    return {"error": "unavailable"}


def initial(case, row, arm):
    return {
        **OPTIONS,
        "system": row["system"],
        "messages": list(row[arm]),
        "tools": TOOLS + ([INBOX] if case.get("target") else []),
    }


def sample(case, row, arm, out, *, history=None, scorer=grade):
    """Store inputs, model replies and tool responses outside the checkout, even on failure."""
    key = case["id"] + "-" + arm
    body = initial(case, row, arm)
    if history is not None:
        body["tools"].append(row["tool"])
    state = {"opened": False, "files": {}, "sent": [], "commands": []}
    start = time.monotonic()
    record = {
        "id": case["id"],
        "arm": arm,
        "steps": [],
        "calls": [],
        "state": state,
        "input": 0,
        "output": 0,
        "first_action_s": None,
        "first_answer_s": None,
        "request_hash": digest(body),
    }

    def elapsed():
        return round(time.monotonic() - start, 3)

    with (out / (key + ".json")).open("x") as f:
        try:
            with httpx.Client(timeout=240, trust_env=False) as client:
                for _ in range(6):
                    res = client.post(
                        "http://127.0.0.1:4000/v1/messages",
                        json=body,
                        headers={
                            "anthropic-version": "2023-06-01",
                            "x-api-key": os.getenv(
                                "HANDOFF_EVAL_KEY", "eval-local-key"
                            ),
                        },
                    )
                    if res.is_error:
                        record["http_status"] = res.status_code
                    res.raise_for_status()
                    reply = res.json()
                    content = reply["content"]
                    usage = reply["usage"]
                    record["steps"].append(
                        {
                            "model": reply.get("model"),
                            "usage": usage,
                            "stop": reply.get("stop_reason"),
                            "content": [
                                v for v in content if v["type"] in ("text", "tool_use")
                            ],
                        }
                    )
                    record["input"] += sum(
                        usage.get(k, 0) or 0
                        for k in (
                            "input_tokens",
                            "cache_read_input_tokens",
                            "cache_creation_input_tokens",
                        )
                    )
                    record["output"] += usage.get("output_tokens", 0)
                    responses = []
                    for b in content:
                        if b["type"] != "tool_use":
                            continue
                        name, args = b["name"], b["input"]
                        at = elapsed()
                        result = (
                            history(case["id"], args)
                            if history is not None and name == "read_handoff"
                            else simulate(case, name, args, state)
                        )
                        ok = not (isinstance(result, dict) and "error" in result)
                        record["calls"].append(
                            {
                                "name": name,
                                "args": args,
                                "ok": ok,
                                "result": result,
                                "at": at,
                            }
                        )
                        if ok and name != "inbox" and record["first_action_s"] is None:
                            record["first_action_s"] = at
                        responses.append(
                            {
                                "type": "tool_result",
                                "tool_use_id": b["id"],
                                "is_error": not ok,
                                "content": json.dumps(result, ensure_ascii=False),
                            }
                        )
                    if reply.get("stop_reason") == "max_tokens":
                        record["limit"] = "tokens"
                        break
                    if not responses:
                        record["first_answer_s"] = elapsed()
                        record["final"] = "\n".join(
                            b["text"] for b in content if b["type"] == "text"
                        )
                        break
                    body["messages"] += [
                        {"role": "assistant", "content": content},
                        {"role": "user", "content": responses},
                    ]
                else:
                    record["limit"] = "steps"
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            record["error"] = str(exc)[:250]
        record["seconds"] = elapsed()
        record["grade"] = scorer(case, record.get("final", ""), record["calls"])
        if "limit" in record:
            record["grade"]["failures"].append(record["limit"])
        json.dump(record, f, ensure_ascii=False, indent=2)
    print(
        key,
        record.get("error", record["grade"]["failures"]),
        record["seconds"],
        flush=True,
    )


def summarize(out):
    counts = {}
    for i in range(1, 51):
        group = GROUPS[(i - 1) // 5]
        for arm in "AB":
            cell = counts.setdefault(group, {}).setdefault(
                arm, {"pass": 0, "fail": 0, "error": 0, "missing": 0}
            )
            path = out / f"H{i:02d}-{arm}.json"
            if not path.exists():
                cell["missing"] += 1
                continue
            row = json.loads(path.read_text())
            cell[
                "error"
                if "error" in row
                else "fail"
                if row["grade"]["failures"]
                else "pass"
            ] += 1
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["plan", "smoke", "rest", "summary"])
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--seed", type=int, default=1251)
    parser.add_argument("--jobs", type=int, default=4, choices=range(1, 9))
    args = parser.parse_args()
    out = args.out.expanduser().resolve()
    if out.is_relative_to(ROOT):
        parser.error("keep results outside checkout")
    if args.phase == "summary":
        print(json.dumps(summarize(out), ensure_ascii=False, indent=2))
        return
    cases = materialize(args.seed)
    validate(cases)
    rows = project(cases)
    slots = [
        (case, row, arm)
        for i, (case, row) in enumerate(zip(cases, rows, strict=True))
        for arm in ("AB" if i % 2 == 0 else "BA")
    ]
    seal = {
        "seed": args.seed,
        "dataset": digest(cases),
        "requests": digest([initial(*v) for v in slots]),
        "product": "fe55f589a",
        "options": OPTIONS,
        "smoke": SMOKE,
        "files": {
            p.name: digest(p.read_text())
            for p in HERE.iterdir()
            if p.suffix in {".py", ".mjs", ".jsonl"}
        },
    }
    if args.phase == "plan":
        out.mkdir(mode=0o700, parents=True, exist_ok=False)
        sha = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], text=True, cwd=ROOT
        ).strip()
        (out / "seal.json").write_text(json.dumps(dict(seal, sha=sha), indent=2))
        (out / "projection.json").write_text(json.dumps(rows, ensure_ascii=False))
        print(
            "H01-H50",
            digest(seal),
            "anchors absent",
            sum(len(r["missing"]) for r in rows),
            "of",
            sum(len(c["anchors"]) for c in cases),
        )
        return
    stored = json.loads((out / "seal.json").read_text())
    stored.pop("sha")
    if stored != seal:
        parser.error("frozen plan changed")
    if args.phase == "rest":
        for cid in SMOKE:
            for arm in "AB":
                if "error" in json.loads((out / f"{cid}-{arm}.json").read_text()):
                    parser.error("inspect smoke errors before continuing")
    pending = [
        v
        for v in slots
        if (v[0]["id"] in SMOKE) == (args.phase == "smoke")
        and not (out / (v[0]["id"] + "-" + v[2] + ".json")).exists()
    ]
    with ThreadPoolExecutor(args.jobs) as pool:
        list(pool.map(lambda v: sample(*v, out), pending))


if __name__ == "__main__":
    main()
