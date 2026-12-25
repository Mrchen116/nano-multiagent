import os
from pathlib import Path

import pytest

from scripts.mini_ios import sync_inputs

IOS = Path("src/IM/ios")
ASSETS = IOS / "NanoIM/Assets.xcassets"
PALETTE = Path("src/IM/shared/color.json")
TEST = IOS / "Tests/Test.swift"
CACHE = Path("DerivedData")
PENDING = Path("pending")
PRODUCT = CACHE / "app"


@pytest.fixture
def previous(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    for path in (
        TEST,
        PALETTE,
        IOS / "Config/debug",
        IOS / "scripts/build.sh",
        IOS / "NanoIM.xcodeproj/Package.resolved",
        Path("pnpm-lock.yaml"),
        Path("package.json"),
        Path("pnpm-workspace.yaml"),
        Path("src/IM/frontend/package-lock.json"),
        PRODUCT,
    ):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("good")
    ASSETS.mkdir(parents=True)
    (ASSETS / "color.json").symlink_to("../../../shared/color.json")
    monkeypatch.setattr(sync_inputs.time, "time", lambda: 10000)
    sync_inputs.prepare(CACHE, PENDING, "Xcode1")
    assert not PRODUCT.exists()
    CACHE.mkdir()
    PRODUCT.touch()
    PENDING.replace(CACHE / ".inputs")
    monkeypatch.setattr(sync_inputs.time, "time", lambda: 10100)


def test_same_size_error_and_fresh_archive(previous):
    TEST.write_text("oops")
    os.utime(TEST, (10000, 10000))
    for path in (ASSETS, PALETTE, ASSETS / "color.json"):
        os.utime(path, (9999, 9999), follow_symlinks=False)
    sync_inputs.prepare(CACHE, PENDING, "Xcode1")
    assert PRODUCT.exists()
    assert TEST.read_text() == "oops" and TEST.stat().st_mtime == 10100
    for path in (ASSETS, PALETTE, ASSETS / "color.json"):
        assert path.lstat().st_mtime == 10000
    # A failed or interrupted test leaves no published marker.
    sync_inputs.prepare(CACHE, PENDING, "Xcode1")
    assert not PRODUCT.exists()


def test_asset_target_mode_and_added_source(previous):
    PALETTE.write_text("blue")
    TEST.chmod(0o755)
    added = TEST.with_name("Added.swift")
    added.touch()
    sync_inputs.prepare(CACHE, PENDING, "Xcode1")
    assert PRODUCT.exists()
    for path in (ASSETS, ASSETS / "color.json", PALETTE, TEST, added):
        assert path.lstat().st_mtime == 10100


@pytest.mark.parametrize(
    "change", ["delete", "rename", "tool", "lock", "project", "script", "corrupt"]
)
def test_invalidate(previous, change):
    if change == "delete":
        TEST.unlink()
    elif change == "rename":
        TEST.rename(TEST.with_name("Other.swift"))
    elif change == "lock":
        Path("pnpm-lock.yaml").write_text("new")
    elif change == "project":
        (IOS / "NanoIM.xcodeproj/Package.resolved").write_text("new")
    elif change == "script":
        (IOS / "scripts/build.sh").write_text("new")
    elif change == "corrupt":
        (CACHE / ".inputs").write_text("invalid")
    sync_inputs.prepare(CACHE, PENDING, "Xcode2" if change == "tool" else "Xcode1")
    assert not PRODUCT.exists()


def test_capability_fixture_is_tracked_and_confined(previous):
    target = Path("packages/product-contracts/tests/fixtures/capabilities.json")
    target.parent.mkdir(parents=True)
    target.write_text("good")
    link = TEST.with_name("capabilities.json")
    link.symlink_to(Path("../../../..") / target)
    before, _ = sync_inputs._inputs()
    target.write_text("edit")
    after, _ = sync_inputs._inputs()
    for path in (target, link, TEST.parent):
        assert before[path] != after[path]

    other = target.with_name("other.json")
    target.rename(other)
    target.symlink_to(other.name)
    with pytest.raises(ValueError, match="unsupported iOS input link"):
        sync_inputs._inputs()
    link.unlink()
    link.symlink_to(Path("../../../..") / other)
    with pytest.raises(ValueError, match="unsupported iOS input link"):
        sync_inputs._inputs()
