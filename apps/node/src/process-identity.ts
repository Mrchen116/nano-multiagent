import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { windowsHost } from "./windows-platform.js";

const exec = promisify(execFile);

export async function processBirth(pid: number): Promise<string | undefined> {
  if (process.platform === "win32")
    return await windowsHost("birth", {pid:String(pid)}) || undefined;
  try {
    const { stdout } = await exec("/bin/ps", [
      "-p",
      String(pid),
      "-o",
      "stat=,lstart=",
    ]);
    const match = stdout.trim().match(/^(\S+)\s+(.+)$/);
    return match && !match[1]!.includes("Z") ? match[2] : undefined;
  } catch (err) {
    if (process.platform === "darwin" && (err as NodeJS.ErrnoException).code === "EPERM") {
      return import("./darwin-process.js").then(m => m.nativeBirth(pid));
    }
    return undefined;
  }
}

export async function groupCommand(pid: number): Promise<string> {
  try {
    return (await exec("/bin/ps", ["-ww", "-p", String(pid), "-o", "pgid=,command="])).stdout;
  } catch (err) {
    if (process.platform === "darwin" && (err as NodeJS.ErrnoException).code === "EPERM") {
      return (await import("./darwin-process.js")).nativeGroupCommand(pid);
    }
    throw err;
  }
}
