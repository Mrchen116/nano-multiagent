import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { Messaging } from '../src/messaging.js';
import { PersonalAgents, registerPersonalAgentRoutes } from '../src/personal-agent.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { registerConversationActions } from '../src/conversation-actions.js';
import { configurationDisplay } from '../src/agent-settings.js';
import { featureDependencies } from '@nano/product-contracts/capabilities';

function makeApp(ctx: ReturnType<typeof fixture>['ctx']) {
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) => reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }));
  registerControlRoutes(app, ctx);
  registerPersonalAgentRoutes(app, ctx);
  registerConversationActions(app, ctx);
  return app;
}

describe('computer_use feature in IM server', () => {
  it('enables computer_use by default for new PA when node supports it, and skips cleanly when node lacks it', async () => {
    for (const supportsComputer of [true, false]) {
      const f = fixture();
      const { ctx, db } = f;
      ctx.messaging = new Messaging(ctx);
      ctx.personal = new PersonalAgents(ctx);
      connectFixtureGateway(f);
      let createdCandidate: any = null;
      ctx.gateway.request = async (_node, method, payload: any) => {
        if (method === 'node.capabilities.resolve') {
          return {
            capabilities: {
              platform_default_model: 'gpt-5.4',
              tools: [
                { name: 'read', description: 'read', default_on: true },
                { name: 'send_message', description: 'send', default_on: false },
                { name: 'skill', description: 'skill', default_on: true },
                { name: 'plugin_manager', description: 'pm', default_on: true },
                { name: 'cordis_inspect_list', description: 'cl', default_on: true },
                { name: 'cordis_inspect_query', description: 'cq', default_on: true },
                { name: 'task_graph', description: 'tg', default_on: true },
                ...['schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'].map(name => ({ name, description: name, default_on: false })),
                ...(supportsComputer ? [{ name: 'computer_use', description: 'computer', default_on: false }] : []),
              ],
              skills: [
                { name: 'nano-interactive-ui', description: 'ui', default_on: true },
                { name: 'nano-plugin-development', description: 'pd', default_on: true },
                ...(supportsComputer ? [{ name: 'nano-computer-use', description: 'cu', default_on: false }] : []),
              ],
              features: featureDependencies.map(feat => ({ ...feat, label_i18n: `feature.${feat.key}.label`, help_i18n: `feature.${feat.key}.help`, available: feat.key !== 'computer_use' || supportsComputer })),
            },
          };
        }
        if (method === 'agent.config.prepare') return { ready: true };
        if (method === 'agent.create') {
          createdCandidate = payload.agent;
          return {
            status: 'applied',
            operation_id: payload.operation_id,
            candidate_fingerprint: payload.candidate_fingerprint,
            agent: { ...payload.agent, workspace_root: '/private/pa', workspace_is_default: true },
          };
        }
        return { status: 'pending' };
      };
      const app = makeApp(ctx);
      await app.ready();
      try {
        const res = await app.inject({
          method: 'POST',
          url: '/im/v1/personal-agent',
          payload: { request_key: `rk-pa-${supportsComputer}`, node_id: 'n', display_name: 'PA' },
        });
        expect(res.statusCode, res.body).toBe(201);
        expect(createdCandidate.features.computer_use).toBe(supportsComputer);
        expect(createdCandidate.tool_allowlist.includes('computer_use')).toBe(supportsComputer);
        expect(db.prepare('SELECT COUNT(*) AS n FROM personal_agent_bindings WHERE status = ?').get('active')).toEqual({ n: 1 });
      } finally {
        await app.close();
      }
    }
  });

  it('hides nano-computer-use in configurationDisplay and chat SlashPicker when computer_use feature is off, and shows it when on', async () => {
    const f = fixture();
    const { ctx, db } = f;
    (ctx as any).jwtSecret = 'test-secret';
    ctx.messaging = new Messaging(ctx);
    ctx.personal = new PersonalAgents(ctx);
    connectFixtureGateway(f);

    const caps = {
      platform_default_model: 'gpt-5.4',
      models: [{ name: 'gpt-5.4' }],
      tools: [{ name: 'read', description: 'read' }, { name: 'computer_use', description: 'computer' }],
      skills: [
        { name: 'custom-skill', description: 'custom', source_group: 'global', default_on: true },
        { name: 'nano-computer-use', description: 'computer guide', source_group: 'global', default_on: false },
      ],
      features: featureDependencies.map(feat => ({ ...feat, label_i18n: `feature.${feat.key}.label`, help_i18n: `feature.${feat.key}.help`, available: true })),
    };

    const profileOff = db.prepare('SELECT * FROM agent_profiles WHERE agent_id=?').get('a') as any;
    const displayOff = configurationDisplay(profileOff, caps, true);
    expect(displayOff.skills.map((s: any) => s.name)).not.toContain('nano-computer-use');

    // Legacy pre-feat-883 profile (no features.computer_use, has computer_use tool) infers computer_use on.
    db.prepare('UPDATE agent_profiles SET features_json=?, tool_allowlist_json=? WHERE agent_id=?').run(
      JSON.stringify({ intelligent_ui: false, plugin_management: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false }),
      JSON.stringify(['read', 'computer_use']),
      'a',
    );
    const profileLegacy = db.prepare('SELECT * FROM agent_profiles WHERE agent_id=?').get('a') as any;
    const displayLegacy = configurationDisplay(profileLegacy, caps, true);
    expect(displayLegacy.features.find((feat: any) => feat.key === 'computer_use')).toMatchObject({ key: 'computer_use', enabled: true });
    expect(displayLegacy.skills.find((s: any) => s.name === 'nano-computer-use')).toMatchObject({ name: 'nano-computer-use', enabled: true });

    db.prepare('UPDATE agent_profiles SET features_json=?, tool_allowlist_json=? WHERE agent_id=?').run(
      JSON.stringify({ computer_use: true, intelligent_ui: false, plugin_management: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false }),
      JSON.stringify(['read', 'computer_use']),
      'a',
    );
    const profileOn = db.prepare('SELECT * FROM agent_profiles WHERE agent_id=?').get('a') as any;
    const displayOn = configurationDisplay(profileOn, caps, true);
    expect(displayOn.skills.find((s: any) => s.name === 'nano-computer-use')).toMatchObject({ name: 'nano-computer-use', enabled: true });

    let slashFeatureOn = false;
    ctx.gateway.request = async (_node, method) => {
      if (method === 'agent.config.get') {
        return {
          agent: {
            features: { computer_use: slashFeatureOn },
            tool_allowlist: slashFeatureOn ? ['read', 'computer_use'] : ['read'],
            skills: [],
            skills_selection_mode: 'explicit_denylist',
            work_mode: 'single_thread',
          },
        };
      }
      if (method === 'agent.capabilities.resolve') return { capabilities: caps };
      return null;
    };
    const app = makeApp(ctx);
    await app.ready();
    try {
      const offRes = await app.inject({ method: 'GET', url: '/im/v1/conversations/chat/commands' });
      expect(offRes.statusCode, offRes.body).toBe(200);
      expect(offRes.json().items[0].skills.map((s: any) => s.name)).toEqual(['custom-skill']);

      slashFeatureOn = true;
      const onRes = await app.inject({ method: 'GET', url: '/im/v1/conversations/chat/commands' });
      expect(onRes.statusCode, onRes.body).toBe(200);
      expect(onRes.json().items[0].skills.map((s: any) => s.name)).toEqual(['custom-skill', 'nano-computer-use']);
    } finally {
      await app.close();
    }
  });
});
