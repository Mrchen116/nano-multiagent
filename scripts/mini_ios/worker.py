"""Serial, unprivileged worker. Only the controller can write requests."""

import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
from contextlib import suppress

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out"
HOME = Path("/Users/nanoci")
BASE = HOME / "mini-ios"
REQUEST = ROOT / "request.json"


def request():
    try:
        data = json.loads(REQUEST.read_bytes())
    except (FileNotFoundError, ValueError):
        return None
    if (
        isinstance(data, dict)
        and isinstance(data.get("nonce"), str)
        and re.fullmatch("[0-9a-f]{32}", data["nonce"])
        and isinstance(data.get("sha"), str)
        and re.fullmatch("[0-9a-f]{40}", data["sha"])
        and isinstance(data.get("journey"), bool)
    ):
        return data
    return None


def publish(name, value):
    tmp = OUT / ("." + name)
    tmp.unlink(missing_ok=True)
    with tmp.open("x") as f:
        f.write(value)
    tmp.chmod(0o644)
    tmp.replace(OUT / name)


def pressure_reason(active=False):
    free = shutil.disk_usage(HOME).free / 2**30
    if free <= (25 if active else 32):
        return "disk"
    pressure = subprocess.check_output(
        ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], timeout=3
    )
    return "" if pressure.strip() == b"1" else "memory"


def healthy(active=False):
    return not pressure_reason(active)


def fallback(job, reason):
    if job:
        publish(job["nonce"] + ".reason", reason)
    return "cloud"


def phase():
    # Workspace markers are diagnostics only. Never infer success from them.
    for name in (
        "done",
        "journey",
        "regular",
        "boot",
        "build",
        "resolve",
        "install",
        "sync",
        "download",
    ):
        if (BASE / "work" / ("session.env." + name)).exists():
            return name
    return "setup"


def idle_enough():
    # iostat's first report is since boot. Only the second covers the last 10s.
    try:
        reports = subprocess.check_output(
            ["/usr/sbin/iostat", "-c", "2", "-w", "10", "-n", "0"], timeout=14
        ).splitlines()
        if len(reports) < 4:
            return False
        idle = int(reports[-1].split()[2])
        return 25 <= idle <= 100
    except (OSError, subprocess.SubprocessError, IndexError, ValueError):
        return False


def cpu_busy():
    # Simulator startup queues many processes. Sample actual CPU idle time.
    sample = subprocess.check_output(
        ["/usr/sbin/iostat", "-c", "2", "-w", "1", "-n", "0"], timeout=4
    )
    fields = sample.rstrip().rpartition(b"\n")[2].split()
    if len(fields) < 3:
        raise ValueError("missing CPU sample")
    return int(fields[2]) < 10


def verdict(code):
    return {0: "pass", 75: "cloud"}.get(code, "fail")


def monitor(proc, job):
    def stopped(reason):
        if proc.poll() is not None:
            return verdict(proc.returncode)
        return fallback(job, reason)

    deadline = time.monotonic() + (120 if job is None else 17 * 60)
    busy_since = None
    try:
        while proc.poll() is None:
            if time.monotonic() > deadline:
                return "fail"
            try:
                if request() != job:
                    return stopped("withdrawn")
                pressure = pressure_reason(active=True)
                if pressure:
                    return stopped(pressure)
                if job and (ROOT / ("stop-" + job["nonce"])).exists():
                    publish("guard", "production")
                    return stopped("production")
                busy = cpu_busy()
            except (OSError, subprocess.SubprocessError, ValueError) as exc:
                publish("guard", "sample " + type(exc).__name__)
                return stopped("sample")
            busy_since = (busy_since or time.monotonic()) if busy else None
            limit = 40 if job is None else 90
            too_busy = busy_since is not None and time.monotonic() - busy_since >= limit
            if too_busy and proc.poll() is None:
                publish("guard", "cpu")
                return stopped("cpu")
            if job and not busy and (BASE / "work/session.env.sync").exists():
                publish("busy", job["nonce"] + " " + str(int(time.time())))
            time.sleep(1)
        if proc.returncode == 75 and job:
            return fallback(job, phase())
        return verdict(proc.returncode)
    finally:
        # Darwin can deny the second signal once only system helpers remain.
        with suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGTERM)
        time.sleep(2)
        with suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=10)


def prepare():
    marker = BASE / "template-attempt"
    if marker.exists():
        return
    marker.touch()
    publish("guard", "preparing")
    proc = subprocess.Popen(
        ["/bin/bash", str(ROOT / "prepare.sh")], start_new_session=True
    )
    try:
        result = monitor(proc, None)
        publish("guard", "template " + result)
    finally:
        pending = BASE / "preparing"
        if pending.exists():
            device = pending.read_text().strip()
            if re.fullmatch("[0-9A-Fa-f-]{36}", device):
                subprocess.run(["xcrun", "simctl", "delete", device], timeout=45)
            pending.unlink()


def cleanup(work):
    session = work / "session.env"
    if session.is_file() and not session.is_symlink():
        with session.open("rb") as f:
            devices = re.findall(
                rb"^NANO_IOS_SIMULATOR_ID=([0-9A-Fa-f-]{36})$", f.read(4096), re.M
            )
        for device in devices:
            with suppress(subprocess.TimeoutExpired):
                subprocess.run(
                    ["xcrun", "simctl", "delete", device.decode()], timeout=30
                )
    # Xcode helpers may still unlink temporary files during cancellation.
    subprocess.run(["/bin/rm", "-rf", str(work)], check=True, timeout=60)


def execute(job):
    work = BASE / "work"
    if work.exists():
        cleanup(work)
    pressure = pressure_reason()
    if pressure:
        return fallback(job, pressure)
    work.mkdir()
    try:
        path = OUT / "last.log"
        path.unlink(missing_ok=True)
        with path.open("xb") as log:
            subprocess.run(
                ["chmod", "-h", "+a", "czj allow read,readattr", str(path)], check=True
            )
            proc = subprocess.Popen(
                [
                    "/usr/bin/sandbox-exec",
                    "-f",
                    str(ROOT / "worker.sb"),
                    "/bin/bash",
                    str(ROOT / "run.sh"),
                    job["sha"],
                    str(job["journey"]).lower(),
                ],
                cwd=work,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            return monitor(proc, job)
    finally:
        try:
            cleanup(work)
            trim_cache()
        except (OSError, subprocess.SubprocessError) as exc:
            print("cleanup", type(exc).__name__, flush=True)


def trim_cache():
    cache = BASE / "DerivedData"
    if cache.is_dir():
        size = subprocess.check_output(["du", "-sk", str(cache)]).split()[0]
        if int(size) > 5 * 1024**2 or shutil.disk_usage(HOME).free <= 32 * 2**30:
            shutil.rmtree(cache)


def main():
    if (
        subprocess.check_output(["id", "-un"]).strip() != b"nanoci"
        or Path.home() != HOME
    ):
        sys.exit("Requires nanoci")
    os.umask(0o077)
    os.environ["TMPDIR"] = subprocess.check_output(
        ["getconf", "DARWIN_USER_TEMP_DIR"], text=True
    ).strip()
    os.environ["DEVELOPER_DIR"] = "/Applications/Xcode_26.4.1.app/Contents/Developer"
    BASE.mkdir(exist_ok=True)
    os.chdir(BASE)
    version = Path(__file__).stat().st_mtime_ns
    ready = OUT / "ready"
    last = BASE / "last"
    with (BASE / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        while True:
            if Path(__file__).stat().st_mtime_ns != version:
                os.execv(
                    sys.executable, [sys.executable, "-IB", str(ROOT / "worker.py")]
                )
            # Sample continuously while idle. A request arriving during the
            # window uses the fresh result, not the previous heartbeat.
            idle = idle_enough()
            job = request()
            if job:
                ready.unlink(missing_ok=True)
                nonce = job["nonce"]
                if not last.exists() or nonce != last.read_text():
                    last.write_text(nonce)
                    try:
                        result = execute(job) if idle else fallback(job, "idle")
                    except (OSError, subprocess.SubprocessError, ValueError) as exc:
                        publish("guard", "execution " + type(exc).__name__)
                        result = "fail"
                    if request() == job:
                        publish(nonce, result)
            elif idle and healthy():
                if (BASE / "template-26.4").is_file():
                    publish("ready", str(int(time.time())))
                    continue
                else:
                    ready.unlink(missing_ok=True)
                    prepare()
            else:
                ready.unlink(missing_ok=True)
            time.sleep(4)


if __name__ == "__main__":
    main()
