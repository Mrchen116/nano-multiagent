"""One private NanoCI Git object store, immutable tar snapshots for isolated slots."""

import hashlib
import os
import plistlib
from pathlib import Path
import re
import socket
import subprocess
import threading
import time

MOUNT = Path("/Volumes/NanoCI")
CACHE = MOUNT / "pilot-946/sources"
REMOTE = "https://github.com/Mrchen116/nano-multiagent.git"
LOCK = threading.Lock()


def snapshot(sha, cache, remote):
    """Fetch the exact verified merge commit once. Never checkout or execute it."""
    if not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("invalid source SHA")
    repo = cache / "repo.git"
    archive = cache / (sha + ".tar")
    checksum = archive.with_suffix(".sha256")
    with LOCK:
        if archive.is_file() and checksum.is_file():
            with archive.open("rb") as f:
                if digest(f) == checksum.read_text():
                    archive.touch()
                    return archive.open("rb"), "hit"
        git = ["/usr/bin/git", "-C", str(repo)]
        if not repo.is_dir():
            subprocess.run(
                ["/usr/bin/git", "init", "--bare", str(repo)], check=True, timeout=10
            )
        if subprocess.run(
            [*git, "cat-file", "-e", sha + "^{commit}"], timeout=10
        ).returncode:
            subprocess.run(
                [
                    *git,
                    "-c",
                    "http.proxy=http://127.0.0.1:7890",
                    "fetch",
                    "--no-auto-maintenance",
                    "--no-tags",
                    remote,
                    sha,
                ],
                timeout=45,
                check=True,
                env=dict(os.environ, GIT_TERMINAL_PROMPT="0"),
            )
        # Advertise the last tip for pack negotiation, including across PRs.
        subprocess.run(
            [*git, "update-ref", "refs/heads/last", sha], check=True, timeout=5
        )
        tmp = archive.with_suffix(".part")
        try:
            subprocess.run(
                [
                    *git,
                    "archive",
                    "--format=tar",
                    "--prefix=source/",
                    f"--output={tmp}",
                    sha,
                ],
                check=True,
                timeout=30,
            )
            with tmp.open("rb") as f:
                checksum.write_text(digest(f))
            tmp.replace(archive)
        finally:
            tmp.unlink(missing_ok=True)
        for old in sorted(
            cache.glob("*.tar"), key=lambda p: p.stat().st_mtime_ns, reverse=True
        )[8:]:
            old.unlink()
            old.with_suffix(".sha256").unlink(missing_ok=True)
        return archive.open("rb"), "export"


def digest(file):
    h = hashlib.sha256()
    for block in iter(lambda: file.read(1024 * 1024), b""):
        h.update(block)
    file.seek(0)
    return h.hexdigest()


def issue(root, job, request):
    """Publish only the requested snapshot, without granting workers cache access."""
    meta = plistlib.loads(
        subprocess.check_output(
            ["/usr/sbin/diskutil", "info", "-plist", str(MOUNT)], timeout=8
        )
    )
    if (
        meta["MountPoint"] != str(MOUNT)
        or meta["VolumeUUID"] != (root / "volume-uuid").read_text().strip().upper()
        or not meta["GlobalPermissionsEnabled"]
        or meta["Internal"]
        or not meta["WritableVolume"]
        or CACHE.resolve() != CACHE
        or CACHE.stat().st_dev != MOUNT.stat().st_dev
        or CACHE.stat().st_uid != os.getuid()
        or CACHE.stat().st_mode & 0o077
    ):
        raise ValueError("invalid cache volume")
    start = time.monotonic()
    file, mode = snapshot(job["sha"], CACHE, REMOTE)
    with file:
        job["archive_sha256"] = Path(file.name).with_suffix(".sha256").read_text()
        path = root / "source.sock"
        with socket.socket(socket.AF_UNIX) as server:
            path.unlink(missing_ok=True)
            server.bind(str(path))
            try:
                path.chmod(0o600)
                account = {
                    "nano-ios-live": "nanoci",
                    "nano-desktop-live": "nanodesktop",
                    "nano-desktop2-live": "nanodesktop",
                    "nano-archive-live": "nanoarchive",
                }[root.name]
                subprocess.run(
                    ["/bin/chmod", "+a", f"{account} allow write", str(path)],
                    check=True,
                    timeout=5,
                )
                server.listen(1)
                server.settimeout(30)
                request(job)
                conn, _ = server.accept()
                with conn:
                    conn.settimeout(15)
                    if conn.recv(32, socket.MSG_WAITALL) != job["nonce"].encode():
                        raise ValueError("wrong source ticket")
                    conn.sendfile(file)
                with (root / "source.log").open("a") as log:
                    print(
                        int(time.time()),
                        job["sha"],
                        mode,
                        round(time.monotonic() - start, 2),
                        file.tell(),
                        file=log,
                    )
            finally:
                path.unlink(missing_ok=True)


def receive(root, job, work):
    """Receive before sandbox entry and reject incomplete or mismatched transfers."""
    h = hashlib.sha256()
    with (
        socket.socket(socket.AF_UNIX) as client,
        (work / "source.tar").open("xb") as out,
    ):
        client.settimeout(20)
        client.connect(str(root / "source.sock"))
        client.sendall(job["nonce"].encode())
        while True:
            block = client.recv(1024 * 1024)
            if not block:
                break
            h.update(block)
            out.write(block)
    if h.hexdigest() != job["archive_sha256"]:
        raise ValueError("incomplete source archive")
