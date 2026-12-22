"""Exercise the Linux publisher through its CLI and an anonymous HTTP server."""

import hashlib
import json
import subprocess
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/publish-desktop-release.py"
MANIFEST = "manifest.desktop-win32-x64.json"
DESCRIPTOR = "desktop-win32-x64.json"
INSTALLER = "Crewden-Desktop-Setup-x64.exe"
APP = "desktop-app-win32-x64.tar.gz"
RUNTIME = "desktop-runtime-win32-x64.tar.gz"


def make_candidate(path, root, version, installer=b"installer"):
    path.mkdir()
    base = root + "v" + version + "/"

    def save(name, content):
        (path / name).write_bytes(content)
        return {
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
            "download_url": base + name,
        }

    metadata = {
        "version": version,
        "source_commit": "a" * 40,
        "shell_protocol": 2,
        "updater_protocol": 1,
        "data_epoch": 1,
    }
    descriptor = dict(
        metadata,
        app=dict(name=APP, **save(APP, b"app")),
        runtime=dict(name=RUNTIME, **save(RUNTIME, b"runtime")),
    )
    manifest = dict(
        metadata,
        platform="desktop-win32-x64",
        node_major=24,
        pnpm_version="11.7.0",
        package=DESCRIPTOR,
        release_base_url=base,
        installer=save(INSTALLER, installer),
        **save(DESCRIPTOR, json.dumps(descriptor).encode()),
    )
    (path / MANIFEST).write_text(json.dumps(manifest), encoding="utf-8-sig")
    (path / "desktop-defaults.json").write_text(
        json.dumps(
            {"trusted_release_base_url": root, "allow_private_http_release_base": False}
        )
    )
    return manifest


@pytest.fixture
def deployment(tmp_path):
    class Files(SimpleHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/install/candidates/"):
                if self.server.reject_candidate:
                    return self.send_error(409)
                token = self.path.split("/")[3]
                self.path = f"/manifests/.activate-{token}/{MANIFEST}"
            if self.path == self.server.blocked_path:
                return self.send_error(503)
            if self.path == self.server.corrupt_path:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"x" * len(b"installer"))
                return
            return super().do_GET()

    downloads = tmp_path / "downloads"
    downloads.mkdir()
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Files, directory=tmp_path))
    server.blocked_path = None
    server.corrupt_path = None
    server.reject_candidate = False
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    root = f"http://127.0.0.1:{server.server_port}/downloads/"
    manifests = tmp_path / "manifests"

    def publish(source):
        return subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "--source",
                str(source),
                "--download-dir",
                str(downloads),
                "--manifest-dir",
                str(manifests),
                "--base-url",
                root,
            ],
            text=True,
            capture_output=True,
        )

    try:
        yield server, root, downloads, manifests, publish
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_missing_corrupt_and_unreachable_files_leave_current_downloadable(
    tmp_path, deployment
):
    server, root, downloads, manifests, publish = deployment
    old_dir, new_dir = tmp_path / "old", tmp_path / "new"
    old = make_candidate(old_dir, root, "1.0.0")
    new = make_candidate(new_dir, root, "1.0.1")
    result = publish(old_dir)
    assert result.returncode == 0, result.stderr
    assert json.loads((manifests / MANIFEST).read_text()) == old
    assert {p.name for p in (downloads / "v1.0.0").iterdir()} == {
        DESCRIPTOR,
        INSTALLER,
        APP,
        RUNTIME,
    }
    (new_dir / APP).unlink()
    for bad_content in (None, b"bad"):
        if bad_content is not None:
            (new_dir / APP).write_bytes(bad_content)
        result = publish(new_dir)
        assert result.returncode and APP in result.stderr
        assert json.loads((manifests / MANIFEST).read_text()) == old
        assert not (downloads / "v1.0.1").exists()
    (new_dir / APP).write_bytes(b"app")
    server.blocked_path = "/downloads/v1.0.1/" + INSTALLER
    result = publish(new_dir)
    assert result.returncode and INSTALLER in result.stderr and "503" in result.stderr
    assert json.loads((manifests / MANIFEST).read_text()) == old
    assert (downloads / "v1.0.0" / INSTALLER).read_bytes() == b"installer"
    server.corrupt_path = server.blocked_path
    server.blocked_path = None
    result = publish(new_dir)
    assert (
        result.returncode and INSTALLER in result.stderr and "SHA-256" in result.stderr
    )
    assert json.loads((manifests / MANIFEST).read_text()) == old
    server.corrupt_path = None
    server.reject_candidate = True
    refused = publish(new_dir)
    assert refused.returncode and "did not accept" in refused.stderr
    assert json.loads((manifests / MANIFEST).read_text()) == old
    server.reject_candidate = False
    for _ in range(2):
        result = publish(new_dir)
        assert result.returncode == 0, result.stderr
        assert json.loads((manifests / MANIFEST).read_text()) == new


def test_existing_version_cannot_change_bytes_or_publish_from_another_root(
    tmp_path, deployment
):
    _, root, downloads, manifests, publish = deployment
    original_dir, replacement = tmp_path / "original", tmp_path / "replacement"
    original = make_candidate(original_dir, root, "1.0.0")
    make_candidate(replacement, root, "1.0.0", installer=b"another")
    assert publish(original_dir).returncode == 0
    result = publish(replacement)
    assert result.returncode and INSTALLER in result.stderr
    assert (downloads / "v1.0.0" / INSTALLER).read_bytes() == b"installer"
    other_root = tmp_path / "other-root"
    make_candidate(other_root, "https://another.example/downloads/", "1.0.1")
    assert publish(other_root).returncode
    assert not (downloads / "v1.0.1").exists()
    assert json.loads((manifests / MANIFEST).read_text()) == original


def test_replace_with_retry_handles_transient_windows_permission_errors(
    tmp_path: Path,
) -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location("publish_desktop_release", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    # publish-desktop-release imports sibling build-desktop-archives at module load time.
    sys.path.insert(0, str(SCRIPT.parent))
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.path.pop(0)

    src = tmp_path / "candidate.json"
    dest = tmp_path / "manifest.json"
    src.write_text('{"v": 2}', encoding="utf-8")
    dest.write_text('{"v": 1}', encoding="utf-8")

    delays: list[float] = []
    attempts = {"count": 0}
    real_replace = Path.replace

    def flaky_replace(self: Path, target: Path) -> Path:
        attempts["count"] += 1
        if attempts["count"] <= 2:
            raise PermissionError(13, "WinError 32: file in use")
        return real_replace(self, target)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(Path, "replace", flaky_replace)
        mod.replace_with_retry(
            src, dest, retries=4, base_delay=0.05, sleep_fn=delays.append
        )

    assert attempts["count"] == 3
    assert delays == [0.05, 0.1]
    assert dest.read_text(encoding="utf-8") == '{"v": 2}'

    # Exhausted retries must re-raise PermissionError.
    src2 = tmp_path / "candidate2.json"
    src2.write_text('{"v": 3}', encoding="utf-8")
    exhausted_delays: list[float] = []

    def always_locked(self: Path, target: Path) -> Path:
        raise PermissionError(13, "WinError 5: access denied")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(Path, "replace", always_locked)
        with pytest.raises(PermissionError, match="WinError 5"):
            mod.replace_with_retry(
                src2, dest, retries=3, base_delay=0.02, sleep_fn=exhausted_delays.append
            )
    assert exhausted_delays == [0.02, 0.04, 0.08]
