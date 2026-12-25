import json
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from scripts.mini_ios import observe as o, budget


def test_real_local_install_read():
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if self.path == "/im/v1/public/install" else 404)
            self.end_headers()
            self.wfile.write(self.server.body)

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            server.body = b'{"available":false}'
            assert o.install_latency(server.server_port) > 0
            server.body = b'{"available":null}'
            with pytest.raises(ValueError):
                o.install_latency(server.server_port)
        finally:
            server.shutdown()
            thread.join()


def test_gateway(tmp_path):
    db = tmp_path / "im.sqlite"
    with pytest.raises(sqlite3.Error):
        o.gateway(db, "mini", 1)
    assert not db.exists()
    con = sqlite3.connect(db)
    con.executescript("""
    CREATE TABLE nodes(node_id,status,last_heartbeat_at,revoked_at);
    INSERT INTO nodes VALUES ('mini','online','1970-01-01T00:01:00Z',NULL);
    CREATE TABLE relay_tasks(target_node_id,status,receipt_status);
    INSERT INTO relay_tasks VALUES ('mini','accepted',NULL), ('other','sent',NULL),
      ('mini','completed',NULL),('mini','sent','delivered'),('mini','queued',NULL);
    """)
    con.close()
    assert o.gateway(db, "mini", 70) == (True, 2)
    assert o.gateway(db, "mini", 136) == (False, 2)
    with pytest.raises(ValueError):
        o.gateway(db, "missing", 70)


def test_warmup_and_budget(tmp_path):
    w = o.Window()
    for i in range(13):
        assert w.add(60 + i * 5, 10, 0, True) is None
    for i in range(11):
        assert w.add(125 + i * 5, 12, 0, False) is None
    data = w.add(180, 12, 0, False)
    assert data["p95_ms"] == 12 and data["baseline_p95_ms"] == 10
    o.publish(tmp_path / "production.json", data)
    samples = [(120 + i * 5, 80, 0) for i in range(13)]
    with pytest.raises(FileNotFoundError):
        budget.snapshot(tmp_path, samples, 100)
    o.publish(
        tmp_path / "peaks.json",
        dict(non_ci_peak_bytes=10, ios_peak_bytes=20, desktop_peak_bytes=30),
    )
    assert budget.snapshot(tmp_path, samples, 100)["latency_ratio"] == 1.2
    assert w.add(185, 10, 1, False) is None
    assert w.add(205, 10, 0, True) is None


def test_busy_cannot_seed_baseline_and_stale_baseline_expires():
    w = o.Window()
    for i in range(26):
        assert w.add(i * 5, 10, 1, False) is None
    for i in range(26, 41):
        w.add(i * 5, 10, 1, True)
    w.add(205, 12, 0, False)
    for i in range(42, 54):
        snap = w.add(i * 5, 12, 1, False)
    assert snap["backlog_growth"]
    for i in range(54, 800):
        snap = w.add(i * 5, 10, 1, False)
    assert snap is None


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
