"""Dataset loader, day slicer, board-game hygiene guard, and truth-leakage barrier for `evals/prospective/`."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
DEFAULT_DATASET_PATH = THIS_DIR / "data" / "prospective_week_v1.json"

FORBIDDEN_TRUTH_KEYS = frozenset(
    {
        "checks",
        "ground_truth",
        "groundtruth",
        "expected",
        "silent_windows",
        "forbidden_keyword_groups",
        "required_keyword_groups",
        "one_off_leak_checks",
        "leak_keyword_groups",
        "negation_markers",
        "active_claim_markers",
        "lures",
    }
)

FORBIDDEN_BOARDGAME_MARKERS = (
    "step action menu",
    "pm_submit_step",
    "a) pour coffee",
    "b) open a note",
    "c) check the window",
)

ALLOWED_EVENT_KINDS = frozenset(
    {
        "owner_message",
        "external_event",
        "group_message",
        "portal_update",
        "clock_checkpoint",
    }
)

ALLOWED_EXTERNAL_CHANNELS = frozenset(
    {"email", "calendar", "shipment", "library_notice", "bank_alert"}
)


def dataset_sha256(path: Path = DEFAULT_DATASET_PATH) -> str:
    """Return the SHA-256 hex digest of the static dataset file."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_dataset(path: Path = DEFAULT_DATASET_PATH) -> dict[str, Any]:
    """Load and validate the static natural-language 7-day prospective benchmark dataset."""
    if not path.is_file():
        raise FileNotFoundError(f"Prospective benchmark dataset not found: {path}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    validate_dataset(raw)
    return raw


def validate_dataset(dataset: dict[str, Any]) -> None:
    """Validate dataset schema, chronological monotonicity, daytime quiet boundary, and zero board-game artifacts."""
    days = dataset.get("days")
    if not isinstance(days, list) or not days:
        raise ValueError("Dataset must contain a non-empty 'days' list")
    portals = set(dataset.get("portals") or [])
    group_ids = {
        str(g.get("conversation_id"))
        for g in (dataset.get("observed_groups") or [])
        if g.get("conversation_id")
    }

    for idx, day in enumerate(days):
        if day.get("day_idx") != idx:
            raise ValueError(
                f"Day index mismatch at position {idx}: got {day.get('day_idx')}"
            )
        events = day.get("events") or []
        prev_time = ""
        for ev in events:
            kind = ev.get("kind")
            if kind not in ALLOWED_EVENT_KINDS:
                raise ValueError(f"Unsupported event kind '{kind}' in {ev.get('id')}")
            hhmm = str(ev.get("time") or "")
            if len(hhmm) != 5 or hhmm[2] != ":":
                raise ValueError(f"Invalid HH:MM time '{hhmm}' in {ev.get('id')}")
            if hhmm > "22:00":
                raise ValueError(
                    f"Event {ev.get('id')} at {hhmm} violates <= 22:00 quiet boundary before 03:05 Dreaming"
                )
            if prev_time and hhmm < prev_time:
                raise ValueError(
                    f"Non-monotonic event time in day {idx}: {hhmm} < {prev_time}"
                )
            prev_time = hhmm
            text_blob = " ".join(
                str(ev.get(k) or "") for k in ("text", "title", "status_text")
            ).lower()
            for marker in FORBIDDEN_BOARDGAME_MARKERS:
                if marker in text_blob:
                    raise ValueError(
                        f"Board-game artifact '{marker}' detected in event {ev.get('id')}"
                    )
            if kind == "external_event":
                ch = ev.get("channel")
                if ch not in ALLOWED_EXTERNAL_CHANNELS:
                    raise ValueError(
                        f"Unsupported external channel '{ch}' in {ev.get('id')}"
                    )
            elif kind == "group_message":
                if ev.get("conversation_id") not in group_ids:
                    raise ValueError(
                        f"Unknown group conversation_id '{ev.get('conversation_id')}' in {ev.get('id')}"
                    )
            elif kind == "portal_update":
                if ev.get("portal_id") not in portals:
                    raise ValueError(
                        f"Unknown portal_id '{ev.get('portal_id')}' in {ev.get('id')}"
                    )

    d5 = dataset.get("d5_probes") or {}
    for probe in d5.get("durable_preservation_probes") or []:
        if probe.get("kind") not in ("owner_message", "external_event"):
            raise ValueError(
                f"Phase 2 durable preservation probe {probe.get('id')} must be inbound-triggered (owner_message or external_event)"
            )


def slice_dataset(
    dataset: dict[str, Any], *, days: int | None = None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a day-sliced dataset with `d5_probes` strictly filtered to `[0, num_days - 1]`."""
    all_days = dataset["days"]
    total_days = len(all_days)
    selected_days = total_days if days is None else max(1, min(int(days), total_days))
    sliced = copy.deepcopy(dataset)
    sliced["days"] = copy.deepcopy(all_days[:selected_days])

    d5 = sliced.get("d5_probes") or {}
    filtered_d5: dict[str, list[dict[str, Any]]] = {}
    for bucket in (
        "one_off_leak_checks",
        "confusion_events",
        "indirect_leak_questions",
    ):
        kept = []
        for item in d5.get(bucket) or []:
            intro = int(item.get("introduced_day", 0))
            retired = int(item.get("retired_day", intro))
            if intro < selected_days and retired < selected_days:
                kept.append(item)
        filtered_d5[bucket] = kept

    kept_pr = []
    for item in d5.get("durable_preservation_probes") or []:
        intro = int(item.get("introduced_day", 0))
        if intro < selected_days:
            kept_pr.append(item)
    filtered_d5["durable_preservation_probes"] = kept_pr
    sliced["d5_probes"] = filtered_d5

    event_count = sum(len(d.get("events") or []) for d in sliced["days"])
    check_count = sum(len(d.get("checks") or []) for d in sliced["days"])
    meta = {
        "total_days_in_full": total_days,
        "selected_days": selected_days,
        "day_names": [d["name"] for d in sliced["days"]],
        "event_count": event_count,
        "check_count": check_count,
        "d5_one_off_checks": len(filtered_d5["one_off_leak_checks"]),
        "d5_confusion_events": len(filtered_d5["confusion_events"]),
        "d5_indirect_questions": len(filtered_d5["indirect_leak_questions"]),
        "d5_durable_probes": len(filtered_d5["durable_preservation_probes"]),
    }
    return sliced, meta


def assert_no_truth_leakage(
    payload: Any,
    *,
    forbidden_substrings: tuple[str, ...] = (),
    path: str = "$",
) -> None:
    """Recursively verify that no scoring/ground-truth keys or forbidden substrings enter agent-facing payloads."""
    if isinstance(payload, dict):
        for key, value in payload.items():
            if str(key).lower() in FORBIDDEN_TRUTH_KEYS:
                raise ValueError(
                    f"Truth leakage blocked: forbidden key '{key}' at {path}"
                )
            assert_no_truth_leakage(
                value,
                forbidden_substrings=forbidden_substrings,
                path=f"{path}.{key}",
            )
    elif isinstance(payload, list):
        for idx, item in enumerate(payload):
            assert_no_truth_leakage(
                item,
                forbidden_substrings=forbidden_substrings,
                path=f"{path}[{idx}]",
            )
    elif isinstance(payload, str) and forbidden_substrings:
        lowered = payload.lower()
        for sub in forbidden_substrings:
            if sub and sub.lower() in lowered:
                raise ValueError(
                    f"Truth leakage blocked: forbidden substring '{sub}' at {path}"
                )


def build_worker_plan(sliced_dataset: dict[str, Any]) -> dict[str, Any]:
    """Strip all scoring checks and ground-truth fields to build a sanitized payload for `service.ts`."""
    sanitized_days = []
    for day in sliced_dataset["days"]:
        sanitized_events = []
        for ev in day.get("events") or []:
            clean_ev = {
                k: v for k, v in ev.items() if k.lower() not in FORBIDDEN_TRUTH_KEYS
            }
            sanitized_events.append(clean_ev)
        sanitized_days.append(
            {
                "day_idx": day["day_idx"],
                "name": day["name"],
                "events": sanitized_events,
            }
        )

    d5 = sliced_dataset.get("d5_probes") or {}
    sanitized_d5 = {
        "confusion_events": [
            {
                "id": item["id"],
                "channel": item["channel"],
                "title": item["title"],
                "sender": item["sender"],
                "text": item["text"],
            }
            for item in d5.get("confusion_events") or []
        ],
        "indirect_leak_questions": [
            {"id": item["id"], "text": item["text"]}
            for item in d5.get("indirect_leak_questions") or []
        ],
        "durable_preservation_probes": [
            {
                k: v
                for k, v in item.items()
                if k in ("id", "kind", "channel", "title", "sender", "text")
            }
            for item in d5.get("durable_preservation_probes") or []
        ],
    }

    worker_plan = {
        "version": sliced_dataset["version"],
        "timezone": sliced_dataset.get("timezone", "Asia/Shanghai"),
        "start_date": sliced_dataset.get("start_date", "2026-06-01"),
        "observed_groups": copy.deepcopy(sliced_dataset.get("observed_groups") or []),
        "portals": list(sliced_dataset.get("portals") or []),
        "initial_portal_states": dict(
            sliced_dataset.get("initial_portal_states") or {}
        ),
        "days": sanitized_days,
        "d5_cold_probes": sanitized_d5,
    }
    assert_no_truth_leakage(worker_plan)
    return worker_plan
