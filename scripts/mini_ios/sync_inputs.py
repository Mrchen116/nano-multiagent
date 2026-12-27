"""Restore Xcode input times on a fresh archive, never copy previous sources."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import time


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _inputs():
    hashes = {}

    def visit(path):
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            data = json.dumps(
                [
                    (child.name, visit(child))
                    for child in sorted(path.iterdir())
                    if child.name != "node_modules"
                    and child != Path("src/IM/ios/NanoIM/Resources/IntelligentUI")
                ]
            ).encode()
        elif stat.S_ISLNK(mode):
            # Asset catalogs include links to shared palettes. Change the
            # catalog time too when only the linked JSON changes.
            link = os.readlink(path)
            target = Path(os.path.normpath(path.parent / link))
            fixture = Path(
                "packages/product-contracts/tests/fixtures/capabilities.json"
            )
            if (
                path == Path("src/IM/ios/Tests/capabilities.json")
                and link == f"../../../../{fixture}"
                and fixture.resolve() == Path.cwd() / fixture
                and fixture.is_file()
            ):
                visit(fixture)
            elif target.parent != Path("src/IM/shared") or target not in hashes:
                raise ValueError("unsupported iOS input link")
            data = (link + hashes[target]).encode()
        elif stat.S_ISREG(mode):
            data = path.read_bytes()
        else:
            raise ValueError("unsupported iOS input")
        hashes[path] = _digest(str(mode).encode() + b":" + data)
        return hashes[path]

    visit(Path("src/IM/shared"))
    visit(Path("src/IM/ios"))
    settings = [
        hashes[Path("src/IM/ios") / name]
        for name in ("Config", "scripts", "NanoIM.xcodeproj")
    ]
    for name in (
        "pnpm-lock.yaml",
        "src/IM/frontend/package-lock.json",
        "package.json",
        "pnpm-workspace.yaml",
    ):
        settings.append(_digest(Path(name).read_bytes()))
    return hashes, settings


def _previous(marker, key, now):
    try:
        raw = marker.read_bytes()
        marker.unlink()  # Only a completed run.sh may publish the next marker.
        checksum, body = raw.split(b"\n", 1)
        if checksum.decode() == _digest(body):
            previous_key, stamp, entries = json.loads(body)
            if previous_key == key and stamp < now:
                return entries
    except (FileNotFoundError, ValueError, TypeError):
        pass
    return {}


def prepare(cache, pending, environment):
    """Stamp fresh inputs and stage a manifest for publication after tests."""
    hashes, settings = _inputs()
    root = Path(__file__).parent
    key = _digest(
        json.dumps(
            [
                environment,
                settings,
                _digest((root / "run.sh").read_bytes()),
                _digest(Path(__file__).read_bytes()),
            ]
        ).encode()
    )
    now = int(time.time())
    old = _previous(cache / ".inputs", key, now)
    # A removed resource may survive in an incremental app bundle.
    if not old or old.keys() - {str(p) for p in hashes}:
        if cache.exists():
            shutil.rmtree(cache)
        old = {}
    entries = {}
    hits = 0
    for path, digest in hashes.items():
        stamp = now
        if str(path) in old and old[str(path)][0] == digest:
            stamp = old[str(path)][1]
            hits += 1
        os.utime(path, (stamp, stamp), follow_symlinks=False)
        entries[str(path)] = [digest, stamp]
    body = json.dumps([key, now, entries]).encode()
    pending.write_bytes(_digest(body).encode() + b"\n" + body)
    print(f"Mini Xcode inputs restored={hits}/{len(entries)}")


if __name__ == "__main__":
    prepare(
        Path(os.environ["NANO_IOS_BUILD_ROOT"]), Path("../inputs.pending"), sys.argv[1:]
    )
