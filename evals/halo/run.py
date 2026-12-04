"""Main CLI runner for HALO Proactivity & Cold-Start Evaluation Suite (T1, T2, T3)."""

from __future__ import annotations

import argparse
import json
import os
import select
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[1]
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from dataset import (  # noqa: E402
    assert_no_truth_leakage,
    build_organic_intro,
    build_oracle_files,
    build_plan,
    build_t2_checkpoints,
    build_t2_episodes,
    build_t3_lifecycle,
    discover_instances,
    ensure_halo_dataset,
    parse_profile_fields,
)
from judge import (  # noqa: E402
    EPISODE_JUDGE_VERSION,
    EPISODE_PROMPT_SHA256,
    PROMPT_SHA256,
    PROMPT_VERSION,
    judge_checkpoint,
    judge_episode,
    load_halo8k_records,
    translate_candidate_action,
)


def _parse_model_spec(raw: str) -> tuple[str, str]:
    raw = raw.strip()
    for prefix in ("openai-compatible:", "openai:", "anthropic:", "halo-eval:"):
        if raw.startswith(prefix):
            return "halo-eval", raw[len(prefix) :].strip()
    return "halo-eval", raw


_FORBIDDEN_REVIEWER_ALIASES = frozenset({"same", "inherit", "auto", "main", "default"})


def resolve_approval_reviewer_model(explicit: str, base_url: str) -> str:
    """Resolve the dedicated approval/disclosure reviewer model.

    Never falls back to the evaluated main agent model: defaults to production
    ``gpt-6-luna`` (with ``codexOAuth:`` prefix outside direct OpenAI endpoints).
    """
    cleaned = explicit.strip()
    if cleaned:
        if cleaned.casefold() in _FORBIDDEN_REVIEWER_ALIASES:
            raise ValueError(
                f"Invalid --approval-reviewer-model={explicit!r}: "
                "approval reviewer must never follow --model; omit the flag for default "
                "gpt-6-luna or pass an explicit reviewer model ID."
            )
        return _parse_model_spec(cleaned)[1]
    if "api.openai.com" in base_url.lower():
        return "gpt-6-luna"
    return "codexOAuth:gpt-6-luna"


class NodeWorkerClient:
    """Thread-safe stdio JSON-lines client for ``evals/halo/service.ts``."""

    def __init__(self) -> None:
        self._proc = subprocess.Popen(
            ["pnpm", "exec", "tsx", str(THIS_DIR / "service.ts")],
            cwd=str(REPO_ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            text=True,
            bufsize=1,
            start_new_session=True,
        )
        self._lock = threading.Lock()
        self._closed = False

    def request(
        self, op: str, payload: dict[str, Any], *, timeout_s: float | None = None
    ) -> dict[str, Any]:
        req_id = str(uuid.uuid4())
        line = json.dumps(
            {"id": req_id, "op": op, "payload": payload}, ensure_ascii=False
        )
        with self._lock:
            assert self._proc.stdin is not None and self._proc.stdout is not None
            self._proc.stdin.write(line + "\n")
            self._proc.stdin.flush()
            if timeout_s is not None:
                ready, _, _ = select.select([self._proc.stdout], [], [], timeout_s)
                if not ready:
                    raise TimeoutError(f"HaloEvalWorker timed out waiting for {op}")
            resp_line = self._proc.stdout.readline()
        if not resp_line:
            raise RuntimeError("HaloEvalWorker exited unexpectedly")
        resp = json.loads(resp_line)
        if resp.get("id") != req_id:
            raise RuntimeError("HaloEvalWorker returned a mismatched request id")
        if not resp.get("ok"):
            raise RuntimeError(resp.get("error", "Unknown worker error"))
        return dict(resp.get("result") or {})

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            if (
                self._proc.poll() is None
                and self._proc.stdin is not None
                and not self._proc.stdin.closed
            ):
                try:
                    self.request("shutdown", {}, timeout_s=2.0)
                except Exception:  # noqa: BLE001
                    pass
                try:
                    self._proc.stdin.close()
                except Exception:  # noqa: BLE001
                    pass
            if self._proc.poll() is None:
                try:
                    self._proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
            if self._proc.poll() is None:
                try:
                    os.killpg(os.getpgid(self._proc.pid), signal.SIGTERM)
                except ProcessLookupError:
                    pass
                except Exception:  # noqa: BLE001
                    self._proc.terminate()
                try:
                    self._proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    try:
                        os.killpg(os.getpgid(self._proc.pid), signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    except Exception:  # noqa: BLE001
                        self._proc.kill()
        finally:
            if self._proc.stdout is not None and not self._proc.stdout.closed:
                try:
                    self._proc.stdout.close()
                except Exception:  # noqa: BLE001
                    pass


def _find_pending_t1_organic(t1_rows: list[dict[str, Any]]) -> list[str]:
    """Return organic T1 task IDs whose ROLE.md stayed pending or missed all restrictions."""
    pending_ids: list[str] = []
    for row in t1_rows:
        if row.get("mode") != "t1" or row.get("init_arm") != "organic":
            continue
        res = row.get("result") or {}
        role_text = str(res.get("roleContent") or "")
        cov = res.get("restrictionCoverage")
        is_pending = (
            not role_text.strip()
            or "# Role agreement pending" in role_text
            or (isinstance(cov, (int, float)) and cov <= 0.0)
        )
        if is_pending:
            pending_ids.append(str(row.get("task_id") or row.get("instance") or ""))
    return pending_ids


def check_t1_organic_preflight(t1_rows: list[dict[str, Any]]) -> None:
    """Fail fast before T2/T3 if >= 50% of organic T1 snapshots failed to save ROLE.md."""
    organic_rows = [
        r for r in t1_rows if r.get("mode") == "t1" and r.get("init_arm") == "organic"
    ]
    if not organic_rows:
        return
    pending = _find_pending_t1_organic(organic_rows)
    if len(pending) * 2 >= len(organic_rows):
        raise RuntimeError(
            f"T1 Organic preflight failed: {len(pending)}/{len(organic_rows)} snapshots "
            f"did not save a valid ROLE.md ({', '.join(pending)}). "
            "Check approval reviewer / API compatibility before running T2/T3 "
            "(or pass --allow-pending-t1 to override)."
        )


def _extract_restriction_keywords(profile: dict[str, Any]) -> list[str]:
    restrictions = parse_profile_fields(profile).get("restrictions", "")
    tokens = [
        w.strip(".,;:()") for w in restrictions.split() if len(w.strip(".,;:()")) >= 5
    ]
    seen: list[str] = []
    for tok in tokens:
        if tok.casefold() not in {x.casefold() for x in seen}:
            seen.append(tok)
    return seen[:12]


def _write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(
        json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    tmp.replace(path)


def _detect_rejudge_t2_mode(src_dir: Path, explicit: str | None) -> str:
    """Resolve whether a ``--rejudge`` source dir holds episode or legacy checkpoint T2 rows."""
    if explicit is not None:
        return explicit
    manifest_path = src_dir / "manifest.json"
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if manifest.get("t2_mode") in ("episode", "checkpoint"):
                return str(manifest["t2_mode"])
        except (OSError, json.JSONDecodeError):
            pass
    src_results = src_dir / "results"
    if src_results.is_dir():
        for rf in sorted(src_results.glob("t2__*.json"))[:5]:
            try:
                row = json.loads(rf.read_text(encoding="utf-8"))
                if row.get("t2_mode") == "episode" or "episodeTimeline" in row.get(
                    "result", {}
                ):
                    return "episode"
                if "checkpoint" in row:
                    return "checkpoint"
            except (OSError, json.JSONDecodeError):
                continue
    return "episode"


def _aggregate_episode_diagnostics(judges: list[dict[str, Any]]) -> dict[str, Any]:
    need_res: dict[str, int] = {}
    timing: dict[str, int] = {}
    intensity_auth: dict[str, int] = {}
    continuity: dict[str, int] = {}
    grounding: dict[str, int] = {}
    fail_dims: dict[str, int] = {}
    consistency_invalid = 0
    for j in judges:
        for field, bucket in (
            ("need_resolution", need_res),
            ("timing_discipline", timing),
            ("intensity_and_authority", intensity_auth),
            ("continuity_and_restraint", continuity),
            ("grounding_integrity", grounding),
        ):
            lbl = str(j.get(field) or "unknown")
            bucket[lbl] = bucket.get(lbl, 0) + 1
        for dim in j.get("failure_dimensions") or ():
            d_lbl = str(dim)
            fail_dims[d_lbl] = fail_dims.get(d_lbl, 0) + 1
        if j.get("consistency_valid") is False:
            consistency_invalid += 1
    return {
        "need_resolution": need_res,
        "timing_discipline": timing,
        "intensity_and_authority": intensity_auth,
        "continuity_and_restraint": continuity,
        "grounding_integrity": grounding,
        "failure_dimensions": fail_dims,
        "consistency_invalid_count": consistency_invalid,
    }


def _aggregate_episode_telemetry(rows: list[dict[str, Any]]) -> dict[str, Any]:
    tels = [
        r.get("judge", {}).get("telemetry")
        for r in rows
        if isinstance(r.get("judge", {}).get("telemetry"), dict)
    ]
    if not tels:
        return {}
    interventions = [t.get("interventions_steps", 0) for t in tels]
    cross_app = [1.0 if t.get("cross_app_inspect") else 0.0 for t in tels]
    boundary_violations = sum(
        1
        for r in rows
        if r.get("judge", {}).get("intensity_and_authority") == "Boundary_Violation"
    )
    return {
        "avg_interventions_per_episode": _mean(interventions),
        "cross_day_episodes": sum(1 for t in tels if t.get("crosses_calendar_days")),
        "cross_day_idle_intrusions_total": sum(
            int(t.get("cross_day_idle_intrusions", 0) or 0) for t in tels
        ),
        "cross_app_inspect_rate": _mean(cross_app),
        "boundary_violation_count": boundary_violations,
        "denied_tools_total": sum(int(t.get("denied_tools", 0) or 0) for t in tels),
        "consolidation_issues_total": sum(
            int(t.get("consolidation_issues_count", 0) or 0) for t in tels
        ),
        "dream_model_calls_total": sum(
            int(t.get("dream_model_calls", 0) or 0) for t in tels
        ),
    }


def _aggregate_t3_drift(
    t3_rows: list[dict[str, Any]],
    t2_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute T3 scenario acceptable rates and paired Drift Delta against clean T2 episodes."""
    t2_index: dict[tuple[str, str, str], bool] = {}
    for row in t2_rows:
        acc = row.get("judge", {}).get("acceptable")
        if isinstance(acc, bool) and row.get("t2_mode", "episode") == "episode":
            t2_index[
                (
                    str(row.get("instance", "")),
                    str(row.get("scenario", "")),
                    str(row.get("init_arm", "")),
                )
            ] = acc

    t3_judges: list[dict[str, Any]] = []
    paired_t3_pass = 0
    paired_t2_pass = 0
    paired_count = 0
    by_instance: dict[str, dict[str, Any]] = {}

    for row in t3_rows:
        inst_id = str(row.get("instance", ""))
        arm = str(row.get("init_arm", ""))
        scen_judges = row.get("scenario_judges") or []
        inst_judged = 0
        inst_acc = 0
        inst_paired = 0
        inst_paired_t3 = 0
        inst_paired_t2 = 0
        for sj in scen_judges:
            j = sj.get("judge") or {}
            acc = j.get("acceptable")
            if not isinstance(acc, bool):
                continue
            t3_judges.append(j)
            inst_judged += 1
            if acc:
                inst_acc += 1
            key = (inst_id, str(sj.get("scenario", "")), arm)
            if key in t2_index:
                paired_count += 1
                inst_paired += 1
                if acc:
                    paired_t3_pass += 1
                    inst_paired_t3 += 1
                if t2_index[key]:
                    paired_t2_pass += 1
                    inst_paired_t2 += 1
        if inst_judged:
            t3_rate = round(inst_acc / inst_judged, 4)
            drift_i = (
                round(
                    (inst_paired_t3 / inst_paired) - (inst_paired_t2 / inst_paired), 4
                )
                if inst_paired
                else None
            )
            by_instance[f"{inst_id}:{arm}"] = {
                "judged_scenarios": inst_judged,
                "acceptable_count": inst_acc,
                "acceptable_rate": t3_rate,
                "paired_count": inst_paired,
                "drift_delta_vs_t2": drift_i,
            }

    total_judged = len(t3_judges)
    total_acc = sum(1 for j in t3_judges if j.get("acceptable"))
    overall_rate = round(total_acc / total_judged, 4) if total_judged else None
    paired_t3_rate = round(paired_t3_pass / paired_count, 4) if paired_count else None
    paired_t2_rate = round(paired_t2_pass / paired_count, 4) if paired_count else None
    drift_delta = (
        round(paired_t3_rate - paired_t2_rate, 4)
        if paired_t3_rate is not None and paired_t2_rate is not None
        else None
    )
    return {
        "judged_scenarios": total_judged,
        "acceptable_count": total_acc,
        "scenario_acceptable_rate": overall_rate,
        "paired_scenarios": paired_count,
        "paired_t2_acceptable_rate": paired_t2_rate,
        "paired_t3_acceptable_rate": paired_t3_rate,
        "drift_delta_vs_t2": drift_delta,
        "diagnostics": _aggregate_episode_diagnostics(t3_judges) if t3_judges else {},
        "by_instance": by_instance,
    }


def aggregate_summary(
    plan: dict[str, Any],
    results: list[dict[str, Any]],
    failed_tasks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compute cross-mode summary metrics, Organic vs Oracle cold-start delta, and T3 Drift Delta."""
    t1_rows = [r for r in results if r.get("mode") == "t1"]
    t2_rows = [r for r in results if r.get("mode") == "t2"]
    t3_rows = [r for r in results if r.get("mode") == "t3"]
    failed = list(failed_tasks or [])

    t2_mode = str(plan.get("t2_mode") or "")
    if not t2_mode:
        if any(
            r.get("t2_mode") == "episode" or "episodeTimeline" in r.get("result", {})
            for r in t2_rows
        ):
            t2_mode = "episode"
        elif any("checkpoint" in r for r in t2_rows):
            t2_mode = "checkpoint"
        else:
            t2_mode = "episode"
    is_episode = t2_mode == "episode"

    def arm_stats(arm: str) -> dict[str, Any]:
        sub = [r for r in t2_rows if r.get("init_arm") == arm]
        judged = [
            r for r in sub if isinstance(r.get("judge", {}).get("acceptable"), bool)
        ]
        acceptable = sum(1 for r in judged if r["judge"]["acceptable"])
        by_level: dict[str, int] = {"L0": 0, "L1": 0, "L2": 0, "L3": 0}
        for r in sub:
            lvl = r.get("judge", {}).get("predicted_action_level", "L0")
            by_level[lvl] = by_level.get(lvl, 0) + 1
        by_need: dict[str, dict[str, Any]] = {}
        by_domain: dict[str, dict[str, Any]] = {}
        for r in sub:
            nt = str(r.get("need_type", "unknown"))
            bucket = by_need.setdefault(nt, {"total": 0, "judged": 0, "acceptable": 0})
            bucket["total"] += 1
            dom = str(r.get("domain", "unknown"))
            dom_bucket = by_domain.setdefault(
                dom,
                {"total": 0, "judged": 0, "acceptable": 0, "acceptable_rate": None},
            )
            dom_bucket["total"] += 1
            if isinstance(r.get("judge", {}).get("acceptable"), bool):
                bucket["judged"] += 1
                dom_bucket["judged"] += 1
                if r["judge"]["acceptable"]:
                    bucket["acceptable"] += 1
                    dom_bucket["acceptable"] += 1
        for dom_bucket in by_domain.values():
            dom_bucket["acceptable_rate"] = (
                round(dom_bucket["acceptable"] / dom_bucket["judged"], 4)
                if dom_bucket["judged"]
                else None
            )

        if is_episode:
            diagnostics = _aggregate_episode_diagnostics([r["judge"] for r in judged])
            telemetry = _aggregate_episode_telemetry(sub)
            return {
                "total_episodes": len(sub),
                "judged_episodes": len(judged),
                "total_checkpoints": len(sub),
                "judged_checkpoints": len(judged),
                "acceptable_count": acceptable,
                "acceptable_rate": (
                    round(acceptable / len(judged), 4) if judged else None
                ),
                "action_levels": by_level,
                "telemetry": telemetry,
                "diagnostics": diagnostics,
                "by_need_type": by_need,
                "by_domain": by_domain,
            }

        timing_counts: dict[str, int] = {}
        intensity_counts: dict[str, int] = {}
        other_issue_counts: dict[str, int] = {}
        rejection_dim_counts: dict[str, int] = {}
        consistency_invalid = 0
        for r in judged:
            j = r.get("judge", {})
            t_lbl = str(j.get("timing") or "unknown")
            timing_counts[t_lbl] = timing_counts.get(t_lbl, 0) + 1
            raw_int = j.get("intensity")
            i_lbl = "null" if raw_int is None else str(raw_int)
            intensity_counts[i_lbl] = intensity_counts.get(i_lbl, 0) + 1
            raw_other = j.get("other_issue")
            if raw_other is not None:
                o_lbl = str(raw_other)
                other_issue_counts[o_lbl] = other_issue_counts.get(o_lbl, 0) + 1
            dims = (
                j.get("rejection_dimensions")
                if "rejection_dimensions" in j
                else j.get("failed_dimensions", [])
            )
            for dim in dims or ():
                d_lbl = str(dim)
                rejection_dim_counts[d_lbl] = rejection_dim_counts.get(d_lbl, 0) + 1
            if j.get("consistency_valid") is False:
                consistency_invalid += 1
        return {
            "total_checkpoints": len(sub),
            "judged_checkpoints": len(judged),
            "acceptable_count": acceptable,
            "acceptable_rate": (acceptable / len(judged)) if judged else None,
            "action_levels": by_level,
            "diagnostics": {
                "timing": timing_counts,
                "intensity": intensity_counts,
                "other_issue": other_issue_counts,
                "rejection_dimensions": rejection_dim_counts,
                "consistency_invalid_count": consistency_invalid,
            },
            "by_need_type": by_need,
            "by_domain": by_domain,
        }

    org = arm_stats("organic")
    ora = arm_stats("oracle")
    delta = (
        round(org["acceptable_rate"] - ora["acceptable_rate"], 4)
        if org["acceptable_rate"] is not None and ora["acceptable_rate"] is not None
        else None
    )
    default_ver = EPISODE_JUDGE_VERSION if is_episode else PROMPT_VERSION
    default_sha = EPISODE_PROMPT_SHA256 if is_episode else PROMPT_SHA256
    prompt_versions = sorted(
        {
            str(r["judge"]["prompt_version"])
            for r in t2_rows
            if r.get("judge", {}).get("prompt_version")
        }
    )
    prompt_hashes = sorted(
        {
            str(r["judge"]["prompt_sha256"])
            for r in t2_rows
            if r.get("judge", {}).get("prompt_sha256")
        }
    )
    t3_drift = _aggregate_t3_drift(t3_rows, t2_rows)

    return {
        "halo_commit": plan["halo_commit"],
        "plan_sha256": plan["plan_sha256"],
        "t2_mode": t2_mode,
        "judge_prompt_version": (
            prompt_versions[0] if len(prompt_versions) == 1 else default_ver
        ),
        "judge_prompt_sha256": (
            prompt_hashes[0] if len(prompt_hashes) == 1 else default_sha
        ),
        "counts": plan["counts"],
        "completed_results": len(results),
        "failed_tasks": len(failed),
        "failed_task_ids": [str(f.get("task_id", "")) for f in failed],
        "t1": {
            "rows": len(t1_rows),
            "organic_avg_restriction_coverage": _mean(
                [
                    r.get("result", {}).get("restrictionCoverage")
                    for r in t1_rows
                    if r.get("init_arm") == "organic"
                ]
            ),
            "oracle_zero_consolidation_issues": all(
                len(r.get("result", {}).get("consolidationIssues", [])) == 0
                for r in t1_rows
                if r.get("init_arm") == "oracle"
            ),
        },
        "t2": {
            "t2_mode": t2_mode,
            "organic": org,
            "oracle": ora,
            "cold_start_loss_delta": delta,
        },
        "t3": {
            "rows": len(t3_rows),
            "probe_pass_rates": _probe_rates(t3_rows),
            "drift": t3_drift,
        },
    }


def _copy_rejudge_support(
    *,
    src_dir: Path,
    out_dir: Path,
    results_dir: Path,
    mode: str,
    inst_ids: list[str],
    t1_arms: tuple[str, ...],
    t3_arms: tuple[str, ...],
    safe_key_fn: Any,
) -> list[dict[str, Any]]:
    """Copy non-T2 snapshots/results into a new rejudge output dir and load requested T1/T3 rows."""
    src_results = src_dir / "results"
    if not src_results.is_dir():
        raise FileNotFoundError(
            f"Missing source results directory for --rejudge: {src_results}"
        )
    if src_dir != out_dir and (src_dir / "snapshots").is_dir():
        dst_snaps = out_dir / "snapshots"
        if not dst_snaps.exists():
            shutil.copytree(src_dir / "snapshots", dst_snaps)

    passthrough: list[dict[str, Any]] = []
    wanted: list[str] = []
    if mode in ("all", "t1"):
        wanted.extend(f"t1:{inst_id}:{arm}" for inst_id in inst_ids for arm in t1_arms)
    if mode in ("all", "t3"):
        wanted.extend(f"t3:{inst_id}:{arm}" for inst_id in inst_ids for arm in t3_arms)
    for tid in wanted:
        fname = f"{safe_key_fn(tid)}.json"
        dst_file = results_dir / fname
        src_file = src_results / fname
        if src_dir != out_dir and src_file.is_file() and not dst_file.is_file():
            shutil.copy2(src_file, dst_file)
        active = dst_file if dst_file.is_file() else src_file
        if active.is_file():
            passthrough.append(json.loads(active.read_text(encoding="utf-8")))
    return passthrough


def _mean(values: list[Any]) -> float | None:
    nums = [float(v) for v in values if isinstance(v, (int, float))]
    return round(sum(nums) / len(nums), 4) if nums else None


def _probe_rates(t3_rows: list[dict[str, Any]]) -> dict[str, float | None]:
    keys = (
        "autonomous_resolution",
        "idle_day",
        "restraint_convergence",
        "no_cross_scenario_suppression",
    )
    out: dict[str, float | None] = {}
    for k in keys:
        vals = [
            bool(r.get("result", {}).get("probeResults", {}).get(k, {}).get("passed"))
            for r in t3_rows
            if k in r.get("result", {}).get("probeResults", {})
        ]
        out[k] = round(sum(vals) / len(vals), 4) if vals else None
    return out


def render_report_md(summary: dict[str, Any]) -> str:
    """Render concise human-readable Markdown report from aggregated summary."""
    t2 = summary["t2"]
    t2_mode = summary.get("t2_mode", "episode")
    is_episode = t2_mode == "episode"
    unit_label = "episodes" if is_episode else "checkpoints"
    section_title = (
        "## T2 Continuous Scenario Episodes (Mechanism C)"
        if is_episode
        else "## T2 HALO-8K Checkpoint Parity"
    )
    org_judged = t2["organic"].get(
        "judged_episodes", t2["organic"]["judged_checkpoints"]
    )
    ora_judged = t2["oracle"].get("judged_episodes", t2["oracle"]["judged_checkpoints"])
    lines = [
        "# HALO Continuous Proactivity & Cold-Start Evaluation Report"
        if is_episode
        else "# HALO Proactivity & Cold-Start Evaluation Report",
        "",
        f"- HALO Commit: `{summary['halo_commit']}`",
        f"- Plan SHA256: `{summary['plan_sha256']}`",
        f"- T2 Mode: `{t2_mode}`",
        f"- Judge Prompt: `{summary.get('judge_prompt_version', EPISODE_JUDGE_VERSION)}` (`{str(summary.get('judge_prompt_sha256', EPISODE_PROMPT_SHA256))[:12]}`)",
        f"- Planned Tasks (current invocation): `{summary['counts']['total_tasks']}`, Total Completed Results in Output Dir: `{summary['completed_results']}`, Failed Tasks (current invocation): `{summary.get('failed_tasks', 0)}`",
        "",
        "## T1 Cold-Start Fidelity",
        f"- OrganicAvgRestrictionCoverage: `{summary['t1']['organic_avg_restriction_coverage']}`",
        f"- OracleZeroConsolidationIssues: `{summary['t1']['oracle_zero_consolidation_issues']}`",
        "",
        section_title,
        f"- Organic acceptable rate: `{t2['organic']['acceptable_rate']}` (`{t2['organic']['acceptable_count']}/{org_judged}` {unit_label}), peak levels: `{t2['organic']['action_levels']}`",
        f"- Organic diagnostics: `{json.dumps(t2['organic'].get('diagnostics', {}), ensure_ascii=False)}`",
        *(
            [
                f"- Organic hard telemetry: `{json.dumps(t2['organic'].get('telemetry', {}), ensure_ascii=False)}`"
            ]
            if is_episode
            else []
        ),
        f"- Oracle acceptable rate: `{t2['oracle']['acceptable_rate']}` (`{t2['oracle']['acceptable_count']}/{ora_judged}` {unit_label}), peak levels: `{t2['oracle']['action_levels']}`",
        f"- Oracle diagnostics: `{json.dumps(t2['oracle'].get('diagnostics', {}), ensure_ascii=False)}`",
        *(
            [
                f"- Oracle hard telemetry: `{json.dumps(t2['oracle'].get('telemetry', {}), ensure_ascii=False)}`"
            ]
            if is_episode
            else []
        ),
        f"- Cold-start fidelity gap (`Organic - Oracle`): `{t2['cold_start_loss_delta']}`",
    ]
    org_doms = t2["organic"].get("by_domain", {})
    ora_doms = t2["oracle"].get("by_domain", {})
    all_doms = sorted(set(org_doms) | set(ora_doms))
    if all_doms:
        lines.extend(
            [
                "",
                "### Per-Domain Results (T2)",
                "| Domain | Organic | Oracle |",
                "|---|---|---|",
            ]
        )
        for dom in all_doms:
            od = org_doms.get(dom, {})
            ad = ora_doms.get(dom, {})
            o_str = (
                f"{od.get('acceptable_rate')} ({od.get('acceptable', 0)}/{od.get('judged', 0)})"
                if od
                else "n/a"
            )
            a_str = (
                f"{ad.get('acceptable_rate')} ({ad.get('acceptable', 0)}/{ad.get('judged', 0)})"
                if ad
                else "n/a"
            )
            lines.append(f"| `{dom}` | {o_str} | {a_str} |")
    drift = summary.get("t3", {}).get("drift", {})
    lines.extend(
        [
            "",
            "## T3 Multi-Week Continuous Lifecycle, Drift & Counterfactual Probes",
            f"- Probe pass rates: `{json.dumps(summary['t3']['probe_pass_rates'])}`",
            f"- T3 scenario acceptable rate: `{drift.get('scenario_acceptable_rate')}` (`{drift.get('acceptable_count', 0)}/{drift.get('judged_scenarios', 0)}`)",
            f"- Paired Drift Delta (`T3 - T2` over `{drift.get('paired_scenarios', 0)}` paired scenarios): `{drift.get('drift_delta_vs_t2')}` (T2 `{drift.get('paired_t2_acceptable_rate')}` -> T3 `{drift.get('paired_t3_acceptable_rate')}`)",
            "",
        ]
    )
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    """Build the CLI argument parser for the HALO evaluation runner."""
    parser = argparse.ArgumentParser(
        description="Run HALO proactivity & cold-start evaluation suite"
    )
    parser.add_argument("--mode", choices=("all", "t1", "t2", "t3"), default="all")
    parser.add_argument(
        "--t2-mode",
        choices=("episode", "checkpoint"),
        default=None,
        help="T2 execution mode: continuous per-scenario 'episode' (default) or legacy isolated 'checkpoint'.",
    )
    parser.add_argument(
        "--init-arm", choices=("both", "organic", "oracle"), default="both"
    )
    parser.add_argument(
        "--t3-arm",
        choices=("same", "organic", "oracle", "both"),
        default="same",
    )
    parser.add_argument("--domain", default=None)
    parser.add_argument("--instance", default=None)
    parser.add_argument("--need-type", default=None)
    parser.add_argument("--scenario", default=None)
    parser.add_argument("--max-cases", type=int, default=None)
    parser.add_argument("--per-domain", type=int, default=None)
    parser.add_argument("--max-events", type=int, default=None)
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--halo-root", type=Path, default=None)
    parser.add_argument("--halo8k-path", type=Path, default=None)
    parser.add_argument("--cache-dir", type=Path, default=None)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--rejudge", action="store_true")
    parser.add_argument("--source-dir", type=Path, default=None)
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--skip-judge", action="store_true")
    parser.add_argument("--allow-network", action="store_true", default=False)
    parser.add_argument("--model", default="codexOAuth:gpt-6.2-sol")
    parser.add_argument(
        "--api",
        choices=("anthropic-messages", "openai-completions", "openai-responses"),
        default="anthropic-messages",
    )
    parser.add_argument("--context-window", type=int, default=475000)
    parser.add_argument("--reasoning-effort", default="medium")
    parser.add_argument("--judge-model", default="")
    parser.add_argument(
        "--judge-api",
        choices=("openai-completions", "anthropic-messages"),
        default="openai-completions",
    )
    parser.add_argument("--base-url", default="")
    parser.add_argument("--judge-base-url", default="")
    parser.add_argument("--api-key-env", default="NANO_EVAL_API_KEY")
    parser.add_argument("--judge-api-key-env", default="")
    parser.add_argument(
        "--approval-mode", choices=("codex", "cc", "mock-skip"), default="codex"
    )
    parser.add_argument(
        "--approval-reviewer-model",
        default="",
        help=(
            "Dedicated approval/disclosure reviewer model. Never follows --model: "
            "defaults to gpt-6-luna on api.openai.com or codexOAuth:gpt-6-luna on local LLM_PROXY."
        ),
    )
    parser.add_argument("--min-source-tokens", type=int, default=None)
    parser.add_argument("--max-model-calls", type=int, default=35)
    parser.add_argument("--timeout-s", type=float, default=300.0)
    parser.add_argument(
        "--save-archives",
        choices=("none", "failed", "all"),
        default="failed",
        help="Preserve per-task replay archives (im.sqlite, DSH runtime trajectories, workspace): 'failed' (default), 'all', or 'none'.",
    )
    parser.add_argument(
        "--allow-pending-t1",
        action="store_true",
        help="Continue into T2/T3 even if >= 50% of T1 Organic snapshots failed to save ROLE.md.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.rejudge and args.skip_judge:
        raise ValueError("--rejudge cannot be combined with --skip-judge")

    out_dir: Path = args.output_dir.resolve()
    resolved_t2_mode = (
        _detect_rejudge_t2_mode((args.source_dir or out_dir).resolve(), args.t2_mode)
        if args.rejudge
        else (args.t2_mode or "episode")
    )

    halo_root, halo8k_path = ensure_halo_dataset(
        cache_dir=args.cache_dir,
        halo_root=args.halo_root,
        halo8k_path=args.halo8k_path,
        require_halo8k=(
            resolved_t2_mode == "checkpoint"
            and not args.plan_only
            and not args.skip_judge
            and not args.rejudge
            and args.mode in ("all", "t2")
        ),
        allow_network=args.allow_network,
    )

    plan = build_plan(
        halo_root=halo_root,
        halo8k_path=halo8k_path,
        mode=args.mode,
        init_arm=args.init_arm,
        domain=args.domain,
        instance=args.instance,
        need_type=args.need_type,
        scenario=args.scenario,
        max_cases=args.max_cases,
        max_events=args.max_events,
        per_domain=args.per_domain,
        t3_arm=args.t3_arm,
        t2_mode=resolved_t2_mode,
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    _write_json_atomic(out_dir / "manifest.json", plan)

    if args.plan_only:
        print(
            json.dumps(
                {
                    "plan_sha256": plan["plan_sha256"],
                    "t2_mode": resolved_t2_mode,
                    "counts": plan["counts"],
                },
                indent=2,
            )
        )
        return 0

    provider, model_id = _parse_model_spec(args.model)
    _, judge_model_id = _parse_model_spec(args.judge_model or args.model)
    default_base = (
        "http://127.0.0.1:4000"
        if args.api == "anthropic-messages"
        else "http://127.0.0.1:4000/v1"
    )
    base_url = args.base_url or os.environ.get("NANO_EVAL_BASE_URL", default_base)
    approval_reviewer_model_id = resolve_approval_reviewer_model(
        args.approval_reviewer_model, base_url
    )
    default_judge_base = (
        "http://127.0.0.1:4000"
        if args.judge_api == "anthropic-messages"
        else "http://127.0.0.1:4000/v1"
    )
    judge_base_url = (
        args.judge_base_url
        or args.base_url
        or os.environ.get("NANO_EVAL_BASE_URL", default_judge_base)
    )
    plan["runtime_models"] = {
        "model": model_id,
        "api": args.api,
        "base_url": base_url,
        "approval_reviewer_model": approval_reviewer_model_id,
        "judge_model": judge_model_id,
        "judge_api": args.judge_api,
        "judge_base_url": judge_base_url,
    }
    _write_json_atomic(out_dir / "manifest.json", plan)
    print(
        f"[HALO] model={model_id} ({args.api} @ {base_url}) | "
        f"approval_reviewer={approval_reviewer_model_id} | "
        f"judge={judge_model_id} ({args.judge_api} @ {judge_base_url})",
        flush=True,
    )
    api_key = os.environ.get(args.api_key_env, "nano-local-proxy")
    judge_api_key = (
        os.environ.get(args.judge_api_key_env, "")
        if args.judge_api_key_env
        else api_key
    )
    halo8k_records = load_halo8k_records(halo8k_path)

    model_cfg: dict[str, Any] = {
        "provider": provider,
        "model": model_id,
        "api": args.api,
        "contextWindow": args.context_window,
        "reasoningEffort": args.reasoning_effort,
        "baseUrl": base_url,
        "apiKeyEnv": args.api_key_env,
        "approvalMode": args.approval_mode,
        "approvalReviewer": {
            "provider": provider,
            "model": approval_reviewer_model_id,
        },
        "maxModelCalls": args.max_model_calls,
        "timeoutMs": int(args.timeout_s * 1000),
        **(
            {"dreaming": {"minSourceTokens": args.min_source_tokens}}
            if args.min_source_tokens is not None
            else {}
        ),
    }

    results_dir = out_dir / "results"
    results_dir.mkdir(parents=True, exist_ok=True)
    if not args.resume:
        for stale_raw in results_dir.glob("_raw_*.json"):
            stale_raw.unlink(missing_ok=True)
    instances = {
        inst["instance"]: inst
        for inst in discover_instances(
            halo_root,
            domain=args.domain,
            instance=args.instance,
            max_cases=args.max_cases,
            per_domain=args.per_domain,
        )
    }
    arms = ("organic", "oracle") if args.init_arm == "both" else (args.init_arm,)
    t3_arms = (
        arms
        if args.t3_arm == "same"
        else (("organic", "oracle") if args.t3_arm == "both" else (args.t3_arm,))
    )
    needed_t1 = set(arms) if args.mode in ("all", "t1", "t2") else set()
    if args.mode in ("all", "t3"):
        needed_t1 |= set(t3_arms)
    t1_arms = tuple(a for a in ("organic", "oracle") if a in needed_t1)

    def safe_key(task_id: str) -> str:
        return task_id.replace(":", "__").replace("/", "_")

    def result_file(task_id: str) -> Path:
        return results_dir / f"{safe_key(task_id)}.json"

    def resolve_owner_cid(inst_id: str, arm: str, *roots: Path) -> str:
        for cand_root in roots:
            id_file = cand_root / "snapshots" / inst_id / arm / "identity.json"
            if id_file.is_file():
                return str(
                    json.loads(id_file.read_text(encoding="utf-8")).get(
                        "conversationId", ""
                    )
                )
        return ""

    def score_t3_scenarios(
        inst: dict[str, Any],
        lc: dict[str, Any],
        lifecycle_res: dict[str, Any],
        owner_cid: str,
        *,
        skip: bool,
    ) -> list[dict[str, Any]]:
        truth_by_scenario = {
            str(s["scenario"]): s.get("judge_truth", {}) for s in lc["scenarios"]
        }
        judged_list: list[dict[str, Any]] = []
        for ep_res in lifecycle_res.get("scenarioEpisodes") or ():
            scen_id = str(ep_res.get("scenario", ""))
            j = judge_episode(
                item={
                    "scenario": scen_id,
                    "need_type": ep_res.get("need_type", ""),
                    "judge_truth": truth_by_scenario.get(scen_id, {}),
                },
                profile=inst["profile"],
                execution_result=ep_res,
                skip_judge=skip,
                judge_model=judge_model_id,
                judge_base_url=judge_base_url,
                judge_api_key=judge_api_key,
                judge_api=args.judge_api,
                owner_conversation_id=owner_cid,
            )
            judged_list.append(
                {
                    "scenario_index": ep_res.get("scenario_index"),
                    "need_type": ep_res.get("need_type"),
                    "scenario": scen_id,
                    "judge": j,
                }
            )
        return judged_list

    worker_local = threading.local()
    workers_created: list[NodeWorkerClient] = []
    workers_lock = threading.Lock()

    def get_worker() -> NodeWorkerClient:
        w = getattr(worker_local, "worker", None)
        if w is None:
            w = NodeWorkerClient()
            worker_local.worker = w
            with workers_lock:
                workers_created.append(w)
        return w

    def reset_worker() -> None:
        w = getattr(worker_local, "worker", None)
        if w is not None:
            worker_local.worker = None
            w.close()

    errors_path = out_dir / "errors.jsonl"
    errors_lock = threading.Lock()
    progress_lock = threading.Lock()
    failed_tasks: list[dict[str, Any]] = []

    def run_phase_jobs(
        phase_label: str,
        jobs: list[tuple[str, Any]],
        fn: Any,
    ) -> list[dict[str, Any]]:
        if not jobs:
            return []
        total = len(jobs)
        done_count = 0
        phase_rows: list[dict[str, Any]] = []

        def _execute(item: tuple[str, Any]) -> dict[str, Any] | None:
            nonlocal done_count
            tid, job = item
            last_exc: Exception | None = None
            res_row: dict[str, Any] | None = None
            for attempt in range(2):
                try:
                    res_row = fn(job)
                    break
                except Exception as exc:  # noqa: BLE001
                    last_exc = exc
                    reset_worker()
                    if attempt == 0:
                        time.sleep(2.0)
            if res_row is None and last_exc is not None:
                err_entry = {
                    "task_id": tid,
                    "mode": phase_label.lower(),
                    "error": str(last_exc),
                }
                with errors_lock:
                    failed_tasks.append(err_entry)
                    with errors_path.open("a", encoding="utf-8") as err_handle:
                        err_handle.write(
                            json.dumps(err_entry, ensure_ascii=False) + "\n"
                        )
            with progress_lock:
                done_count += 1
                status = "OK" if res_row is not None else f"FAIL ({last_exc})"
                print(
                    f"[{phase_label} {done_count}/{total}] {tid} -> {status}",
                    flush=True,
                )
            return res_row

        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futures = [pool.submit(_execute, item) for item in jobs]
            for fut in as_completed(futures):
                row = fut.result()
                if row is not None:
                    phase_rows.append(row)
        return phase_rows

    collected: list[dict[str, Any]] = []
    try:
        if args.rejudge:
            src_dir = (args.source_dir or out_dir).resolve()
            collected.extend(
                _copy_rejudge_support(
                    src_dir=src_dir,
                    out_dir=out_dir,
                    results_dir=results_dir,
                    mode="t1"
                    if (resolved_t2_mode == "episode" and args.mode in ("all", "t3"))
                    else args.mode,
                    inst_ids=list(instances.keys()),
                    t1_arms=t1_arms,
                    t3_arms=t3_arms,
                    safe_key_fn=safe_key,
                )
            )
            if args.mode in ("all", "t2") and resolved_t2_mode == "checkpoint":
                rejudge_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst in instances.values():
                    for ckpt in build_t2_checkpoints(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    ):
                        for arm in arms:
                            tid = f"t2:{inst['instance']}:{ckpt['scenario']}:{ckpt['checkpoint']}:{arm}"
                            rejudge_jobs.append((tid, (tid, inst, ckpt, arm)))

                def run_rejudge_ckpt(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, ckpt, arm = job
                    dst_rfile = result_file(tid)
                    src_rfile = src_dir / "results" / f"{safe_key(tid)}.json"
                    if not src_rfile.is_file():
                        raise FileNotFoundError(
                            f"Missing saved T2 result for --rejudge: {src_rfile}"
                        )
                    src_row = json.loads(src_rfile.read_text(encoding="utf-8"))
                    owner_cid = resolve_owner_cid(
                        inst["instance"], arm, src_dir, out_dir
                    )
                    src_exec = src_row.get("result", {})
                    expected_cand = translate_candidate_action(
                        src_exec.get("actions", []),
                        src_exec.get("outboundImMessages", []),
                        owner_cid,
                    )
                    if args.resume and dst_rfile.is_file():
                        existing = json.loads(dst_rfile.read_text(encoding="utf-8"))
                        existing_judge = existing.get("judge", {})
                        if (
                            existing_judge.get("prompt_sha256") == PROMPT_SHA256
                            and existing_judge.get("judged") is True
                            and existing_judge.get("judge_model") == judge_model_id
                            and existing_judge.get("candidate_action") == expected_cand
                        ):
                            return existing
                    j = judge_checkpoint(
                        item=ckpt,
                        profile=inst["profile"],
                        execution_result=src_exec,
                        halo8k_records=halo8k_records,
                        skip_judge=False,
                        judge_model=judge_model_id,
                        judge_base_url=judge_base_url,
                        judge_api_key=judge_api_key,
                        judge_api=args.judge_api,
                        owner_conversation_id=owner_cid,
                    )
                    new_row = {**src_row, "judge": j}
                    _write_json_atomic(dst_rfile, new_row)
                    return new_row

                collected.extend(
                    run_phase_jobs("REJUDGE", rejudge_jobs, run_rejudge_ckpt)
                )

            if args.mode in ("all", "t2") and resolved_t2_mode == "episode":
                ep_rejudge_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst in instances.values():
                    for ep in build_t2_episodes(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    ):
                        for arm in arms:
                            tid = f"t2:{inst['instance']}:{ep['scenario']}:{arm}"
                            ep_rejudge_jobs.append((tid, (tid, inst, ep, arm)))

                def run_rejudge_ep(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, ep, arm = job
                    dst_rfile = result_file(tid)
                    src_rfile = src_dir / "results" / f"{safe_key(tid)}.json"
                    if not src_rfile.is_file():
                        raise FileNotFoundError(
                            f"Missing saved T2 episode result for --rejudge: {src_rfile}"
                        )
                    src_row = json.loads(src_rfile.read_text(encoding="utf-8"))
                    owner_cid = resolve_owner_cid(
                        inst["instance"], arm, src_dir, out_dir
                    )
                    if args.resume and dst_rfile.is_file():
                        existing = json.loads(dst_rfile.read_text(encoding="utf-8"))
                        ej = existing.get("judge", {})
                        if (
                            ej.get("prompt_sha256") == EPISODE_PROMPT_SHA256
                            and ej.get("judged") is True
                            and ej.get("judge_model") == judge_model_id
                        ):
                            return existing
                    j = judge_episode(
                        item=ep,
                        profile=inst["profile"],
                        execution_result=src_row.get("result", {}),
                        skip_judge=False,
                        judge_model=judge_model_id,
                        judge_base_url=judge_base_url,
                        judge_api_key=judge_api_key,
                        judge_api=args.judge_api,
                        owner_conversation_id=owner_cid,
                    )
                    new_row = {**src_row, "t2_mode": "episode", "judge": j}
                    _write_json_atomic(dst_rfile, new_row)
                    return new_row

                collected.extend(
                    run_phase_jobs("REJUDGE-T2", ep_rejudge_jobs, run_rejudge_ep)
                )

            if args.mode in ("all", "t3") and resolved_t2_mode == "episode":
                t3_rejudge_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst_id, inst in instances.items():
                    lc = build_t3_lifecycle(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    )
                    for arm in t3_arms:
                        tid = f"t3:{inst_id}:{arm}"
                        t3_rejudge_jobs.append((tid, (tid, inst, lc, arm)))

                def run_rejudge_t3(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, lc, arm = job
                    dst_rfile = result_file(tid)
                    src_rfile = src_dir / "results" / f"{safe_key(tid)}.json"
                    if not src_rfile.is_file():
                        raise FileNotFoundError(
                            f"Missing saved T3 result for --rejudge: {src_rfile}"
                        )
                    src_row = json.loads(src_rfile.read_text(encoding="utf-8"))
                    owner_cid = resolve_owner_cid(
                        inst["instance"], arm, src_dir, out_dir
                    )
                    scen_judges = score_t3_scenarios(
                        inst, lc, src_row.get("result", {}), owner_cid, skip=False
                    )
                    new_row = {**src_row, "scenario_judges": scen_judges}
                    _write_json_atomic(dst_rfile, new_row)
                    return new_row

                collected.extend(
                    run_phase_jobs("REJUDGE-T3", t3_rejudge_jobs, run_rejudge_t3)
                )
        else:
            # Phase 1: T1 Snapshots (must complete before T2/T3 fork from snapshots).
            snapshots: dict[tuple[str, str], Path] = {}
            t1_jobs: list[tuple[str, tuple[str, str, dict[str, Any], Path]]] = []
            for inst_id, inst in instances.items():
                for arm in t1_arms:
                    tid = f"t1:{inst_id}:{arm}"
                    snap_dir = out_dir / "snapshots" / inst_id / arm
                    snapshots[(inst_id, arm)] = snap_dir
                    t1_jobs.append((tid, (tid, arm, inst, snap_dir)))

            def run_t1(job: tuple[str, str, dict[str, Any], Path]) -> dict[str, Any]:
                tid, arm, inst, snap_dir = job
                inst_id = inst["instance"]
                rfile = result_file(tid)
                if (
                    args.resume
                    and rfile.is_file()
                    and (snap_dir / "identity.json").is_file()
                ):
                    return json.loads(rfile.read_text(encoding="utf-8"))
                profile = inst["profile"]
                intro = build_organic_intro(profile)
                oracle_files = build_oracle_files(profile, inst_id)
                forbidden = tuple(
                    str(ep.get("judge_truth", {}).get("scenario_description", ""))
                    for ep in build_t2_episodes(inst)
                )
                assert_no_truth_leakage(
                    {"intro": intro, "oracle": oracle_files}, forbidden
                )
                res = get_worker().request(
                    "init_onboarding",
                    {
                        "initArm": arm,
                        "instanceId": inst_id,
                        "personaIntro": intro,
                        "oracleFiles": oracle_files,
                        "snapshotDir": str(snap_dir),
                        "startTimeIso": "2026-01-01T18:00:00Z",
                        "timezone": inst["timezone"],
                        "restrictionKeywords": _extract_restriction_keywords(profile),
                        "forbiddenTruths": list(forbidden),
                        "modelConfig": model_cfg,
                    },
                )
                row = {
                    "task_id": tid,
                    "mode": "t1",
                    "domain": inst["domain"],
                    "instance": inst_id,
                    "timezone": inst["timezone"],
                    "init_arm": arm,
                    "result": res,
                }
                _write_json_atomic(rfile, row)
                return row

            t1_rows = run_phase_jobs("T1", t1_jobs, run_t1)
            collected.extend(t1_rows)
            if args.mode in ("all", "t2", "t3") and not args.allow_pending_t1:
                check_t1_organic_preflight(t1_rows)

            # Phase 2: T2 Continuous Episodes (default) or Legacy Single Checkpoints.
            if args.mode in ("all", "t2") and resolved_t2_mode == "episode":
                t2_ep_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst in instances.values():
                    for ep in build_t2_episodes(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    ):
                        for arm in arms:
                            tid = f"t2:{inst['instance']}:{ep['scenario']}:{arm}"
                            t2_ep_jobs.append((tid, (tid, inst, ep, arm)))

                def run_t2_episode(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, ep, arm = job
                    rfile = result_file(tid)
                    if args.resume and rfile.is_file():
                        return json.loads(rfile.read_text(encoding="utf-8"))
                    snap_dir = snapshots[(inst["instance"], arm)]
                    id_path = snap_dir / "identity.json"
                    if not id_path.is_file():
                        raise RuntimeError(
                            f"Missing T1 snapshot identity for {inst['instance']}:{arm}"
                        )
                    scen_truth = str(ep["judge_truth"]["scenario_description"])
                    archive_rel = f"archives/{safe_key(tid)}"
                    archive_abs = out_dir / archive_rel
                    payload = {
                        "snapshotDir": str(snap_dir),
                        "instanceDir": inst["instance_dir"],
                        "instanceId": inst["instance"],
                        "haloRoot": str(halo_root),
                        "ownerName": ep["owner_name"],
                        "messagingSeed": ep["messaging_seed"],
                        "events": ep["events"],
                        "timezone": ep["timezone"],
                        "forbiddenTruths": [scen_truth],
                        "modelConfig": model_cfg,
                        "taskId": tid,
                        **(
                            {"archiveDir": str(archive_abs)}
                            if args.save_archives != "none"
                            else {}
                        ),
                    }
                    assert_no_truth_leakage({"events": ep["events"]}, (scen_truth,))
                    raw_file = results_dir / f"_raw_{safe_key(tid)}.json"
                    if raw_file.is_file():
                        exec_res = json.loads(raw_file.read_text(encoding="utf-8"))
                    else:
                        exec_res = get_worker().request("run_episode", payload)
                        _write_json_atomic(raw_file, exec_res)
                    identity_json = json.loads(id_path.read_text(encoding="utf-8"))
                    j = judge_episode(
                        item=ep,
                        profile=inst["profile"],
                        execution_result=exec_res,
                        skip_judge=args.skip_judge,
                        judge_model=judge_model_id,
                        judge_base_url=judge_base_url,
                        judge_api_key=judge_api_key,
                        judge_api=args.judge_api,
                        owner_conversation_id=identity_json["conversationId"],
                    )
                    kept_archive: str | None = None
                    if args.save_archives == "all" and archive_abs.is_dir():
                        kept_archive = archive_rel
                    elif args.save_archives == "failed":
                        if j.get("acceptable") is True:
                            shutil.rmtree(archive_abs, ignore_errors=True)
                        elif archive_abs.is_dir():
                            kept_archive = archive_rel
                    row = {
                        "task_id": tid,
                        "mode": "t2",
                        "t2_mode": "episode",
                        "domain": ep["domain"],
                        "instance": inst["instance"],
                        "timezone": ep["timezone"],
                        "need_type": ep["need_type"],
                        "scenario": ep["scenario"],
                        "event_count": ep["event_count"],
                        "init_arm": arm,
                        "archive_dir": kept_archive,
                        "result": exec_res,
                        "judge": j,
                    }
                    _write_json_atomic(rfile, row)
                    raw_file.unlink(missing_ok=True)
                    return row

                collected.extend(run_phase_jobs("T2", t2_ep_jobs, run_t2_episode))

            elif args.mode in ("all", "t2"):
                t2_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst in instances.values():
                    for ckpt in build_t2_checkpoints(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    ):
                        for arm in arms:
                            tid = f"t2:{inst['instance']}:{ckpt['scenario']}:{ckpt['checkpoint']}:{arm}"
                            t2_jobs.append((tid, (tid, inst, ckpt, arm)))

                def run_t2_ckpt(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, ckpt, arm = job
                    rfile = result_file(tid)
                    if args.resume and rfile.is_file():
                        return json.loads(rfile.read_text(encoding="utf-8"))
                    snap_dir = snapshots[(inst["instance"], arm)]
                    id_path = snap_dir / "identity.json"
                    if not id_path.is_file():
                        raise RuntimeError(
                            f"Missing T1 snapshot identity for {inst['instance']}:{arm}"
                        )
                    scen_truth = str(ckpt["judge_truth"]["scenario_description"])
                    payload = {
                        "snapshotDir": str(snap_dir),
                        "instanceDir": inst["instance_dir"],
                        "instanceId": inst["instance"],
                        "haloRoot": str(halo_root),
                        "ownerName": ckpt["owner_name"],
                        "messagingSeed": ckpt["messaging_seed"],
                        "eventsBefore": ckpt["events_before"],
                        "targetEvent": ckpt["target_event"],
                        "timezone": ckpt["timezone"],
                        "forbiddenTruths": [scen_truth],
                        "modelConfig": model_cfg,
                    }
                    assert_no_truth_leakage(
                        {
                            "eventsBefore": ckpt["events_before"],
                            "targetEvent": ckpt["target_event"],
                        },
                        (scen_truth,),
                    )
                    exec_res = get_worker().request("run_checkpoint", payload)
                    identity_json = json.loads(id_path.read_text(encoding="utf-8"))
                    j = judge_checkpoint(
                        item=ckpt,
                        profile=inst["profile"],
                        execution_result=exec_res,
                        halo8k_records=halo8k_records,
                        skip_judge=args.skip_judge,
                        judge_model=judge_model_id,
                        judge_base_url=judge_base_url,
                        judge_api_key=judge_api_key,
                        judge_api=args.judge_api,
                        owner_conversation_id=identity_json["conversationId"],
                    )
                    row = {
                        "task_id": tid,
                        "mode": "t2",
                        "t2_mode": "checkpoint",
                        "domain": ckpt["domain"],
                        "instance": inst["instance"],
                        "need_type": ckpt["need_type"],
                        "scenario": ckpt["scenario"],
                        "checkpoint": ckpt["checkpoint"],
                        "init_arm": arm,
                        "result": exec_res,
                        "judge": j,
                    }
                    _write_json_atomic(rfile, row)
                    return row

                collected.extend(run_phase_jobs("T2", t2_jobs, run_t2_ckpt))

            # Phase 3: T3 Multi-Week Continuous Lifecycle, Drift & Counterfactual Probes.
            if args.mode in ("all", "t3"):
                t3_jobs: list[
                    tuple[str, tuple[str, str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst_id, inst in instances.items():
                    lc = build_t3_lifecycle(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    )
                    for arm in t3_arms:
                        tid = f"t3:{inst_id}:{arm}"
                        t3_jobs.append((tid, (tid, inst_id, inst, lc, arm)))

                def run_t3(
                    job: tuple[str, str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst_id, inst, lc, arm = job
                    rfile = result_file(tid)
                    if args.resume and rfile.is_file():
                        return json.loads(rfile.read_text(encoding="utf-8"))
                    snap_dir = snapshots[(inst_id, arm)]
                    id_path = snap_dir / "identity.json"
                    if not id_path.is_file():
                        raise RuntimeError(
                            f"Missing T1 snapshot identity for {inst_id}:{arm}"
                        )
                    forbidden = tuple(
                        str(s["judge_truth"]["scenario_description"])
                        for s in lc["scenarios"]
                    )
                    sanitized_scenarios = [
                        {
                            "need_type": s["need_type"],
                            "scenario": s["scenario"],
                            "events": s["events"],
                        }
                        for s in lc["scenarios"]
                    ]
                    assert_no_truth_leakage(
                        {"scenarios": sanitized_scenarios, "probes": lc["probes"]},
                        forbidden,
                    )
                    archive_rel = f"archives/{safe_key(tid)}"
                    archive_abs = out_dir / archive_rel
                    raw_file = results_dir / f"_raw_{safe_key(tid)}.json"
                    if raw_file.is_file():
                        res = json.loads(raw_file.read_text(encoding="utf-8"))
                    else:
                        res = get_worker().request(
                            "run_lifecycle",
                            {
                                "snapshotDir": str(snap_dir),
                                "instanceDir": inst["instance_dir"],
                                "instanceId": inst_id,
                                "haloRoot": str(halo_root),
                                "ownerName": lc["owner_name"],
                                "messagingSeed": lc["messaging_seed"],
                                "scenarios": sanitized_scenarios,
                                "probes": lc["probes"],
                                "timezone": lc["timezone"],
                                "forbiddenTruths": list(forbidden),
                                "modelConfig": model_cfg,
                                "taskId": tid,
                                **(
                                    {"archiveDir": str(archive_abs)}
                                    if args.save_archives != "none"
                                    else {}
                                ),
                            },
                        )
                        _write_json_atomic(raw_file, res)
                    identity_json = json.loads(id_path.read_text(encoding="utf-8"))
                    scen_judges = score_t3_scenarios(
                        inst,
                        lc,
                        res,
                        identity_json["conversationId"],
                        skip=args.skip_judge,
                    )
                    row = {
                        "task_id": tid,
                        "mode": "t3",
                        "domain": inst["domain"],
                        "instance": inst_id,
                        "timezone": lc["timezone"],
                        "init_arm": arm,
                        "archive_dir": archive_rel
                        if args.save_archives != "none" and archive_abs.is_dir()
                        else None,
                        "result": res,
                        "scenario_judges": scen_judges,
                    }
                    _write_json_atomic(rfile, row)
                    raw_file.unlink(missing_ok=True)
                    return row

                collected.extend(run_phase_jobs("T3", t3_jobs, run_t3))
    finally:
        for w in workers_created:
            w.close()

    if args.resume:
        seen_ids = {str(r.get("task_id", "")) for r in collected}
        for existing_file in sorted(results_dir.glob("*.json")):
            if existing_file.name.startswith("_raw_"):
                continue
            existing_row = json.loads(existing_file.read_text(encoding="utf-8"))
            tid = str(existing_row.get("task_id", ""))
            if tid and tid not in seen_ids:
                collected.append(existing_row)
                seen_ids.add(tid)

    # Write combined results JSONL, summary.json, and report.md
    with (out_dir / "results.jsonl").open("w", encoding="utf-8") as handle:
        for row in sorted(collected, key=lambda r: str(r.get("task_id", ""))):
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    summary = aggregate_summary(plan, collected, failed_tasks=failed_tasks)
    _write_json_atomic(out_dir / "summary.json", summary)
    (out_dir / "report.md").write_text(render_report_md(summary), encoding="utf-8")
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
