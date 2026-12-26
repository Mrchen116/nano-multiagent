"""Tests for per-platform Unix Headless archive building and unified private release publishing."""

from __future__ import annotations

import hashlib
import io
import json
import subprocess
import sys
import tarfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from importlib import import_module
from pathlib import Path
from threading import Thread

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
headless_builder = import_module("build-headless-archives")
private_publisher = import_module("publish-private-release")

PUB_SCRIPT = ROOT / "scripts/publish-private-release.py"


def _make_tar_gz(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in sorted(entries.items()):
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def make_headless_candidate(
    path: Path,
    root: str,
    version: str,
    platform: str = "headless-linux-x64",
    *,
    trusted_root: str | None = None,
    allow_private_http: bool = False,
    runtime_bytes: bytes = b"runtime-payload",
) -> dict:
    path.mkdir(parents=True, exist_ok=True)
    cfg = headless_builder.HEADLESS_PLATFORM_CONFIG[platform]
    base = f"{root}v{version}/"
    commit = "a" * 40
    app_bytes = _make_tar_gz(
        {
            ".nano-release.json": json.dumps(
                {
                    "version": version,
                    "source_commit": commit,
                    "updater_protocol": 1,
                    "data_epoch": 1,
                    "trusted_release_base_url": trusted_root
                    if trusted_root is not None
                    else root,
                    "allow_private_http_release_base": allow_private_http,
                }
            ).encode("utf-8"),
            "apps/node/lib/cli.js": b"console.log('ok');\n",
        }
    )

    def save(name: str, content: bytes) -> dict:
        (path / name).write_bytes(content)
        return {
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
            "download_url": base + name,
        }

    metadata = {
        "version": version,
        "source_commit": commit,
        "updater_protocol": 1,
        "data_epoch": 1,
    }
    runtime_name = str(cfg["runtime_archive"])
    app_name = str(cfg["app_archive"])
    desc_name = str(cfg["descriptor_name"])
    manifest_name = str(cfg["manifest_name"])

    descriptor = dict(
        metadata,
        runtime=dict(name=runtime_name, **save(runtime_name, runtime_bytes)),
        app=dict(name=app_name, **save(app_name, app_bytes)),
    )
    manifest = dict(
        metadata,
        platform=platform,
        node_major=24,
        pnpm_version="11.7.0",
        package=desc_name,
        release_base_url=base,
        **save(
            desc_name, json.dumps(descriptor, sort_keys=True, indent=2).encode("utf-8")
        ),
    )
    (path / manifest_name).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def make_desktop_candidate(path: Path, root: str, version: str) -> dict:
    path.mkdir(parents=True, exist_ok=True)
    base = f"{root}v{version}/"

    def save(name: str, content: bytes) -> dict:
        (path / name).write_bytes(content)
        return {
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
            "download_url": base + name,
        }

    metadata = {
        "version": version,
        "source_commit": "a" * 40,
        "shell_protocol": 7,
        "updater_protocol": 1,
        "data_epoch": 1,
    }
    descriptor = dict(
        metadata,
        app=dict(
            name="desktop-app-win32-x64.tar.gz",
            **save("desktop-app-win32-x64.tar.gz", b"win-app"),
        ),
        runtime=dict(
            name="desktop-runtime-win32-x64.tar.gz",
            **save("desktop-runtime-win32-x64.tar.gz", b"win-rt"),
        ),
    )
    manifest = dict(
        metadata,
        platform="desktop-win32-x64",
        node_major=24,
        pnpm_version="11.7.0",
        package="desktop-win32-x64.json",
        release_base_url=base,
        installer=save("Crewden-Desktop-Setup-x64.exe", b"win-installer"),
        **save("desktop-win32-x64.json", json.dumps(descriptor).encode("utf-8")),
    )
    (path / "manifest.desktop-win32-x64.json").write_text(
        json.dumps(manifest), encoding="utf-8"
    )
    (path / "desktop-defaults.json").write_text(
        json.dumps(
            {"trusted_release_base_url": root, "allow_private_http_release_base": False}
        ),
        encoding="utf-8",
    )
    return manifest


@pytest.fixture
def private_deployment(tmp_path: Path):
    class Handler(SimpleHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/install/candidates/"):
                parts = self.path.split("/")
                if len(parts) == 5:
                    token, manifest_name = parts[3], parts[4]
                    self.path = f"/manifests/.activate-{token}/{manifest_name}"
            return super().do_GET()

        def log_message(self, format, *args):
            return

    downloads = tmp_path / "downloads"
    downloads.mkdir()
    manifests = tmp_path / "manifests"
    manifests.mkdir()
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=tmp_path))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    root = f"http://127.0.0.1:{server.server_port}/downloads/"
    im_url = f"http://127.0.0.1:{server.server_port}"
    try:
        yield root, im_url, downloads, manifests
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_verify_target_native_packages_covers_all_four_platforms_and_rejects_foreign_leaks():
    assert set(headless_builder.HEADLESS_PLATFORM_CONFIG.keys()) == {
        "headless-linux-x64",
        "headless-linux-arm64",
        "headless-darwin-arm64",
        "headless-darwin-x64",
    }
    groups = {
        "p/1": "@deepseek-ai/node-addon-system-linux-x64@0.1.2",
        "p/2": "@img/sharp-linux-x64@0.35.5",
        "p/3": "@img/sharp-libvips-linux-x64@1.3.4",
        "p/4": "@koromix/koffi-linux-x64@3.1.1",
        "p/5": "@vscode/ripgrep-linux-x64@1.18.0",
        "p/6": "node-addon-require-builtin-linux-x64-gnu@0.1.10",
        "p/7": "node-pty@1.2.0-beta.15",
    }
    runtime = {"p/7/prebuilds/linux-x64/pty.node": b"elf"}
    headless_builder.verify_target_native_packages(
        "headless-linux-x64", runtime, groups
    )

    with pytest.raises(RuntimeError, match="Target native packages missing"):
        headless_builder.verify_target_native_packages(
            "headless-darwin-arm64", runtime, groups
        )

    leaked_runtime = {**runtime, "p/7/prebuilds/darwin-arm64/pty.node": b"macho"}
    with pytest.raises(RuntimeError, match="Foreign platform artifact leaked"):
        headless_builder.verify_target_native_packages(
            "headless-linux-x64", leaked_runtime, groups
        )


def test_publish_private_release_merges_same_tag_platforms_verifies_trust_root_and_unpublishes_cleanly(
    tmp_path: Path, private_deployment
):
    root, im_url, downloads, manifests = private_deployment

    # 1. Publish ONLY Windows Desktop for v2.3.0.
    win_src = tmp_path / "win-src"
    win_manifest = make_desktop_candidate(win_src, root, "2.3.0")
    res = subprocess.run(
        [
            sys.executable,
            str(PUB_SCRIPT),
            "--source",
            str(win_src),
            "--download-dir",
            str(downloads),
            "--manifest-dir",
            str(manifests),
            "--base-url",
            root,
            "--im-url",
            im_url,
        ],
        text=True,
        capture_output=True,
    )
    assert res.returncode == 0, res.stderr
    assert (manifests / "manifest.desktop-win32-x64.json").is_file()

    # 2. Append headless-linux-x64 into the SAME v2.3.0 version directory (without macOS!).
    linux_src = tmp_path / "linux-src"
    linux_manifest = make_headless_candidate(
        linux_src, root, "2.3.0", "headless-linux-x64"
    )
    res2 = subprocess.run(
        [
            sys.executable,
            str(PUB_SCRIPT),
            "--source",
            str(linux_src),
            "--download-dir",
            str(downloads),
            "--manifest-dir",
            str(manifests),
            "--base-url",
            root,
            "--im-url",
            im_url,
        ],
        text=True,
        capture_output=True,
    )
    assert res2.returncode == 0, res2.stderr
    assert (
        json.loads((manifests / "manifest.headless-linux-x64.json").read_text())
        == linux_manifest
    )
    assert (
        json.loads((manifests / "manifest.desktop-win32-x64.json").read_text())
        == win_manifest
    )
    assert not (manifests / "manifest.headless-darwin-arm64.json").exists()
    assert (downloads / "v2.3.0/Crewden-Desktop-Setup-x64.exe").is_file()
    assert (downloads / "v2.3.0/headless-runtime-linux-x64.tar.gz").is_file()

    # 3. Reject a headless candidate whose embedded .nano-release.json trust root does not match --base-url.
    bad_trust_src = tmp_path / "bad-trust-src"
    make_headless_candidate(
        bad_trust_src,
        root,
        "2.3.1",
        "headless-darwin-arm64",
        trusted_root="http://10.99.99.99:8011/downloads/",
    )
    res_bad = subprocess.run(
        [
            sys.executable,
            str(PUB_SCRIPT),
            "--source",
            str(bad_trust_src),
            "--download-dir",
            str(downloads),
            "--manifest-dir",
            str(manifests),
            "--base-url",
            root,
            "--im-url",
            im_url,
        ],
        text=True,
        capture_output=True,
    )
    assert res_bad.returncode != 0
    assert "trusted_release_base_url" in res_bad.stderr
    assert not (manifests / "manifest.headless-darwin-arm64.json").exists()

    # 4. Reject overwriting an immutable file in the same tag with different bytes.
    conflict_src = tmp_path / "conflict-src"
    make_headless_candidate(
        conflict_src,
        root,
        "2.3.0",
        "headless-linux-x64",
        runtime_bytes=b"mutated-runtime-payload",
    )
    res_conflict = subprocess.run(
        [
            sys.executable,
            str(PUB_SCRIPT),
            "--source",
            str(conflict_src),
            "--download-dir",
            str(downloads),
            "--manifest-dir",
            str(manifests),
            "--base-url",
            root,
            "--im-url",
            im_url,
        ],
        text=True,
        capture_output=True,
    )
    assert res_conflict.returncode != 0
    assert "immutable version" in res_conflict.stderr

    # 5. Unpublish ONLY headless-linux-x64 without affecting Windows Desktop.
    res_unpub = subprocess.run(
        [
            sys.executable,
            str(PUB_SCRIPT),
            "--unpublish",
            "headless-linux-x64",
            "--manifest-dir",
            str(manifests),
        ],
        text=True,
        capture_output=True,
    )
    assert res_unpub.returncode == 0, res_unpub.stderr
    assert not (manifests / "manifest.headless-linux-x64.json").exists()
    assert (manifests / "manifest.desktop-win32-x64.json").is_file()
