import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { COMPUTER_USE_BUILTIN_SKILLS, ROOT_ONLY_BUILTIN_SKILLS, syncBuiltinSkills } from '../src/builtin-skills.js';

const exists = (target: string) => access(target).then(() => true, () => false);

it('syncs builtin skills into isolated root, shared, computer, and personal zones and removes stale skills on refresh', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-sync-builtins-'));
  try {
    const dest = join(dir, 'builtin-skills');
    // Plant legacy cua-driver in shared/ and retired tripai-skill in personal/ to confirm refresh prunes both cleanly.
    await mkdir(join(dest, 'shared', 'cua-driver'), { recursive: true });
    await writeFile(join(dest, 'shared', 'cua-driver', 'SKILL.md'), 'legacy');
    await mkdir(join(dest, 'personal', 'tripai-skill'), { recursive: true });
    await writeFile(join(dest, 'personal', 'tripai-skill', 'SKILL.md'), 'legacy-ctrip');

    const first = await syncBuiltinSkills(dest);

    expect(first.root.sort()).toEqual([...ROOT_ONLY_BUILTIN_SKILLS].sort());
    expect(first.computer.sort()).toEqual([...COMPUTER_USE_BUILTIN_SKILLS].sort());
    expect(first.shared.length).toBeGreaterThan(0);
    expect(first.shared).not.toContain('cua-driver');
    expect(first.shared).not.toContain('nano-computer-use');
    expect(first.personal).toEqual(['nano-pa-ecosystem']);
    for (const rootSkill of ROOT_ONLY_BUILTIN_SKILLS) {
      expect(first.shared).not.toContain(rootSkill);
      expect(await exists(join(dest, 'root', rootSkill, 'SKILL.md'))).toBe(true);
      expect(await exists(join(dest, 'shared', rootSkill))).toBe(false);
    }
    expect(await exists(join(dest, 'shared', 'cua-driver'))).toBe(false);
    expect(await exists(join(dest, 'computer', 'nano-computer-use', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'tripai-skill'))).toBe(false);
    expect(await exists(join(dest, 'personal', 'nano-pa-ecosystem', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'nano-pa-ecosystem', 'scripts', 'ctrip-query.mjs'))).toBe(true);

    // Plant a stale directory in shared/ and verify refresh prunes it cleanly.
    await mkdir(join(dest, 'shared', 'obsolete-builtin'), { recursive: true });
    await writeFile(join(dest, 'shared', 'obsolete-builtin', 'SKILL.md'), 'stale');

    await Promise.all([syncBuiltinSkills(dest), syncBuiltinSkills(dest)]);
    expect(await exists(join(dest, 'shared', 'obsolete-builtin'))).toBe(false);
    expect(await readdir(join(dest, 'root'))).toHaveLength(ROOT_ONLY_BUILTIN_SKILLS.size);
    expect(await readdir(join(dest, 'computer'))).toHaveLength(COMPUTER_USE_BUILTIN_SKILLS.size);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
