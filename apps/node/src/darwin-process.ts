// macOS denies execution of the setuid /bin/ps inside a sandbox. Read the
// same process identity from libproc, retaining ps lstart's ctime format.
import koffi from "koffi";

const system = koffi.load("/usr/lib/libSystem.B.dylib");
const pidInfo = system.func("int proc_pidinfo(int, int, uint64_t, _Out_ void *, int)");
const ctime = system.func("str ctime_r(const int64_t *, _Out_ char *)");
const sysctl = system.func("int sysctl(const int *, uint32_t, _Out_ void *, _Inout_ size_t *, void *, size_t)");

function info(pid: number): Buffer | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return;
  // <sys/proc_info.h>: PROC_PIDTBSDINFO, struct proc_bsdinfo (Darwin LP64).
  const data = Buffer.alloc(136);
  if (pidInfo(pid, 3, 0, data, data.length) !== data.length ||
      data.readUInt32LE(12) !== pid || data.readUInt32LE(4) === 5 /* SZOMB */ ||
      data.readUInt32LE(20) !== process.getuid!()) return;
  return data;
}

export function nativeBirth(pid: number): string | undefined {
  const data = info(pid);
  if (!data || !data.readBigUInt64LE(120)) return;
  return ctime(data.subarray(120, 128), Buffer.alloc(26))?.trim();
}

export function nativeGroupCommand(pid: number): string {
  const data = info(pid);
  if (!data || data.readUInt32LE(100) !== pid) return "";
  const args = Buffer.alloc(1024 * 1024);
  const length = [args.length];
  // CTL_KERN, KERN_PROCARGS2. Only consume argc arguments, never the trailing environment.
  if (sysctl([1, 49, pid], 3, args, length, null, 0) !== 0 || length[0] < 5) return "";
  const raw = args.subarray(0, length[0]);
  let offset = raw.indexOf(0, 4);
  if (offset < 0) return "";
  while (raw[offset] === 0) offset++;
  const argv = [];
  for (let n = raw.readInt32LE(0); n > 0; n--) {
    const end = raw.indexOf(0, offset);
    if (end < 0) return "";
    argv.push(raw.toString("utf8", offset, end));
    offset = end + 1;
  }
  return pid + " " + argv.join(" ");
}
