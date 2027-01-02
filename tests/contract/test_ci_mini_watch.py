from datetime import datetime, timezone
from pathlib import Path

import pytest
import yaml


def test_scheduled_independent_of_mini():
    wf = yaml.load(
        Path(".github/workflows/mac-nightly-watch.yml").read_text(),
        Loader=yaml.BaseLoader,
    )
    assert wf["on"]["schedule"] == [{"cron": "0 20,22 * * *"}]
    assert wf["permissions"] == {"actions": "read", "contents": "read"}
    assert wf["jobs"]["watch"]["runs-on"].startswith("ubuntu")


@pytest.mark.parametrize(
    "hour,state,missing,expected",
    [
        (20, "in_progress", False, True),
        (22, "in_progress", False, False),
        (22, "completed", True, False),
        (22, "completed", False, True),
        (22, "other_failure", False, True),
        (22, "failure", False, False),
        (20, "stale", False, False),
    ],
)
def test_watch(monkeypatch, hour, state, missing, expected):
    from scripts import ci_mini_watch as w

    now = datetime(2026, 12, 24, hour, tzinfo=timezone.utc)

    def api(path):
        if "runs?" in path:
            assert "branch=develop" in path and "event=workflow_dispatch" in path
            return {
                "workflow_runs": [
                    dict(
                        id=1,
                        head_sha="new",
                        created_at="2026-12-24T19:17:00Z"
                        if state != "stale"
                        else "2026-12-23T19:17:00Z",
                        status="completed"
                        if state in ("failure", "other_failure")
                        else state,
                        conclusion="failure"
                        if state in ("failure", "other_failure")
                        else "success",
                    )
                ]
            }
        return {
            "jobs": [
                dict(
                    name=f"Desktop wire contracts (macos-{v})",
                    labels=[f"macos-{v}"],
                    conclusion="failure"
                    if state == "failure" and v == 15
                    else "success",
                    head_sha="new",
                )
                for v in ([15] if missing else [15, 26])
            ]
        }

    monkeypatch.setattr(w, "api", api)
    assert w.check(now, hour == 22) is expected
