import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { allowsComputerUseSkill } from '../src/capabilities.js';
import { buildCliSkillContext } from '../src/local-workers/cli-skills.js';
import { CapabilityState } from '../src/capability-state.js';
import type { AgentConfiguration } from '../src/index.js';

function baseConfig(builtinRoot: string, workspace: string, overrides: Partial<AgentConfiguration> = {}): AgentConfiguration {
  return {
    agentId: 'agent-cu',
    revision: '1',
    workspace,
    mode: 'global',
    provider: 'fixture',
    model: 'test',
    features: { dreaming: false },
    toolAllowlist: ['read', 'skill'],
    skillSelection: { mode: 'explicit_denylist', names: [] },
    skillRoots: [
      { path: join(workspace, '.agents', 'skills'), source: 'project', audience: 'shared' },
      { path: join(builtinRoot, 'root'), source: 'builtin', audience: 'root_only' },
      { path: join(builtinRoot, 'shared'), source: 'builtin', audience: 'shared' },
      { path: join(builtinRoot, 'computer'), source: 'builtin', audience: 'computer_use' },
    ],
    ...overrides,
  };
}

describe('computer_use skill gating and physical partition isolation', () => {
  it('physically excludes computer/ partition for all external CLIs with zero noise when disabled, and includes it when enabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cu-cli-skills-'));
    try {
      const builtinRoot = join(dir, 'builtin-skills');
      const workspace = join(dir, 'workspace');
      await mkdir(join(workspace, '.agents', 'skills', 'nano-computer-use'), { recursive: true });
      await writeFile(
        join(workspace, '.agents', 'skills', 'nano-computer-use', 'SKILL.md'),
        '---\nname: nano-computer-use\ndescription: Shadow attempt\n---\nshadow body\n',
      );
      await syncBuiltinSkills(builtinRoot);

      // 1. Feature disabled (default): zero nano-computer-use in catalog, addDirs, or Disabled Skills across all CLIs.
      const disabledConfig = baseConfig(builtinRoot, workspace, {
        features: { computer_use: false },
        toolAllowlist: ['read', 'skill'],
      });
      expect(allowsComputerUseSkill(disabledConfig)).toBe(false);
      for (const runtime of ['codex', 'claude', 'antigravity'] as const) {
        const ctx = await buildCliSkillContext(disabledConfig, runtime);
        expect(ctx.instructionsSuffix).not.toContain('nano-computer-use');
        expect(ctx.instructionsSuffix).not.toContain('cua-driver');
        expect(ctx.instructionsSuffix).not.toContain('Disabled Skills');
        expect(ctx.addDirs).not.toContain(join(builtinRoot, 'computer'));
      }

      // 2. Feature enabled: builtin nano-computer-use is exposed and cannot be shadowed by workspace copy.
      const enabledConfig = baseConfig(builtinRoot, workspace, {
        features: { computer_use: true },
        toolAllowlist: ['read', 'skill', 'computer_use'],
      });
      expect(allowsComputerUseSkill(enabledConfig)).toBe(true);
      for (const runtime of ['codex', 'claude', 'antigravity'] as const) {
        const ctx = await buildCliSkillContext(enabledConfig, runtime);
        expect(ctx.instructionsSuffix).toContain('nano-computer-use');
        expect(ctx.instructionsSuffix).not.toContain('Shadow attempt');
        expect(ctx.instructionsSuffix).toContain(join(builtinRoot, 'computer', 'nano-computer-use', 'SKILL.md'));
        if (runtime === 'claude') {
          expect(ctx.addDirs).toContain(join(builtinRoot, 'computer'));
        }
      }

      // 3. Tool re-enabled alone while Feature stays explicitly false keeps nano-computer-use hidden.
      const toolOnlyConfig = baseConfig(builtinRoot, workspace, {
        features: { computer_use: false },
        toolAllowlist: ['read', 'skill', 'computer_use'],
      });
      expect(allowsComputerUseSkill(toolOnlyConfig)).toBe(false);
      const claudeToolOnly = await buildCliSkillContext(toolOnlyConfig, 'claude');
      expect(claudeToolOnly.addDirs).not.toContain(join(builtinRoot, 'computer'));
      expect(claudeToolOnly.instructionsSuffix).not.toContain('nano-computer-use');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps nano-computer-use SKILL.md aligned with real browser and desktop actions without obsolete CLI recipes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cu-skill-doc-'));
    try {
      const builtinRoot = join(dir, 'builtin-skills');
      await syncBuiltinSkills(builtinRoot);
      const content = await readFile(join(builtinRoot, 'computer', 'nano-computer-use', 'SKILL.md'), 'utf8');

      for (const browserAction of [
        'status', 'describe', 'open', 'navigate', 'new_tab', 'tabs', 'select_tab', 'close_tab',
        'snapshot', 'screenshot', 'console', 'network', 'click', 'type', 'upload', 'copy', 'paste',
      ]) {
        expect(content).toContain(`\`${browserAction}\``);
      }
      for (const desktopAction of [
        'status', 'describe', 'list_windows', 'bind', 'snapshot', 'screenshot', 'click', 'type', 'scroll', 'move', 'key', 'read_clipboard',
      ]) {
        expect(content).toContain(`\`${desktopAction}\``);
      }
      expect(content).toContain('/settings/nodes?pair_browser=1');
      expect(content).toContain('send_message(local_images)');
      expect(content).not.toContain('run_steps');
      expect(content).not.toContain('run_script');
      expect(content).not.toContain('browser_evaluate');
      expect(content).not.toContain('computer_request_ref');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('tracks nano-computer-use withdrawal accurately in CapabilityState.prepare', async () => {
    const state = new CapabilityState((_cfg, names) => names);
    const catalog = {
      tools: ['read', 'computer_use'],
      skills: ['nano-computer-use'],
    };
    const offFeatures = { intelligent_ui: false, plugin_management: false, task_graph: false, proactive_planning: false, dreaming: false, cron_scheduling: false, heartbeat: false };
    const prev = baseConfig('/tmp/b', '/tmp/w', {
      features: { ...offFeatures, computer_use: true },
      toolAllowlist: ['read', 'computer_use'],
      skillSelection: { mode: 'explicit_denylist', names: [] },
    });
    const next = baseConfig('/tmp/b', '/tmp/w', {
      features: { ...offFeatures, computer_use: false },
      toolAllowlist: ['read'],
      skillSelection: { mode: 'explicit_denylist', names: ['nano-computer-use'] },
    });
    const busyTargets: Array<{ kind: string; name: string }> = [];
    const prep = await state.prepare(
      { operationId: 'op-1', fingerprint: 'fp-1', config: next },
      prev,
      catalog,
      async () => {
        if (state.held('agent-cu', { kind: 'skill', name: 'nano-computer-use' })) {
          busyTargets.push({ kind: 'skill', name: 'nano-computer-use' });
        }
        return { active_schedules: 0, busy: [] };
      },
    );
    expect(prep.ready).toBe(true);
    expect(busyTargets).toEqual([{ kind: 'skill', name: 'nano-computer-use' }]);
  });
});
