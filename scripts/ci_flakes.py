"""Report recurring PR failures without rerunning jobs or changing their result."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
import math
import os
import subprocess


def api(path):
    """Read CI history using the workflow's read-only Actions permission."""
    return json.loads(
        subprocess.check_output(
            ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/{path}"],
            timeout=40,
        )
    )


def outcomes(jobs):
    """Compare distinct executions of the same job on the same run and SHA."""
    failed = set()
    recovered = set()
    unassigned = False
    for j in sorted(jobs, key=lambda job: job["run_attempt"]):
        if j["conclusion"] == "cancelled" and not j["runner_name"] and not j["steps"]:
            unassigned = True
        if not j["steps"] or j["name"] == "Mac CI coverage":
            continue
        key = (j["run_id"], j["head_sha"], j["name"])
        if j["conclusion"] == "failure":
            failed.add(key)
        elif j["conclusion"] == "success" and key in failed:
            recovered.add(j["name"].split(" #")[0])
    return recovered, unassigned


def inspect_run(run):
    """Collect all attempts, including runs with more than 100 jobs."""
    jobs = []
    page = 1
    while True:
        data = api(f"runs/{run['id']}/jobs?filter=all&per_page=100&page={page}")
        jobs.extend(data["jobs"])
        if len(jobs) >= data["total_count"]:
            return outcomes(jobs)
        if not data["jobs"]:
            raise ValueError("incomplete Actions job history")
        page += 1


def latency_summary(runs):
    """Measure time to green from the original trigger, including any reruns."""
    green = [r for r in runs if r["conclusion"] == "success"]
    for title, sample in (
        ("最终全绿", green),
        ("首轮全绿", [r for r in green if r["run_attempt"] == 1]),
    ):
        if not sample:
            continue
        times = sorted(
            int(
                (
                    datetime.fromisoformat(r["updated_at"])
                    - datetime.fromisoformat(r["created_at"])
                ).total_seconds()
            )
            for r in sample
        )
        count = len(times)
        fast = sum(t <= 900 for t in times)
        yield (
            f"- {title} {count} 次，15 分钟内 {fast}/{count}（{fast / count:.1%}），"
            f"P50 {times[(count - 1) // 2]} 秒，P90 {times[math.ceil(count * 0.9) - 1]} 秒"
        )


def report():
    """Use the latest 50 PR runs as a rolling window and keep cancellations separate."""
    runs = api("workflows/ci.yml/runs?event=pull_request&per_page=50")["workflow_runs"]
    closed = [r for r in runs if r["conclusion"] in ("success", "failure")]
    counts = Counter()
    links = []
    unassigned = 0
    with ThreadPoolExecutor(4) as pool:
        for run, (recovered, empty) in zip(
            closed, pool.map(inspect_run, closed), strict=True
        ):
            unassigned += int(empty)
            if recovered:
                counts.update(recovered)
                links.append(f"[{run['id']}]({run['html_url']})")
    print("## PR CI 耗时与重跑")
    print("按运行创建至最终更新时间统计，包含排队和同轮重跑等待。")
    for line in latency_summary(closed):
        print(line)
    print(
        f"最近 {len(runs)} 次运行，成功或失败 {len(closed)} 次，取消或未结束 {len(runs) - len(closed)} 次。"
    )
    if closed:
        print(
            f"同一检查先失败后通过 {len(links)}/{len(closed)}（{len(links) / len(closed):.1%}），未分配机器且零步骤取消 {unassigned} 次。两组可重叠。"
        )
    print(
        "仅统计同一运行和提交的实际执行，重跑恢复是排查线索，不能单独证明测试有缺陷。"
    )
    for name, count in counts.most_common():
        print(f"- `{name}` {count} 次")
    if links:
        print("\n涉及的运行 " + " · ".join(links))


if __name__ == "__main__":
    report()
