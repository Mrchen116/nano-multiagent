"""Bounded local evidence for failed Mini jobs. Never upload untrusted logs."""

import os
from pathlib import Path
import stat
import tempfile

TAIL_BYTES = 2 * 1024**2
KEEP = 50


def save(root, lane, run, job, owned):
    """Keep only this slot's current output, identified by GitHub run and job."""
    directory = root / "failures"
    directory.mkdir(mode=0o700, exist_ok=True)
    sha = job["name"].split()[3]
    key = f"{int(run['id'])}-{int(run['run_attempt'])}-{int(job['id'])}-{lane}-{sha}"
    if not owned:
        data = b"Worker failed before opening a log for this job.\n"
    else:
        task = "desktop" if lane == "desktop2" else lane
        path = (
            root.parent
            / f"nano-{task}-live"
            / "out"
            / ("second.log" if lane == "desktop2" else "last.log")
        )
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                raise OSError("unexpected CI log type")
            data = os.pread(fd, TAIL_BYTES, max(0, info.st_size - TAIL_BYTES))
        finally:
            os.close(fd)
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
        tmp.write(data)
    Path(tmp.name).replace(directory / (key + ".log"))
    for path in sorted(
        directory.glob("*.log"), key=lambda p: p.stat().st_mtime, reverse=True
    )[KEEP:]:
        path.unlink(missing_ok=True)
