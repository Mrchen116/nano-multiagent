from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
from unittest import mock

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _load_script(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_ensure_official_cua_driver_accepts_explicit_archive(tmp_path: Path) -> None:
    mod = _load_script("build_desktop_archives", "scripts/build-desktop-archives.py")
    fixture = tmp_path / "fixture-cua.tar.gz"
    payload = b"synthetic-cua-driver-tarball"
    fixture.write_bytes(payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    resolved, sha = mod.ensure_official_cua_driver(tmp_path / "cache", fixture)
    assert resolved == fixture.resolve()
    assert sha == expected_sha


def test_ensure_official_cua_driver_rejects_missing_explicit_archive(
    tmp_path: Path,
) -> None:
    mod = _load_script("build_desktop_archives", "scripts/build-desktop-archives.py")
    with pytest.raises(ValueError, match="must exist"):
        mod.ensure_official_cua_driver(tmp_path / "cache", tmp_path / "missing.tar.gz")


def test_ensure_official_cua_driver_rejects_sha256_mismatch(tmp_path: Path) -> None:
    mod = _load_script("build_desktop_archives", "scripts/build-desktop-archives.py")

    def fake_download(_url: str, dest: Path) -> None:
        dest.write_bytes(b"corrupted-payload")

    with mock.patch.object(mod, "download_url_to_file", side_effect=fake_download):
        with pytest.raises(RuntimeError, match="SHA-256 mismatch"):
            mod.ensure_official_cua_driver(tmp_path / "cache")

    cached = (
        tmp_path
        / "cache"
        / f"cua-driver-rs-{mod.CUA_DRIVER_VERSION}-darwin-arm64.tar.gz"
    )
    assert not cached.exists()


def test_ensure_official_cua_driver_reuses_verified_cache(tmp_path: Path) -> None:
    mod = _load_script("build_desktop_archives", "scripts/build-desktop-archives.py")
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir(parents=True)
    archive = cache_dir / f"cua-driver-rs-{mod.CUA_DRIVER_VERSION}-darwin-arm64.tar.gz"
    archive.write_bytes(b"cached-ok")
    actual_sha = hashlib.sha256(b"cached-ok").hexdigest()

    with (
        mock.patch.object(mod, "CUA_DRIVER_DARWIN_ARM64_SHA256", actual_sha),
        mock.patch.object(mod, "download_url_to_file") as download_mock,
    ):
        resolved, sha = mod.ensure_official_cua_driver(cache_dir)

    assert resolved == archive
    assert sha == actual_sha
    download_mock.assert_not_called()
