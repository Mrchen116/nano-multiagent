import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerControlRoutes } from '../src/control-routes.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';

function createControlApp(ctx: ReturnType<typeof fixture>['ctx']) {
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) =>
    reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }),
  );
  registerControlRoutes(app, ctx);
  return app;
}

describe('IM server workspace absolute path validation', () => {
  it('rejects relative, drive-relative, root-relative, and tilde workspace_root at creation before creating any operation or contacting node', async () => {
    const f = fixture();
    connectFixtureGateway(f);
    const app = createControlApp(f.ctx);
    const gatewayCommands: string[] = [];
    f.ctx.gateway.request = async (_node, command) => {
      gatewayCommands.push(command);
      if (command === 'node.capabilities.resolve') return { capabilities: { models: ['model'], skills: [] } };
      throw new Error('must not dispatch agent.create for invalid workspace path');
    };
    try {
      for (const badPath of ['C:reports', '\\reports', 'reports', './reports', '../reports', '~/reports']) {
        const res = await app.inject({
          method: 'POST',
          url: '/im/v1/nodes/n/agents',
          payload: {
            agent_id: 'bad-ws',
            display_name: 'Bad WS',
            collaboration_scope: 'team',
            workspace_root: badPath,
          },
        });
        expect(res.statusCode, `${badPath}: ${res.body}`).toBe(422);
        expect(res.json()).toMatchObject({ detail: { code: 'workspace_path_invalid' } });
      }
      expect(gatewayCommands.filter(cmd => cmd === 'agent.create')).toHaveLength(0);
      expect(f.db.prepare('SELECT count(*) n FROM agent_config_operations').get()?.n).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('forwards valid POSIX, Windows drive-letter, and Windows UNC absolute paths and propagates node workspace_path_invalid as HTTP 422', async () => {
    const f = fixture();
    connectFixtureGateway(f);
    const app = createControlApp(f.ctx);
    const forwarded: string[] = [];
    f.ctx.gateway.request = async (_node, command, payload) => {
      if (command === 'node.capabilities.resolve') return { capabilities: { models: ['model'], skills: [] } };
      if (command === 'agent.create') {
        forwarded.push(String(payload.agent.workspace_root));
        if (payload.agent.workspace_root === '/linux-path-on-windows-node') {
          return {
            status: 'rejected',
            operation_id: payload.operation_id,
            candidate_fingerprint: payload.candidate_fingerprint,
            error_code: 'workspace_path_invalid',
            message: 'Workspace path must be an absolute path on this node: /linux-path-on-windows-node',
          };
        }
        return {
          status: 'applied',
          operation_id: payload.operation_id,
          candidate_fingerprint: payload.candidate_fingerprint,
          agent: { ...payload.agent, workspace_is_default: false },
        };
      }
      return {};
    };
    try {
      const validPaths: [string, string][] = [
        ['win-drive', 'C:\\reports'],
        ['win-unc', '\\\\fileserver\\team\\reports'],
        ['posix-abs', '/srv/reports'],
      ];
      for (const [agentId, workspaceRoot] of validPaths) {
        const res = await app.inject({
          method: 'POST',
          url: '/im/v1/nodes/n/agents',
          payload: {
            agent_id: agentId,
            display_name: agentId,
            collaboration_scope: 'team',
            workspace_root: workspaceRoot,
          },
        });
        expect(res.statusCode, `${agentId}: ${res.body}`).toBe(201);
        expect(res.json()).toMatchObject({ workspace_root: workspaceRoot });
      }
      expect(forwarded).toEqual(['C:\\reports', '\\\\fileserver\\team\\reports', '/srv/reports']);

      const rejectedByNode = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/agents',
        payload: {
          agent_id: 'cross-os-mismatch',
          display_name: 'Cross OS',
          collaboration_scope: 'team',
          workspace_root: '/linux-path-on-windows-node',
        },
      });
      expect(rejectedByNode.statusCode, rejectedByNode.body).toBe(422);
      expect(rejectedByNode.json()).toMatchObject({ detail: { code: 'workspace_path_invalid' } });
    } finally {
      await app.close();
    }
  });

  it('rejects non-absolute workspace_root on approval and prompt-preview endpoints with HTTP 422', async () => {
    const f = fixture();
    connectFixtureGateway(f);
    const app = createControlApp(f.ctx);
    const calls: string[] = [];
    f.ctx.gateway.request = async (_node, command) => {
      calls.push(command);
      if (command === 'node.approval.resolve') {
        return { error_code: 'workspace_path_invalid', message: 'Platform mismatch on target node' };
      }
      return { error_code: 'workspace_path_invalid', message: 'Platform mismatch on target node' };
    };
    try {
      const badApproval = await app.inject('/im/v1/nodes/n/approval?workspace_root=C:reports');
      expect(badApproval.statusCode, badApproval.body).toBe(422);
      expect(badApproval.json()).toMatchObject({ detail: { code: 'workspace_path_invalid' } });

      const badPreview = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/prompt-preview',
        payload: {
          features: {},
          tool_ids: [],
          skill_ids: [],
          skills_selection_mode: 'explicit_denylist',
          workspace_mode: 'custom',
          workspace_root: '~/reports',
        },
      });
      expect(badPreview.statusCode, badPreview.body).toBe(422);
      expect(badPreview.json()).toMatchObject({ detail: { code: 'workspace_path_invalid' } });
      expect(calls).toHaveLength(0);

      const nodeRejectedApproval = await app.inject('/im/v1/nodes/n/approval?workspace_root=%2Freports');
      expect(nodeRejectedApproval.statusCode, nodeRejectedApproval.body).toBe(422);
      expect(nodeRejectedApproval.json()).toMatchObject({ detail: { code: 'workspace_path_invalid' } });

      const nodeRejectedPreview = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/prompt-preview',
        payload: {
          features: {},
          tool_ids: [],
          skill_ids: [],
          skills_selection_mode: 'explicit_denylist',
          workspace_mode: 'custom',
          workspace_root: '/reports',
        },
      });
      expect(nodeRejectedPreview.statusCode, nodeRejectedPreview.body).toBe(422);
      expect(nodeRejectedPreview.json()).toMatchObject({ detail: { code: 'workspace_path_invalid' } });
    } finally {
      await app.close();
    }
  });
});
