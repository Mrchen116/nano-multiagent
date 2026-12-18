import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertCliInvocationMatchesBinding } from '../src/credentials/target-binding.js';
import { buildCliSkillContext } from '../src/drivers/cli-skills.js';
import { CliCatalogInspector } from '../src/runtime/catalog-inspector.js';
import { buildCliMainSystemPrompt } from '../src/runtime/prompt-builder.js';

describe('feat-1020 cli-runtime unified ecosystem, agentHome/skills, and legacy compat', () => {
  it('accepts migrated builtin ctrip-query.mjs path under identical ownerRoot while rejecting mismatched roots or scripts', () => {
    const legacyBinding = {
      kind: 'cli' as const,
      command: 'node',
      args_prefix: ['/Users/alice/.nanoassistant/builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs'],
      delivery: 'env' as const,
      env_names: ['TRIPAI_API_KEY'],
    };
    expect(() =>
      assertCliInvocationMatchesBinding(legacyBinding, 'node', [
        '/Users/alice/.nanoassistant/builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs',
        '--query',
        '上海酒店',
      ]),
    ).not.toThrow();

    // Windows separator normalization under the same ownerRoot also succeeds.
    const winBinding = {
      ...legacyBinding,
      args_prefix: ['C:\\Users\\alice\\.nanoassistant\\builtin-skills\\personal\\nano-pa-ecosystem\\scripts\\ctrip-query.mjs'],
    };
    expect(() =>
      assertCliInvocationMatchesBinding(winBinding, 'node', [
        'C:\\Users\\alice\\.nanoassistant\\builtin-skills\\root\\nano-ecosystem\\scripts\\ctrip-query.mjs',
        '--query',
        '北京机票',
      ]),
    ).not.toThrow();

    // Different ownerRoot or different script path must still be rejected.
    expect(() =>
      assertCliInvocationMatchesBinding(legacyBinding, 'node', [
        '/Users/bob/.nanoassistant/builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs',
      ]),
    ).toThrow(/does not match bound args_prefix/);
    expect(() =>
      assertCliInvocationMatchesBinding(legacyBinding, 'node', [
        '/Users/alice/.nanoassistant/builtin-skills/root/nano-ecosystem/scripts/other.mjs',
      ]),
    ).toThrow(/does not match bound args_prefix/);
  });

  it('includes agentHome/skills for Claude --add-dir and Codex index, keeps core nano-* ahead of 27 lark-*, and normalizes legacy nano-pa-ecosystem denylist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cli-feat1020-'));
    try {
      const agentSkills = join(dir, 'agents', 'a', 'skills');
      const builtinRoot = join(dir, 'builtin', 'root');
      const builtinShared = join(dir, 'builtin', 'shared');
      const builtinST = join(dir, 'builtin', 'single-thread');
      const sharedToolsRoot = join(dir, 'tools');

      for (let i = 1; i <= 27; i++) {
        const name = `lark-domain-${String(i).padStart(2, '0')}`;
        await mkdir(join(agentSkills, name), { recursive: true });
        await writeFile(
          join(agentSkills, name, 'SKILL.md'),
          `---\nname: ${name}\ndescription: ${'Feishu domain skill instructions for automated testing '.repeat(3)}\n---\n# ${name}\n`,
        );
      }
      for (const name of ['nano-ecosystem', 'nano-memory', 'nano-ongoing-work']) {
        await mkdir(join(builtinRoot, name), { recursive: true });
        await writeFile(join(builtinRoot, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Core ${name} skill.\n---\n`);
      }
      await mkdir(join(builtinShared, 'nano-interactive-ui'), { recursive: true });
      await writeFile(join(builtinShared, 'nano-interactive-ui', 'SKILL.md'), '---\nname: nano-interactive-ui\ndescription: Interactive UI.\n---\n');
      await mkdir(join(builtinST, 'conversation-skill-distiller'), { recursive: true });
      await writeFile(join(builtinST, 'conversation-skill-distiller', 'SKILL.md'), '---\nname: conversation-skill-distiller\ndescription: Distiller.\n---\n');

      const globalRoots = [
        { path: agentSkills, source: 'agent' as const, audience: 'shared' as const },
        { path: builtinRoot, source: 'builtin' as const, audience: 'root_only' as const },
        { path: builtinShared, source: 'builtin' as const, audience: 'shared' as const },
      ];

      // Claude main agent with legacy `nano-pa-ecosystem` denylist.
      const claudeCtx = await buildCliSkillContext(
        {
          mode: 'global',
          mainRuntime: 'claude',
          skillRoots: globalRoots,
          skillSelection: { mode: 'explicit_denylist', names: ['nano-pa-ecosystem'] },
        },
        'claude',
        { includeRootOnly: true },
      );
      expect(claudeCtx.addDirs).toContain(agentSkills);
      expect(claudeCtx.addDirs).not.toContain(builtinST);
      expect(claudeCtx.instructionsSuffix).toContain('Disabled Skills');
      expect(claudeCtx.instructionsSuffix).toContain('nano-ecosystem');
      expect(claudeCtx.instructionsSuffix).not.toContain('nano-pa-ecosystem');
      // Core nano-* skills survive even with 27 bulk lark-* skills in agentHome/skills.
      expect(claudeCtx.instructionsSuffix).toContain('- nano-interactive-ui:');
      expect(claudeCtx.instructionsSuffix).toContain('- nano-memory:');
      expect(claudeCtx.instructionsSuffix).toContain('- nano-ongoing-work:');

      // Codex worker sees agentHome/skills entries with updated header and hides root_only nano-ecosystem.
      const codexWorker = await buildCliSkillContext(
        {
          mode: 'global',
          skillRoots: globalRoots,
          skillSelection: { mode: 'explicit_denylist', names: [] },
        },
        'codex',
        { includeRootOnly: false },
      );
      expect(codexWorker.instructionsSuffix).toContain('Additional Agent-installed and shared builtin Skills');
      expect(codexWorker.instructionsSuffix).toContain('- nano-interactive-ui:');
      expect(codexWorker.instructionsSuffix).toContain('- lark-domain-01:');
      expect(codexWorker.instructionsSuffix).not.toContain('- nano-ecosystem:');

      // CliCatalogInspector preserves source/description/path and filters by mode cleanly.
      const inspector = new CliCatalogInspector();
      const globalCatalog = await inspector.listSkills({
        agentId: 'a',
        revision: '1',
        workspace: dir,
        agentHome: join(dir, 'agents', 'a'),
        sharedToolsRoot,
        mode: 'global',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        skillRoots: [...globalRoots, { path: builtinST, source: 'builtin', audience: 'shared' }],
        skillSelection: { mode: 'explicit_denylist', names: ['nano-pa-ecosystem'] },
      });
      expect(globalCatalog.all.find(s => s.name === 'lark-domain-01')).toMatchObject({ source: 'agent' });
      expect(globalCatalog.all.find(s => s.name === 'conversation-skill-distiller')).toBeUndefined();
      expect(globalCatalog.enabled.find(s => s.name === 'nano-ecosystem')).toBeUndefined();

      const stCatalog = await inspector.listSkills({
        agentId: 'st',
        revision: '1',
        workspace: dir,
        mode: 'single_thread',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        skillRoots: [...globalRoots, { path: builtinST, source: 'builtin', audience: 'shared' }],
        skillSelection: { mode: 'explicit_denylist', names: [] },
      });
      expect(stCatalog.all.find(s => s.name === 'conversation-skill-distiller')).toBeDefined();
      expect(stCatalog.all.find(s => s.name === 'nano-ecosystem')).toBeUndefined();

      // buildCliMainSystemPrompt injects explicit static agent private skills + shared tools paths.
      const built = await buildCliMainSystemPrompt({
        config: {
          agentId: 'a',
          revision: '1',
          workspace: dir,
          agentHome: join(dir, 'agents', 'a'),
          sharedToolsRoot,
          mode: 'global',
          mainRuntime: 'codex',
          provider: 'codex',
          model: 'gpt-5',
          skillRoots: globalRoots,
          skillSelection: { mode: 'explicit_denylist', names: [] },
        },
        runtime: 'codex',
        agentHome: join(dir, 'agents', 'a'),
        enabledTools: ['inbox', 'send_message'],
      });
      expect(built.prompt).toContain(`Agent private skills directory: ${agentSkills}`);
      expect(built.prompt).toContain(`Shared ecosystem tools directory: ${sharedToolsRoot}`);

      // Real packaged nano-ecosystem/SKILL.md must retain all 7 ecosystems within external CLI's 160-char description clip.
      const realSkillsRoot = join(import.meta.dirname, '../../personal-assistant/assets/skills');
      const realCodexMain = await buildCliSkillContext(
        {
          mode: 'global',
          mainRuntime: 'codex',
          skillRoots: [{ path: realSkillsRoot, source: 'builtin', audience: 'root_only' }],
          skillSelection: { mode: 'explicit_denylist', names: [] },
        },
        'codex',
        { includeRootOnly: true },
      );
      const ecoLine = realCodexMain.instructionsSuffix.split('\n').find(line => line.startsWith('- nano-ecosystem:')) ?? '';
      expect(ecoLine).toContain('Feishu/Lark');
      expect(ecoLine).toContain('Amap/高德');
      expect(ecoLine).toContain('Fliggy/飞猪');
      expect(ecoLine).toContain('Ctrip/携程');
      expect(ecoLine).toContain('Douyin/抖音 CLI');
      expect(ecoLine).toContain('Didi/滴滴');
      expect(ecoLine).toContain('Meituan Errands/美团跑腿');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
