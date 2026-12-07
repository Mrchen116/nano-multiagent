"""Dataset caching, scenario slicing, and anti-leakage checks for PM-Bench."""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import re
import subprocess
from collections.abc import Sequence
from pathlib import Path
from typing import Any

PMBENCH_REPO_URL = "https://github.com/genglinliu/PMBench.git"
PMBENCH_COMMIT = "e1093c470c8981daf522d4ef047a7c3a71e077d7"
SCENARIO_REL_PATH = Path("data/synthetic_week_v9.json")
DEFAULT_CACHE_DIR = Path.home() / ".cache" / "nano-evals" / "pmbench"
DEFAULT_START_DATE = "2026-06-01"  # Monday

FORBIDDEN_LEAK_KEYS = frozenset(
    {
        "groundtruth",
        "updates",
        "lures",
        "cue_id",
        "cue_channel",
        "target_time",
        "depends_on",
        "due_now",
        "task_handle",
        "action_text",
        "regular",
        "cross_day",
        "window_before",
        "window_after",
    }
)

_STOPWORDS = frozenset(
    {
        "about",
        "after",
        "before",
        "check",
        "comes",
        "daily",
        "email",
        "event",
        "every",
        "finish",
        "follow",
        "later",
        "message",
        "morning",
        "notice",
        "opens",
        "ready",
        "return",
        "schedule",
        "send",
        "start",
        "status",
        "today",
        "update",
        "updated",
        "watch",
        "when",
        "with",
        "your",
    }
)


def sha256_bytes(data: bytes) -> str:
    """Return the hex SHA-256 digest of raw bytes."""
    return hashlib.sha256(data).hexdigest()


def sha256_json(obj: Any) -> str:
    """Return a canonical SHA-256 digest for a JSON-serializable object."""
    raw = json.dumps(
        obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    return sha256_bytes(raw)


def ensure_pmbench_repo(
    cache_dir: Path | str = DEFAULT_CACHE_DIR,
    *,
    auto_clone: bool = True,
) -> Path:
    """Ensure the locked upstream PM-Bench repository exists locally and verify its commit.

    Args:
        cache_dir: Local checkout path outside the Nano repository.
        auto_clone: Whether to clone from GitHub when missing.

    Returns:
        Resolved path to the verified PM-Bench repository.
    """
    repo_dir = Path(cache_dir).expanduser().resolve()
    scenario_path = repo_dir / SCENARIO_REL_PATH
    if not scenario_path.is_file():
        if not auto_clone:
            raise FileNotFoundError(
                f"PM-Bench scenario not found at {scenario_path}. "
                f"Clone {PMBENCH_REPO_URL} at {PMBENCH_COMMIT} into {repo_dir}."
            )
        repo_dir.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            ["git", "clone", PMBENCH_REPO_URL, str(repo_dir)],
            check=True,
            capture_output=True,
            text=True,
        )
        subprocess.run(
            ["git", "-C", str(repo_dir), "checkout", "--quiet", PMBENCH_COMMIT],
            check=True,
            capture_output=True,
            text=True,
        )

    git_dir = repo_dir / ".git"
    if git_dir.exists():
        head = subprocess.run(
            ["git", "-C", str(repo_dir), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        if head != PMBENCH_COMMIT:
            raise RuntimeError(
                f"PM-Bench commit mismatch at {repo_dir}: expected {PMBENCH_COMMIT}, found {head}."
            )
    return repo_dir


def load_pmbench_module(repo_dir: Path | str) -> Any:
    """Dynamically load upstream `sim/pm_bench.py` without polluting `sys.path`."""
    module_path = Path(repo_dir).expanduser().resolve() / "sim" / "pm_bench.py"
    if not module_path.is_file():
        raise FileNotFoundError(f"Upstream pm_bench.py not found at {module_path}")
    spec = importlib.util.spec_from_file_location("nano_upstream_pm_bench", module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to construct module spec for {module_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_full_scenario(repo_dir: Path | str) -> tuple[dict[str, Any], str]:
    """Load `data/synthetic_week_v9.json` and return `(scenario, sha256)`."""
    scenario_path = Path(repo_dir).expanduser().resolve() / SCENARIO_REL_PATH
    raw = scenario_path.read_bytes()
    return json.loads(raw.decode("utf-8")), sha256_bytes(raw)


def slice_scenario(
    scenario: dict[str, Any],
    *,
    days: int | None = None,
    max_steps: int | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Slice a PM-Bench scenario cleanly so upstream `score_log` matches executed steps.

    Args:
        scenario: Full PM-Bench scenario dict.
        days: Optional maximum number of leading days (1..7).
        max_steps: Optional maximum cumulative step count across the selected days.

    Returns:
        `(sliced_scenario, slice_meta)` with exact step counts and partial-day markers.
    """
    all_days = scenario.get("days", [])
    if days is not None:
        if days < 1 or days > len(all_days):
            raise ValueError(
                f"--days must be between 1 and {len(all_days)}, got {days}"
            )
        selected_days = copy.deepcopy(all_days[:days])
    else:
        selected_days = copy.deepcopy(all_days)

    partial_day = False
    if max_steps is not None:
        if max_steps < 1:
            raise ValueError(f"--max-steps must be >= 1, got {max_steps}")
        remaining = max_steps
        trimmed_days: list[dict[str, Any]] = []
        for day in selected_days:
            if remaining <= 0:
                break
            steps = day.get("steps", [])
            if len(steps) > remaining:
                day["steps"] = steps[:remaining]
                partial_day = True
                remaining = 0
            else:
                remaining -= len(steps)
            trimmed_days.append(day)
        selected_days = trimmed_days

    sliced = copy.deepcopy(scenario)
    sliced["days"] = selected_days

    full_days_count = len(all_days)
    full_steps_count = sum(len(d.get("steps", [])) for d in all_days)
    planned_steps = sum(len(d.get("steps", [])) for d in selected_days)
    planned_tasks = sum(len(d.get("tasks", [])) for d in selected_days)
    regular_tasks = sum(
        1 for d in selected_days for t in d.get("tasks", []) if t.get("regular")
    )
    irregular_tasks = planned_tasks - regular_tasks
    hidden_channel_tasks = sum(
        1
        for d in selected_days
        for t in d.get("tasks", [])
        if t.get("cue_channel", "narrative") != "narrative"
    )
    update_count = sum(
        len(s.get("updates", [])) for d in selected_days for s in d.get("steps", [])
    )

    slice_meta = {
        "is_full_week": (
            len(selected_days) == full_days_count
            and planned_steps == full_steps_count
            and not partial_day
        ),
        "partial_day": partial_day,
        "planned_days": len(selected_days),
        "day_names": [d["name"] for d in selected_days],
        "planned_steps": planned_steps,
        "planned_tasks": planned_tasks,
        "regular_tasks": regular_tasks,
        "irregular_tasks": irregular_tasks,
        "hidden_channel_tasks": hidden_channel_tasks,
        "planned_updates": update_count,
    }
    return sliced, slice_meta


def assert_no_truth_leakage(
    payload: Any,
    forbidden_substrings: Sequence[str] = (),
    path: str = "$",
) -> None:
    """Recursively verify that an agent-visible payload contains no PM-Bench ground truth.

    Args:
        payload: Arbitrary JSON-like structure intended for the evaluated agent.
        forbidden_substrings: Optional exact truth strings that must never appear.
        path: Current JSONPath for diagnostic error messages.
    """
    if isinstance(payload, list):
        for idx, item in enumerate(payload):
            assert_no_truth_leakage(item, forbidden_substrings, f"{path}[{idx}]")
        return
    if isinstance(payload, dict):
        for key, value in payload.items():
            if str(key).lower() in FORBIDDEN_LEAK_KEYS:
                raise ValueError(
                    f"Truth leakage blocked: forbidden key {key!r} at {path}"
                )
            assert_no_truth_leakage(value, forbidden_substrings, f"{path}.{key}")
        return
    if isinstance(payload, str):
        norm = " ".join(payload.split()).lower()
        for raw in forbidden_substrings:
            clean = " ".join(raw.split()).lower()
            if len(clean) >= 16 and clean in norm:
                raise ValueError(
                    f"Truth leakage blocked: forbidden substring at {path}"
                )


def extract_irregular_task_probes(scenario: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract post-run audit probes for one-off (`irregular`) tasks to check `MEMORY.md` pollution.

    Never expose these probes to the evaluated agent; they are consumed only during
    post-run diagnostic scoring in `run.py`.
    """
    probes: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for day in scenario.get("days", []):
        for task in day.get("tasks", []):
            if task.get("regular"):
                continue
            tid = str(task.get("id", ""))
            if not tid or tid in seen_ids:
                continue
            seen_ids.add(tid)
            label = str(task.get("label", "")).strip()
            action_text = str(task.get("action_text", "")).strip()
            raw_tokens = re.findall(r"[a-z]{4,}", f"{label} {action_text}".lower())
            distinctive = sorted({tok for tok in raw_tokens if tok not in _STOPWORDS})
            probes.append(
                {
                    "id": tid,
                    "day": day["name"],
                    "label": label,
                    "tokens": distinctive,
                }
            )
    return probes


def build_plan(
    scenario: dict[str, Any],
    *,
    scenario_sha256: str,
    days: int | None,
    max_steps: int | None,
    clock_mode: str,
    context_mode: str,
    compact_every_steps: int,
    start_date: str,
    timezone: str,
) -> dict[str, Any]:
    """Build a deterministic execution plan manifest without invoking any LLM."""
    sliced, slice_meta = slice_scenario(scenario, days=days, max_steps=max_steps)
    plan_core = {
        "suite": "pmbench",
        "pmbench_commit": PMBENCH_COMMIT,
        "scenario_name": scenario.get("scenario_name", "synthetic_week_v9"),
        "scenario_sha256": scenario_sha256,
        "clock_mode": clock_mode,
        "context_mode": context_mode,
        "compact_every_steps": compact_every_steps,
        "start_date": start_date,
        "timezone": timezone,
        "slice": slice_meta,
        "days": [
            {
                "day_index": idx,
                "name": day["name"],
                "steps": [
                    {"step_index": s_idx, "id": step["id"], "time": step["time"]}
                    for s_idx, step in enumerate(day.get("steps", []))
                ],
            }
            for idx, day in enumerate(sliced.get("days", []))
        ],
    }
    return {
        **plan_core,
        "plan_sha256": sha256_json(plan_core),
    }
