"""Run the actual GitHub shell poller with a virtual job clock."""

import os
import subprocess
from pathlib import Path

import pytest


@pytest.mark.parametrize(
    "lane,events,result,elapsed",
    [
        ("desktop", "5:claimed", "deferred", 5),
        ("archive", "5:standby", "deferred", 5),
        ("desktop", "", "hosted", 50),
        ("desktop", "5:standby 100:offer", "standby", 100),
        ("archive", "5:standby", "hosted", 215),
        ("desktop", "5:offer", "standby", 5),
        ("archive", "5:claimed 10:offer", "standby", 10),
        ("desktop", "5:busy:60 60:cloud:busy-timeout", "hosted", 60),
        ("desktop", "5:busy:60", "hosted", 80),
        ("desktop", "5:busy:180", "hosted", 200),
        ("desktop", "5:busy:220 215:claimed 260:pass", "mini", 260),
        ("desktop", "5:claimed 15:fail", "error", 15),
        ("desktop", "5:claimed 15:offline", "error", 1295),
        ("desktop", "5:busy:60 60:offline", "error", 80),
        ("archive", "5:claimed 10:cloud:policy", "hosted", 10),
        ("archive", "5:claimed 10:pass", "mini", 10),
        ("archive", "5:claimed 10:cloud:mystery", "error", 10),
    ],
)
def test_wait(tmp_path, lane, events, result, elapsed):
    output = tmp_path / "output"
    output.touch()
    clock = r"""
unset SECONDS
SECONDS=0
trap 'echo "end=$SECONDS"' EXIT
sleep() { SECONDS=$((SECONDS+$1)); [[ $SECONDS -lt 1600 ]]; }
date() { if [[ "$1" == +%s ]]; then echo "$((1704067200+SECONDS))"; else command date "$@"; fi; }
timeout() {
  if [[ "$*" == *"/jobs?"* ]]; then
    echo '{"jobs":[{"name":"Mini '"$lane"' #9 merge false","started_at":"2024-01-01T00:00:00Z","run_attempt":2,"status":"in_progress"}]}'
    return
  fi
  local history="" event at msg
  for event in $events; do
    at=${event%%:*}
    msg=${event#*:}
    (( SECONDS >= at )) || continue
    [[ $msg != offline ]] || return 1
    history="{\"created_at\":\"2024-01-01T00:00:00Z\",\"creator\":{\"id\":45305047},\"context\":\"Mini dispatch 24/2/merge/$lane\",\"description\":\"$msg\"},$history"
  done
  echo '[{"creator":{"id":2},"context":"Mini dispatch 24/2/merge/'"$lane"'","description":"pass"},
         {"creator":{"id":45305047},"context":"Mini dispatch 24/1/merge/'"$lane"'","description":"pass"},
         {"creator":{"id":45305047},"context":"Mini dispatch 24/2/merge/ios","description":"pass"},'"${history}"'{}]'
}
"""
    if result == "deferred":
        clock = clock.replace(
            'history="{',
            r'history="{\"target_url\":\"https://github.com/org/repo/actions/runs/24/job/34\",',
        )
    script = Path(".github/scripts/mini-wait.sh").read_text()
    p = subprocess.run(
        ["bash", "-c", clock + script, "test", lane],
        env=dict(
            os.environ,
            events=events,
            MINI_ASYNC="true",
            lane=lane,
            HEAD_SHA="head",
            GITHUB_REPOSITORY="org/repo",
            GITHUB_RUN_ID="24",
            GITHUB_RUN_ATTEMPT="2",
            GITHUB_SHA="merge",
            GITHUB_OUTPUT=str(output),
            GITHUB_STEP_SUMMARY=str(tmp_path / "summary"),
        ),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert p.returncode == (1 if result == "error" else 0), p.stderr
    assert output.read_text().strip() == (
        "" if result == "error" else "route=" + result
    )
    assert f"end={elapsed}" in p.stdout
