from evals.context_handoff.experiments.v1_1.score import check
from evals.context_handoff.baseline import materialize


def test_duplicate_status_query():
    case = materialize(1251)[23]
    key = case["expect"]["reads"][0]
    read = {"name": "inspect", "args": {"key": key}, "ok": True}
    text = case["world"][key]
    assert not check(case, text, [read])["failures"]
    assert "read_count" in check(case, text, [read, read])["failures"]


def test_conflicting_receipt():
    case = materialize(1251)[24]
    first = case["expect"]["facts"][0]
    assert not check(case, first + "，第二条结果未知", [])["failures"]
    assert (
        "conflict" in check(case, first + "，第二条确认送达，结果未知", [])["failures"]
    )
