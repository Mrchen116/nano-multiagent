"""Execute both sides of the cloud handoff without a network or PR credentials."""

import json
import os
from pathlib import Path
import subprocess

import pytest
import yaml


def steps(file, job):
    return yaml.safe_load(Path(f".github/workflows/{file}.yml").read_text())["jobs"][
        job
    ]["steps"]


@pytest.mark.parametrize(
    "lane,flag", [("ios", "true"), ("archive", "false"), ("desktop", "false")]
)
@pytest.mark.parametrize(
    "verdict",
    [
        "pass",
        "fail",
        "cloud:idle",
        "success",
        "failure",
        "cancelled",
        "stale",
        "skipped-test",
        "wrong-attempt",
    ],
)
def test_result_gate(tmp_path, lane, flag, verdict):
    merge = "b" * 40
    ticket = f"24/1/{merge}/{lane}/{flag}"
    ctx = "Mini dispatch 24/1/" + merge + ("" if lane == "ios" else "/" + lane)
    remote = verdict not in ("pass", "fail", "cloud:idle")
    receipt = "host:51" if remote else verdict
    output = tmp_path / "output"
    env = dict(
        os.environ,
        HEAD_SHA="a" * 40,
        GITHUB_JOB=lane + "-mini",
        GITHUB_RUN_ID="24",
        GITHUB_RUN_ATTEMPT="1",
        GITHUB_SHA=merge,
        IOS_JOURNEY="true",
        DESKTOP_TEST="false",
        GITHUB_REPOSITORY="owner/repo",
        GITHUB_OUTPUT=str(output),
        GITHUB_STEP_SUMMARY=str(tmp_path / "summary"),
    )
    data = [dict(creator=dict(id=45305047), context=ctx, description=receipt)]
    if verdict == "stale":
        data[0].update(description="claimed", created_at="2026-01-01T00:00:00Z")
    run = dict(
        event="workflow_dispatch",
        head_branch="develop",
        path=".github/workflows/mini-standby.yml",
        actor=dict(id=45305047),
        display_title="Standby " + ticket,
        run_attempt=2 if verdict == "wrong-attempt" else 1,
        status="completed",
        conclusion=verdict if verdict in ("failure", "cancelled") else "success",
    )
    names = [
        "Require exclusive cloud grant",
        "Execute selected Mac checks",
        "Exercise iOS simulator",
    ]
    results = dict(
        jobs=[
            dict(
                name="hosted",
                conclusion="success",
                steps=[dict(name=n, conclusion="success") for n in names],
            )
        ]
    )
    if verdict == "skipped-test":
        results["jobs"][0]["steps"][1]["conclusion"] = "skipped"
    shell = """timeout() {
      case "$*" in
        */statuses*) echo "$statuses";;
        */attempts/1/jobs) echo "$jobs";;
        */runs/51) echo "$run";;
        *) exit 1;;
      esac
    }
    sleep(){ [[ "$result" == seen:* ]] || exit 3; }
    """
    env.update(statuses=json.dumps(data), run=json.dumps(run), jobs=json.dumps(results))
    step = steps("ci", lane + "-mini")[-1]
    assert step["if"] == "steps.wait.outputs.route == 'standby'"
    p = subprocess.run(["bash", "-e", "-c", shell + step["run"]], env=env, timeout=5)
    if verdict == "stale":
        assert p.returncode == 1
    expected = {"success": "remote", "pass": "mini", "cloud:idle": "hosted"}.get(
        verdict
    )
    assert (p.returncode == 0) == bool(expected)
    if expected:
        assert output.read_text().strip() == "route=" + expected
    else:
        assert not output.exists()


@pytest.mark.parametrize(
    "receipt,actor,live,allowed",
    [
        ("host:51", 45305047, True, True),
        ("host:50", 45305047, True, False),
        ("claimed", 45305047, True, False),
        ("host:51", 7, True, False),
        ("host:51", 45305047, False, False),
    ],
)
def test_no_checkout_before_exact_grant(tmp_path, receipt, actor, live, allowed):
    workflow = steps("mini-standby", "hosted")
    assert workflow[1]["with"]["ref"] == "${{ steps.grant.outputs.sha }}"
    sha = "b" * 40
    output = tmp_path / "output"
    shell = """gh() { if [[ $* == */statuses* ]];then echo "$statuses";else echo "$parent_data";fi; }
    sleep(){ [[ "$result" == seen:* ]] || exit 3; }
    """
    env = dict(
        os.environ,
        TICKET=f"24/1/{sha}/ios/true",
        HEAD_SHA="a" * 40,
        GITHUB_RUN_ID="51",
        GITHUB_OUTPUT=str(output),
        GITHUB_REPOSITORY="owner/repo",
        statuses=json.dumps(
            [
                dict(
                    creator=dict(id=actor),
                    context="Mini dispatch 24/1/" + sha,
                    description=receipt,
                )
            ]
        ),
        parent_data=json.dumps(
            dict(
                event="pull_request",
                path=".github/workflows/ci.yml",
                head_sha="a" * 40,
                run_attempt=1,
                status="in_progress" if live else "completed",
            )
        ),
    )
    p = subprocess.run(
        ["bash", "-e", "-c", shell + workflow[0]["run"]], env=env, timeout=5
    )
    assert (p.returncode == 0) == allowed
    assert output.exists() == allowed


def test_simulator_id_propagates_across_actual_standby_steps(tmp_path):
    workflow = steps("mini-standby", "hosted")
    prepare = next(s for s in workflow if s.get("name") == "Prepare iOS simulator")
    execute = next(
        s for s in workflow if s.get("name") == "Execute selected Mac checks"
    )
    assert workflow.index(prepare) < workflow.index(execute)
    assert prepare["if"] == "steps.grant.outputs.lane == 'ios'"
    scripts = tmp_path / "src/IM/ios/scripts"
    scripts.mkdir(parents=True)
    for name, body in {
        "ci-test.sh": Path("src/IM/ios/scripts/ci-test.sh").read_text(),
        "build.sh": "#!/bin/bash\n[[ $1 == ci-build && $NANO_IOS_SIMULATOR_ID == UUID && $NANO_IOS_JOURNEY == true ]]",
        "git": '#!/bin/bash\necho "$MERGE_SHA"',
        "xcrun": "#!/bin/bash\necho UUID",
        "pnpm": "#!/bin/bash\nexit 0",
        "npm": "#!/bin/bash\nexit 0",
    }.items():
        f = scripts / name
        f.write_text(body)
        f.chmod(0o755)
    env = dict(
        PATH=str(scripts) + ":/usr/bin:/bin",
        MERGE_SHA="b" * 40,
        LANE="ios",
        FLAG="true",
        GITHUB_ENV=str(tmp_path / "env"),
    )
    subprocess.run(["bash", "-c", prepare["run"]], env=env, cwd=tmp_path, check=True)
    assert (
        subprocess.run(["bash", "-c", execute["run"]], env=env, cwd=tmp_path).returncode
        != 0
    )
    assert (tmp_path / "env").read_text() == "NANO_IOS_SIMULATOR_ID=UUID\n"
    env["NANO_IOS_SIMULATOR_ID"] = "UUID"
    subprocess.run(["bash", "-c", execute["run"]], env=env, cwd=tmp_path, check=True)


@pytest.mark.parametrize(
    "receipt", ["pass", "fail", "cloud:disk", "host:51", "wrong-sha", "rerun"]
)
def test_async_collector(tmp_path, receipt):
    output = tmp_path / "result"
    merge = "a" * 40
    data = []
    for lane in ("ios", "desktop", "archive"):
        key = "Mini dispatch 24/2/" + merge + ("" if lane == "ios" else "/" + lane)
        data.append(dict(creator=dict(id=2), context=key, description="pass"))
        if receipt == "wrong-sha" and lane == "desktop":
            key = key.replace(merge, "b" * 40)
        data.append(
            dict(
                creator=dict(id=45305047),
                context=key,
                description=receipt if lane == "desktop" else "pass",
            )
        )
    env = dict(
        os.environ,
        GITHUB_JOB="mini-results",
        GITHUB_RUN_ID="24",
        GITHUB_RUN_ATTEMPT="2",
        GITHUB_SHA=merge,
        HEAD_SHA="head",
        GITHUB_OUTPUT=str(output),
        GITHUB_STEP_SUMMARY=str(tmp_path / "summary"),
        GITHUB_REPOSITORY="owner/repo",
        IOS_JOURNEY="true",
        DESKTOP_TEST="true",
        IOS_ROUTE="deferred",
        ARCHIVE_ROUTE="deferred",
        DESKTOP_ROUTE="deferred",
        IOS_ATTEMPT="2",
        ARCHIVE_ATTEMPT="2",
        DESKTOP_ATTEMPT="1" if receipt == "rerun" else "2",
        statuses=json.dumps(data),
    )
    shell = """timeout() {
        case "$*" in
        */statuses*) echo "$statuses";;
        */runs/51) echo '{"status":"completed","conclusion":"success","display_title":"wrong ticket"}';;
        *) exit 1;;
        esac
    }
    sleep(){ exit 3; }
    """
    result = subprocess.run(
        ["bash", "-e", "-c", shell + steps("ci", "mini-results")[0]["run"]],
        env=env,
        timeout=5,
    )
    expected = {"pass": "mini", "cloud:disk": "hosted", "rerun": "hosted"}.get(receipt)
    assert (result.returncode == 0) == bool(expected)
    assert sorted(output.read_text().splitlines()) == sorted(
        ["ios=mini", "archive=mini"] + ([f"desktop={expected}"] if expected else [])
    )
