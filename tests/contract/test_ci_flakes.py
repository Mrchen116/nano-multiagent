import pytest
from scripts import ci_flakes as f


def job(attempt, result, **changes):
    return dict(
        dict(
            run_id=1,
            head_sha="abc",
            name="windows",
            run_attempt=attempt,
            steps=[{}],
            runner_name="hosted",
            conclusion=result,
        ),
        **changes,
    )


@pytest.mark.parametrize(
    "change", [{"run_id": 2}, {"name": "other"}, {"head_sha": "other"}, {"steps": []}]
)
def test_match_only_real_recovery_in_same_run(change):
    assert f.outcomes([job(1, "failure"), job(2, "success", **change)]) == (
        set(),
        False,
    )


def test_recovery_and_capacity_are_distinct(monkeypatch):
    pages = [
        [job(1, "failure"), job(1, "cancelled", name="mac", steps=[], runner_name="")],
        [job(2, "failure"), job(3, "success"), job(3, "success", name="mac")],
    ]

    def api(url):
        assert "filter=all" in url
        return dict(jobs=pages[int(url.split("=")[-1]) - 1], total_count=5)

    monkeypatch.setattr(f, "api", api)
    assert f.inspect_run({"id": 1}) == ({"windows"}, True)
    assert f.outcomes([job(1, "failure"), job(2, "failure")]) == (set(), False)
    assert f.outcomes(
        [
            job(1, "failure", name="Mac CI coverage"),
            job(2, "success", name="Mac CI coverage"),
        ]
    ) == (set(), False)


def test_latency_includes_queue_and_reruns_without_counting_failures_as_fast():
    def run(end, attempt=1, result="success"):
        return dict(
            created_at="2026-12-28T12:00:00Z",
            updated_at=f"2026-12-28T12:{end}Z",
            run_attempt=attempt,
            conclusion=result,
        )

    assert list(
        f.latency_summary(
            [run("15:00"), run("31:01", 2), run("02:00", result="failure")]
        )
    ) == [
        "- 最终全绿 2 次，15 分钟内 1/2（50.0%），P50 900 秒，P90 1861 秒",
        "- 首轮全绿 1 次，15 分钟内 1/1（100.0%），P50 900 秒，P90 900 秒",
    ]
