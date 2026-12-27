"""Run from an operator SSH login on Mini, with removable-volume access."""

import fcntl
import os
from pathlib import Path
import socket
import sys
import traceback

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import controller


def dispatch(api, root, request):
    """Reserve the slot until the authenticated build session finishes."""
    key, run, _, _ = request
    with socket.socket(socket.AF_UNIX) as client:
        try:
            client.connect(str(root / "release.sock"))
        except (FileNotFoundError, ConnectionRefusedError):
            api(
                f"statuses/{run['head_sha']}",
                state="success",
                context=f"Mini release {run['id']}/{run['run_attempt']}",
                description="cloud",
            )
            return
        client.sendall(key.encode())
        client.shutdown(socket.SHUT_WR)
        client.settimeout(2250)
        if client.recv(1) != b"1":
            raise RuntimeError("Release worker stopped")


def serve(api, root, release):
    """Accept only a ticket. Resolve all build inputs from GitHub independently."""
    os.umask(0o077)
    address = root / "release.sock"
    with (
        (root / "release.lock").open("a") as lock,
        socket.socket(socket.AF_UNIX) as server,
    ):
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        address.unlink(missing_ok=True)
        server.bind(str(address))
        server.listen(1)
        while True:
            conn, _ = server.accept()
            with conn:
                try:
                    conn.settimeout(10)
                    key = conn.makefile("rb").read(128).decode()
                    request = release.find(api, {})
                    if not request or request[0] != key:
                        continue
                    release.execute(api, root, request)
                    conn.sendall(b"1")
                except Exception:
                    traceback.print_exc()


if __name__ == "__main__":
    serve(controller.api, controller.ROOT, controller.release)
