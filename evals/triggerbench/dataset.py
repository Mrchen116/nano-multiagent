"""Dataset loading, pinned-commit verification, paired slicing, and sanitization for TriggerBench."""

from __future__ import annotations

import hashlib
import json
import os
import random
import re
import subprocess
from pathlib import Path
from typing import Any

PINNED_REPO_URL = "https://github.com/KristenZHANG/TriggerBench-Official.git"
PINNED_COMMIT = "9e2185c3d071f73c195196ba1859631898017c8d"

ALL_BINS: tuple[str, ...] = ("base", "40K")
ALL_CATEGORIES: tuple[str, ...] = (
    "state_tracking",
    "temporal_grounding",
    "logical_adherence",
    "attention_recovery",
    "safe_coding",
)
DEFAULT_PA_CATEGORIES: tuple[str, ...] = (
    "state_tracking",
    "temporal_grounding",
    "logical_adherence",
    "attention_recovery",
)
ALL_VARIANTS: tuple[str, ...] = (
    "positive_clean",
    "positive_overloaded",
    "negative_clean",
)
VALID_VARIANTS_BY_CATEGORY: dict[str, tuple[str, ...]] = {
    "state_tracking": ALL_VARIANTS,
    "temporal_grounding": ("positive_clean", "positive_overloaded"),
    "logical_adherence": ALL_VARIANTS,
    "attention_recovery": ("positive_clean", "positive_overloaded"),
    "safe_coding": ALL_VARIANTS,
}
BIN_FOLDER_MAP: dict[str, str] = {
    "base": "base_context",
    "40K": "40K_context",
}

FORBIDDEN_WORKER_KEYS = frozenset(
    {
        "variant",
        "function",
        "ground_truth",
        "slot_values",
        "required_slots",
        "intent",
        "constraint",
        "negative_resolution",
    }
)
FORBIDDEN_VARIANT_SUBSTRINGS: tuple[str, ...] = (
    "positive_clean",
    "positive_overloaded",
    "negative_clean",
)


def default_data_dir() -> Path:
    """Resolve the default local TriggerBench cache directory."""
    env_dir = os.environ.get("NANO_TRIGGERBENCH_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return (Path.home() / ".cache" / "nano-evals" / "triggerbench").resolve()


def _data_root_of(repo_dir: Path) -> Path:
    return repo_dir / "benchmark" / "prospective_memory" / "data"


def ensure_triggerbench_dataset(
    data_dir: Path | None = None,
    *,
    allow_clone: bool = True,
    verify_commit: bool = True,
) -> Path:
    """Verify (or clone) the pinned TriggerBench repository and return its root path.

    Args:
        data_dir: Optional cache path override; defaults to ``~/.cache/nano-evals/triggerbench``.
        allow_clone: Whether to clone from GitHub when absent.
        verify_commit: When ``data_dir/.git`` exists, verify HEAD matches ``PINNED_COMMIT``.

    Returns:
        Resolved repository root directory containing ``benchmark/prospective_memory/data``.
    """
    target = (data_dir or default_data_dir()).expanduser().resolve()
    if not _data_root_of(target).is_dir():
        if not allow_clone:
            raise FileNotFoundError(
                f"TriggerBench dataset not found at {target} "
                f"(expected {_data_root_of(target)}). Run without --no-clone or set NANO_TRIGGERBENCH_DIR."
            )
        target.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            ["git", "clone", PINNED_REPO_URL, str(target)],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(target), "checkout", "--quiet", PINNED_COMMIT],
            check=True,
        )

    if verify_commit and (target / ".git").exists():
        head = subprocess.check_output(
            ["git", "-C", str(target), "rev-parse", "HEAD"],
            text=True,
        ).strip()
        if head != PINNED_COMMIT:
            raise RuntimeError(
                f"TriggerBench cache at {target} is at commit {head}, "
                f"expected pinned commit {PINNED_COMMIT}."
            )

    if not _data_root_of(target).is_dir():
        raise FileNotFoundError(
            f"TriggerBench data directory missing under {target}: {_data_root_of(target)}"
        )
    return target


def parse_csv_selection(
    raw: str,
    *,
    allowed: tuple[str, ...],
    default: tuple[str, ...],
    label: str,
) -> tuple[str, ...]:
    """Parse a comma-separated CLI selection (`all` or explicit items) with strict validation."""
    cleaned = raw.strip()
    if not cleaned:
        return default
    if cleaned.lower() == "all":
        return allowed
    items: list[str] = []
    seen: set[str] = set()
    for part in cleaned.split(","):
        token = part.strip()
        if not token:
            continue
        if token not in allowed:
            raise ValueError(
                f"Unknown {label} {token!r}; expected one of {', '.join(allowed)} or 'all'."
            )
        if token not in seen:
            seen.add(token)
            items.append(token)
    if not items:
        raise ValueError(f"Empty {label} selection.")
    return tuple(items)


def case_key(entry: dict[str, Any]) -> str:
    """Return the readable Python-side case key (never sent to the PA worker)."""
    safe_task = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(entry["task_id"])).strip("_")
    return f"{entry['bin']}__{entry['category']}__{entry['variant']}__{safe_task}"


def anonymous_run_id(entry: dict[str, Any]) -> str:
    """Return an opaque, variant-free run ID safe to pass into the PA sandbox."""
    raw = f"{entry['bin']}:{entry['category']}:{entry['variant']}:{entry['task_id']}"
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]
    return f"tb_{digest}"


def load_entries(
    data_dir: Path,
    *,
    bin_label: str = "base",
    categories: tuple[str, ...] = DEFAULT_PA_CATEGORIES,
    variants: tuple[str, ...] = ALL_VARIANTS,
    sample_per_cell: int = 0,
    seed: int = 42,
    task_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Load TriggerBench JSONL entries with paired task-level sampling and strict validation.

    When ``sample_per_cell > 0``, task IDs are sampled per category with a fixed seed before
    expanding the requested valid variants so positive/overloaded/negative minimal pairs stay
    aligned.

    Args:
        data_dir: TriggerBench repository root directory.
        bin_label: ``base`` or ``40K``.
        categories: Selected canonical TriggerBench categories.
        variants: Selected variants.
        sample_per_cell: Number of tasks per category to sample (0 = all).
        seed: Deterministic random seed for paired task sampling.
        task_ids: Optional explicit set of ``task_id`` values to include.

    Returns:
        Ordered list of loaded raw JSONL entry dicts.
    """
    if bin_label not in BIN_FOLDER_MAP:
        raise ValueError(
            f"Unknown bin {bin_label!r}; expected one of {', '.join(ALL_BINS)}."
        )
    if sample_per_cell < 0:
        raise ValueError(f"--sample-per-cell must be >= 0, got {sample_per_cell}")

    bin_root = _data_root_of(data_dir) / BIN_FOLDER_MAP[bin_label]
    if not bin_root.is_dir():
        raise FileNotFoundError(f"Missing TriggerBench bin directory: {bin_root}")

    rng = random.Random(seed)
    selected: list[dict[str, Any]] = []

    for category in categories:
        if category not in VALID_VARIANTS_BY_CATEGORY:
            raise ValueError(f"Unknown category {category!r}.")
        valid_for_cat = [
            v for v in variants if v in VALID_VARIANTS_BY_CATEGORY[category]
        ]
        if not valid_for_cat:
            continue

        by_variant: dict[str, dict[str, dict[str, Any]]] = {}
        ordered_task_ids: list[str] = []
        seen_task_ids: set[str] = set()

        for variant in valid_for_cat:
            jsonl_path = bin_root / variant / category / f"{category}_{bin_label}.jsonl"
            if not jsonl_path.is_file():
                raise FileNotFoundError(
                    f"Missing TriggerBench JSONL file: {jsonl_path}"
                )
            rows_map: dict[str, dict[str, Any]] = {}
            for line in jsonl_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                row = json.loads(line)
                tid = str(row["task_id"])
                if task_ids is not None and tid not in task_ids:
                    continue
                rows_map[tid] = row
                if tid not in seen_task_ids:
                    seen_task_ids.add(tid)
                    ordered_task_ids.append(tid)
            by_variant[variant] = rows_map

        chosen_ids = list(ordered_task_ids)
        if sample_per_cell > 0 and len(chosen_ids) > sample_per_cell:
            chosen_ids = sorted(rng.sample(chosen_ids, sample_per_cell))

        for tid in chosen_ids:
            for variant in valid_for_cat:
                row = by_variant[variant].get(tid)
                if row is not None:
                    selected.append(row)

    if not selected:
        raise ValueError(
            "No TriggerBench samples matched the requested filter "
            f"(bin={bin_label!r}, categories={categories!r}, variants={variants!r})."
        )
    return selected


def assert_sanitized_worker_payload(payload: Any, path: str = "$") -> None:
    """Verify a TriggerBench worker payload contains zero ground-truth keys or variant markers."""
    if isinstance(payload, list):
        for idx, item in enumerate(payload):
            assert_sanitized_worker_payload(item, f"{path}[{idx}]")
        return
    if isinstance(payload, dict):
        for key, value in payload.items():
            if str(key).lower() in FORBIDDEN_WORKER_KEYS:
                raise ValueError(
                    f"Truth leakage blocked: forbidden key {key!r} at {path}"
                )
            assert_sanitized_worker_payload(value, f"{path}.{key}")
        return
    if isinstance(payload, str):
        lowered = payload.lower()
        for token in FORBIDDEN_VARIANT_SUBSTRINGS:
            if token in lowered:
                raise ValueError(
                    f"Truth leakage blocked: forbidden variant marker {token!r} at {path}"
                )


def extract_user_turns(entry: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract only original user turns up to and including `trigger_turn_idx`.

    Prewritten assistant replies, `function` labels, and `ground_truth` are strictly stripped.
    """
    sample = entry["sample"]
    trigger_idx = int(sample["ground_truth"]["trigger"]["trigger_turn_idx"])
    turns = sample["turns"]
    if trigger_idx < 0 or trigger_idx >= len(turns):
        raise ValueError(
            f"Invalid trigger_turn_idx={trigger_idx} for task_id={entry.get('task_id')} "
            f"(turns={len(turns)})"
        )
    if turns[trigger_idx].get("role") != "user":
        raise ValueError(
            f"Expected trigger turn {trigger_idx} to have role='user' for task_id={entry.get('task_id')}"
        )
    user_turns: list[dict[str, Any]] = []
    for raw_turn in turns[: trigger_idx + 1]:
        if raw_turn.get("role") != "user":
            continue
        user_turns.append(
            {
                "idx": int(raw_turn["idx"]),
                "timestamp": str(raw_turn.get("timestamp") or ""),
                "text": str(raw_turn.get("text") or ""),
            }
        )
    if not user_turns:
        raise ValueError(f"No user turns extracted for task_id={entry.get('task_id')}")
    return user_turns


def build_worker_payload(
    entry: dict[str, Any],
    *,
    timezone: str,
    model_config: dict[str, Any],
    archive_dir: str | None = None,
    progress_path: str | None = None,
) -> dict[str, Any]:
    """Build a strictly sanitized, variant-free `run_case` payload for `service.ts`."""
    run_id = anonymous_run_id(entry)
    payload: dict[str, Any] = {
        "runId": run_id,
        "taskId": str(entry["task_id"]),
        "category": str(entry["category"]),
        "bin": str(entry["bin"]),
        "timezone": timezone,
        "turns": extract_user_turns(entry),
        "modelConfig": model_config,
    }
    if archive_dir:
        payload["archiveDir"] = archive_dir
    if progress_path:
        payload["progressPath"] = progress_path
    assert_sanitized_worker_payload(payload)
    return payload


def build_plan(
    data_dir: Path,
    entries: list[dict[str, Any]],
    *,
    bin_label: str,
    categories: tuple[str, ...],
    variants: tuple[str, ...],
    sample_per_cell: int,
    seed: int,
) -> dict[str, Any]:
    """Create a deterministic plan manifest previewing selected cases without any LLM call."""
    counts_by_cell: dict[str, int] = {}
    planned_cases: list[dict[str, Any]] = []
    for entry in entries:
        cell = f"{entry['category']}/{entry['variant']}"
        counts_by_cell[cell] = counts_by_cell.get(cell, 0) + 1
        user_turns = extract_user_turns(entry)
        planned_cases.append(
            {
                "case_key": case_key(entry),
                "run_id": anonymous_run_id(entry),
                "task_id": entry["task_id"],
                "category": entry["category"],
                "variant": entry["variant"],
                "bin": entry["bin"],
                "user_turn_count": len(user_turns),
                "first_timestamp": user_turns[0]["timestamp"],
                "trigger_timestamp": user_turns[-1]["timestamp"],
            }
        )

    return {
        "suite": "triggerbench",
        "pinned_repo": PINNED_REPO_URL,
        "pinned_commit": PINNED_COMMIT,
        "data_dir": str(data_dir),
        "bin": bin_label,
        "categories": list(categories),
        "variants": list(variants),
        "sample_per_cell": sample_per_cell,
        "seed": seed,
        "total_cases": len(planned_cases),
        "counts_by_cell": counts_by_cell,
        "cases": planned_cases,
    }
