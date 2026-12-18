import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  COMPUTER_USE_BUILTIN_SKILLS,
  renameSkillDirectoryWithRetry,
  ROOT_ONLY_BUILTIN_SKILLS,
  syncBuiltinSkills,
} from '../src/builtin-skills.js';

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
    expect(first.personal.sort()).toEqual(['nano-agent-management', 'nano-node-management', 'nano-pa-ecosystem']);
    for (const rootSkill of ROOT_ONLY_BUILTIN_SKILLS) {
      expect(first.shared).not.toContain(rootSkill);
      expect(await exists(join(dest, 'root', rootSkill, 'SKILL.md'))).toBe(true);
      expect(await exists(join(dest, 'shared', rootSkill))).toBe(false);
    }
    expect(await exists(join(dest, 'shared', 'cua-driver'))).toBe(false);
    expect(await exists(join(dest, 'computer', 'nano-computer-use', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'tripai-skill'))).toBe(false);
    expect(await exists(join(dest, 'personal', 'nano-agent-management', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'nano-node-management', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'nano-pa-ecosystem', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'nano-pa-ecosystem', 'scripts', 'ctrip-query.mjs'))).toBe(true);

    // Every domestic ecosystem reference must carry concrete official install/mount commands and verified flags.
    const refsDir = join(dest, 'personal', 'nano-pa-ecosystem', 'references');
    const douyinRef = await readFile(join(refsDir, 'douyin.md'), 'utf8');
    expect(douyinRef).toContain('https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md');
    expect(douyinRef).toContain('https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.sh');
    expect(douyinRef).toContain('douyin-open-cli auth login --begin');
    expect(douyinRef).toContain('不支持全站关键词搜索');
    expect(douyinRef).toContain('video list');
    expect(douyinRef).toContain('user favorites');

    const fliggyRef = await readFile(join(refsDir, 'fliggy.md'), 'utf8');
    expect(fliggyRef).toContain('--dep-date');
    expect(fliggyRef).toContain('--dest-name');
    expect(fliggyRef).toContain('--city-name');
    expect(fliggyRef).not.toContain('--depDate');
    expect(fliggyRef).not.toContain('--destName');

    const didiRef = await readFile(join(refsDir, 'didi.md'), 'utf8');
    expect(didiRef).toContain('https://mcp.didichuxing.com/claw');
    expect(didiRef).toContain('https://mcp.didichuxing.com/mcp-servers?key=${slot:api_key}');

    const meituanRef = await readFile(join(refsDir, 'meituan-paotui.md'), 'utf8');
    expect(meituanRef).toContain('git clone https://github.com/meituan/MT-Paotui-For-Client.git');
    expect(meituanRef).toContain('passport-auth/scripts/install.sh');
    expect(meituanRef).toContain('pt-passport');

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

it('retries transient Windows EPERM/EBUSY/ENOTEMPTY directory rename errors up to 8 times', async () => {
  const codes = ['EPERM', 'EBUSY', 'ENOTEMPTY'];
  let attempts = 0;
  await renameSkillDirectoryWithRetry('C:\\src', 'C:\\dst', {
    platform: 'win32',
    baseDelayMs: 1,
    renameFn: async () => {
      const code = codes[attempts++];
      if (code) {
        throw Object.assign(new Error(`transient ${code}`), { code });
      }
    },
  });
  expect(attempts).toBe(4);

  // Non-win32 platforms fail fast without masking EPERM.
  await expect(
    renameSkillDirectoryWithRetry('/src', '/dst', {
      platform: 'linux',
      baseDelayMs: 1,
      renameFn: async () => {
        throw Object.assign(new Error('perm'), { code: 'EPERM' });
      },
    }),
  ).rejects.toMatchObject({ code: 'EPERM' });
});
