import stat
import pytest

from scripts.mini_ios import failure_logs as logs


def test_failure_log_preserves_retry_slot_and_current_owner(tmp_path, monkeypatch):
    root = tmp_path / "nano-ios-live"
    root.mkdir()
    out = tmp_path / "nano-desktop-live" / "out"
    out.mkdir(parents=True)
    (out / "last.log").write_text("wrong")
    (out / "second.log").write_text("first attempt failed")
    monkeypatch.setattr(logs, "TAIL_BYTES", 6)
    monkeypatch.setattr(logs, "KEEP", 2)
    job = dict(id=11, name="Mini desktop #12 " + "a" * 40 + " true")

    def save(attempt, owned=True):
        logs.save(root, "desktop2", dict(id=9, run_attempt=attempt), job, owned)
        return root / "failures" / f"9-{attempt}-11-desktop2-{'a' * 40}.log"

    first = save(1)
    assert stat.S_IMODE(first.stat().st_mode) == 0o600
    (out / "second.log").write_text("new")
    assert save(2).read_text() == "new"
    assert first.read_text() == "failed"
    first.touch()
    assert "before opening" in save(3, False).read_text()
    assert len(list((root / "failures").glob("*.log"))) == 2
    (out / "second.log").unlink()
    (out / "second.log").symlink_to(out / "last.log")
    with pytest.raises(OSError):
        save(4)
