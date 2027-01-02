import json

import pytest

pytest.importorskip("pwd")

from scripts.mini_ios import observe as o


def test_isolated_calibration(tmp_path, monkeypatch):
    root = tmp_path / "nano-ios-live"
    (root / "out").mkdir(parents=True)
    for task in ["desktop", "archive"]:
        (tmp_path / ("nano-" + task + "-live")).mkdir()
    users = {502: "ios", 503: "desktop", 504: "archive"}
    text = "irrelevant\nUID MEM\n501 2G\n502 1M\n502 2M\n503 5K\n504 1G\n"
    monkeypatch.setattr(o.subprocess, "check_output", lambda *a, **k: text)
    o.calibrate(root, {}, users)
    nonce = "a" * 32
    (root / "request.json").write_text(json.dumps(dict(nonce=nonce)))
    assert o.active(root) == {"ios": nonce}
    o.calibrate(root, o.active(root), users)
    path = root / "observed-peaks.json"
    assert json.loads(path.read_bytes()) == dict(non_ci_peak_bytes=2 * 2**30)
    (root / ("lease-" + nonce)).write_text(str(int(o.time.time())))
    (root / "out/busy").write_text(nonce + " " + str(int(o.time.time())))
    o.calibrate(root, o.active(root), users)
    assert json.loads(path.read_bytes())["ios_peak_bytes"] == 3 * 2**20
    assert not (root / "peaks.json").exists()
    with pytest.raises(ValueError):
        o.memory("UID MEM\n501 1G", users)


def test_ci_runtime_has_no_service_probes_or_database_inputs():
    from pathlib import Path

    for name in ("controller", "admission", "observe", "budget", "worker"):
        source = Path(o.__file__).with_name(name + ".py").read_text()
        for token in (
            "bridge-ip",
            "/health",
            "/im/v1/",
            "production.json",
            "sqlite3",
            "HTTPConnection",
        ):
            assert token not in source, (name, token)
