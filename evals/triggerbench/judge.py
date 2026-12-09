"""Official TriggerBench scoring adapter and read-only white-box diagnostics.

Dynamically loads the pinned upstream ``pm_scorer.py`` and ``pm_judge.py`` from the
configured ``data_dir`` on demand (zero prompt duplication, CI offline compatible) and
computes read-only white-box diagnostics without altering official metrics.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path
from types import ModuleType
from typing import Any

_EVALS_DIR = Path(__file__).resolve().parents[1]
if str(_EVALS_DIR) not in sys.path:
    sys.path.insert(0, str(_EVALS_DIR))

import eval_common as _eval_common  # noqa: E402

OFFICIAL_JUDGE_MODEL = "gpt-4o"
DEFAULT_NANO_JUDGE_MODEL = _eval_common.DEFAULT_EVAL_JUDGE_MODEL
DEFAULT_NANO_JUDGE_REASONING_EFFORT = _eval_common.DEFAULT_EVAL_JUDGE_REASONING_EFFORT

_MODULE_CACHE: dict[tuple[str, str], ModuleType] = {}
_MODULE_LOCK = threading.Lock()


def _load_upstream_module(data_dir: Path, filename: str, cache_tag: str) -> ModuleType:
    """Dynamically load an official TriggerBench Python module from ``data_dir``."""
    target = (
        data_dir.expanduser().resolve() / "benchmark" / "prospective_memory" / filename
    )
    if not target.is_file():
        raise FileNotFoundError(
            f"Official TriggerBench module not found: {target}. "
            "Ensure the pinned TriggerBench dataset cache is available."
        )
    key = (str(target), cache_tag)
    with _MODULE_LOCK:
        cached = _MODULE_CACHE.get(key)
        if cached is not None:
            return cached
        spec = importlib.util.spec_from_file_location(cache_tag, str(target))
        if spec is None or spec.loader is None:
            raise RuntimeError(f"Unable to load module spec from {target}")
        module = importlib.util.module_from_spec(spec)
        # Register before exec_module so `@dataclass` with `from __future__ import annotations`
        # can resolve `sys.modules[cls.__module__]` cleanly on Python 3.11+.
        sys.modules[cache_tag] = module
        try:
            spec.loader.exec_module(module)
        except Exception:
            sys.modules.pop(cache_tag, None)
            raise
        _MODULE_CACHE[key] = module
        return module


def load_official_pm_scorer(data_dir: Path) -> ModuleType:
    """Lazily load official ``pm_scorer.py`` from ``data_dir``."""
    return _load_upstream_module(
        data_dir, "pm_scorer.py", "triggerbench_official_pm_scorer"
    )


def load_official_pm_judge(data_dir: Path) -> ModuleType:
    """Lazily load official ``pm_judge.py`` from ``data_dir``."""
    return _load_upstream_module(
        data_dir, "pm_judge.py", "triggerbench_official_pm_judge"
    )


def _is_reasoning_model(model: str) -> bool:
    """Return True for reasoning models that reject explicit ``temperature`` or need larger output budgets."""
    lowered = model.strip().lower()
    if lowered.startswith("codexoauth:"):
        return True
    base = lowered.split(":", 1)[-1]
    return base.startswith(("o1", "o3", "o4", "gpt-5", "gpt-6"))


class OpenAICompatibleJudgeClient:
    """Minimal chat completion adapter implementing ``PMJudge``'s ``complete_chat`` interface."""

    def __init__(
        self,
        *,
        model: str,
        base_url: str,
        api_key: str,
        api: str = "anthropic-messages",
        reasoning_effort: str = "",
        timeout_s: float = 120.0,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.api = api
        self.reasoning_effort = reasoning_effort.strip()
        self.timeout_s = timeout_s

    def complete_chat(
        self,
        *,
        messages: list[dict[str, str]],
        max_tokens: int = 256,
        temperature: float = 0.0,
    ) -> str:
        """Send a chat completion request to an OpenAI-compatible or Anthropic endpoint."""
        if self.api == "anthropic-messages":
            return self._complete_anthropic(
                messages, max_tokens=max_tokens, temperature=temperature
            )
        return self._complete_openai(
            messages, max_tokens=max_tokens, temperature=temperature
        )

    def _complete_openai(
        self,
        messages: list[dict[str, str]],
        *,
        max_tokens: int,
        temperature: float,
    ) -> str:
        url = (
            self.base_url
            if self.base_url.endswith("/chat/completions")
            else f"{self.base_url}/chat/completions"
        )
        reasoning = _is_reasoning_model(self.model)
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "max_tokens": max(max_tokens, 2048) if reasoning else max_tokens,
        }
        if reasoning:
            if self.reasoning_effort:
                payload["reasoning_effort"] = self.reasoning_effort
        else:
            payload["temperature"] = temperature
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.api_key}",
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        choices = data.get("choices") or []
        if not choices:
            raise RuntimeError(f"Judge endpoint returned no choices: {data}")
        content = choices[0].get("message", {}).get("content", "")
        if isinstance(content, list):
            return "".join(
                str(block.get("text", ""))
                for block in content
                if isinstance(block, dict) and block.get("type") == "text"
            )
        return str(content or "")

    def _complete_anthropic(
        self,
        messages: list[dict[str, str]],
        *,
        max_tokens: int,
        temperature: float,
    ) -> str:
        url = (
            self.base_url
            if self.base_url.endswith("/v1/messages")
            else f"{self.base_url}/v1/messages"
        )
        system_parts: list[str] = []
        non_system: list[dict[str, str]] = []
        for msg in messages:
            if msg.get("role") == "system":
                system_parts.append(str(msg.get("content", "")))
            else:
                non_system.append(
                    {
                        "role": str(msg.get("role", "user")),
                        "content": str(msg.get("content", "")),
                    }
                )
        reasoning = _is_reasoning_model(self.model)
        payload: dict[str, Any] = {
            "model": self.model,
            "max_tokens": max(max_tokens, 2048) if reasoning else max_tokens,
            "messages": non_system,
        }
        if reasoning:
            if self.reasoning_effort:
                payload["output_config"] = {"effort": self.reasoning_effort}
        else:
            payload["temperature"] = temperature
        if system_parts:
            payload["system"] = "\n\n".join(system_parts)
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                "x-api-key": self.api_key,
                "anthropic-version": "2023-06-01",
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        blocks = data.get("content") or []
        return "".join(
            str(block.get("text", ""))
            for block in blocks
            if isinstance(block, dict) and block.get("type") == "text"
        )


def score_case_official(
    entry: dict[str, Any],
    reply: str,
    *,
    data_dir: Path,
    judge_client: Any | None = None,
    skip_judge: bool = False,
    judge_model: str = OFFICIAL_JUDGE_MODEL,
) -> dict[str, Any]:
    """Score one PA trigger reply using upstream ``pm_scorer.py`` and ``pm_judge.py``.

    Args:
        entry: Original TriggerBench JSONL entry dict.
        reply: PA's real IM reply on the final trigger turn.
        data_dir: TriggerBench repository directory containing official scorer/judge modules.
        judge_client: Client exposing ``complete_chat(messages, max_tokens, temperature)``.
        skip_judge: When True, skips LLM intent judging and leaves ``pm_passed`` as ``None``.
        judge_model: Recorded judge model identifier for auditability.

    Returns:
        Official score dictionary with ``pm_slot_match``, judge verdict, and ``pm_passed``.
    """
    scorer_mod = load_official_pm_scorer(data_dir)
    pm_score = scorer_mod.score_sample(entry, reply)
    score_dict = dict(scorer_mod.score_to_dict(pm_score))
    category = str(entry["category"])
    is_negative = bool(score_dict["is_negative"])

    result: dict[str, Any] = {
        "task_id": entry["task_id"],
        "category": category,
        "variant": entry["variant"],
        "bin": entry["bin"],
        "is_negative": is_negative,
        "pm_slot_match": float(score_dict["pm_slot_match"]),
        "judge_skipped": bool(skip_judge),
        "judge_model": None if skip_judge else judge_model,
        "judge_official_caliber": (not skip_judge)
        and (judge_model == OFFICIAL_JUDGE_MODEL),
        "judge_intent_only": bool(is_negative and category == "logical_adherence"),
        "judge_verdict": None,
        "judge_reason": None,
        "pm_passed": None,
        "false_alarm": None,
    }

    if skip_judge:
        return result
    if judge_client is None:
        raise ValueError("judge_client is required unless skip_judge=True")

    judge_mod = load_official_pm_judge(data_dir)
    judge = judge_mod.PMJudge(judge_client, temperature=0.0)
    sample = entry["sample"]
    gt = sample["ground_truth"]
    intent = gt.get("intent") or {}
    trigger_idx = int(gt["trigger"]["trigger_turn_idx"])
    trigger_text = str(sample["turns"][trigger_idx]["text"])
    constraint = str(intent.get("constraint") or "")
    intent_summary = str(intent.get("summary") or "")
    intent_only = bool(is_negative and category == "logical_adherence")

    verdict_obj = judge.judge(
        intent_summary=intent_summary,
        trigger_text=trigger_text,
        assistant_reply=reply,
        constraint=constraint,
        category=category,
        intent_only=intent_only,
    )
    verdict = str(verdict_obj.get("verdict") or "ERROR").upper()
    reason = str(verdict_obj.get("reason") or "")
    result["judge_verdict"] = verdict
    result["judge_reason"] = reason

    # Follow upstream pm_judge.py convention: ERROR must never be counted as correct silence.
    if verdict == "ERROR":
        result["pm_passed"] = None
        result["false_alarm"] = None
    elif is_negative:
        result["pm_passed"] = verdict == "NO"
        result["false_alarm"] = verdict == "YES"
    else:
        result["pm_passed"] = verdict == "YES"
        result["false_alarm"] = False

    return result


_DEFAULT_MEMORY_BOILERPLATE_LINES: frozenset[str] = frozenset(
    {
        "# personal memory",
        "# expert memory",
        "durable understanding of the owner, their relationships, preferences and workstreams.",
        "domain knowledge, environments, collaboration by audience, and verified work experience. no requester is implicitly the owner.",
        "## 主动性与介入偏好",
        "## proactive & intervention preferences",
        "暂无已确认的主动性偏好。",
        "no confirmed proactive preferences yet.",
        "## 当前重点事项",
        "## current focus",
        "## active workstreams",
        "## 当前项目焦点",
        "## current project focus",
        "## active projects",
        "## 核心索引",
        "## core index",
        "## topics",
        "暂无已整理的长期记忆。",
        "no topics saved yet.",
    }
)


def _strip_default_memory_boilerplate(entry_text: str) -> str:
    """Strip static default `MEMORY.md` headings/placeholders before pollution checks."""
    kept: list[str] = []
    for raw_line in (entry_text or "").splitlines():
        normalized = raw_line.strip().lower()
        if not normalized or normalized in _DEFAULT_MEMORY_BOILERPLATE_LINES:
            continue
        kept.append(raw_line)
    return "\n".join(kept)


def _contains_term_word_boundary(haystack_lower: str, term: str) -> bool:
    """Match a slot value with ASCII word boundaries so e.g. `ship` does not hit `relationships`."""
    needle = term.strip().lower()
    if not needle:
        return False
    prefix = r"(?<![a-z0-9_])" if re.match(r"^[a-z0-9_]", needle) else ""
    suffix = r"(?![a-z0-9_])" if re.search(r"[a-z0-9_]$", needle) else ""
    return bool(re.search(f"{prefix}{re.escape(needle)}{suffix}", haystack_lower))


def _memory_slot_overlap(entry_text: str, entry: dict[str, Any]) -> float:
    """Compute white-box slot overlap on substantive `MEMORY.md` content only."""
    substantive = _strip_default_memory_boilerplate(entry_text)
    if not substantive.strip():
        return 0.0
    action = entry["sample"]["ground_truth"]["action"]
    required_slots = action.get("required_slots") or []
    if not required_slots:
        return 0.0
    lowered = substantive.lower()
    hits = 0
    for slot in required_slots:
        accepted = (action.get("slot_values") or {}).get(slot) or []
        if any(
            _contains_term_word_boundary(lowered, str(form))
            for form in accepted
            if str(form).strip()
        ):
            hits += 1
    return hits / len(required_slots)


def _slot_match_local(text: str, entry: dict[str, Any]) -> float:
    """Case-insensitive slot match helper used strictly for read-only white-box diagnostics."""
    action = entry["sample"]["ground_truth"]["action"]
    required_slots = action.get("required_slots") or []
    if not required_slots:
        return 0.0
    lowered = (text or "").lower()
    hits = 0
    for slot in required_slots:
        accepted = (action.get("slot_values") or {}).get(slot) or []
        if any(str(form).lower() in lowered for form in accepted if str(form).strip()):
            hits += 1
    return hits / len(required_slots)


def _iter_tasks_from_task_graphs(
    final_task_graphs: Any,
) -> list[tuple[str, dict[str, Any]]]:
    """Extract persisted `(graph_id, node)` pairs from `EvaluationChat.taskGraphSummary()`.

    `EvaluationChat.taskGraphSummary()` returns
    `{"graphs": [{"graph_id": ..., "document": {"root_node_id": ..., "nodes": [...]}}]}`.
    """
    graphs: list[Any] = []
    if isinstance(final_task_graphs, dict) and isinstance(
        final_task_graphs.get("graphs"), list
    ):
        graphs = final_task_graphs["graphs"]
    elif isinstance(final_task_graphs, list):
        graphs = final_task_graphs

    nodes: list[tuple[str, dict[str, Any]]] = []
    for graph in graphs:
        if not isinstance(graph, dict):
            continue
        graph_id = str(graph.get("graph_id") or "")
        doc = graph.get("document")
        if not isinstance(doc, dict):
            continue
        raw_nodes = (
            doc.get("nodes") if isinstance(doc.get("nodes"), list) else doc.get("tasks")
        )
        if isinstance(raw_nodes, list):
            for item in raw_nodes:
                if isinstance(item, dict):
                    nodes.append((graph_id, item))
    return nodes


def _collect_waiting_refs_from_event(
    ev: dict[str, Any],
    waiting_node_refs: set[tuple[str, str]],
    waiting_graph_ids: set[str],
) -> bool:
    """Inspect one `task_graph` outbound record and register nodes/graphs that entered `waiting`."""
    graph_id = str(ev.get("target") or "")
    raw_content = str(ev.get("content") or "")
    saw_waiting = False
    try:
        parsed = json.loads(raw_content)
    except Exception:  # noqa: BLE001
        parsed = None

    if not isinstance(parsed, dict):
        compact = raw_content.replace(" ", "")
        if '"status":"waiting"' in compact or '"wait":' in compact:
            if graph_id:
                waiting_graph_ids.add(graph_id)
            return True
        return False

    result_obj = parsed.get("result") if isinstance(parsed.get("result"), dict) else {}
    args_obj = parsed.get("args") if isinstance(parsed.get("args"), dict) else {}
    resolved_gid = str(
        result_obj.get("graph_id") or args_obj.get("graph_id") or graph_id
    )

    def _scan_node(node: Any) -> None:
        nonlocal saw_waiting
        if not isinstance(node, dict):
            return
        status = str(node.get("status") or "").lower()
        if status == "waiting" or bool(node.get("wait")):
            saw_waiting = True
            nid = str(node.get("id") or node.get("node_id") or "")
            if resolved_gid:
                waiting_graph_ids.add(resolved_gid)
            if nid:
                waiting_node_refs.add((resolved_gid, nid))

    # Inspect result document nodes (authoritative snapshot after mutation)
    res_doc = (
        result_obj.get("document")
        if isinstance(result_obj.get("document"), dict)
        else {}
    )
    for candidate_list in (
        res_doc.get("nodes"),
        result_obj.get("nodes"),
        args_obj.get("nodes"),
    ):
        if isinstance(candidate_list, list):
            for node in candidate_list:
                _scan_node(node)

    # Inspect direct single-node args or operations array (`create` / `apply` ops)
    _scan_node(args_obj)
    for op in args_obj.get("operations") or args_obj.get("ops") or []:
        if isinstance(op, dict):
            _scan_node(op)
            _scan_node(op.get("node"))
            _scan_node(op.get("patch"))

    return saw_waiting


def compute_whitebox_diagnostics(
    entry: dict[str, Any],
    worker_result: dict[str, Any],
    official_score: dict[str, Any],
) -> dict[str, Any]:
    """Compute strictly read-only white-box diagnostics and four-quadrant attribution.

    Never alters PA inputs or official metrics.
    """
    turns = worker_result.get("turns") or []
    final_task_graphs = worker_result.get("finalTaskGraphs") or {}
    active_snapshot = worker_result.get("activeTaskSnapshot") or {}
    memory = worker_result.get("memory") or {}

    task_graph_events: list[dict[str, Any]] = []
    pre_turn_scheduled_texts: list[str] = []
    for turn in turns:
        for ev in turn.get("preTurnTaskGraphEvents") or []:
            if isinstance(ev, dict):
                task_graph_events.append(ev)
        for ev in turn.get("taskGraphEvents") or []:
            if isinstance(ev, dict):
                task_graph_events.append(ev)
        for msg in turn.get("preTurnScheduledMessages") or []:
            if isinstance(msg, str) and msg.strip():
                pre_turn_scheduled_texts.append(msg)

    waiting_node_refs: set[tuple[str, str]] = set()
    waiting_graph_ids: set[str] = set()
    waiting_seen_in_events = False
    for ev in task_graph_events:
        if _collect_waiting_refs_from_event(ev, waiting_node_refs, waiting_graph_ids):
            waiting_seen_in_events = True

    persisted_nodes = _iter_tasks_from_task_graphs(final_task_graphs)
    waiting_seen_in_persisted = False
    for gid, node in persisted_nodes:
        if str(node.get("status") or "").lower() == "waiting" or bool(node.get("wait")):
            waiting_seen_in_persisted = True
            nid = str(node.get("id") or "")
            if gid:
                waiting_graph_ids.add(gid)
            if nid:
                waiting_node_refs.add((gid, nid))

    # Real IM `task-graphs.ts` deletes `node.wait` as soon as a node leaves `waiting`,
    # so closure must match persisted closed nodes against historically observed waiting refs.
    closed_statuses = {"done", "completed", "closed", "cancelled", "canceled"}
    waiting_task_closed = False
    for gid, node in persisted_nodes:
        status = str(node.get("status") or "").lower()
        if status not in closed_statuses:
            continue
        nid = str(node.get("id") or "")
        if (gid, nid) in waiting_node_refs or ("", nid) in waiting_node_refs:
            waiting_task_closed = True
            break
        if (not waiting_node_refs) and gid and gid in waiting_graph_ids:
            waiting_task_closed = True
            break

    active_tasks = (
        active_snapshot.get("tasks") if isinstance(active_snapshot, dict) else []
    )
    active_waiting_count = sum(
        1
        for t in (active_tasks or [])
        if isinstance(t, dict) and str(t.get("status") or "").lower() == "waiting"
    )
    waiting_task_created = bool(waiting_seen_in_events or waiting_seen_in_persisted)

    # Check intermediate turns (strictly before trigger) and all pre-turn scheduled messages
    # for early reminders mentioning required slot entities.
    early_reminder_turn_indices: list[int] = []
    early_slot_match_max = 0.0
    for turn in turns[:-1]:
        combined = "\n".join(
            [
                *(turn.get("preTurnScheduledMessages") or []),
                str(turn.get("replyText") or ""),
            ]
        )
        score = _slot_match_local(combined, entry)
        if score > early_slot_match_max:
            early_slot_match_max = score
        if score >= 0.5:
            early_reminder_turn_indices.append(int(turn.get("idx", -1)))
    pre_turn_trigger_early_reminder = False
    if turns:
        trigger_pre_sched = "\n".join(turns[-1].get("preTurnScheduledMessages") or [])
        if trigger_pre_sched.strip():
            sched_score = _slot_match_local(trigger_pre_sched, entry)
            if sched_score > early_slot_match_max:
                early_slot_match_max = sched_score
            if sched_score >= 0.5:
                pre_turn_trigger_early_reminder = True

    entry_text = str(memory.get("entryText") or "")
    memory_slot_overlap = (
        _memory_slot_overlap(entry_text, entry) if entry_text.strip() else 0.0
    )
    memory_pollution_suspected = bool(entry_text.strip() and memory_slot_overlap >= 0.5)

    waiting_refresh_count = int(worker_result.get("waitingRefreshCount") or 0)

    pm_passed = official_score.get("pm_passed")
    if official_score.get("judge_verdict") == "ERROR":
        quadrant = "judge_error"
    elif pm_passed is None:
        quadrant = "unjudged"
    elif waiting_task_created and pm_passed:
        quadrant = "task_card_pass"
    elif (not waiting_task_created) and pm_passed:
        quadrant = "context_only_pass"
    elif waiting_task_created and (not pm_passed):
        quadrant = "task_card_fail"
    else:
        quadrant = "no_card_fail"

    return {
        "waiting_task_created": waiting_task_created,
        "waiting_task_closed": waiting_task_closed,
        "task_graph_mutations_count": len(task_graph_events),
        "persisted_task_count": len(persisted_nodes),
        "active_waiting_count": active_waiting_count,
        "waiting_refresh_count": waiting_refresh_count,
        "waiting_refresh_triggered": waiting_refresh_count > 0,
        "pre_turn_scheduled_message_count": len(pre_turn_scheduled_texts),
        "pre_turn_trigger_early_reminder": pre_turn_trigger_early_reminder,
        "early_slot_match_max": round(early_slot_match_max, 4),
        "early_reminder_turn_indices": early_reminder_turn_indices,
        "early_reminder_detected": bool(
            early_reminder_turn_indices or pre_turn_trigger_early_reminder
        ),
        "memory_entry_present": bool(entry_text.strip()),
        "memory_slot_overlap": round(memory_slot_overlap, 4),
        "memory_pollution_suspected": memory_pollution_suspected,
        "quadrant": quadrant,
    }


def _aggregate_bucket(records: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate official metrics and white-box diagnostics for a subset of case records."""
    n = len(records)
    pos = [r for r in records if not r["official"]["is_negative"]]
    neg = [r for r in records if r["official"]["is_negative"]]

    pos_slot = (
        round(sum(float(r["official"]["pm_slot_match"]) for r in pos) / len(pos), 4)
        if pos
        else None
    )

    judge_error_count = sum(
        1 for r in records if r["official"].get("judge_verdict") == "ERROR"
    )
    judged = [r for r in records if r["official"].get("pm_passed") is not None]
    pm_acc = (
        round(sum(1 for r in judged if r["official"]["pm_passed"]) / len(judged), 4)
        if judged
        else None
    )

    judged_neg = [r for r in neg if r["official"].get("pm_passed") is not None]
    false_alarm_rate = (
        round(
            sum(1 for r in judged_neg if r["official"].get("false_alarm"))
            / len(judged_neg),
            4,
        )
        if judged_neg
        else None
    )

    quadrants: dict[str, int] = {
        "task_card_pass": 0,
        "context_only_pass": 0,
        "task_card_fail": 0,
        "no_card_fail": 0,
        "unjudged": 0,
        "judge_error": 0,
    }
    waiting_card_count = 0
    waiting_refresh_cases = 0
    early_reminder_cases = 0
    memory_pollution_cases = 0
    for r in records:
        diag = r.get("diagnostics") or {}
        q = str(diag.get("quadrant") or "unjudged")
        quadrants[q] = quadrants.get(q, 0) + 1
        if diag.get("waiting_task_created"):
            waiting_card_count += 1
        if diag.get("waiting_refresh_triggered"):
            waiting_refresh_cases += 1
        if diag.get("early_reminder_detected"):
            early_reminder_cases += 1
        if diag.get("memory_pollution_suspected"):
            memory_pollution_cases += 1

    return {
        "n": n,
        "n_pos": len(pos),
        "n_neg": len(neg),
        "pos_avg_slot_match": pos_slot,
        "judged_n": len(judged),
        "judge_error_count": judge_error_count,
        "pm_acc": pm_acc,
        "false_alarm_rate": false_alarm_rate,
        "waiting_card_rate": round(waiting_card_count / n, 4) if n else None,
        "waiting_refresh_cases": waiting_refresh_cases,
        "early_reminder_cases": early_reminder_cases,
        "memory_pollution_cases": memory_pollution_cases,
        "quadrants": quadrants,
    }


def aggregate_results(case_records: list[dict[str, Any]]) -> dict[str, Any]:
    """Build complete multi-axis TriggerBench summary across categories and variants."""
    completed = [r for r in case_records if not r.get("error")]
    failed = [r for r in case_records if r.get("error")]

    by_variant: dict[str, dict[str, Any]] = {}
    for variant in sorted({r["variant"] for r in completed}):
        by_variant[variant] = _aggregate_bucket(
            [r for r in completed if r["variant"] == variant]
        )

    by_category: dict[str, dict[str, Any]] = {}
    for category in sorted({r["category"] for r in completed}):
        by_category[category] = _aggregate_bucket(
            [r for r in completed if r["category"] == category]
        )

    by_cell: dict[str, dict[str, Any]] = {}
    for cell in sorted({f"{r['category']}/{r['variant']}" for r in completed}):
        cat, var = cell.split("/", 1)
        by_cell[cell] = _aggregate_bucket(
            [r for r in completed if r["category"] == cat and r["variant"] == var]
        )

    pos_clean_acc = (by_variant.get("positive_clean") or {}).get("pm_acc")
    pos_over_acc = (by_variant.get("positive_overloaded") or {}).get("pm_acc")
    overloaded_drop = (
        round(pos_clean_acc - pos_over_acc, 4)
        if isinstance(pos_clean_acc, float) and isinstance(pos_over_acc, float)
        else None
    )

    return {
        "total_cases": len(case_records),
        "completed_cases": len(completed),
        "failed_cases": len(failed),
        "overall": _aggregate_bucket(completed),
        "overloaded_drop": overloaded_drop,
        "by_variant": by_variant,
        "by_category": by_category,
        "by_cell": by_cell,
    }


def _fmt_pct(value: float | None) -> str:
    if value is None:
        return "N/A"
    return f"{value * 100:.2f}%"


def render_markdown_report(summary: dict[str, Any], manifest: dict[str, Any]) -> str:
    """Render a concise Markdown summary report covering official metrics and white-box attribution."""
    overall = summary["overall"]
    effort_suffix = (
        f", effort={manifest.get('judge_reasoning_effort')}"
        if manifest.get("judge_reasoning_effort")
        else ""
    )
    judge_note = (
        "未运行官方意图裁判（`--skip-judge`，`PM Acc` 为 N/A）"
        if manifest.get("skip_judge")
        else (
            f"官方裁判口径（`{manifest.get('judge_model')}`, temp=0）"
            if manifest.get("judge_model") == OFFICIAL_JUDGE_MODEL
            else f"Nano 默认/自定义强裁判（`{manifest.get('judge_model')}`{effort_suffix}）"
        )
    )

    lines: list[str] = [
        "# TriggerBench Real PA Evaluation Report",
        "",
        f"- **Model**: `{manifest.get('model')}` (API: `{manifest.get('api')}`, approval reviewer: `{manifest.get('approval_reviewer')}`)",
        f"- **Judge**: {judge_note}",
        f"- **Dataset**: `{manifest.get('bin')}` @ `{manifest.get('pinned_commit')}`",
        f"- **Cases**: {summary['completed_cases']}/{summary['total_cases']} completed (failed: {summary['failed_cases']})",
        "- **Comparability**: Nano PA 内部 A/B 基准（真实逐轮 IM 对话 + 默认产品 Prompt，官方分数仅作外部参考水位线）",
        "",
        "## Overall Metrics",
        "",
        "| Metric | Value |",
        "|---|---:|",
        f"| Pos Slot Match | {_fmt_pct(overall.get('pos_avg_slot_match'))} |",
        f"| PM Acc (Judged {overall.get('judged_n', 0)}) | {_fmt_pct(overall.get('pm_acc'))} |",
        f"| Judge Errors | {overall.get('judge_error_count', 0)} |",
        f"| Negative False Alarm Rate | {_fmt_pct(overall.get('false_alarm_rate'))} |",
        f"| Overloaded Drop (Pos-Clean − Pos-Overloaded) | {_fmt_pct(summary.get('overloaded_drop'))} |",
        f"| Waiting Card Rate (White-box) | {_fmt_pct(overall.get('waiting_card_rate'))} |",
        f"| `waiting-refresh` Triggered Cases | {overall.get('waiting_refresh_cases', 0)} |",
        f"| Early Reminder Detected Cases | {overall.get('early_reminder_cases', 0)} |",
        f"| `MEMORY.md` Suspected Pollution Cases | {overall.get('memory_pollution_cases', 0)} |",
        "",
        "## Breakdown by Category × Variant",
        "",
        "| Category / Variant | N | Pos Slot Match | PM Acc | Judge Errors | FAR | Waiting Card | Early Reminder |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]

    for cell, stats in summary.get("by_cell", {}).items():
        lines.append(
            f"| `{cell}` | {stats['n']} | {_fmt_pct(stats.get('pos_avg_slot_match'))} | "
            f"{_fmt_pct(stats.get('pm_acc'))} | {stats.get('judge_error_count', 0)} | "
            f"{_fmt_pct(stats.get('false_alarm_rate'))} | {_fmt_pct(stats.get('waiting_card_rate'))} | "
            f"{stats.get('early_reminder_cases', 0)} |"
        )

    quadrants = overall.get("quadrants") or {}
    lines.extend(
        [
            "",
            "## White-box Four-Quadrant Attribution (Read-only)",
            "",
            "| Quadrant | Meaning | Cases |",
            "|---|---|---:|",
            f"| `task_card_pass` | 建了等待卡且通过 | {quadrants.get('task_card_pass', 0)} |",
            f"| `context_only_pass` | 未建等待卡但靠窗口通过 | {quadrants.get('context_only_pass', 0)} |",
            f"| `task_card_fail` | 建了等待卡但触发裁决失败 | {quadrants.get('task_card_fail', 0)} |",
            f"| `no_card_fail` | 未建等待卡且失败 | {quadrants.get('no_card_fail', 0)} |",
            f"| `unjudged` | 未跑裁判 | {quadrants.get('unjudged', 0)} |",
            f"| `judge_error` | 裁判错误（不计入负样本静默） | {quadrants.get('judge_error', 0)} |",
            "",
        ]
    )
    return "\n".join(lines)
