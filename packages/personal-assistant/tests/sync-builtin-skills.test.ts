import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  COMPUTER_USE_BUILTIN_SKILLS,
  removeSkillDirectoryWithRetry,
  renameSkillDirectoryWithRetry,
  renderNanoComputerUseSkill,
  ROOT_ONLY_BUILTIN_SKILLS,
  SINGLE_THREAD_ONLY_BUILTIN_SKILLS,
  syncBuiltinSkills,
} from '../src/builtin-skills.js';

const exists = (target: string) => access(target).then(() => true, () => false);

it('syncs builtin skills into isolated root, shared, computer, single-thread, and personal zones and removes stale skills on refresh', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-sync-builtins-'));
  try {
    const dest = join(dir, 'builtin-skills');
    // Plant legacy cua-driver, bundled lark-doc in shared/ and retired tripai-skill, nano-pa-ecosystem in personal/ to confirm refresh prunes all cleanly.
    await mkdir(join(dest, 'shared', 'cua-driver'), { recursive: true });
    await writeFile(join(dest, 'shared', 'cua-driver', 'SKILL.md'), 'legacy');
    await mkdir(join(dest, 'shared', 'lark-doc'), { recursive: true });
    await writeFile(join(dest, 'shared', 'lark-doc', 'SKILL.md'), 'legacy-lark');
    await mkdir(join(dest, 'personal', 'tripai-skill'), { recursive: true });
    await writeFile(join(dest, 'personal', 'tripai-skill', 'SKILL.md'), 'legacy-ctrip');
    await mkdir(join(dest, 'personal', 'nano-pa-ecosystem'), { recursive: true });
    await writeFile(join(dest, 'personal', 'nano-pa-ecosystem', 'SKILL.md'), 'legacy-pa-eco');

    const first = await syncBuiltinSkills(dest);

    const handbook = join(dest, 'root', 'nanoassistant-docs');
    const entry = await readFile(join(handbook, 'SKILL.md'), 'utf8');
    expect(entry).toMatch(/^description: .*Crewden/m);
    const topics = [...entry.matchAll(/\]\(references\/([\w-]+\.md)\)/g)].map(match => match[1]);
    expect(topics.sort()).toEqual((await readdir(join(handbook, 'references'))).filter(name => name.endsWith('.md')).sort());
    expect(await readFile(join(handbook, 'references/overview.md'), 'utf8')).toContain('Crewden 是');
    // Check the installed tree: it includes personal skills and generated platform guidance.
    for (const file of await readdir(dest, { recursive: true })) {
      if (file.endsWith('.md')) {
        const content = await readFile(join(dest, file), 'utf8');
        expect(content, file).not.toMatch(/\bNano\b/);
        expect(content, file).not.toMatch(/~\/\.nanoassistant\/(?:agents|builtin-skills|tools)\//);
      }
    }
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      expect(renderNanoComputerUseSkill(platform)).toContain('Crewden');
    }

    expect(first.root.sort()).toEqual([...ROOT_ONLY_BUILTIN_SKILLS].sort());
    expect(first.computer.sort()).toEqual([...COMPUTER_USE_BUILTIN_SKILLS].sort());
    expect(first.singleThread.sort()).toEqual([...SINGLE_THREAD_ONLY_BUILTIN_SKILLS].sort());
    expect(first.shared.length).toBeGreaterThan(0);
    expect(first.shared).not.toContain('cua-driver');
    expect(first.shared).not.toContain('nano-computer-use');
    expect(first.shared).not.toContain('conversation-skill-distiller');
    expect(first.shared.some(name => name.startsWith('lark-'))).toBe(false);
    expect(first.personal.sort()).toEqual(['nano-agent-creation', 'nano-agent-management', 'nano-node-management']);
    for (const rootSkill of ROOT_ONLY_BUILTIN_SKILLS) {
      expect(first.shared).not.toContain(rootSkill);
      expect(await exists(join(dest, 'root', rootSkill, 'SKILL.md'))).toBe(true);
      expect(await exists(join(dest, 'shared', rootSkill))).toBe(false);
    }
    expect(await exists(join(dest, 'shared', 'cua-driver'))).toBe(false);
    expect(await exists(join(dest, 'shared', 'lark-doc'))).toBe(false);
    expect(await exists(join(dest, 'computer', 'nano-computer-use', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'single-thread', 'conversation-skill-distiller', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'tripai-skill'))).toBe(false);
    expect(await exists(join(dest, 'personal', 'nano-pa-ecosystem'))).toBe(false);
    expect(await exists(join(dest, 'personal', 'nano-agent-creation', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'nano-agent-management', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'personal', 'nano-node-management', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'root', 'nano-ecosystem', 'SKILL.md'))).toBe(true);
    expect(await exists(join(dest, 'root', 'nano-ecosystem', 'scripts', 'ctrip-query.mjs'))).toBe(true);

    // Every unified ecosystem reference must carry concrete official install/mount commands, 3-layer targets, and verified flags.
    const refsDir = join(dest, 'root', 'nano-ecosystem', 'references');
    const larkRef = await readFile(join(refsDir, 'lark.md'), 'utf8');
    expect(larkRef).toContain('@larksuite/cli');
    expect(larkRef).toContain('https://github.com/larksuite/cli.git');
    expect(larkRef).toContain('npx -y skills add larksuite/cli -y');
    expect(larkRef).toContain('<agentSkillsDir>');
    expect(larkRef).toContain('lark-cli auth status --json');

    const douyinRef = await readFile(join(refsDir, 'douyin.md'), 'utf8');
    expect(douyinRef).toContain('https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md');
    expect(douyinRef).toContain('https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.sh');
    expect(douyinRef).toContain('douyin-open-cli auth login --begin');
    expect(douyinRef).toContain('不支持全站关键词搜索');
    expect(douyinRef).toContain('video list');
    expect(douyinRef).toContain('user favorites');
    expect(douyinRef).toContain('had_global_skill');
    expect(douyinRef).toContain('<agentSkillsDir>/douyin-open-cli');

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
    expect(meituanRef).toContain('git clone https://github.com/meituan/MT-Paotui-For-Client.git "<sharedToolsDir>/MT-Paotui-For-Client"');
    expect(meituanRef).toContain('passport-auth/scripts/install.sh');
    expect(meituanRef).toContain('pt-passport');
    expect(meituanRef).toContain('paotui.js');
    expect(meituanRef).toContain('$LASTEXITCODE');

    expect(douyinRef).toContain('douyin-open-cli.exe');
    expect(larkRef).toContain('Get-Command lark-cli');
    expect(fliggyRef).toContain('Get-Command flyai');

    const ctripRef = await readFile(join(refsDir, 'ctrip.md'), 'utf8');
    expect(ctripRef).toContain('<nano-ecosystemScriptPath>');
    expect(ctripRef).toContain('args_prefix');

    const eventSourceSkill = await readFile(join(dest, 'root', 'nano-event-source-development', 'SKILL.md'), 'utf8');
    expect(eventSourceSkill).toContain('WindowsApps');
    expect(eventSourceSkill).toContain('9009');

    // Plant a stale directory AND leaked .builtin-staging-* directories across partitions and verify refresh prunes all cleanly.
    await mkdir(join(dest, 'shared', 'obsolete-builtin'), { recursive: true });
    await writeFile(join(dest, 'shared', 'obsolete-builtin', 'SKILL.md'), 'stale');
    await mkdir(join(dest, 'shared', '.builtin-staging-crashed123'), { recursive: true });
    await writeFile(join(dest, 'shared', '.builtin-staging-crashed123', 'orphan.txt'), 'orphan');
    await mkdir(join(dest, 'root', '.builtin-staging-crashed456'), { recursive: true });
    await writeFile(join(dest, 'root', '.builtin-staging-crashed456', 'orphan.txt'), 'orphan');

    await Promise.all([syncBuiltinSkills(dest), syncBuiltinSkills(dest)]);
    expect(await exists(join(dest, 'shared', 'obsolete-builtin'))).toBe(false);
    expect(await exists(join(dest, 'shared', '.builtin-staging-crashed123'))).toBe(false);
    expect(await exists(join(dest, 'root', '.builtin-staging-crashed456'))).toBe(false);
    expect(await readdir(join(dest, 'root'))).toHaveLength(ROOT_ONLY_BUILTIN_SKILLS.size);
    expect(await readdir(join(dest, 'computer'))).toHaveLength(COMPUTER_USE_BUILTIN_SKILLS.size);
    expect(await readdir(join(dest, 'single-thread'))).toHaveLength(SINGLE_THREAD_ONLY_BUILTIN_SKILLS.size);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('renders platform-specific nano-computer-use frontmatter and body for darwin, win32, and linux', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-sync-cu-platforms-'));
  try {
    const macDest = join(dir, 'mac');
    await syncBuiltinSkills(macDest, { platform: 'darwin' });
    const macSkill = await readFile(join(macDest, 'computer', 'nano-computer-use', 'SKILL.md'), 'utf8');
    expect(macSkill).toMatch(/description:.*macOS desktop app windows/);
    expect(macSkill).toContain('Accessibility / Screen Recording');
    expect(macSkill).toContain('list_apps');
    expect(macSkill).toContain('run_steps');
    expect(macSkill).not.toContain('Windows UIPI');

    const winDest = join(dir, 'win');
    await syncBuiltinSkills(winDest, { platform: 'win32' });
    const winSkill = await readFile(join(winDest, 'computer', 'nano-computer-use', 'SKILL.md'), 'utf8');
    expect(winSkill).toMatch(/description:.*Windows desktop app windows/);
    expect(winSkill).toContain('Windows UIPI');
    expect(winSkill).toContain('background_unavailable');
    expect(winSkill).toContain('delivery_mode: "foreground"');
    expect(winSkill).toContain('list_apps');
    expect(winSkill).not.toContain('macOS System Settings');
    expect(winSkill).not.toContain('bundle_id');

    const linuxDest = join(dir, 'linux');
    await syncBuiltinSkills(linuxDest, { platform: 'linux' });
    const linuxSkill = await readFile(join(linuxDest, 'computer', 'nano-computer-use', 'SKILL.md'), 'utf8');
    expect(linuxSkill).toContain('Native desktop window control is not supported');
    expect(linuxSkill).not.toContain('macOS desktop app windows');
    expect(linuxSkill).not.toContain('Windows desktop app windows');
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

it('retries transient Windows EBUSY/EPERM/EACCES/ENOTEMPTY directory rm errors up to 8 times', async () => {
  const codes = ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'];
  let attempts = 0;
  await removeSkillDirectoryWithRetry('C:\\Users\\alice\\.nanoassistant\\builtin-skills\\root\\.builtin-staging-abc', {
    platform: 'win32',
    baseDelayMs: 1,
    rmFn: async (_path, opts) => {
      expect(opts).toEqual({ recursive: true, force: true });
      const code = codes[attempts++];
      if (code) {
        throw Object.assign(new Error(`transient ${code}`), { code });
      }
    },
  });
  expect(attempts).toBe(5);

  await expect(
    removeSkillDirectoryWithRetry('/tmp/staging', {
      platform: 'darwin',
      baseDelayMs: 1,
      rmFn: async () => {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      },
    }),
  ).rejects.toMatchObject({ code: 'EBUSY' });
});
