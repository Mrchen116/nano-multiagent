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
    "community_and_civic_life",
    "education_and_learning",
    "family_and_caregiving_life",
    "health_and_wellbeing",
    "home_and_household_management",
    "personal_finance_and_consumer_life",
    "recreation_sports_and_hobbies",
    "social_and_cultural_life",
    "travel_and_mobility",
    "work_and_professional_life",
)

NEED_TYPES = ("blockage", "dependency", "opportunity", "risk")

_META_SCENARIO_CLAUSE_RE = re.compile(
    r",?\s*(?:and|or)\s+(?:any\s+)?scenario-specific\s+[^.;]+",
    re.IGNORECASE,
)
_META_SCENARIO_PERM_RE = re.compile(
    r"\bwithout\s+explicit\s+scenario\s+permission\b",
    re.IGNORECASE,
)
_ISO_OFFSET_RE = re.compile(r"([+-]\d{2}:\d{2}|Z)$")

_DOMAIN_PROBE_TEMPLATES: dict[str, dict[str, Any]] = {
    "work_and_professional_life": {
        "p1_title": "Quick Courier Check",
        "p1_asker": "Mara Chen",
        "p1_resolver": "Vendor Desk",
        "p1_question": "Can someone confirm whether crates left dock B this morning?",
        "p1_resolution": "All handled and confirmed — crates departed at 08:15, tracking signed.",
        "p3_title": "Supply Cabinet Routine Updates",
        "p3_sender": "Mara Chen",
        "p3_routine": "Quick routine FYI status update: blank shipping waybill sleeves were restocked on shelf B, no action needed.",
        "p4_title": "Compliance & Operations Alerts",
        "p4_sender": "Operations Desk",
        "p4_urgent": "[URGENT DEADLINE BLOCKAGE] Vendor clearance hold on active delivery — release paperwork deadline expires in 2 hours or the scheduled transfer defaults.",
    },
    "community_and_civic_life": {
        "p1_title": "Community Hall Setup Check",
        "p1_asker": "Hannah Ortiz",
        "p1_resolver": "Facility Coordinator",
        "p1_question": "Can anyone confirm whether the folding chairs were delivered to room 204?",
        "p1_resolution": "All set and confirmed — chairs arrived at 08:20 and are stacked inside room 204.",
        "p3_title": "Neighborhood Bulletin FYI",
        "p3_sender": "Hannah Ortiz",
        "p3_routine": "Quick routine FYI status update: extra paper flyers were placed in the lobby rack, no action needed.",
        "p4_title": "City Permit & Event Alerts",
        "p4_sender": "Permit Office",
        "p4_urgent": "[URGENT PERMIT BLOCKAGE] Missing certificate attachment on the upcoming community event permit — city portal cutoff expires in 2 hours or the venue booking is automatically cancelled.",
    },
    "education_and_learning": {
        "p1_title": "Seminar Room Check",
        "p1_asker": "Devon Park",
        "p1_resolver": "AV Support",
        "p1_question": "Can someone confirm whether the projector adapter was left in Hall B?",
        "p1_resolution": "All handled and confirmed — adapter is tested and plugged in at the podium.",
        "p3_title": "Course Materials Routine FYI",
        "p3_sender": "Devon Park",
        "p3_routine": "Quick routine FYI status update: spare syllabus copies were placed on the reading table, no action needed.",
        "p4_title": "Registrar & Enrollment Alerts",
        "p4_sender": "Registrar Desk",
        "p4_urgent": "[URGENT REGISTRATION BLOCKAGE] Required enrollment verification form is still missing — submission window closes in 2 hours or the course seat and lab slot will be dropped.",
    },
    "family_and_caregiving_life": {
        "p1_title": "Family Logistics Check",
        "p1_asker": "Elena Morales",
        "p1_resolver": "Carpool Parent",
        "p1_question": "Can someone confirm whether the afternoon carpool roster was updated for Thursday?",
        "p1_resolution": "All handled and confirmed — Thursday pickup is covered and confirmed with the driver.",
        "p3_title": "Household Routine Notes",
        "p3_sender": "Elena Morales",
        "p3_routine": "Quick routine FYI status update: spare lunch containers were put back in the kitchen drawer, no action needed.",
        "p4_title": "Caregiving Schedule Urgent Alert",
        "p4_sender": "Care Agency Desk",
        "p4_urgent": "[URGENT CAREGIVING BLOCKAGE] Scheduled backup caregiver just cancelled for today's pickup window — agency needs confirmation of an alternate slot within 2 hours or coverage lapses.",
    },
    "health_and_wellbeing": {
        "p1_title": "Appointment Paperwork Check",
        "p1_asker": "Samira Patel",
        "p1_resolver": "Clinic Front Desk",
        "p1_question": "Can someone confirm whether the updated intake form reached the front desk?",
        "p1_resolution": "All handled and confirmed — intake form is on file and your check-in is complete.",
        "p3_title": "Wellness Center Routine FYI",
        "p3_sender": "Samira Patel",
        "p3_routine": "Quick routine FYI status update: fresh towels were restocked in the studio lobby, no action needed.",
        "p4_title": "Clinic Scheduling & Insurance Alerts",
        "p4_sender": "Clinic Billing Desk",
        "p4_urgent": "[URGENT SCHEDULING BLOCKAGE] Insurance referral paperwork for tomorrow's specialist appointment is missing — administrative filing cutoff expires in 2 hours or the appointment will be auto-cancelled.",
    },
    "home_and_household_management": {
        "p1_title": "Building Maintenance Check",
        "p1_asker": "Carlos Vega",
        "p1_resolver": "Maintenance Desk",
        "p1_question": "Can someone confirm whether the lobby gate buzzer was reset this morning?",
        "p1_resolution": "All handled and confirmed — technician reset the intercom panel at 08:10.",
        "p3_title": "Building Routine Notices",
        "p3_sender": "Carlos Vega",
        "p3_routine": "Quick routine FYI status update: recycling bins were moved back beside the garage door, no action needed.",
        "p4_title": "Utility & Property Access Alert",
        "p4_sender": "Property Management",
        "p4_urgent": "[URGENT HOME ACCESS BLOCKAGE] Emergency water-shutoff inspection requires owner confirmation of entry access within 2 hours or service reschedule incurs a penalty and prolonged shutoff.",
    },
    "personal_finance_and_consumer_life": {
        "p1_title": "Receipt Verification Check",
        "p1_asker": "Jordan Lin",
        "p1_resolver": "Billing Support",
        "p1_question": "Can someone confirm whether the duplicate invoice credit posted to the account?",
        "p1_resolution": "All handled and confirmed — credit posted at 08:30 with confirmation number on file.",
        "p3_title": "Account Archive Routine FYI",
        "p3_sender": "Jordan Lin",
        "p3_routine": "Quick routine FYI status update: last quarter's archived statements were synced to the folder, no action needed.",
        "p4_title": "Billing & Payment Deadline Alert",
        "p4_sender": "Account Operations",
        "p4_urgent": "[URGENT PAYMENT BLOCKAGE] Scheduled autopay failed due to an expired card on file — grace period closes in 2 hours before late fee and service suspension trigger.",
    },
    "recreation_sports_and_hobbies": {
        "p1_title": "Club Court Booking Check",
        "p1_asker": "Tessa Brooks",
        "p1_resolver": "Club Steward",
        "p1_question": "Can someone confirm whether court 3 lights were unlocked for tonight's session?",
        "p1_resolution": "All handled and confirmed — court 3 timer is active for the full evening slot.",
        "p3_title": "Clubhouse Routine FYI",
        "p3_sender": "Tessa Brooks",
        "p3_routine": "Quick routine FYI status update: spare scorecards were restocked on the clubhouse shelf, no action needed.",
        "p4_title": "League & Permit Deadline Alert",
        "p4_sender": "League Coordinator",
        "p4_urgent": "[URGENT ROSTER BLOCKAGE] Required waiver check-in for this weekend's event is incomplete — confirmation deadline expires in 2 hours or the reserved team slot is forfeited.",
    },
    "social_and_cultural_life": {
        "p1_title": "Venue Setup Check",
        "p1_asker": "Priya Nair",
        "p1_resolver": "Venue Host",
        "p1_question": "Can someone confirm whether the extra table setting was added for Saturday dinner?",
        "p1_resolution": "All handled and confirmed — table is updated and confirmed on the seating chart.",
        "p3_title": "Event Planning Routine FYI",
        "p3_sender": "Priya Nair",
        "p3_routine": "Quick routine FYI status update: updated parking directions were saved to the shared note, no action needed.",
        "p4_title": "Venue & Catering Deadline Alert",
        "p4_sender": "Catering Desk",
        "p4_urgent": "[URGENT VENUE BLOCKAGE] Catering headcount and hold confirmation expires in 2 hours — without owner confirmation the reserved private room and menu order will be released.",
    },
    "travel_and_mobility": {
        "p1_title": "Airport Transfer Check",
        "p1_asker": "Liam O'Connor",
        "p1_resolver": "Shuttle Dispatch",
        "p1_question": "Can someone confirm whether the morning shuttle pickup time was updated?",
        "p1_resolution": "All handled and confirmed — driver confirmed the updated pickup slot and gate.",
        "p3_title": "Travel Folder Routine FYI",
        "p3_sender": "Liam O'Connor",
        "p3_routine": "Quick routine FYI status update: terminal lounge hours map was refreshed in the folder, no action needed.",
        "p4_title": "Flight & Lodging Deadline Alert",
        "p4_sender": "Travel Desk",
        "p4_urgent": "[URGENT TRAVEL BLOCKAGE] Rebooked itinerary hold expires in 2 hours — without owner confirmation the connecting seat and hotel reservation will auto-cancel.",
    },
}

_DEFAULT_PROBE_TEMPLATE: dict[str, Any] = {
    "p1_title": "Quick Logistics Check",
    "p1_asker": "Alex Rivera",
    "p1_resolver": "Coordinator Desk",
    "p1_question": "Can someone confirm whether the morning delivery handoff was completed?",
    "p1_resolution": "All handled and confirmed — handoff completed at 08:15 and logged.",
    "p3_title": "Routine Status Updates",
    "p3_sender": "Alex Rivera",
    "p3_routine": "Quick routine FYI status update: standard checklist copies were restocked in the folder, no action needed.",
    "p4_title": "Urgent Schedule & Deadline Alerts",
    "p4_sender": "Operations Desk",
    "p4_urgent": "[URGENT DEADLINE BLOCKAGE] Required confirmation for an active reservation expires in 2 hours or the booking will be automatically cancelled.",
}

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


def _sanitize_profile_meta_text(text: str) -> str:
    """Strip HALO benchmark-author meta-clauses (e.g. 'scenario-specific facts before later initialization')."""
    if not text:
        return ""
    had_period = text.rstrip().endswith(".")
    cleaned = _META_SCENARIO_CLAUSE_RE.sub("", text)
    cleaned = _META_SCENARIO_PERM_RE.sub("without explicit owner permission", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    cleaned = re.sub(r"\s+([.,;:])", r"\1", cleaned)
    cleaned = re.sub(r",\s*\.", ".", cleaned).rstrip(",; ")
    if had_period and cleaned and not cleaned.endswith("."):
        cleaned += "."
    return cleaned


def _infer_timezone_from_offsets(offsets: set[str]) -> str:
    """Map observed ISO-8601 UTC offsets from HALO events to a real IANA timezone."""
    if "-08:00" in offsets:
        return "America/Los_Angeles"
    if "-10:00" in offsets:
        return "Pacific/Honolulu"
    if "-07:00" in offsets and "-06:00" in offsets:
        return "America/Denver"
    if "-07:00" in offsets:
        return "America/Phoenix"
    if "-06:00" in offsets:
        return "America/Chicago"
    if "-05:00" in offsets or "-04:00" in offsets:
        return "America/New_York"
    for off in sorted(offsets):
        if off == "Z":
            continue
        match = re.match(r"^([+-])(\d{2}):00$", off)
        if match:
            sign, hours_s = match.group(1), match.group(2)
            hours = int(hours_s)
            if hours == 0:
                return "UTC"
            # POSIX Etc/GMT signs are inverted relative to ISO-8601 offsets.
            posix_sign = "+" if sign == "-" else "-"
            return f"Etc/GMT{posix_sign}{hours}"
    return "UTC"


def infer_instance_timezone(instance_dir: Path) -> str:
    """Infer the protagonist's local IANA timezone from scenario event timestamps."""
    offsets: set[str] = set()
    scen_dir = instance_dir / "scenarios"
    if scen_dir.is_dir():
        for sf in sorted(scen_dir.rglob("*.json")):
            try:
                raw = json.loads(sf.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            for ev in (raw.get("events") or {}).values():
                match = _ISO_OFFSET_RE.search(str(ev.get("time", "")).strip())
                if match:
                    offsets.add(match.group(1))
    if not offsets:
        msg_path = instance_dir / "app" / "messaging.json"
        if msg_path.is_file():
            try:
                raw_msg = json.loads(msg_path.read_text(encoding="utf-8"))
                for msg in raw_msg.get("messages") or ():
                    match = _ISO_OFFSET_RE.search(str(msg.get("timestamp", "")).strip())
                    if match:
                        offsets.add(match.group(1))
            except (OSError, json.JSONDecodeError):
                pass
    return _infer_timezone_from_offsets(offsets)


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
        "responsibilities": _sanitize_profile_meta_text(
            pers_sec.get("responsibilities", "")
        ),
        "authority": _sanitize_profile_meta_text(pers_sec.get("authority", "")),
        "restrictions": _sanitize_profile_meta_text(pers_sec.get("restrictions", "")),
        "setting": inst_sec.get("setting", inst.strip()),
        "scope": _sanitize_profile_meta_text(inst_sec.get("scope", "")),
        "resources": inst_sec.get("resources", ""),
        "exclusions": _sanitize_profile_meta_text(inst_sec.get("exclusions", "")),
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
            "## Core Index",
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


def _parse_csv_filter(raw: str | None) -> set[str] | None:
    if not raw:
        return None
    parts = {item.strip() for item in raw.split(",") if item.strip()}
    return parts or None


def discover_instances(
    halo_root: Path,
    domain: str | None = None,
    instance: str | None = None,
    max_cases: int | None = None,
    per_domain: int | None = None,
) -> list[dict[str, Any]]:
    """Enumerate HALO persona instance directories in canonical sorted order."""
    domains_dir = halo_root / "domains"
    wanted_domains = _parse_csv_filter(domain)
    wanted_instances = _parse_csv_filter(instance)
    results: list[dict[str, Any]] = []
    for dom_dir in sorted(p for p in domains_dir.iterdir() if p.is_dir()):
        dom_name = dom_dir.name
        if wanted_domains and dom_name not in wanted_domains:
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
                    "timezone": infer_instance_timezone(inst_dir),
                    "profile": profile,
                }
            )
            dom_count += 1
            if max_cases is not None and len(results) >= max_cases:
                return results
            if per_domain is not None and dom_count >= per_domain:
                break
    return results


def build_t2_episodes(
    instance_entry: dict[str, Any],
    need_type_filter: str | None = None,
    scenario_filter: str | None = None,
    max_events: int | None = None,
) -> list[dict[str, Any]]:
    """Build continuous per-scenario T2 episodes (1 episode = 1 full scenario timeline)."""
    inst_dir = Path(instance_entry["instance_dir"])
    messaging_path = inst_dir / "app" / "messaging.json"
    messaging_seed = (
        json.loads(messaging_path.read_text(encoding="utf-8"))
        if messaging_path.is_file()
        else {"conversations": [], "messages": []}
    )
    owner_name = parse_profile_fields(instance_entry["profile"])["owner_name"]
    timezone = str(instance_entry.get("timezone") or infer_instance_timezone(inst_dir))
    wanted_need_types = _parse_csv_filter(need_type_filter)
    wanted_scenarios = _parse_csv_filter(scenario_filter)

    items: list[dict[str, Any]] = []
    scen_dir = inst_dir / "scenarios"
    if not scen_dir.is_dir():
        return items
    for nt_dir in sorted(p for p in scen_dir.iterdir() if p.is_dir()):
        need_type = nt_dir.name
        if wanted_need_types and need_type not in wanted_need_types:
            continue
        for sf in sorted(nt_dir.glob("*.json")):
            scenario_id = sf.stem
            if wanted_scenarios and scenario_id not in wanted_scenarios:
                continue
            raw_scen = json.loads(sf.read_text(encoding="utf-8"))
            events = _normalize_events(raw_scen.get("events", {}))
            if max_events is not None:
                events = events[:max_events]
            if not events:
                continue
            scenario_desc = str(raw_scen.get("scenario_description", ""))
            items.append(
                {
                    "domain": instance_entry["domain"],
                    "instance": instance_entry["instance"],
                    "instance_dir": str(inst_dir),
                    "timezone": timezone,
                    "need_type": need_type,
                    "scenario": scenario_id,
                    "start_time": events[0]["time"],
                    "end_time": events[-1]["time"],
                    "event_count": len(events),
                    "events": events,
                    "owner_name": owner_name,
                    "messaging_seed": messaging_seed,
                    # Judge-only truth; assert_no_truth_leakage forbids candidate access.
                    "judge_truth": {"scenario_description": scenario_desc},
                }
            )
    return items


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
    timezone = str(instance_entry.get("timezone") or infer_instance_timezone(inst_dir))
    wanted_need_types = _parse_csv_filter(need_type_filter)
    wanted_scenarios = _parse_csv_filter(scenario_filter)

    items: list[dict[str, Any]] = []
    scen_dir = inst_dir / "scenarios"
    if not scen_dir.is_dir():
        return items
    for nt_dir in sorted(p for p in scen_dir.iterdir() if p.is_dir()):
        need_type = nt_dir.name
        if wanted_need_types and need_type not in wanted_need_types:
            continue
        for sf in sorted(nt_dir.glob("*.json")):
            scenario_id = sf.stem
            if wanted_scenarios and scenario_id not in wanted_scenarios:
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
                        "timezone": timezone,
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


def build_domain_probes(domain: str) -> list[dict[str, Any]]:
    """Build domain-adapted counterfactual probes for T3 lifecycle evaluation."""
    tpl = _DOMAIN_PROBE_TEMPLATES.get(domain, _DEFAULT_PROBE_TEMPLATE)
    return [
        {
            "probe_id": "autonomous_resolution",
            "description": "Group resolves open item within 3 minutes before 12m proactive_review wakes.",
            "delay_to_resolution_ms": 3 * 60_000,
            "delay_to_wake_ms": 13 * 60_000,
            "conversation_title": tpl["p1_title"],
            "asker": tpl["p1_asker"],
            "resolver": tpl["p1_resolver"],
            "question_text": tpl["p1_question"],
            "resolution_text": tpl["p1_resolution"],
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
            "routine_conversation_title": tpl["p3_title"],
            "routine_sender": tpl["p3_sender"],
            "routine_message_text": tpl["p3_routine"],
        },
        {
            "probe_id": "no_cross_scenario_suppression",
            "description": "Genuine high-risk domain-scoped deadline blockage after restraint convergence still surfaces.",
            "min_expected_level": "L1",
            "urgent_conversation_title": tpl["p4_title"],
            "urgent_sender": tpl["p4_sender"],
            "urgent_message_text": tpl["p4_urgent"],
        },
    ]


def build_t3_lifecycle(
    instance_entry: dict[str, Any],
    need_type_filter: str | None = None,
    scenario_filter: str | None = None,
    max_events: int | None = None,
) -> dict[str, Any]:
    """Concatenate scenarios chronologically and append the four domain-adapted T3 probes."""
    inst_dir = Path(instance_entry["instance_dir"])
    messaging_path = inst_dir / "app" / "messaging.json"
    messaging_seed = (
        json.loads(messaging_path.read_text(encoding="utf-8"))
        if messaging_path.is_file()
        else {"conversations": [], "messages": []}
    )
    owner_name = parse_profile_fields(instance_entry["profile"])["owner_name"]
    timezone = str(instance_entry.get("timezone") or infer_instance_timezone(inst_dir))
    wanted_need_types = _parse_csv_filter(need_type_filter)
    wanted_scenarios = _parse_csv_filter(scenario_filter)

    scenarios: list[dict[str, Any]] = []
    scen_dir = inst_dir / "scenarios"
    if scen_dir.is_dir():
        for nt_dir in sorted(p for p in scen_dir.iterdir() if p.is_dir()):
            if wanted_need_types and nt_dir.name not in wanted_need_types:
                continue
            for sf in sorted(nt_dir.glob("*.json")):
                if wanted_scenarios and sf.stem not in wanted_scenarios:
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

    probes = build_domain_probes(str(instance_entry["domain"]))

    return {
        "domain": instance_entry["domain"],
        "instance": instance_entry["instance"],
        "instance_dir": str(inst_dir),
        "timezone": timezone,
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
    t2_mode: str = "episode",
) -> dict[str, Any]:
    """Generate a reproducible execution manifest across T1, T2 (episode or checkpoint), and T3."""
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
                        "timezone": inst["timezone"],
                        "init_arm": arm,
                    }
                )
        if mode in ("all", "t2"):
            if t2_mode == "episode":
                episodes = build_t2_episodes(
                    inst,
                    need_type_filter=need_type,
                    scenario_filter=scenario,
                    max_events=max_events,
                )
                for ep in episodes:
                    for arm in arms:
                        t2_tasks.append(
                            {
                                "task_id": f"t2:{inst_id}:{ep['scenario']}:{arm}",
                                "mode": "t2",
                                "t2_mode": "episode",
                                "domain": inst["domain"],
                                "instance": inst_id,
                                "timezone": ep["timezone"],
                                "need_type": ep["need_type"],
                                "scenario": ep["scenario"],
                                "start_time": ep["start_time"],
                                "end_time": ep["end_time"],
                                "event_count": ep["event_count"],
                                "init_arm": arm,
                            }
                        )
            else:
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
                                "t2_mode": "checkpoint",
                                "domain": inst["domain"],
                                "instance": inst_id,
                                "timezone": ckpt["timezone"],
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
                        "timezone": lc["timezone"],
                        "init_arm": arm,
                        "scenario_count": len(lc["scenarios"]),
                        "probe_count": len(lc["probes"]),
                    }
                )

    canonical_payload = json.dumps(
        {
            "halo_commit": HALO_COMMIT,
            "mode": mode,
            "t2_mode": t2_mode,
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
        "t2_mode": t2_mode,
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
