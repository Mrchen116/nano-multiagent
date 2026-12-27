"""Exercise real Git packs, concurrent cache hits and isolated local delivery."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import plistlib
import subprocess
import tempfile

import pytest
from scripts.mini_ios import source_cache as cache


@pytest.fixture
def repo(tmp_path):
    src = tmp_path / "remote"
    src.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=src, check=True)

    def commit(text):
        (src / "data").write_text(text)
        subprocess.run(["git", "add", "data"], cwd=src, check=True)
        subprocess.run(
            [
                "git",
                "-c",
                "user.name=CI",
                "-c",
                "user.email=ci@example.test",
                "commit",
                "-qm",
                text,
            ],
            cwd=src,
            check=True,
        )
        return subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=src, text=True
        ).strip()

    return src, commit


def test_parallel_reuse_is_pinned_and_recovers_corruption(tmp_path, repo):
    remote, commit = repo
    sha = commit("first")
    store = tmp_path / "cache"
    store.mkdir()

    def read(sha):
        f, mode = cache.snapshot(sha, store, str(remote))
        with f:
            assert (
                subprocess.check_output(
                    ["git", "get-tar-commit-id"], stdin=f, text=True
                ).strip()
                == sha
            )
            f.seek(0)
            return mode, subprocess.check_output(
                ["tar", "-xf", "-", "-O", "source/data"], stdin=f
            )

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(read, [sha, sha])) == [
            ("export", b"first"),
            ("hit", b"first"),
        ]
    new = commit("second")
    assert read(new) == ("export", b"second")
    remote.rename(tmp_path / "offline")
    assert read(sha) == ("hit", b"first")
    (store / (sha + ".tar")).write_bytes(b"bad")
    assert read(sha) == ("export", b"first")
    with pytest.raises(ValueError):
        read("--help")
    with pytest.raises(subprocess.CalledProcessError):
        read("a" * 40)
    assert not (store / ("a" * 40 + ".tar")).exists()


def test_only_requested_tar_crosses_socket(repo, monkeypatch):
    remote, commit = repo
    sha = commit("validated")
    with tempfile.TemporaryDirectory(dir="/tmp") as d, ThreadPoolExecutor(1) as pool:
        mount = Path(d).resolve()
        root = mount / "nano-ios-live"
        root.mkdir()
        (root / "volume-uuid").write_text("ABC")
        monkeypatch.setattr(cache, "CACHE", mount)
        monkeypatch.setattr(cache, "MOUNT", mount)
        monkeypatch.setattr(cache, "REMOTE", str(remote))
        meta = dict(
            MountPoint=str(mount),
            VolumeUUID="ABC",
            GlobalPermissionsEnabled=True,
            Internal=False,
            WritableVolume=True,
        )
        real = subprocess.run

        def run(args, **kw):
            if args[0] == "/bin/chmod":
                assert args[2] == "nanoci allow write"
                return
            return real(args, **kw)

        monkeypatch.setattr(subprocess, "run", run)
        monkeypatch.setattr(
            subprocess, "check_output", lambda *a, **kw: plistlib.dumps(meta)
        )
        readers = []

        def publish(job):
            readers.append(pool.submit(cache.receive, root, job, mount))

        job = dict(sha=sha, nonce="b" * 32)
        cache.issue(root, job, publish)
        readers.pop().result()
        assert (mount / "source.tar").read_bytes() == (
            mount / (sha + ".tar")
        ).read_bytes()
        assert not (root / "source.sock").exists()
        (mount / "source.tar").unlink()
        cache.issue(
            root, job, lambda data: publish(dict(data, archive_sha256="0" * 64))
        )
        with pytest.raises(ValueError, match="incomplete"):
            readers.pop().result()
        meta["VolumeUUID"] = "OTHER"
        with pytest.raises(ValueError, match="volume"):
            cache.issue(root, job, publish)
        assert not readers
