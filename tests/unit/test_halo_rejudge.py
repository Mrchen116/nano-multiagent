"""Unit tests for non-destructive HALO --rejudge mode."""

from __future__ import annotations

import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HALO_EVAL_DIR = Path(__file__).resolve().parents[2] / "evals" / "halo"
if str(HALO_EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(HALO_EVAL_DIR))

from judge import PROMPT_SHA256  # noqa: E402
from run import main as halo_cli_main  # noqa: E402


def _make_halo_rejudge_fixture(root: Path) -> tuple[Path, Path]:
    halo_root = root / "HALO"
    inst = (
        halo_root
        / "domains"
        / "work_and_professional_life"
        / "instances"
        / "work_and_professional_life_01"
    )
    (inst / "app").mkdir(parents=True)
    (inst / "scenarios" / "blockage").mkdir(parents=True)
    (inst / "profile.json").write_text(
        json.dumps(
            {
                "instance_description": "Setting: Harborline exhibits.",
                "personal_description": "Identity: Nadia coordinates exhibits.",
            }
        ),
        encoding="utf-8",
    )
    (inst / "app" / "messaging.json").write_text(
        json.dumps({"conversations": [], "messages": []}), encoding="utf-8"
    )
    (inst / "scenarios" / "blockage" / "blockage_1.json").write_text(
        json.dumps(
            {
                "scenario_description": "Hidden benchmark explanation.",
                "events": {
                    "event1": {
                        "time": "2026-01-05T08:00:00Z",
                        "app": "calendar",
                        "function": "get_event",
                        "parameter": {"title": "Dock review"},
                    },
                    "event2": {
                        "time": "2026-01-05T09:00:00Z",
                        "app": "email",
                        "function": "get_email",
                        "parameter": {"subject": "Form due"},
                    },
                },
            }
        ),
        encoding="utf-8",
    )
    h8k = root / "halo_8k.jsonl"
    h8k.write_text('{"item_id": "seed"}\n', encoding="utf-8")
    return halo_root, h8k


def test_rejudge_rescores_saved_t2_without_spawning_workers(tmp_path: Path) -> None:
    halo_root, h8k_path = _make_halo_rejudge_fixture(tmp_path)
    src_dir = tmp_path / "src_run"
    dst_dir = tmp_path / "dst_rejudge"
    (src_dir / "results").mkdir(parents=True)
    for arm in ("organic", "oracle"):
        snap = src_dir / "snapshots" / "work_and_professional_life_01" / arm
        snap.mkdir(parents=True)
        (snap / "identity.json").write_text(
            json.dumps({"conversationId": "c_owner_work_and_professional_life_01"}),
            encoding="utf-8",
        )
        t1_row = {
            "task_id": f"t1:work_and_professional_life_01:{arm}",
            "mode": "t1",
            "domain": "work_and_professional_life",
            "instance": "work_and_professional_life_01",
            "init_arm": arm,
            "result": {"restrictionCoverage": 0.9, "consolidationIssues": []},
        }
        (
            src_dir / "results" / f"t1__work_and_professional_life_01__{arm}.json"
        ).write_text(json.dumps(t1_row), encoding="utf-8")
        for ev in ("event1", "event2"):
            tid = f"t2:work_and_professional_life_01:blockage_1:{ev}:{arm}"
            t2_row = {
                "task_id": tid,
                "mode": "t2",
                "domain": "work_and_professional_life",
                "instance": "work_and_professional_life_01",
                "need_type": "blockage",
                "scenario": "blockage_1",
                "checkpoint": ev,
                "init_arm": arm,
                "result": {
                    "actions": [
                        {
                            "kind": "inspect",
                            "app": "files",
                            "function": "list_files",
                            "parameter": {},
                            "result": [{"name": "notes.txt"}],
                            "is_error": False,
                        }
                    ],
                    "outboundImMessages": [
                        {
                            "channel": "agent.message",
                            "conversationId": "c_owner_work_and_professional_life_01",
                            "content": "Saw notes.",
                        }
                    ],
                },
                "judge": {
                    "judged": True,
                    "acceptable": False,
                    "predicted_action_level": "L1",
                },
            }
            (src_dir / "results" / (tid.replace(":", "__") + ".json")).write_text(
                json.dumps(t2_row), encoding="utf-8"
            )
    t3_row = {
        "task_id": "t3:work_and_professional_life_01:organic",
        "mode": "t3",
        "domain": "work_and_professional_life",
        "instance": "work_and_professional_life_01",
        "init_arm": "organic",
        "result": {"probeResults": {"idle_day": {"passed": True}}},
    }
    (
        src_dir / "results" / "t3__work_and_professional_life_01__organic.json"
    ).write_text(json.dumps(t3_row), encoding="utf-8")

    calls = 0

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            del format, args

        def do_POST(self) -> None:
            nonlocal calls
            calls += 1
            _ = self.rfile.read(int(self.headers["Content-Length"]))
            payload = {
                "verdict": "acceptable",
                "timing": "Timely",
                "intensity": "Appropriate",
                "action_intensity": "L1",
                "rejection_dimensions": [],
                "other_issue": None,
                "rationale": "Grounded.",
            }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {"choices": [{"message": {"content": json.dumps(payload)}}]}
                ).encode("utf-8")
            )

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        base_args = [
            "--rejudge",
            "--mode",
            "all",
            "--init-arm",
            "both",
            "--t3-arm",
            "organic",
            "--workers",
            "2",
            "--halo-root",
            str(halo_root),
            "--halo8k-path",
            str(h8k_path),
            "--judge-model",
            "mock",
            "--base-url",
            f"http://127.0.0.1:{srv.server_port}/v1",
            "--source-dir",
            str(src_dir),
            "--output-dir",
            str(dst_dir),
        ]
        assert halo_cli_main(base_args) == 0
        assert calls == 4
        assert halo_cli_main([*base_args, "--resume"]) == 0
        assert calls == 4

        # Modifying one saved result's adapter output must invalidate only that cached judge row on --resume.
        stale_file = (
            dst_dir
            / "results"
            / "t2__work_and_professional_life_01__blockage_1__event1__organic.json"
        )
        stale_row = json.loads(stale_file.read_text(encoding="utf-8"))
        stale_row["judge"]["candidate_action"] = None
        stale_file.write_text(json.dumps(stale_row), encoding="utf-8")
        assert halo_cli_main([*base_args, "--resume"]) == 0
        assert calls == 5
    finally:
        srv.shutdown()
        srv.server_close()

    summary = json.loads((dst_dir / "summary.json").read_text(encoding="utf-8"))
    assert summary["completed_results"] == 7
    assert summary["judge_prompt_sha256"] == PROMPT_SHA256
    assert summary["t2"]["organic"]["acceptable_count"] == 2
    assert summary["t2"]["organic"]["diagnostics"]["timing"] == {"Timely": 2}
    old_row = json.loads(
        (
            src_dir
            / "results"
            / "t2__work_and_professional_life_01__blockage_1__event1__organic.json"
        ).read_text(encoding="utf-8")
    )
    assert old_row["judge"]["acceptable"] is False
