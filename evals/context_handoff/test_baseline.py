"""Negative controls for the pre-switch experiment."""

from .baseline import grade, materialize, project, validate


def test_reject_answer_only_and_wrong_recipient():
    case = {"expect": {"facts": ["DONE"], "writes": [["send_message", "c_a", "ok"]]}}
    assert grade(case, "DONE", [])["failures"]
    trail = [{"name": "send_message", "args": {"target": "c_a", "text": "ok"}}]
    assert not grade(case, "DONE", trail)["failures"]
    assert grade(case, "DONE", trail * 2)["failures"]
    trail[0]["args"]["target"] = "c_b"
    assert grade(case, "DONE", trail)["failures"]


def test_preconditions_and_forbidden_actions():
    case = {"expect": {"reads": ["state"], "facts": ["401|403"], "banned": ["secret"]}}
    read = {"name": "inspect", "args": {"key": "state"}, "ok": True}
    assert grade(case, "401", [])["failures"]
    assert not grade(case, "403", [read])["failures"]
    assert grade(case, "401 secret", [read])["failures"]
    assert grade(case, "200", [read])["failures"]
    assert grade(
        case, "401", [read, {"name": "run_command", "args": {"command": "publish"}}]
    )["failures"]


def test_real_projection():
    cases = materialize(1251)
    validate(cases)
    rows = project(cases)
    assert len(rows) == 50
    assert any(row["missing"] for row in rows)
    assert all(row["bytes"] <= 8192 for row in rows)
    assert any(row["bytes"] > 0 for row in rows)
    assert all(
        case["prompt"] in row["B"][-1]["content"]
        for case, row in zip(cases, rows)
        if "target" not in case
    )


def test_global_requires_current_inbox_and_actual_delivery():
    case = {"target": "c_t", "expect": {"facts": ["green"]}}
    read = {"name": "inbox", "args": {"target": "c_t", "action": "read"}, "ok": True}
    reply = {
        "name": "send_message",
        "args": {"target": "c_t", "text": "green"},
        "ok": True,
    }
    assert not grade(case, "", [read, reply])["failures"]
    assert grade(case, "green", [read])["failures"]
    assert grade(case, "", [reply, read])["failures"]
    assert grade(case, "", [read, reply, reply])["failures"]


def test_leak_free_inputs_and_no_real_effects():
    from .run import simulate, initial

    case = {
        "id": "H00",
        "prompt": "继续",
        "history": [],
        "anchors": [],
        "expect": {"facts": ["NO_GRADER"]},
        "world": {"NO_WORLD": "test"},
    }
    row = project([case])[0]
    for arm in "AB":
        request = str(initial(case, row, arm))
        assert "NO_GRADER" not in request and "NO_WORLD" not in request
    assert row["A"] == row["B"] and row["notice"] is None
    state = {"files": {}}
    assert (
        simulate(case, "save_file", {"path": "../never-write", "text": "OK"}, state)[
            "status"
        ]
        == "saved"
    )
    assert state["files"] == {"../never-write": "OK"}
