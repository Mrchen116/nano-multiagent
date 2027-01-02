"""Return an opaque PR package from an isolated Desktop slot to the dispatcher."""

import base64
from contextlib import contextmanager
import socket
import subprocess
import time


def commit(cache, sha):
    """Supply just the commit header matching the verified git-archive snapshot."""
    raw = subprocess.check_output(
        ["git", "--git-dir", str(cache / "repo.git"), "cat-file", "commit", sha],
        timeout=10,
    )
    return base64.b64encode(raw).decode("ascii")


@contextmanager
def receiver(root):
    """Expose one per-slot socket, writable only by the Desktop account and owner."""
    path = root / "candidate.sock"
    with socket.socket(socket.AF_UNIX) as server:
        path.unlink(missing_ok=True)
        server.bind(str(path))
        try:
            path.chmod(0o600)
            subprocess.run(
                ["/bin/chmod", "+a", "nanodesktop allow write", str(path)],
                check=True,
                timeout=5,
            )
            server.listen(1)
            server.setblocking(False)
            yield server
        finally:
            path.unlink(missing_ok=True)


def receive(server, nonce, archive):
    """Collect a bounded file after the worker has reaped the test process."""
    try:
        client, _ = server.accept()
    except BlockingIOError:
        return
    with client:
        client.settimeout(15)
        if client.recv(32, socket.MSG_WAITALL) != nonce.encode():
            raise ValueError("wrong candidate ticket")
        remaining = int.from_bytes(client.recv(8, socket.MSG_WAITALL), "big")
        if not 0 < remaining <= 2**31:
            raise ValueError("invalid candidate size")
        deadline = time.monotonic() + 40
        with archive.open("xb") as out:
            while remaining:
                block = client.recv(min(remaining, 1024 * 1024))
                if not block or time.monotonic() > deadline:
                    raise ValueError("incomplete candidate")
                out.write(block)
                remaining -= len(block)
        client.sendall(b"1")


def upload(transfer, archive, key, sha, heartbeat):
    """Stage the tested archive without any credential in the build account."""
    from concurrent.futures import ThreadPoolExecutor, wait
    from pathlib import Path

    tag = key.replace("/", "-") + "-staging"
    marker = Path(__file__).with_name(tag + ".pending")
    marker.write_text(sha)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(transfer, archive, key, sha)
        while not wait([future], timeout=60).done:
            heartbeat()
        try:
            return future.result()
        except (OSError, subprocess.SubprocessError, ValueError):
            return "cloud:unavailable"
