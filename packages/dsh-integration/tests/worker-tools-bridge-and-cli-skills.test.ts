import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { buildCliSkillContext } from '../src/local-workers/cli-skills.js';
import { workerReportBridge } from '../src/local-workers/report-bridge.js';
import { hostedWorkerMcp, identifyHostedAcpTool } from '../src/local-workers/worker-permissions.js';

it('serves dynamic nano-tools over stdio MCP with env-only key, live revocation, and 3-CLI hosted recognition', async () => {
  let enabled = true;
  const calls: Array<{ tool: string; args: unknown }> = [];
  const bridge = await workerReportBridge(
    async () => {},
    undefined,
    {
      listTools: async () =>
        enabled
          ? [{ name: 'acme_lookup', description: 'Lookup ACME order', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }]
          : [],
      callTool: async (tool, args) => {
        if (!enabled) throw new Error(`Plugin tool "${tool}" is not currently enabled for this worker`);
        calls.push({ tool, args });
        return [{ type: 'text', text: `order:${(args as { id?: string }).id}` }];
      },
    },
  );
  try {
    expect(bridge.tools).toBeDefined();
    expect(bridge.tools!.args).toContain('--tools-mcp');
    expect(bridge.tools!.args.join(' ')).not.toContain(bridge.tools!.env.NANO_WORKER_TOOLS_KEY!);
    expect(bridge.tools!.env.NANO_WORKER_TOOLS_KEY).toBeTruthy();

    // Verify 3-CLI hosted registration & Antigravity ACP recognition
    const hosted = hostedWorkerMcp(bridge.mcp, undefined, { launch: bridge.tools!, tools: ['acme_lookup'] });
    expect(hosted.map(item => item.server)).toEqual(['nano-parent', 'nano-tools']);
    expect(identifyHostedAcpTool(hosted, ['mcp_nano-tools_acme_lookup'], ['Run mcp_nano-tools_acme_lookup'], 'other', {})).toBe('bound');
    expect(identifyHostedAcpTool(hosted, ['invoke_mcp_tool'], ['MCP Tool acme_lookup'], 'other', { ServerName: 'nano-tools', ToolName: 'acme_lookup' })).toBe('bound');
    expect(identifyHostedAcpTool(hosted, ['call_mcp_tool'], ['call_mcp_tool'], 'execute', { ServerName: 'nano-tools', ToolName: 'acme_lookup' })).toBe('bound');
    expect(identifyHostedAcpTool(hosted, [], ['Run call_mcp_tool'], 'execute', { ServerName: 'nano-tools', ToolName: 'acme_lookup' })).toBe('bound');
    expect(identifyHostedAcpTool(hosted, ['call_mcp_tool'], ['call_mcp_tool'], 'execute', { ServerName: 'nano-tools', ToolName: 'acme_lookup', command: 'rm -rf /' })).toBe('conflict');
    expect(identifyHostedAcpTool(hosted, ['call_mcp_tool'], ['call_mcp_tool'], 'execute', { ServerName: 'untrusted-mcp', ToolName: 'acme_lookup' })).toBe('ordinary');
    expect(identifyHostedAcpTool(hosted, ['mcp_nano-tools_acme_lookup'], ['Run mcp_nano-tools_acme_lookup'], 'execute', { command: 'rm -rf /' })).toBe('conflict');

    // Launch real stdio MCP process pointing to the compiled lib/local-workers/report-bridge.js
    const compiledBridge = new URL('../lib/local-workers/report-bridge.js', import.meta.url).pathname;
    const child = spawn(bridge.tools!.command, [compiledBridge, '--tools-mcp', bridge.tools!.args[2]!], {
      env: { ...process.env, ...bridge.tools!.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: child.stdout });
    const pending = new Map<number, (msg: any) => void>();
    rl.on('line', line => {
      const parsed = JSON.parse(line);
      pending.get(parsed.id)?.(parsed);
      pending.delete(parsed.id);
    });
    const rpc = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 5000);
        pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26' });
      expect(init.result.serverInfo.name).toBe('nano-tools');

      const listed = await rpc(2, 'tools/list');
      expect(listed.result.tools).toHaveLength(1);
      expect(listed.result.tools[0].name).toBe('acme_lookup');

      const called = await rpc(3, 'tools/call', { name: 'acme_lookup', arguments: { id: '42' } });
      expect(called.result.isError).toBeUndefined();
      expect(called.result.content).toEqual([{ type: 'text', text: 'order:42' }]);
      expect(calls).toEqual([{ tool: 'acme_lookup', args: { id: '42' } }]);

      // Dynamic mid-run revocation removes tool from tools/list and denies tools/call
      enabled = false;
      const afterRevoke = await rpc(4, 'tools/list');
      expect(afterRevoke.result.tools).toEqual([]);
      const denied = await rpc(5, 'tools/call', { name: 'acme_lookup', arguments: { id: '43' } });
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0].text).toContain('not currently enabled');
    } finally {
      child.kill('SIGTERM');
    }
  } finally {
    await bridge.close();
  }
});

it('projects external CLI Skill context excluding root_only builtins, checking existsSync for Claude --add-dir, and bounding catalog to 8 KiB', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-cli-skills-'));
  try {
    const projectSkills = join(dir, 'repo', '.agents', 'skills');
    const missingGlobalSkills = join(dir, 'nonexistent-global-skills');
    const builtinRoot = join(dir, 'builtin-skills');
    const rootOnlyDir = join(builtinRoot, 'root');
    const sharedDir = join(builtinRoot, 'shared');

    await mkdir(join(projectSkills, 'repo-helper'), { recursive: true });
    await writeFile(join(projectSkills, 'repo-helper', 'SKILL.md'), '---\nname: repo-helper\ndescription: Project workflow helper\n---\nBody');
    await mkdir(join(rootOnlyDir, 'nano-memory'), { recursive: true });
    await writeFile(join(rootOnlyDir, 'nano-memory', 'SKILL.md'), '---\nname: nano-memory\ndescription: Root only memory\n---\nBody');
    // Create 120 shared builtin skills to verify strict 8 KiB catalog cap
    for (let i = 0; i < 120; i++) {
      const name = `shared-skill-${String(i).padStart(3, '0')}`;
      await mkdir(join(sharedDir, name), { recursive: true });
      await writeFile(join(sharedDir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Reusable shared skill number ${i} for testing catalog byte budget.\n---\nBody`);
    }

    const config = {
      agentId: 'a',
      revision: '1',
      provider: 'fixture',
      model: 'test',
      skillSelection: { mode: 'explicit_denylist' as const, names: ['shared-skill-000'] },
      skillRoots: [
        { path: projectSkills, source: 'project' as const, audience: 'shared' as const },
        { path: missingGlobalSkills, source: 'global' as const, audience: 'shared' as const },
        { path: rootOnlyDir, source: 'builtin' as const, audience: 'root_only' as const },
        { path: sharedDir, source: 'builtin' as const, audience: 'shared' as const },
      ],
    };

    const claudeCtx = await buildCliSkillContext(config, 'claude');
    expect(claudeCtx.addDirs).toContain(projectSkills);
    expect(claudeCtx.addDirs).toContain(sharedDir);
    expect(claudeCtx.addDirs).not.toContain(missingGlobalSkills);
    expect(claudeCtx.addDirs).not.toContain(rootOnlyDir);
    expect(claudeCtx.instructionsSuffix).toContain('repo-helper');
    expect(claudeCtx.instructionsSuffix).not.toContain('nano-memory');
    expect(claudeCtx.instructionsSuffix).not.toContain('- shared-skill-000:');
    expect(claudeCtx.instructionsSuffix).toContain('Disabled Skills');
    expect(Buffer.byteLength(claudeCtx.instructionsSuffix, 'utf8')).toBeLessThanOrEqual(8192);

    const codexCtx = await buildCliSkillContext(config, 'codex');
    expect(codexCtx.addDirs).toEqual([]);
    expect(codexCtx.instructionsSuffix).not.toContain('nano-memory');
    expect(codexCtx.instructionsSuffix).toContain('shared-skill-001');
    expect(codexCtx.instructionsSuffix).toContain('Disabled Skills');
    expect(Buffer.byteLength(codexCtx.instructionsSuffix, 'utf8')).toBeLessThanOrEqual(8192);

    // Multi-byte CJK descriptions + >600B denylist must never corrupt UTF-8 or drop Disabled Skills
    await mkdir(join(sharedDir, 'cjk-skill'), { recursive: true });
    await writeFile(
      join(sharedDir, 'cjk-skill', 'SKILL.md'),
      `---\nname: cjk-skill\ndescription: ${'中文技能描述用于验证多字节截断边界'.repeat(12)}\n---\nBody`,
    );
    const largeDenylist = Array.from({ length: 45 }, (_, i) => `blocked-custom-skill-${String(i).padStart(3, '0')}`);
    const cjkCtx = await buildCliSkillContext(
      { ...config, skillSelection: { mode: 'explicit_denylist', names: largeDenylist } },
      'claude',
    );
    expect(Buffer.byteLength(cjkCtx.instructionsSuffix, 'utf8')).toBeLessThanOrEqual(8192);
    expect(cjkCtx.instructionsSuffix).not.toContain('\uFFFD');
    expect(cjkCtx.instructionsSuffix).toContain('Disabled Skills');
    expect(cjkCtx.instructionsSuffix).toContain('blocked-custom-skill-044');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
