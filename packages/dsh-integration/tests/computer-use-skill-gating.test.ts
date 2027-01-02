import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { changeCapability, featureDependencies } from '@nano/product-contracts/capabilities';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { allowsComputerUseSkill, ToolSelection } from '../src/capabilities.js';
import { ConfigurationScopes } from '../src/agent-config.js';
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

      // 4. Turning computer_use OFF via changeCapability (e.g., disabling it on a default-on PA) puts
      // 'nano-computer-use' into explicit_denylist, yet external CLIs must stay 0-noise (no Disabled Skills line).
      const paOff = changeCapability(
        {
          work_mode: 'global',
          personal_agent: { bindingId: 'b1' },
          features: { computer_use: true, intelligent_ui: false, plugin_management: false, task_graph: false, proactive_planning: false, dreaming: false, cron_scheduling: false, heartbeat: false },
          tool_allowlist: ['read', 'skill', 'computer_use'],
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
        { kind: 'feature', name: 'computer_use', enabled: false },
        { features: featureDependencies, tools: ['read', 'skill', 'computer_use'], skills: ['nano-computer-use'] },
      );
      expect(paOff.blocks).toEqual([]);
      expect(paOff.draft.skills).toContain('nano-computer-use');
      const paTurnedOffConfig = baseConfig(builtinRoot, workspace, {
        personal: { bindingId: 'b1', ownerId: 'o1', conversationId: 'c1', epoch: 1 },
        features: paOff.draft.features,
        toolAllowlist: paOff.draft.tool_allowlist,
        skillSelection: { mode: 'explicit_denylist', names: paOff.draft.skills ?? [] },
      });
      expect(allowsComputerUseSkill(paTurnedOffConfig)).toBe(false);
      for (const runtime of ['codex', 'claude', 'antigravity'] as const) {
        const ctx = await buildCliSkillContext(paTurnedOffConfig, runtime);
        expect(ctx.instructionsSuffix).not.toContain('nano-computer-use');
        expect(ctx.instructionsSuffix).not.toContain('Disabled Skills');
        expect(ctx.addDirs).not.toContain(join(builtinRoot, 'computer'));
      }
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
      const desktopActions = [
        'status', 'describe', 'list_apps', 'launch_app', 'list_windows', 'bind', 'snapshot', 'screenshot',
        'click', 'type', 'drag', 'scroll', 'move', 'key', 'run_steps', 'read_clipboard',
      ];
      if (process.platform === 'darwin' || process.platform === 'win32') {
        for (const desktopAction of desktopActions) {
          expect(content).toContain(`\`${desktopAction}\``);
        }
      } else {
        expect(content).toContain('Native desktop window control is not supported');
      }
      // Verify both supported desktop platforms render complete aligned desktop & browser contracts on any CI host.
      for (const platform of ['darwin', 'win32'] as const) {
        const platformRoot = join(dir, `builtin-skills-${platform}`);
        await syncBuiltinSkills(platformRoot, { platform });
        const rendered = await readFile(join(platformRoot, 'computer', 'nano-computer-use', 'SKILL.md'), 'utf8');
        for (const desktopAction of desktopActions) {
          expect(rendered).toContain(`\`${desktopAction}\``);
        }
        expect(rendered).not.toContain('run_script');
        expect(rendered).not.toContain('browser_evaluate');
        expect(rendered).not.toContain('computer_request_ref');
      }
      expect(content).toContain('/settings/nodes?pair_browser=1');
      expect(content).toContain('send_message(local_images)');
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

  it('hot-tightens only false features in restrictSelection without leaking new enables or revoking standalone computer_use tool', async () => {
    const revokeAgent = vi.fn();
    const liveConfig = baseConfig('/tmp/b', '/tmp/w', {
      features: { computer_use: true, heartbeat: false },
      toolAllowlist: ['read', 'skill', 'computer_use'],
      skillSelection: { mode: 'explicit_denylist', names: [] },
    });
    const tools = new ToolSelection({ on: () => () => {} } as any);
    const fakeScope = {
      host: { nanoComputer: { revokeAgent } },
      configurations: new Map([[liveConfig.agentId, liveConfig]]),
      agents: new Map(),
      tools,
      allConfigurations() {
        return [liveConfig];
      },
    };

    // Case 1: Close computer_use AND enable heartbeat in the same save.
    // restrictSelection must apply computer_use: false immediately, NOT leak heartbeat: true before idle, and revoke computer seats.
    await ConfigurationScopes.prototype.restrictSelection.call(
      fakeScope,
      baseConfig('/tmp/b', '/tmp/w', {
        features: { computer_use: false, heartbeat: true },
        toolAllowlist: ['read', 'skill'],
        skillSelection: { mode: 'explicit_denylist', names: ['nano-computer-use'] },
      }),
    );
    expect(liveConfig.features?.computer_use).toBe(false);
    expect(liveConfig.features?.heartbeat).toBe(false);
    expect(allowsComputerUseSkill(liveConfig)).toBe(false);
    expect(liveConfig.toolAllowlist).not.toContain('computer_use');
    expect(revokeAgent).toHaveBeenCalledTimes(1);
    expect(revokeAgent).toHaveBeenCalledWith('agent-cu');

    // Case 2: Standalone computer_use tool stays allowed while computer_use Feature is false.
    // An unrelated save must NOT falsely revoke active computer_use seats.
    revokeAgent.mockClear();
    liveConfig.features = { computer_use: false, heartbeat: false };
    liveConfig.toolAllowlist = ['read', 'skill', 'computer_use'];
    await ConfigurationScopes.prototype.restrictSelection.call(
      fakeScope,
      baseConfig('/tmp/b', '/tmp/w', {
        features: { computer_use: false, heartbeat: true },
        toolAllowlist: ['read', 'skill', 'computer_use'],
        skillSelection: { mode: 'explicit_denylist', names: ['nano-computer-use'] },
      }),
    );
    expect(revokeAgent).not.toHaveBeenCalled();
    expect(liveConfig.toolAllowlist).toContain('computer_use');
    expect(allowsComputerUseSkill(liveConfig)).toBe(false);
  });
});
