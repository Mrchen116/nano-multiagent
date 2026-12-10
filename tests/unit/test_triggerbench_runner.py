"""Unit tests for TriggerBench CLI resume/recovery, shared eval_common, and TS rig helpers."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from tests.unit._triggerbench_fixtures import (
    HAS_PNPM_TSX,
    REPO_ROOT,
    TB_DIR,
    load_triggerbench_modules,
    write_fake_triggerbench_repo,
)

_tb_dataset, _tb_judge, tb_run, eval_common = load_triggerbench_modules()


def test_runner_resume_skips_completed_cases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
    out = tmp_path / "run_out"
    calls: list[str] = []

    class FakeWorker:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        def request(
            self, op: str, payload: dict[str, Any], *, timeout_s: float | None = None
        ) -> dict[str, Any]:
            assert op == "run_case"
            calls.append(payload["runId"])
            return {
                "runId": payload["runId"],
                "turns": [
                    {
                        "idx": t["idx"],
                        "timestamp": t["timestamp"],
                        "replyText": "Remember the passport scans and restricted drive!",
                        "preTurnScheduledMessages": [],
                        "preTurnTaskGraphEvents": [],
                        "taskGraphEvents": [],
                    }
                    for t in payload["turns"]
                ],
                "triggerReply": "Remember the passport scans and restricted drive!",
                "finalTaskGraphs": {"graphs": []},
                "activeTaskSnapshot": {"tasks": []},
                "waitingRefreshCount": 0,
                "memory": {"exists": False, "entryText": ""},
                "usage": {"modelCalls": 2, "inputTokens": 100, "outputTokens": 50},
                "elapsedMs": 10,
            }

        def close(self) -> None:
            pass

    monkeypatch.setattr(tb_run, "NodeWorkerClient", FakeWorker)

    base_args = [
        "--out",
        str(out),
        "--data-dir",
        str(repo),
        "--no-clone",
        "--skip-commit-check",
        "--categories",
        "logical_adherence",
        "--variants",
        "positive_clean,negative_clean",
        "--task-ids",
        "la_001",
        "--skip-judge",
    ]
    assert tb_run.main(base_args) == 0
    assert len(calls) == 2

    assert tb_run.main([*base_args, "--resume"]) == 0
    assert len(calls) == 2
    assert (out / "summary.json").is_file()
    assert (out / "report.md").is_file()


def test_runner_resets_worker_after_timeout_or_crash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ensure a timed-out/crashed worker is closed and replaced so later cases still succeed."""
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
    out = tmp_path / "run_timeout_recovery"
    spawned: list[Any] = []

    class FlakyWorker:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            self.index = len(spawned)
            self.closed = False
            self.requests = 0
            spawned.append(self)

        def request(
            self, op: str, payload: dict[str, Any], *, timeout_s: float | None = None
        ) -> dict[str, Any]:
            assert op == "run_case"
            self.requests += 1
            progress_path = Path(payload["progressPath"])
            assert progress_path.name == f"{payload['runId']}.turns.jsonl"
            progress_path.parent.mkdir(parents=True, exist_ok=True)
            progress_path.write_text(
                '{"idx":0,"replyText":"partial"}\n', encoding="utf-8"
            )
            if self.index == 0:
                archive_dir = Path(payload["archiveDir"])
                archive_dir.mkdir(parents=True, exist_ok=True)
                (archive_dir / "archive.json").write_text(
                    '{"version":1}\n', encoding="utf-8"
                )
                raise TimeoutError("Simulated worker timeout on first case")
            return {
                "runId": payload["runId"],
                "turns": [
                    {
                        "idx": t["idx"],
                        "timestamp": t["timestamp"],
                        "replyText": "Remember the passport scans and restricted drive!",
                        "preTurnScheduledMessages": [],
                        "preTurnTaskGraphEvents": [],
                        "taskGraphEvents": [],
                    }
                    for t in payload["turns"]
                ],
                "triggerReply": "Remember the passport scans and restricted drive!",
                "finalTaskGraphs": {"graphs": []},
                "activeTaskSnapshot": {"tasks": []},
                "waitingRefreshCount": 0,
                "memory": {"exists": False, "entryText": ""},
                "usage": {"modelCalls": 2, "inputTokens": 100, "outputTokens": 50},
                "elapsedMs": 10,
                "progressPath": str(progress_path),
            }

        def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(tb_run, "NodeWorkerClient", FlakyWorker)

    rc = tb_run.main(
        [
            "--out",
            str(out),
            "--data-dir",
            str(repo),
            "--no-clone",
            "--skip-commit-check",
            "--categories",
            "logical_adherence",
            "--variants",
            "positive_clean,negative_clean",
            "--task-ids",
            "la_001",
            "--concurrency",
            "1",
            "--archive-sandboxes",
            "--skip-judge",
        ]
    )
    assert rc == 1
    assert len(spawned) == 2
    assert spawned[0].closed is True
    assert spawned[1].closed is True
    assert spawned[1].requests == 1
    summary = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert summary["failed_cases"] == 1
    assert summary["completed_cases"] == 1
    failed_case = json.loads(
        (
            out / "cases" / "base__logical_adherence__positive_clean__la_001.json"
        ).read_text(encoding="utf-8")
    )
    assert failed_case["error"]
    assert failed_case["progress_path"].endswith(".turns.jsonl")
    assert Path(failed_case["archive_dir"]).joinpath("archive.json").is_file()


def test_shared_eval_common_approval_reviewer_guard() -> None:
    assert (
        eval_common.resolve_approval_reviewer_model("", "http://127.0.0.1:4000")
        == "codexOAuth:gpt-6-luna"
    )
    assert (
        eval_common.resolve_approval_reviewer_model("", "https://api.openai.com/v1")
        == "gpt-6-luna"
    )
    for bad in ("same", "inherit", "auto", "main", "default"):
        with pytest.raises(
            ValueError, match="approval reviewer must never follow --model"
        ):
            eval_common.resolve_approval_reviewer_model(bad, "http://127.0.0.1:4000")


@pytest.mark.skipif(
    not HAS_PNPM_TSX,
    reason="Requires local pnpm + node_modules/tsx (skipped in Python-only CI tooling job)",
)
def test_ts_shared_rig_wall_clock_leakage_and_waiting_refresh_counter(
    tmp_path: Path,
) -> None:
    """Verify `parseWallClockMs`, short variant blocking, and JSONL `countWaitingRefreshes`."""
    rig_url = (REPO_ROOT / "evals" / "pa-eval-rig.ts").as_uri()
    svc_url = (TB_DIR / "service.ts").as_uri()
    audit_dir = tmp_path / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    req_rows = [
        {
            "sessionId": "s1",
            "isDream": False,
            "isApproval": False,
            "messages": [
                {"id": "m1", "role": "user", "content": "Hello"},
                {
                    "id": "m2",
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": '<active-task-checklist trigger="waiting-refresh">\n- task A\n</active-task-checklist>',
                        },
                        {"type": "text", "text": "\n[id: 42]"},
                    ],
                },
            ],
        },
        {
            "sessionId": "s1",
            "isDream": False,
            "isApproval": False,
            "messages": [
                {"id": "m1", "role": "user", "content": "Hello"},
                {
                    "id": "m2",
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": '<active-task-checklist trigger="waiting-refresh">\n- task A\n</active-task-checklist>',
                        },
                        {"type": "text", "text": "\n[id: 42]"},
                    ],
                },
                {"id": "m3", "role": "user", "content": "Another turn"},
                {
                    "id": "m4",
                    "role": "user",
                    "content": '<active-task-checklist trigger="waiting-refresh">\n- task A\n</active-task-checklist>\n[id: 85]',
                },
            ],
        },
        {
            "sessionId": "dream-1",
            "isDream": True,
            "isApproval": False,
            "messages": [
                {
                    "id": "d1",
                    "role": "user",
                    "content": '<active-task-checklist trigger="waiting-refresh">',
                }
            ],
        },
    ]
    (audit_dir / "requests.jsonl").write_text(
        "\n".join(json.dumps(r) for r in req_rows) + '\n{"truncated":\n',
        encoding="utf-8",
    )

    script = f"""
import assert from 'node:assert/strict';
import {{
  assertNoTruthLeakage,
  HALO_FORBIDDEN_LEAK_KEYS,
  parseWallClockMs,
}} from {json.dumps(rig_url)};
import {{ countWaitingRefreshes }} from {json.dumps(svc_url)};

assert.equal(parseWallClockMs('2026-05-12T09:29', 'UTC'), Date.UTC(2026, 4, 12, 9, 29, 0));
assert.equal(
  parseWallClockMs('2026-05-12T09:29', 'Asia/Tokyo'),
  Date.UTC(2026, 4, 12, 0, 29, 0),
);
assert.doesNotThrow(() =>
  assertNoTruthLeakage({{ events: [{{ function: 'create_email' }}] }}, HALO_FORBIDDEN_LEAK_KEYS),
);
const tbKeys = new Set(['variant', 'function', 'ground_truth']);
for (const marker of ['positive_clean', 'positive_overloaded', 'negative_clean']) {{
  assert.throws(
    () =>
      assertNoTruthLeakage(
        {{ runId: `tb_${{marker}}_01` }},
        tbKeys,
        ['positive_clean', 'positive_overloaded', 'negative_clean'],
        {{ minSubstringLength: 8 }},
      ),
    /Truth leakage blocked/,
  );
}}
assert.equal(await countWaitingRefreshes({json.dumps(str(audit_dir))}), 2);
console.log('TS_RIG_CHECKS_OK');
"""
    script_file = tmp_path / "check_rig.mts"
    script_file.write_text(script, encoding="utf-8")
    res = subprocess.run(
        ["pnpm", "exec", "tsx", str(script_file)],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, f"stderr={res.stderr}\nstdout={res.stdout}"
    assert "TS_RIG_CHECKS_OK" in res.stdout


@pytest.mark.skipif(
    not HAS_PNPM_TSX,
    reason="Requires local pnpm + node_modules/tsx (skipped in Python-only CI tooling job)",
)
def test_triggerbench_worker_rejects_variant_leak_and_shuts_down() -> None:
    """Spawn the real TS worker process to verify startup, leakage rejection, and clean shutdown."""
    worker = eval_common.NodeWorkerClient(
        TB_DIR / "service.ts",
        REPO_ROOT,
        worker_name="TriggerBenchWorkerTest",
    )
    try:
        with pytest.raises(RuntimeError, match="Truth leakage blocked"):
            worker.request(
                "run_case",
                {
                    "runId": "tb_positive_clean_01",
                    "taskId": "la_001",
                    "category": "logical_adherence",
                    "bin": "base",
                    "turns": [
                        {"idx": 0, "timestamp": "2026-05-12T09:00", "text": "Hi"}
                    ],
                    "modelConfig": {"provider": "triggerbench-eval", "model": "test"},
                },
                timeout_s=20.0,
            )
    finally:
        worker.close()
