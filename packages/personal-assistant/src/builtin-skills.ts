import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  access,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";

export const builtinSkillsRoot = fileURLToPath(
  new URL("../assets/skills/", import.meta.url),
);
export const personalSkillsRoot = fileURLToPath(
  new URL("../assets/personal-skills/", import.meta.url),
);

/** Packaged root-only governance/assistant/ecosystem skills hidden from all workers. */
export const ROOT_ONLY_BUILTIN_SKILLS: ReadonlySet<string> = new Set([
  "nano-ecosystem",
  "nano-memory",
  "nano-proactive-care",
  "nano-role-agreement",
  "nano-event-source-development",
  "nano-ongoing-work",
  "nanoassistant-docs",
]);

/** Packaged computer_use Feature-gated skills isolated into their own managed partition. */
export const COMPUTER_USE_BUILTIN_SKILLS: ReadonlySet<string> = new Set([
  "nano-computer-use",
]);

/** Packaged legacy single-thread-only skills physically excluded from Global mode and Global workers. */
export const SINGLE_THREAD_ONLY_BUILTIN_SKILLS: ReadonlySet<string> = new Set([
  "conversation-skill-distiller",
]);

export interface SyncedBuiltinSkills {
  rootDir: string;
  sharedDir: string;
  personalDir: string;
  computerDir: string;
  singleThreadDir: string;
  root: string[];
  shared: string[];
  personal: string[];
  computer: string[];
  singleThread: string[];
}

/** Enumerate packaged builtin skill directory names across main and personal bundles. */
export async function packagedBuiltinSkillNames(
  source = builtinSkillsRoot,
  personalSource = personalSkillsRoot,
): Promise<Set<string>> {
  const names = new Set<string>();
  for (const dir of [source, personalSource]) {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        await access(join(dir, entry.name, "SKILL.md"));
        names.add(entry.name);
      } catch {
        // Ignore directories without SKILL.md.
      }
    }
  }
  return names;
}

const TRANSIENT_WIN32_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/** Rename a managed builtin skill directory, retrying transient Windows file-scanner/indexer locks.
 *
 * Args:
 *   source: Source directory path.
 *   dest: Destination directory path on the same filesystem.
 *   options: Optional platform/rename overrides for deterministic cross-OS testing.
 */
export async function renameSkillDirectoryWithRetry(
  source: string,
  dest: string,
  options: {
    platform?: NodeJS.Platform;
    renameFn?: (src: string, dst: string) => Promise<void>;
    baseDelayMs?: number;
  } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const renameFn = options.renameFn ?? rename;
  const baseDelayMs = options.baseDelayMs ?? 25;
  for (let attempt = 0; ; attempt++) {
    try {
      await renameFn(source, dest);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (platform !== "win32" || attempt >= 8 || !TRANSIENT_WIN32_RENAME_CODES.has(code)) {
        throw error;
      }
      await delay(baseDelayMs * Math.min(2 ** attempt, 32));
    }
  }
}

/** Remove a managed builtin skill or staging directory, retrying transient Windows file-scanner/indexer locks.
 *
 * Args:
 *   target: Directory path to remove recursively.
 *   options: Optional platform/rm overrides for deterministic cross-OS testing.
 */
export async function removeSkillDirectoryWithRetry(
  target: string,
  options: {
    platform?: NodeJS.Platform;
    rmFn?: (path: string, opts: { recursive: boolean; force: boolean }) => Promise<void>;
    baseDelayMs?: number;
  } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const rmFn = options.rmFn ?? ((path, opts) => rm(path, opts));
  const baseDelayMs = options.baseDelayMs ?? 25;
  for (let attempt = 0; ; attempt++) {
    try {
      await rmFn(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (platform !== "win32" || attempt >= 8 || !TRANSIENT_WIN32_RENAME_CODES.has(code)) {
        throw error;
      }
      await delay(baseDelayMs * Math.min(2 ** attempt, 32));
    }
  }
}

async function replaceSkillDirectory(
  destination: string,
  name: string,
  origin: string,
): Promise<void> {
  await mkdir(destination, { recursive: true });
  const staging = await mkdtemp(join(destination, ".builtin-staging-"));
  const target = join(destination, name);
  const backup = join(staging, "previous");
  let previous = false;
  try {
    await cp(origin, join(staging, "current"), { recursive: true });
    try {
      await renameSkillDirectoryWithRetry(target, backup);
      previous = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      await renameSkillDirectoryWithRetry(join(staging, "current"), target);
    } catch (error) {
      if (previous) {
        await renameSkillDirectoryWithRetry(backup, target);
        previous = false;
      }
      throw error;
    }
    previous = false;
  } finally {
    if (!previous) await removeSkillDirectoryWithRetry(staging);
  }
}

async function pruneStaleManagedEntries(
  destination: string,
  expectedNames: ReadonlySet<string>,
): Promise<void> {
  const entries = await readdir(destination, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    if (entry.name.startsWith(".builtin-staging-")) {
      await removeSkillDirectoryWithRetry(join(destination, entry.name));
      continue;
    }
    if (entry.name.startsWith(".")) continue;
    if (!expectedNames.has(entry.name)) {
      await removeSkillDirectoryWithRetry(join(destination, entry.name));
    }
  }
}

/**
 * Atomically sync packaged builtin skills into a dedicated managed directory
 * partitioned by consumption audience: `root/`, `shared/`, `personal/`, `computer/`, and `single-thread/`.
 *
 * Args:
 *   destination: Managed builtin skills root (e.g. ~/.nanoassistant/builtin-skills).
 *   options: Optional source overrides for testing.
 * Returns:
 *   Managed directory paths and installed skill name lists per partition.
 */
export async function syncBuiltinSkills(
  destination: string,
  options: { source?: string; personalSource?: string } = {},
): Promise<SyncedBuiltinSkills> {
  const source = options.source ?? builtinSkillsRoot;
  const personalSource = options.personalSource ?? personalSkillsRoot;
  const rootDir = join(destination, "root");
  const sharedDir = join(destination, "shared");
  const personalDir = join(destination, "personal");
  const computerDir = join(destination, "computer");
  const singleThreadDir = join(destination, "single-thread");

  await mkdir(destination, { recursive: true });
  const release = await lockfile.lock(destination, {
    retries: { retries: 10, minTimeout: 100, maxTimeout: 500 },
  });
  try {
    await Promise.all([
      mkdir(rootDir, { recursive: true }),
      mkdir(sharedDir, { recursive: true }),
      mkdir(personalDir, { recursive: true }),
      mkdir(computerDir, { recursive: true }),
      mkdir(singleThreadDir, { recursive: true }),
    ]);

    const root: string[] = [];
    const shared: string[] = [];
    const personal: string[] = [];
    const computer: string[] = [];
    const singleThread: string[] = [];

    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const origin = join(source, entry.name);
      await access(join(origin, "SKILL.md"));
      if (ROOT_ONLY_BUILTIN_SKILLS.has(entry.name)) {
        await replaceSkillDirectory(rootDir, entry.name, origin);
        root.push(entry.name);
      } else if (COMPUTER_USE_BUILTIN_SKILLS.has(entry.name)) {
        await replaceSkillDirectory(computerDir, entry.name, origin);
        computer.push(entry.name);
      } else if (SINGLE_THREAD_ONLY_BUILTIN_SKILLS.has(entry.name)) {
        await replaceSkillDirectory(singleThreadDir, entry.name, origin);
        singleThread.push(entry.name);
      } else {
        await replaceSkillDirectory(sharedDir, entry.name, origin);
        shared.push(entry.name);
      }
    }

    const personalEntries = await readdir(personalSource, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    for (const entry of personalEntries) {
      if (!entry.isDirectory()) continue;
      const origin = join(personalSource, entry.name);
      await access(join(origin, "SKILL.md"));
      await replaceSkillDirectory(personalDir, entry.name, origin);
      personal.push(entry.name);
    }

    await Promise.all([
      pruneStaleManagedEntries(rootDir, new Set(root)),
      pruneStaleManagedEntries(sharedDir, new Set(shared)),
      pruneStaleManagedEntries(personalDir, new Set(personal)),
      pruneStaleManagedEntries(computerDir, new Set(computer)),
      pruneStaleManagedEntries(singleThreadDir, new Set(singleThread)),
    ]);

    return { rootDir, sharedDir, personalDir, computerDir, singleThreadDir, root, shared, personal, computer, singleThread };
  } finally {
    await release();
  }
}

/** Refresh only packaged names into a flat target; retained for isolated/test callers. */
export async function installBuiltinSkills(
  destination: string,
  source = builtinSkillsRoot,
): Promise<string[]> {
  await mkdir(destination, { recursive: true });
  const release = await lockfile.lock(destination, {
    retries: { retries: 10, minTimeout: 100, maxTimeout: 500 },
  });
  try {
    const installed: string[] = [];
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const origin = join(source, entry.name);
      await access(join(origin, "SKILL.md"));
      await replaceSkillDirectory(destination, entry.name, origin);
      installed.push(entry.name);
    }
    for (const entry of await readdir(destination, { withFileTypes: true })) {
      if (entry.name.startsWith(".builtin-staging-")) {
        await removeSkillDirectoryWithRetry(join(destination, entry.name));
      }
    }
    return installed;
  } finally {
    await release();
  }
}
