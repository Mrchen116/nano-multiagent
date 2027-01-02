"""Exercise the actual polling step with a virtual clock and status history."""

import os
from pathlib import Path
import subprocess

import pytest
import yaml


@pytest.mark.parametrize(
    "events,expected,seconds",
    [
        ("", "hosted", 50),
        ("10:claimed", "deferred", 10),
        ("10:standby", "deferred", 10),
        ("10:offer", "deferred", 10),
        ("10:standby 100:offer", "standby", 100),
        ("10:standby", "hosted", 220),
        ("10:offer", "standby", 10),
        ("10:busy 170:claimed 260:pass", "mini", 260),
        ("10:busy 170:claimed 260:fail", "error", 260),
        ("10:busy", "hosted", 240),
        ("10:busy 240:offline", "error", 240),
        ("10:claimed 20:cloud", "hosted", 20),
        ("10:claimed 20:cloud:download", "hosted", 20),
        ("10:claimed 20:offline", "error", 1300),
    ],
)
def test_router(tmp_path, events, expected, seconds):
    job = yaml.safe_load(Path(".github/workflows/ci.yml").read_text())["jobs"][
        "ios-mini"
    ]
    output = tmp_path / "output"
    output.touch()
    script = r"""
date() { echo $((1704067200+SECONDS)); }
unset SECONDS
SECONDS=0
trap 'echo "end=$SECONDS"' EXIT
sleep() { SECONDS=$((SECONDS+$1)); [[ $SECONDS -lt 1600 ]]; }
timeout() {
  local history="" event at msg
  for event in $events; do
    at=${event%%:*}
    msg=${event#*:}
    (( SECONDS >= at )) || continue
    [[ $msg != offline ]] || return 1
    history="{\"created_at\":\"2024-01-01T00:00:00Z\",\"creator\":{\"id\":45305047},\"context\":\"Mini dispatch 24/2/merge\",\"description\":\"$msg\"},$history"
  done
  echo '[{"creator":{"id":2},"context":"Mini dispatch 24/2/merge","description":"pass"},
         {"creator":{"id":45305047},"context":"Mini dispatch 24/1/merge","description":"pass"},
         {"creator":{"id":45305047},"context":"Mini dispatch 24/2/other","description":"pass"},'"${history}"'{}]'
}
""" + job["steps"][0]["run"]
    if expected == "deferred":
        script = script.replace(
            'history="{',
            r'history="{\"target_url\":\"https://github.com/owner/repo/actions/runs/24/job/34\",',
        )
    run = subprocess.run(
        ["bash", "-e", "-c", script],
        text=True,
        capture_output=True,
        timeout=30,
        env=dict(
            events=events,
            MINI_ASYNC="true",
            GITHUB_REPOSITORY="owner/repo",
            GITHUB_RUN_ID="24",
            GITHUB_RUN_ATTEMPT="2",
            GITHUB_SHA="merge",
            GITHUB_OUTPUT=str(output),
            GITHUB_STEP_SUMMARY=str(tmp_path / "summary"),
            PATH=os.environ["PATH"],
        ),
    )
    assert run.returncode == int(expected == "error"), run
    assert output.read_text().strip() == (
        "" if expected == "error" else "route=" + expected
    )
    assert f"end={seconds}\n" in run.stdout
    if "cloud:download" in events:
        assert "download" in run.stdout
