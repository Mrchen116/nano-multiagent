"""One serial, unprivileged worker per slot. Only the controller can write requests."""

import ctypes
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import time
from contextlib import contextmanager, suppress
from uuid import UUID

ROOT = Path(__file__).resolve().parent
TOOLS = ROOT
USERS = {"ios": "nanoci", "desktop": "nanodesktop", "archive": "nanoarchive"}
TASK = next((t for t in USERS if ROOT.name == f"nano-{t}-live"), "ios")
SECOND = TASK == "desktop" and sys.argv[1:2] == ["--second"]
if SECOND:
    ROOT = TOOLS.with_name("nano-desktop2-live")
OUT = ROOT / "out"
HOME = Path("/Users") / USERS[TASK]
STATE = HOME / ("mini-desktop2" if SECOND else "mini-" + TASK)
MOUNT = Path("/Volumes/NanoCI")
BASE = STATE / "build"
REQUEST = ROOT / "request.json"


def external_slot(task):
    if task == "desktop":
        return MOUNT / task / ("b" if SECOND else "a")
    return MOUNT / task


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


def mount_attributes(fd):
    """Read live mount flags and volume UUID without waiting on Disk Arbitration."""
    # Darwin sys/attr.h: ATTR_VOL_INFO | ATTR_VOL_MOUNTFLAGS | ATTR_VOL_UUID.
    attrs = struct.pack("HH5I", 5, 0, 0, 0x80044000, 0, 0, 0)
    data = ctypes.create_string_buffer(24)
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.fgetattrlist(fd, attrs, data, len(data), 0):
        raise OSError(ctypes.get_errno(), "fgetattrlist")
    size, flags, raw = struct.unpack("II16s", data.raw)
    if size != len(data):
        raise ValueError("incomplete volume attributes")
    return flags, str(UUID(bytes=raw)).upper()


def volume_reason(root, task, active=False, slot_fd=None):
    """Check the configured external slot without creating any mount path."""
    try:
        config = root / "volume-uuid"
        if not config.exists():
            return ""
        uuid = config.read_text().strip()
        slot = external_slot(task)
        if not re.fullmatch(
            r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", uuid
        ):
            return "volume"
        if (
            not slot.is_dir()
            or slot.resolve() != slot
            or slot.stat().st_dev != MOUNT.stat().st_dev
        ):
            print("volume: slot path or device changed", flush=True)
            return "volume"
        if slot_fd is not None:
            if not os.path.samestat(os.fstat(slot_fd), slot.stat()):
                print("volume: slot replaced", flush=True)
                return "volume"
            flags, current = mount_attributes(slot_fd)
            # Darwin MNT_RDONLY and MNT_IGNORE_OWNERSHIP.
            if current != uuid.upper():
                print("volume: UUID changed", flush=True)
                return "volume"
            if flags & (os.ST_RDONLY | 0x00200000):
                print("volume: mount permissions changed", hex(flags), flush=True)
                return "volume"
            if shutil.disk_usage(slot_fd).free <= 25 * 2**30:
                print("volume: low space", flush=True)
                return "volume"
            return ""
        info = plistlib.loads(
            subprocess.check_output(
                ["/usr/sbin/diskutil", "info", "-plist", str(MOUNT)], timeout=3
            )
        )
        if (
            info.get("MountPoint") == str(MOUNT)
            and info.get("VolumeUUID") == uuid.upper()
            and info.get("GlobalPermissionsEnabled") is True
            and info.get("WritableVolume") is True
            and info.get("Internal") is False
            and info.get("FilesystemType") == "apfs"
            and shutil.disk_usage(MOUNT).free > (25 if active else 50) * 2**30
        ):
            return ""
    except (
        OSError,
        subprocess.SubprocessError,
        ValueError,
        plistlib.InvalidFileException,
    ) as exc:
        print("volume:", type(exc).__name__, str(exc), flush=True)
    return "volume"


def storage_reason(active=False, slot_fd=None):
    external = BASE == external_slot(TASK)
    if external != (ROOT / "volume-uuid").exists():
        return "volume"
    reason = volume_reason(ROOT, TASK, active, slot_fd)
    if external and not reason:
        stat = BASE.stat()
        if (
            stat.st_uid != os.getuid()
            or stat.st_mode & 0o077
            or not os.access(BASE, os.W_OK)
        ):
            print("volume: slot ownership or permissions changed", flush=True)
            return "volume"
    return reason


def pressure_reason(active=False, slot_fd=None):
    reason = storage_reason(active, slot_fd)
    if reason:
        return reason
    free = shutil.disk_usage(HOME).free / 2**30
    # The controller checks the higher floor before admitting a second job.
    if free < (15 if active else 20):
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
        return 10 <= idle <= 100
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


def leased(job):
    """Accept only the current nonce and bounded controller heartbeat."""
    try:
        stamp = float((ROOT / ("lease-" + job["nonce"])).read_text())
        return 0 <= time.time() - stamp <= 15
    except (OSError, ValueError):
        return False


def group_gone(pid):
    """Require ESRCH before acknowledging withdrawal or admitting new work."""
    try:
        os.killpg(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        pass
    return False


def monitor(proc, job):
    """Watch the internal lease independently of CPU probes and external I/O."""
    finished = threading.Event()
    expired = threading.Event()

    def watchdog():
        while not finished.wait(0.5):
            if not leased(job):
                expired.set()
                with suppress(ProcessLookupError, PermissionError):
                    os.killpg(proc.pid, signal.SIGTERM)
                if not finished.wait(2):
                    with suppress(ProcessLookupError, PermissionError):
                        os.killpg(proc.pid, signal.SIGKILL)
                return

    thread = threading.Thread(target=watchdog, daemon=True) if job else None
    if thread:
        thread.start()
    try:
        result = observe(proc, job)
    finally:
        finished.set()
        if thread:
            thread.join()
        with suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGTERM)
        time.sleep(2)
        with suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=10)
    if expired.is_set() or (job and not leased(job)) or not group_gone(proc.pid):
        return "fail"
    if result == "cloud" and proc.returncode not in (
        75,
        -signal.SIGTERM,
        -signal.SIGKILL,
    ):
        return "fail"
    return result


def observe(proc, job):
    if BASE != external_slot(TASK):
        return _observe(proc, job, pressure_reason)
    # Pin this slot for the whole build, including across a forced unmount.
    try:
        fd = os.open(BASE, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError as exc:
        print("volume: open slot", exc, flush=True)
        return fallback(job, "volume")
    try:
        return _observe(proc, job, lambda active: pressure_reason(active, fd))
    finally:
        os.close(fd)


def _observe(proc, job, sample_pressure):
    def stopped(reason):
        if proc.poll() is not None:
            return verdict(proc.returncode)
        return fallback(job, reason)

    deadline = time.monotonic() + (120 if job is None else 17 * 60)
    busy_since = None
    while proc.poll() is None:
        if time.monotonic() > deadline:
            return "fail"
        try:
            if request() != job:
                return stopped("withdrawn")
            pressure = sample_pressure(active=True)
            if pressure:
                return stopped(pressure)
            if job and (ROOT / ("stop-" + job["nonce"])).exists():
                publish("guard", "policy")
                return stopped("policy")
            if job and not leased(job):
                return "fail"
            busy = cpu_busy()
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            publish("guard", "sample " + type(exc).__name__)
            return stopped("sample")
        busy_since = (busy_since or time.monotonic()) if busy else None
        # Only the one-time simulator warmup has a CPU timeout.
        if (
            job is None
            and busy_since is not None
            and time.monotonic() - busy_since >= 40
            and proc.poll() is None
        ):
            publish("guard", "cpu")
            return stopped("cpu")
        if job and not busy and (BASE / "work/session.env.sync").exists():
            publish("busy", job["nonce"] + " " + str(int(time.time())))
        time.sleep(1)
    if proc.returncode == 75 and job:
        return fallback(job, phase())
    return verdict(proc.returncode)


def prepare():
    marker = STATE / "template-attempt"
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
        pending = STATE / "preparing"
        if pending.exists():
            device = pending.read_text().strip()
            if re.fullmatch("[0-9A-Fa-f-]{36}", device):
                subprocess.run(["xcrun", "simctl", "delete", device], timeout=45)
            pending.unlink()


def clean_devices():
    """Remove only ephemeral devices of the dedicated, serial iOS account."""
    if TASK != "ios":
        return

    def clones():
        result = json.loads(
            subprocess.check_output(
                ["xcrun", "simctl", "list", "devices", "--json"], timeout=30
            )
        )
        return [
            d["udid"]
            for devices in result["devices"].values()
            for d in devices
            if d["name"] == "NanoIM CI"
        ]

    # The first clone or a replacement can outlive both the shell and the SSD.
    for udid in clones():
        subprocess.run(["xcrun", "simctl", "delete", udid], check=True, timeout=30)
    if clones():
        raise RuntimeError("CI simulator cleanup unconfirmed")


@contextmanager
def reap_on_crash(pid):
    """Keep an independent reader until the worker confirms group exit."""
    # Only this parent holds the pipe writer. SIGKILL closes it without a
    # completion byte. Never signal a pid recovered from an old on-disk marker.
    watcher = subprocess.Popen(
        [sys.executable, "-IB", __file__, "--reap", str(pid)],
        stdin=subprocess.PIPE,
        start_new_session=True,
    )
    try:
        yield
    finally:
        watcher.communicate(b"1" if group_gone(pid) else b"", timeout=5)
        if watcher.returncode:
            raise RuntimeError("Worker crash watcher failed")


def cleanup(work):
    subprocess.run(["/bin/rm", "-rf", str(work)], check=True, timeout=60)


def send_candidate(work, job):
    """Export only the finished archive, never follow PR-controlled links."""
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(45)
        client.connect(str(ROOT / "candidate.sock"))
        client.sendall(job["nonce"].encode())
        fd = os.open(work, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            archive = os.open(
                "candidate.tar", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd
            )
        finally:
            os.close(fd)
        with os.fdopen(archive, "rb") as stream:
            info = os.fstat(stream.fileno())
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
                or not 0 < info.st_size <= 2**31
            ):
                raise ValueError("invalid candidate")
            client.sendall(info.st_size.to_bytes(8, "big"))
            client.sendfile(stream)
            if client.recv(1) != b"1":
                raise OSError("incomplete candidate")


def execute(job):
    work = BASE / "work"
    pressure = pressure_reason()
    if pressure:
        return fallback(job, pressure)
    if not leased(job):
        return "fail"
    if work.exists():
        cleanup(work)
    if storage_reason() or request() != job or not leased(job):
        return "fail"
    work.mkdir()
    (work / "tmp").mkdir()
    try:
        if "archive_sha256" in job:
            if __package__:
                from . import source_cache
            else:
                if str(TOOLS) not in sys.path:
                    sys.path.insert(0, str(TOOLS))
                import source_cache
            try:
                source_cache.receive(ROOT, job, work)
            except (OSError, ValueError):
                return fallback(job, "download")
        path = TOOLS / "out/second.log" if SECOND else OUT / "last.log"
        path.unlink(missing_ok=True)
        with path.open("xb") as log:
            publish("log-owner", job["nonce"])
            subprocess.run(
                ["chmod", "-h", "+a", "czj allow read,readattr", str(path)], check=True
            )
            env = dict(
                os.environ,
                TMPDIR=str(work / "tmp"),
                NANO_SLOT=str(BASE),
                NANO_TASK=TASK,
            )
            if TASK == "desktop":
                home = work / "home"
                home.mkdir()
                env["HOME"] = str(home)
                if job.get("candidate"):
                    env["NANO_TASK"] = "candidate"
                    (work / "commit").write_text(job["candidate"])
            if TASK == "ios":
                env["NANO_TEMPLATE"] = (STATE / "template-26.4").read_text().strip()
            if (ROOT / ("stop-" + job["nonce"])).exists():
                return fallback(job, "policy")
            if not leased(job):
                return "fail"
            # Foundation stages atomic replacements on the destination volume.
            temp_user = (
                MOUNT / ".TemporaryItems" / f"folders.{os.getuid()}"
                if TASK != "desktop" and BASE == external_slot(TASK)
                else BASE
            )
            proc = subprocess.Popen(
                [
                    "/usr/bin/sandbox-exec",
                    "-D",
                    "TEMP_USER=" + str(temp_user),
                    "-D",
                    "SLOT=" + str(BASE),
                    "-D",
                    "TOOLS=" + str(TOOLS),
                    "-D",
                    "STATE=" + str(STATE),
                    "-D",
                    "HOME=" + env["HOME"],
                    "-f",
                    str(TOOLS / "worker.sb"),
                    "/bin/bash",
                    "-c",
                    'read -r go && exec /usr/bin/nice -n 3 /bin/bash "$@"',
                    "worker",
                    str(TOOLS / "run.sh"),
                    job["sha"],
                    str(job["journey"]).lower(),
                ],
                cwd=work,
                env=env,
                stdin=subprocess.PIPE,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            marker = STATE / "group"
            # A crash before persisting the group closes stdin without
            # admitting a build. On restart the old group blocks readiness.
            with reap_on_crash(proc.pid):
                with proc.stdin:
                    marker.write_text(str(proc.pid))
                    proc.stdin.write(b"go\n")
                result = monitor(proc, job)
            if group_gone(proc.pid):
                clean_devices()
                marker.unlink()
            if TASK == "desktop" and job.get("candidate") and result == "pass":
                send_candidate(work, job)
            return result
    finally:
        try:
            if not storage_reason(active=True) and not (STATE / "group").exists():
                cleanup(work)
                trim_cache()
        except (OSError, subprocess.SubprocessError) as exc:
            print("cleanup", type(exc).__name__, flush=True)


def trim_cache():
    cache = BASE / "DerivedData"
    if cache.is_dir():
        size = subprocess.check_output(["du", "-sk", str(cache)]).split()[0]
        # Clearing external DerivedData cannot free system disk space.
        if int(size) > 5 * 1024**2 or (
            BASE != external_slot(TASK) and shutil.disk_usage(HOME).free < 20 * 2**30
        ):
            shutil.rmtree(cache)


def prepare_desktop_slot():
    # Never create a mount point. Only the worker owns the private SSD tree.
    parent = MOUNT / "desktop"
    if (
        not MOUNT.is_mount()
        or parent.resolve() != parent
        or parent.stat().st_uid != os.getuid()
        or parent.stat().st_mode & 0o077
    ):
        raise RuntimeError("invalid Desktop storage")
    fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        flags, uuid = mount_attributes(fd)
        if uuid != (ROOT / "volume-uuid").read_text().strip().upper() or flags & (
            os.ST_RDONLY | 0x00200000
        ):
            raise RuntimeError("invalid Desktop volume")
    finally:
        os.close(fd)
    BASE.mkdir(exist_ok=True, mode=0o700)
    if not SECOND and not storage_reason():
        for name in ("cargo", "target", "npm", "pnpm", "cache"):
            old = parent / name
            if old.is_dir() and not old.is_symlink() and not (BASE / name).exists():
                old.rename(BASE / name)


def interrupted_by_guard(job):
    """Recognize an explicit infrastructure stop only after the process group is gone."""
    nonce = job["nonce"]
    reason = OUT / (nonce + ".reason")
    return (
        (ROOT / ("stop-" + nonce)).exists()
        and reason.is_file()
        and reason.read_text() == "policy"
        and not (STATE / "group").exists()
        and not (OUT / nonce).exists()
    )


def main():
    global BASE
    if (
        subprocess.check_output(["id", "-un"]).strip() != USERS[TASK].encode()
        or Path.home() != HOME
    ):
        sys.exit("Requires " + USERS[TASK])
    os.umask(0o077)
    os.environ["TMPDIR"] = subprocess.check_output(
        ["getconf", "DARWIN_USER_TEMP_DIR"], text=True
    ).strip()
    os.environ["DEVELOPER_DIR"] = "/Applications/Xcode_26.4.1.app/Contents/Developer"
    STATE.mkdir(exist_ok=True)
    if (ROOT / "volume-uuid").exists():
        BASE = external_slot(TASK)
        if TASK == "desktop":
            prepare_desktop_slot()
    elif SECOND:
        sys.exit("Second Desktop requires NanoCI")
    else:
        BASE.mkdir(exist_ok=True)
    os.chdir(STATE)
    version = Path(__file__).stat().st_mtime_ns
    ready = OUT / "ready"
    last = STATE / "last"
    with (STATE / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ready.unlink(missing_ok=True)
        marker = STATE / "group"
        if marker.exists():
            if not group_gone(int(marker.read_text())):
                sys.exit("Previous process group still active")
            clean_devices()
            marker.unlink()
        second_worker = None
        while True:
            if Path(__file__).stat().st_mtime_ns != version:
                if SECOND:
                    return
                os.execv(
                    sys.executable, [sys.executable, "-IB", __file__, *sys.argv[1:]]
                )
            if (
                TASK == "desktop"
                and not SECOND
                and (TOOLS.with_name("nano-desktop2-live") / "volume-uuid").is_file()
                and (second_worker is None or second_worker.poll() is not None)
            ):
                second_worker = subprocess.Popen(
                    [sys.executable, "-IB", __file__, "--second"]
                )
            # Sample continuously while idle. A request arriving during the
            # window uses the fresh result, not the previous heartbeat.
            idle = idle_enough()
            job = request()
            if marker.exists():
                sys.exit("Unconfirmed process group cleanup")
            # Archive admission has a higher disk floor than an external release.
            # Only advertise idle after the previous process group is gone.
            if TASK == "archive":
                if job or not idle:
                    (OUT / "idle").unlink(missing_ok=True)
                else:
                    publish("idle", str(int(time.time())))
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
                elif interrupted_by_guard(job):
                    # launchd restarted the worker between the guard stop and result write.
                    publish(nonce, "cloud")
            elif idle and healthy():
                if TASK != "ios" or (STATE / "template-26.4").is_file():
                    publish("ready", str(int(time.time())))
                    continue
                else:
                    ready.unlink(missing_ok=True)
                    prepare()
            else:
                ready.unlink(missing_ok=True)
            time.sleep(4)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--reap"]:
        if sys.stdin.buffer.read(1) != b"1":
            with suppress(ProcessLookupError):
                os.killpg(int(sys.argv[2]), signal.SIGKILL)
    else:
        main()
