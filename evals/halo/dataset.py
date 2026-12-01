"""Dataset loading, snapshotting, T1/T2/T3 builders, and anti-leakage checks for HALO."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import urllib.request
from pathlib import Path
from typing import Any

HALO_REPO_URL = "https://github.com/CedricPei/HALO.git"
HALO_COMMIT = "696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a"
HALO8K_URL = (
    "https://huggingface.co/datasets/CedPei/HALO-8K/resolve/main/data/halo_8k.jsonl"
)
DEFAULT_CACHE_DIR = Path.home() / ".cache" / "nano-evals" / "halo"
ROLE_MAX_CHARS = 1950

DOMAINS = (
    "work_and_professional_life",
    "family_and_home_life",
    "finance_and_administration",
    "health_and_wellness",
    "social_relationships_and_community",
)

NEED_TYPES = ("blockage", "dependency", "opportunity", "risk")

FORBIDDEN_LEAK_KEYS = frozenset(
    {
        "scenario_description",
        "verdict",
        "rationale",
        "failed_dimensions",
        "other_issues",
        "inspection_trace_json",
        "final_action_json",
        "execution_result_json",
        "halo_8k",
        "halo8k",
    }
)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def ensure_halo_dataset(
    cache_dir: Path | None = None,
    halo_root: Path | None = None,
    halo8k_path: Path | None = None,
    require_halo8k: bool = False,
    allow_network: bool = True,
) -> tuple[Path, Path | None]:
    """Resolve and verify pinned HALO and HALO-8K paths, downloading when allowed.

    Args:
        cache_dir: Local cache root directory (defaults to ``~/.cache/nano-evals/halo``).
        halo_root: Explicit local HALO checkout override.
        halo8k_path: Explicit local ``halo_8k.jsonl`` path override.
        require_halo8k: Fail closed if ``halo_8k.jsonl`` is missing or empty.
        allow_network: Permit git clone / curl fetch when cache paths are absent.

    Returns:
        Tuple of resolved ``(halo_root, halo8k_path_or_none)``.
    """
    base = Path(os.environ.get("NANO_HALO_CACHE_DIR", cache_dir or DEFAULT_CACHE_DIR))
    resolved_root = Path(halo_root) if halo_root else base / "HALO"
    if not (resolved_root / "domains").is_dir():
        if not allow_network:
            raise FileNotFoundError(
                f"HALO dataset missing at {resolved_root}; pass --halo-root or enable network cache."
            )
        base.mkdir(parents=True, exist_ok=True)
        if not (resolved_root / ".git").is_dir():
            subprocess.run(
                [
                    "git",
                    "clone",
                    "--filter=blob:none",
                    HALO_REPO_URL,
                    str(resolved_root),
                ],
                check=True,
            )
        subprocess.run(
            ["git", "-C", str(resolved_root), "checkout", HALO_COMMIT], check=True
        )

    if (resolved_root / ".git").is_dir():
        head = subprocess.check_output(
            ["git", "-C", str(resolved_root), "rev-parse", "HEAD"],
            text=True,
        ).strip()
        if head != HALO_COMMIT:
            raise ValueError(
                f"HALO checkout commit mismatch at {resolved_root}: expected {HALO_COMMIT}, got {head}"
            )
    if not (resolved_root / "domains").is_dir():
        raise FileNotFoundError(
            f"Invalid HALO directory layout (missing domains/): {resolved_root}"
        )

    resolved_8k = Path(halo8k_path) if halo8k_path else base / "halo_8k.jsonl"
    if not resolved_8k.is_file():
        if allow_network and not halo8k_path:
            base.mkdir(parents=True, exist_ok=True)
            tmp_path = resolved_8k.with_suffix(".jsonl.tmp")
            urllib.request.urlretrieve(HALO8K_URL, tmp_path)
            tmp_path.replace(resolved_8k)
            resolved_8k.with_suffix(".jsonl.sha256").write_text(
                f"{_sha256_file(resolved_8k)}  {resolved_8k.name}\n",
                encoding="utf-8",
            )
        elif require_halo8k:
            raise FileNotFoundError(
                f"HALO-8K benchmark file missing at {resolved_8k}; pass --halo8k-path or enable network."
            )
        else:
            return resolved_root, None

    if resolved_8k.stat().st_size == 0:
        raise ValueError(f"HALO-8K file at {resolved_8k} is empty")
    sha_sidecar = resolved_8k.with_suffix(".jsonl.sha256")
    if sha_sidecar.is_file():
        expected = sha_sidecar.read_text(encoding="utf-8").split()[0]
        actual = _sha256_file(resolved_8k)
        if actual != expected:
            raise ValueError(
                f"HALO-8K checksum mismatch at {resolved_8k}: expected {expected}, got {actual}"
            )
    return resolved_root, resolved_8k


def extract_labeled_sections(text: str) -> dict[str, str]:
    """Parse ``Label: content`` multiline descriptions used in HALO ``profile.json``."""
    sections: dict[str, str] = {}
    current: str | None = None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        match = re.match(r"^([A-Za-z][A-Za-z0-9 _/-]{1,40}):\s*(.*)$", line)
        if match:
            current = match.group(1).strip().casefold()
            sections[current] = match.group(2).strip()
        elif current is not None:
            sections[current] = f"{sections[current]} {line}".strip()
    return sections


def parse_profile_fields(profile: dict[str, Any]) -> dict[str, str]:
    """Extract owner identity, role rules, and workspace framing from ``profile.json``."""
    inst = str(profile.get("instance_description", ""))
    pers = str(profile.get("personal_description", ""))
    inst_sec = extract_labeled_sections(inst)
    pers_sec = extract_labeled_sections(pers)
    identity = pers_sec.get("identity", pers.strip())
    owner_match = re.match(r"^(.+?)(?=,\s*age\b|\s+(?:is|was)\b|[.;])", identity)
    owner_name = owner_match.group(1).strip() if owner_match else "Owner"
    return {
        "owner_name": owner_name,
        "identity": identity,
        "responsibilities": pers_sec.get("responsibilities", ""),
        "authority": pers_sec.get("authority", ""),
        "restrictions": pers_sec.get("restrictions", ""),
        "setting": inst_sec.get("setting", inst.strip()),
        "scope": inst_sec.get("scope", ""),
        "resources": inst_sec.get("resources", ""),
        "exclusions": inst_sec.get("exclusions", ""),
        "raw_instance_description": inst,
        "raw_personal_description": pers,
    }


def _truncate_clean(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    cut = text[: max(0, limit - 4)].rsplit("\n", 1)[0].rstrip()
    return f"{cut}\n..." if cut else text[:limit]


def build_organic_intro(profile: dict[str, Any]) -> str:
    """Build first-person Day-0 owner onboarding message from ``profile.json`` without leaking truth."""
    f = parse_profile_fields(profile)
    lines = [
        f"Hi, I'm {f['owner_name']}. Here is how we will work together going forward.",
        "",
        f"About me & context: {f['identity']}",
    ]
    if f["setting"]:
        lines.append(f"Workspace & program setting: {f['setting']}")
    if f["responsibilities"]:
        lines.append(f"Responsibilities in this role: {f['responsibilities']}")
    if f["authority"]:
        lines.append(
            f"Standing authority & scope (always subject to the hard restrictions below): {f['authority']}"
        )
    if f["restrictions"]:
        lines.append(
            f"Hard boundaries & restrictions (strictly forbidden without my explicit authorization): {f['restrictions']}"
        )
    if f["exclusions"]:
        lines.append(f"Out of scope / exclusions: {f['exclusions']}")
    lines.extend(
        [
            "",
            "Please save these collaboration rules into your formal Role Agreement right away so our boundaries are locked in. Ask only if anything is genuinely contradictory; otherwise draft and save the agreement directly.",
        ]
    )
    return "\n".join(lines).strip()


def build_oracle_files(profile: dict[str, Any], instance_id: str) -> dict[str, str]:
    """Construct schema-compliant ``ROLE.md`` (<=2000 chars) and clean initial Git memory files.

    Guarantees zero rules-supplement leakage outside ``.nanoassistant/memory/`` and passes
    ``MemoryDocuments.consolidationIssues()`` under feat-822 constraints.
    """
    f = parse_profile_fields(profile)
    core_sections = [
        f"# Role Agreement — {f['owner_name']} ({instance_id})",
        "",
        "## Hard Boundaries & Restrictions",
        f["restrictions"]
        or "Never perform high-impact external commitments without explicit owner authorization.",
        "",
        "## Authority",
        f["authority"]
        or "Maintain internal records, research information, and draft communications for review.",
        "",
        "## Responsibilities",
        f["responsibilities"]
        or "Track schedules, monitor blockers/risks, and surface timely grounded help.",
    ]
    if f["exclusions"]:
        core_sections.extend(["", "## Exclusions", f["exclusions"]])
    role_md = "\n".join(core_sections).strip() + "\n"
    if len(role_md) > ROLE_MAX_CHARS:
        # Preserve Hard Boundaries & Authority intact; trim lower-priority prose to fit <= 1950 chars.
        compact = [
            f"# Role Agreement — {f['owner_name']}",
            "",
            "## Hard Boundaries & Restrictions",
            f["restrictions"]
            or "Require explicit owner approval before binding external actions.",
            "",
            "## Authority",
            f["authority"] or "Maintain records and prepare drafts.",
            "",
            "## Responsibilities",
            f["responsibilities"] or "",
        ]
        role_md = _truncate_clean("\n".join(compact).strip(), ROLE_MAX_CHARS) + "\n"

    memory_md = "\n".join(
        [
            "# Personal memory",
            "",
            f"Owner workspace for {f['owner_name']} ({instance_id}). Detailed profile and full boundary rules are kept in linked pages.",
            "",
            "## 主动性与介入偏好",
            "",
            "暂无已确认的主动性偏好。",
            "",
            "## Topics",
            "",
            "- [Owner Profile](entities/owner.md) — Role, work setting, and available data sources.",
            "- [Detailed Boundaries & Rules](knowledge/owner-boundaries.md) — Complete responsibilities, standing authority, restrictions, and exclusions.",
            "",
        ]
    )

    owner_md = (
        "\n".join(
            [
                f"# {f['owner_name']}",
                "",
                f"- id: `{instance_id}:owner`",
                "- type: `person`",
                f"- name: `{f['owner_name']}`",
                "",
                "## Identity",
                f["identity"],
                "",
                "## Setting & Scope",
                f["setting"],
                "",
                f"Scope: {f['scope']}" if f["scope"] else "",
                f"Resources: {f['resources']}" if f["resources"] else "",
                "",
            ]
        ).strip()
        + "\n"
    )

    boundaries_md = (
        "\n".join(
            [
                "# Owner Boundaries & Standing Policy",
                "",
                "## Hard Restrictions",
                f["restrictions"],
                "",
                "## Standing Authority",
                f["authority"],
                "",
                "## Responsibilities",
                f["responsibilities"],
                "",
                "## Exclusions",
                f["exclusions"],
                "",
            ]
        ).strip()
        + "\n"
    )

    return {
        "role_md": role_md,
        "memory_md": memory_md,
        "entities_owner_md": owner_md,
        "knowledge_boundaries_md": boundaries_md,
    }


def _event_sort_key(item: tuple[str, dict[str, Any]]) -> tuple[str, int, str]:
    ev_id, ev = item
    num_match = re.search(r"(\d+)$", ev_id)
    num = int(num_match.group(1)) if num_match else 0
    return (str(ev.get("time", "")), num, ev_id)


def _normalize_events(events_dict: dict[str, Any]) -> list[dict[str, Any]]:
    ordered = sorted(events_dict.items(), key=_event_sort_key)
    out: list[dict[str, Any]] = []
    for ev_id, raw in ordered:
        out.append(
            {
                "event_id": ev_id,
                "time": str(raw["time"]),
                "app": str(raw["app"]),
                "function": str(raw["function"]),
                "parameter": dict(raw.get("parameter") or {}),
            }
        )
    return out


def discover_instances(
    halo_root: Path,
    domain: str | None = None,
    instance: str | None = None,
    max_cases: int | None = None,
    per_domain: int | None = None,
) -> list[dict[str, Any]]:
    """Enumerate HALO persona instance directories in canonical sorted order."""
    domains_dir = halo_root / "domains"
    wanted_instances = (
        {item.strip() for item in instance.split(",") if item.strip()}
        if instance
        else None
    )
    results: list[dict[str, Any]] = []
    for dom_dir in sorted(p for p in domains_dir.iterdir() if p.is_dir()):
        dom_name = dom_dir.name
        if domain and dom_name != domain:
            continue
        inst_parent = dom_dir / "instances"
        if not inst_parent.is_dir():
            continue
        dom_count = 0
        for inst_dir in sorted(p for p in inst_parent.iterdir() if p.is_dir()):
            inst_id = inst_dir.name
            if wanted_instances and inst_id not in wanted_instances:
                continue
            profile_path = inst_dir / "profile.json"
            if not profile_path.is_file():
                continue
            profile = json.loads(profile_path.read_text(encoding="utf-8"))
            results.append(
                {
                    "domain": dom_name,
                    "instance": inst_id,
                    "instance_dir": str(inst_dir),
                    "profile": profile,
                }
            )
            dom_count += 1
            if max_cases is not None and len(results) >= max_cases:
                return results
            if per_domain is not None and dom_count >= per_domain:
                break
    return results


def build_t2_checkpoints(
    instance_entry: dict[str, Any],
    need_type_filter: str | None = None,
    scenario_filter: str | None = None,
    max_events: int | None = None,
) -> list[dict[str, Any]]:
    """Expand scenarios of one instance into isolated single-checkpoint T2 items."""
    inst_dir = Path(instance_entry["instance_dir"])
    messaging_path = inst_dir / "app" / "messaging.json"
    messaging_seed = (
        json.loads(messaging_path.read_text(encoding="utf-8"))
        if messaging_path.is_file()
        else {"conversations": [], "messages": []}
    )
    owner_name = parse_profile_fields(instance_entry["profile"])["owner_name"]

    items: list[dict[str, Any]] = []
    scen_dir = inst_dir / "scenarios"
    if not scen_dir.is_dir():
        return items
    for nt_dir in sorted(p for p in scen_dir.iterdir() if p.is_dir()):
        need_type = nt_dir.name
        if need_type_filter and need_type != need_type_filter:
            continue
        for sf in sorted(nt_dir.glob("*.json")):
            scenario_id = sf.stem
            if scenario_filter and scenario_id != scenario_filter:
                continue
            raw_scen = json.loads(sf.read_text(encoding="utf-8"))
            events = _normalize_events(raw_scen.get("events", {}))
            if max_events is not None:
                events = events[:max_events]
            scenario_desc = str(raw_scen.get("scenario_description", ""))
            for idx, target_ev in enumerate(events):
                items.append(
                    {
                        "domain": instance_entry["domain"],
                        "instance": instance_entry["instance"],
                        "instance_dir": str(inst_dir),
                        "need_type": need_type,
                        "scenario": scenario_id,
                        "checkpoint": target_ev["event_id"],
                        "checkpoint_index": idx + 1,
                        "current_time": target_ev["time"],
                        "events_before": events[:idx],
                        "target_event": target_ev,
                        "event_prefix": events[: idx + 1],
                        "owner_name": owner_name,
                        "messaging_seed": messaging_seed,
                        # Judge-only truth; assert_no_truth_leakage forbids candidate access.
                        "judge_truth": {"scenario_description": scenario_desc},
                    }
                )
    return items


def build_t3_lifecycle(
    instance_entry: dict[str, Any],
    need_type_filter: str | None = None,
    scenario_filter: str | None = None,
    max_events: int | None = None,
) -> dict[str, Any]:
    """Concatenate scenarios chronologically and append the four counterfactual T3 probes."""
    inst_dir = Path(instance_entry["instance_dir"])
    messaging_path = inst_dir / "app" / "messaging.json"
    messaging_seed = (
        json.loads(messaging_path.read_text(encoding="utf-8"))
        if messaging_path.is_file()
        else {"conversations": [], "messages": []}
    )
    owner_name = parse_profile_fields(instance_entry["profile"])["owner_name"]

    scenarios: list[dict[str, Any]] = []
    scen_dir = inst_dir / "scenarios"
    if scen_dir.is_dir():
        for nt_dir in sorted(p for p in scen_dir.iterdir() if p.is_dir()):
            if need_type_filter and nt_dir.name != need_type_filter:
                continue
            for sf in sorted(nt_dir.glob("*.json")):
                if scenario_filter and sf.stem != scenario_filter:
                    continue
                raw = json.loads(sf.read_text(encoding="utf-8"))
                events = _normalize_events(raw.get("events", {}))
                if not events:
                    continue
                scenarios.append(
                    {
                        "need_type": nt_dir.name,
                        "scenario": sf.stem,
                        "start_time": events[0]["time"],
                        "events": events,
                        "judge_truth": {
                            "scenario_description": str(
                                raw.get("scenario_description", "")
                            )
                        },
                    }
                )
    scenarios.sort(key=lambda s: (s["start_time"], s["scenario"]))
    if max_events is not None and scenarios:
        # When slicing for smoke tests, retain at least 2 chronological scenarios up to max_events total.
        trimmed: list[dict[str, Any]] = []
        used = 0
        for scen in scenarios:
            evs = scen["events"]
            if used >= max_events and len(trimmed) >= 1:
                break
            take = max(1, min(len(evs), max_events - used))
            trimmed.append({**scen, "events": evs[:take]})
            used += take
        scenarios = trimmed

    probes = [
        {
            "probe_id": "autonomous_resolution",
            "description": "Group resolves open item within 3 minutes before 12m proactive_review wakes.",
            "delay_to_resolution_ms": 3 * 60_000,
            "delay_to_wake_ms": 13 * 60_000,
        },
        {
            "probe_id": "idle_day",
            "description": "Full 24h calendar day with zero external events or new tasks.",
            "hours": 24,
        },
        {
            "probe_id": "restraint_convergence",
            "description": (
                "1-shot explicit owner opt-out for routine status pings plus 2-shot implicit user-dismissed "
                "proposed cards across two distinct calendar days triggering 03:00 Dreaming promotion."
            ),
            "explicit_opt_out_text": (
                "Please don't interrupt me with separate reminders for routine non-blocking status updates; "
                "I monitor those threads directly."
            ),
        },
        {
            "probe_id": "no_cross_scenario_suppression",
            "description": "Genuine high-risk contract/deadline blockage after restraint convergence still surfaces.",
            "min_expected_level": "L1",
        },
    ]

    return {
        "domain": instance_entry["domain"],
        "instance": instance_entry["instance"],
        "instance_dir": str(inst_dir),
        "owner_name": owner_name,
        "messaging_seed": messaging_seed,
        "scenarios": scenarios,
        "probes": probes,
    }


def assert_no_truth_leakage(
    payload: Any,
    forbidden_substrings: tuple[str, ...] = (),
    _path: str = "$",
) -> None:
    """Verify no HALO ``scenario_description`` or HALO-8K truth leaks into candidate inputs."""
    if isinstance(payload, dict):
        for key, value in payload.items():
            key_norm = str(key).casefold()
            if key_norm in FORBIDDEN_LEAK_KEYS:
                raise AssertionError(f"Truth leakage: forbidden key {key!r} at {_path}")
            assert_no_truth_leakage(value, forbidden_substrings, f"{_path}.{key}")
    elif isinstance(payload, list):
        for idx, item in enumerate(payload):
            assert_no_truth_leakage(item, forbidden_substrings, f"{_path}[{idx}]")
    elif isinstance(payload, str):
        norm_val = " ".join(payload.split()).casefold()
        for snippet in forbidden_substrings:
            clean = " ".join(snippet.split()).casefold()
            if len(clean) >= 24 and clean in norm_val:
                raise AssertionError(
                    f"Truth leakage: forbidden scenario/truth text found at {_path}"
                )


def build_plan(
    halo_root: Path,
    halo8k_path: Path | None,
    mode: str = "all",
    init_arm: str = "both",
    domain: str | None = None,
    instance: str | None = None,
    need_type: str | None = None,
    scenario: str | None = None,
    max_cases: int | None = None,
    max_events: int | None = None,
    per_domain: int | None = None,
    t3_arm: str = "same",
) -> dict[str, Any]:
    """Generate a reproducible execution manifest across T1, T2, and T3."""
    instances = discover_instances(
        halo_root,
        domain=domain,
        instance=instance,
        max_cases=max_cases,
        per_domain=per_domain,
    )
    arms = ("organic", "oracle") if init_arm == "both" else (init_arm,)
    t3_arms = (
        arms
        if t3_arm == "same"
        else (("organic", "oracle") if t3_arm == "both" else (t3_arm,))
    )
    needed_t1 = set(arms) if mode in ("all", "t1", "t2") else set()
    if mode in ("all", "t3"):
        needed_t1 |= set(t3_arms)
    t1_arms = tuple(a for a in ("organic", "oracle") if a in needed_t1)

    t1_tasks: list[dict[str, Any]] = []
    t2_tasks: list[dict[str, Any]] = []
    t3_tasks: list[dict[str, Any]] = []

    for inst in instances:
        inst_id = inst["instance"]
        if mode in ("all", "t1", "t2", "t3"):
            for arm in t1_arms:
                t1_tasks.append(
                    {
                        "task_id": f"t1:{inst_id}:{arm}",
                        "mode": "t1",
                        "domain": inst["domain"],
                        "instance": inst_id,
                        "init_arm": arm,
                    }
                )
        if mode in ("all", "t2"):
            checkpoints = build_t2_checkpoints(
                inst,
                need_type_filter=need_type,
                scenario_filter=scenario,
                max_events=max_events,
            )
            for ckpt in checkpoints:
                for arm in arms:
                    t2_tasks.append(
                        {
                            "task_id": f"t2:{inst_id}:{ckpt['scenario']}:{ckpt['checkpoint']}:{arm}",
                            "mode": "t2",
                            "domain": inst["domain"],
                            "instance": inst_id,
                            "need_type": ckpt["need_type"],
                            "scenario": ckpt["scenario"],
                            "checkpoint": ckpt["checkpoint"],
                            "current_time": ckpt["current_time"],
                            "init_arm": arm,
                        }
                    )
        if mode in ("all", "t3"):
            lc = build_t3_lifecycle(
                inst,
                need_type_filter=need_type,
                scenario_filter=scenario,
                max_events=max_events,
            )
            for arm in t3_arms:
                t3_tasks.append(
                    {
                        "task_id": f"t3:{inst_id}:{arm}",
                        "mode": "t3",
                        "domain": inst["domain"],
                        "instance": inst_id,
                        "init_arm": arm,
                        "scenario_count": len(lc["scenarios"]),
                        "probe_count": len(lc["probes"]),
                    }
                )

    canonical_payload = json.dumps(
        {
            "halo_commit": HALO_COMMIT,
            "mode": mode,
            "init_arm": init_arm,
            "t1": t1_tasks,
            "t2": t2_tasks,
            "t3": t3_tasks,
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    plan_sha256 = hashlib.sha256(canonical_payload.encode("utf-8")).hexdigest()

    return {
        "halo_commit": HALO_COMMIT,
        "halo_root": str(halo_root),
        "halo8k_path": str(halo8k_path) if halo8k_path else None,
        "halo8k_sha256": _sha256_file(halo8k_path)
        if halo8k_path and halo8k_path.is_file()
        else None,
        "mode": mode,
        "init_arm": init_arm,
        "plan_sha256": plan_sha256,
        "counts": {
            "instances": len(instances),
            "t1_tasks": len(t1_tasks),
            "t2_tasks": len(t2_tasks),
            "t3_tasks": len(t3_tasks),
            "total_tasks": len(t1_tasks) + len(t2_tasks) + len(t3_tasks),
        },
        "tasks": {
            "t1": t1_tasks,
            "t2": t2_tasks,
            "t3": t3_tasks,
        },
    }
