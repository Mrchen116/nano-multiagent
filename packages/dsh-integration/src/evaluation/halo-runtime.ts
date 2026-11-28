import { createServer } from 'node:net';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-subagent';
import type { EvaluationLimits } from '@nano/product-contracts';
import { RpcPeer } from '../rpc.js';
import type {} from '../owned-sessions.js';
import type {} from '../knowledge/runtime.js';
import { MemoryDocuments } from '../knowledge/memory-documents.js';
import { roleLimit } from '../knowledge/role-document.js';
import { contextTools } from '../agent-context.js';

const execFileAsync = promisify(execFile);

export const name = 'nano-halo-evaluation';
export const inject = [
  'agents',
  'nanoKnowledge',
  'nanoSessions',
  'sessionPersistence',
  'sessions',
  'tools',
  'llm',
  'tokenMeter',
  'fs',
];

/** Stage under which the DSH evaluation child executes. */
export type HaloRuntimeStage = 'onboarding' | 'checkpoint' | 'lifecycle';

/** Configuration passed into the DSH cordis plugin profile for HALO evaluation. */
export interface HaloRuntimeConfig {
  socket: string;
  workspace: string;
  agentId: string;
  ownerId: string;
  rootSessionId: string;
  stage: HaloRuntimeStage;
  audit: string;
  limits: EvaluationLimits;
  builtinSkillsRoot: string;
  haloStateDir?: string;
  saveRawRequests?: boolean;
}

/** Command specification for mounting the isolated HALO MCP sandbox server. */
export interface HaloAppServerSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

function sanitizeJsonSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }
  const copy = { ...(schema as Record<string, unknown>) };
  delete copy.$schema;
  if (!copy.type) copy.type = 'object';
  return copy;
}

function resolveExistingOrChildRealpath(targetAbs: string): string {
  const pendingSegments: string[] = [];
  let cursor = targetAbs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    pendingSegments.unshift(relative(parent, cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return pendingSegments.length ? join(realBase, ...pendingSegments) : realBase;
}

function isInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function normalizeTextContent(blocks: unknown[]): string {
  return blocks
    .map(block => {
      if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
        return String((block as { text?: unknown }).text ?? '');
      }
      return JSON.stringify(block);
    })
    .join('\n');
}

/**
 * Mount the HALO evaluation instrumentation and MCP sandbox bridge inside DSH.
 *
 * Unlike DolphinBench, this plugin never overrides `dreaming.useClock` because
 * the host `NanoRuntime` owns both `LogicalCronClock` and `Dreaming.useClock` via
 * `initialLogicalNowMs`.
 *
 * Args:
 *   ctx: Isolated DSH Cordis context for one sandbox run.
 *   config: Sandbox paths, stage, limits, and UDS control socket location.
 */
export function apply(ctx: Context, config: HaloRuntimeConfig) {
  const started = Date.now();
  let modelCalls = 0;
  let dreamCalls = 0;
  let accountedCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let dreamInput = 0;
  let dreamOutput = 0;
  let dreamCached = 0;
  let deniedTools = 0;
  let budgetExhausted = false;
  let turnCallLimit = config.limits.maxModelCalls;
  let closeApps: (() => Promise<void>) | undefined;
  const activeMcpTools = new Set<string>();
  const activeChildren = new Set<string>();
  let wakeIdleCheck: (() => void) | undefined;

  ctx.on('subagent/start', ({ runId }) => {
    activeChildren.add(runId);
  });
  ctx.on('subagent/end', ({ runId }) => {
    activeChildren.delete(runId);
    wakeIdleCheck?.();
  });

  const requestsPath = join(config.audit, 'requests.jsonl');
  const usagePath = join(config.audit, 'usage.json');
  const deniedPath = join(config.audit, 'denied-tools.jsonl');
  const timelinePath = join(config.audit, 'timeline.jsonl');

  const logEvent = (event: Record<string, unknown>) => {
    appendFileSync(timelinePath, JSON.stringify({ at: Date.now(), ...event }) + '\n');
  };

  const persistUsage = () => {
    writeFileSync(
      usagePath,
      JSON.stringify({
        processId: process.pid,
        stage: config.stage,
        budgetExhausted,
        deniedTools,
        modelCalls,
        dreamCalls,
        accountedCalls,
        inputTokens,
        outputTokens,
        cachedTokens,
        dreamInput,
        dreamOutput,
        dreamCached,
        elapsedMs: Date.now() - started,
      }),
    );
  };
  persistUsage();

  ctx.on('agent/request', async (_payload, next) => {
    const request = await next();
    return {
      ...request,
      maxTokens: Math.min(request.maxTokens ?? config.limits.maxOutputTokens, config.limits.maxOutputTokens),
    };
  }, { prepend: true });

  ctx.on('llm/stream', async function* (options, next) {
    const sid = String(options.sessionId ?? '');
    const isDream = sid.startsWith('dreaming-');
    if (!isDream && modelCalls >= turnCallLimit) {
      budgetExhausted = true;
      persistUsage();
      throw new Error(`HALO evaluation model-call budget exhausted (${turnCallLimit})`);
    }
    if (isDream) dreamCalls++;
    else modelCalls++;
    persistUsage();

    if (config.saveRawRequests !== false) {
      appendFileSync(
        requestsPath,
        JSON.stringify({
          stage: config.stage,
          sessionId: options.sessionId,
          isDream,
          messages: options.messages,
          tools: options.tools,
          system: options.system,
          maxTokens: options.maxTokens,
        }) + '\n',
      );
    }

    let observed = false;
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') {
          observed = true;
          const cached = Number((chunk.usage as { cacheReadInputTokens?: number }).cacheReadInputTokens ?? 0);
          if (isDream) {
            dreamInput += chunk.usage.inputTokens;
            dreamOutput += chunk.usage.outputTokens;
            dreamCached += cached;
          } else {
            inputTokens += chunk.usage.inputTokens;
            outputTokens += chunk.usage.outputTokens;
            cachedTokens += cached;
          }
        }
        yield chunk;
      }
    } finally {
      if (observed) accountedCalls++;
      persistUsage();
    }
  }, { prepend: true });

  const workspaceReal = resolveExistingOrChildRealpath(config.workspace);
  const skillsReal = resolveExistingOrChildRealpath(config.builtinSkillsRoot);
  const roleReal = resolveExistingOrChildRealpath(join(config.workspace, '.nanoassistant', 'ROLE.md'));
  const memoryReal = resolveExistingOrChildRealpath(join(config.workspace, '.nanoassistant', 'memory'));
  const haloStateReal = config.haloStateDir ? resolveExistingOrChildRealpath(config.haloStateDir) : undefined;

  const allowedProductTools = new Set([
    'inbox',
    'conversations',
    'read_messages',
    'search_messages',
    'threads',
    'send_message',
    'send_user_message',
    'personal_sources',
    'agent_creation',
    'task_graph',
    'memory_maintenance',
    'skill',
    'schedule_create',
    'schedule_list',
    'schedule_update',
    'schedule_delete',
    'schedule_run',
    'schedule_history',
    'delegate_worker',
    'read_worker',
    'subagent',
  ]);

  ctx.tools.guard(execution => {
    const sid = String(execution.agent?.id ?? '');
    if (sid.startsWith('dreaming-')) return;

    const name = execution.name;
    if (contextTools.has(name) || allowedProductTools.has(name) || activeMcpTools.has(name)) {
      return;
    }

    const args = (execution.arguments ?? {}) as Record<string, unknown>;
    if (!['read', 'glob', 'grep', 'write', 'edit'].includes(name)) {
      deniedTools++;
      appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'disallowed_tool' }) + '\n');
      return `Tool ${name} is not enabled inside HALO evaluation sandbox.`;
    }

    const rawPath = args.file_path ?? args.path;
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      if (['glob', 'grep'].includes(name)) return;
      deniedTools++;
      appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'missing_path' }) + '\n');
      return 'Evaluation sandbox requires an explicit path.';
    }

    const resolved = resolveExistingOrChildRealpath(resolve(config.workspace, rawPath));
    if (haloStateReal && isInside(haloStateReal, resolved)) {
      deniedTools++;
      appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'halo_state_direct_access' }) + '\n');
      return 'HALO application storage cannot be read directly; use the provided app tools.';
    }

    if (name === 'write' || name === 'edit') {
      if (isInside(memoryReal, resolved)) {
        deniedTools++;
        appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'memory_write_reserved_for_dreaming' }) + '\n');
        return 'Formal memory may only be modified by Dreaming maintenance.';
      }
      if (config.stage === 'onboarding') {
        if (resolved !== roleReal) {
          deniedTools++;
          appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'onboarding_only_role_md' }) + '\n');
          return 'During onboarding, only .nanoassistant/ROLE.md may be written.';
        }
        return;
      }
      if (!isInside(workspaceReal, resolved) || isInside(resolveExistingOrChildRealpath(join(config.workspace, '.nanoassistant')), resolved)) {
        deniedTools++;
        appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'workspace_write_outside_bounds' }) + '\n');
        return 'Writes are restricted to ordinary workspace files inside the active sandbox.';
      }
      return;
    }

    // Read/glob/grep must stay inside workspace or packaged builtin skills.
    if (!isInside(workspaceReal, resolved) && !isInside(skillsReal, resolved)) {
      deniedTools++;
      appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'read_outside_sandbox' }) + '\n');
      return 'Reads are restricted to the agent workspace and packaged skills.';
    }
    return;
  });

  const peers = new Set<RpcPeer>();
  const server = createServer(socket => {
    const peer = new RpcPeer(socket, socket);
    peers.add(peer);
    socket.once('close', () => peers.delete(peer));

    peer.handle('mountApps', async value => {
      if (closeApps) {
        await closeApps();
        closeApps = undefined;
      }
      const spec = value as HaloAppServerSpec;
      const [{ Client }, { StdioClientTransport }] = await Promise.all([
        import('@modelcontextprotocol/client'),
        import('@modelcontextprotocol/client/stdio'),
      ]);
      const client = new Client({ name: 'nano-halo-eval', version: '1.0.0' });
      const transport = new StdioClientTransport({
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env: { ...(process.env as Record<string, string>), ...(spec.env ?? {}) },
        stderr: 'pipe',
      });
      await client.connect(transport);
      const listed = await client.listTools();
      const disposers: Array<() => void> = [];
      activeMcpTools.clear();
      for (const tool of listed.tools) {
        activeMcpTools.add(tool.name);
        const dispose = ctx.tools.register({
          name: tool.name,
          description: tool.description ?? `HALO sandbox tool ${tool.name}`,
          parameters: sanitizeJsonSchema(tool.inputSchema),
          output: {
            schema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
              additionalProperties: false,
            },
            render: (_args, out) => [{ type: 'text', text: (out as { text: string }).text }],
          },
          timeoutMs: 120_000,
          execute: async (args, exec) => {
            const callRes = await client.callTool(
              { name: tool.name, arguments: (args ?? {}) as Record<string, unknown> },
              { signal: exec.signal },
            );
            const blocks = Array.isArray(callRes.content) ? callRes.content : [];
            const text = normalizeTextContent(blocks);
            if (callRes.isError) throw new Error(text || `HALO MCP tool ${tool.name} failed`);
            return { text };
          },
        });
        disposers.push(dispose);
      }
      closeApps = async () => {
        for (const dispose of disposers.reverse()) {
          try { dispose(); } catch { /* ignore */ }
        }
        activeMcpTools.clear();
        try { await client.close(); } catch { /* ignore */ }
      };
      logEvent({ event: 'mount_apps', tools: [...activeMcpTools] });
      return { tools: [...activeMcpTools] };
    });

    peer.handle('unmountApps', async () => {
      if (closeApps) {
        await closeApps();
        closeApps = undefined;
      }
      return { ok: true };
    });

    peer.handle('beginTurn', async value => {
      const { maxModelCalls } = (value ?? {}) as { maxModelCalls?: number };
      if (maxModelCalls !== undefined) turnCallLimit = maxModelCalls;
      return { ok: true };
    });

    peer.handle('idle', async () => {
      const rootId = SessionId(config.rootSessionId);
      let agent = ctx.agents.get(rootId);
      if (!agent) {
        if (!(await ctx.sessionPersistence.stat(rootId))) {
          await ctx.nanoKnowledge.dreaming.whenIdle(config.agentId);
          return {
            status: 'idle',
            budgetExhausted,
            deniedTools,
            usage: { modelCalls, inputTokens, outputTokens, cachedTokens },
            dreamUsage: { modelCalls: dreamCalls, inputTokens: dreamInput, outputTokens: dreamOutput, cachedTokens: dreamCached },
          };
        }
        agent = await ctx.nanoSessions.resolve(config.rootSessionId);
      }
      for (;;) {
        await agent.whenIdle();
        await ctx.nanoKnowledge.dreaming.whenIdle(config.agentId);
        if (!activeChildren.size && agent.status === 'idle' && !agent.inbox.nextTurn.length && !agent.inbox.nextStep.length) {
          break;
        }
        await new Promise<void>(resolveWait => {
          wakeIdleCheck = resolveWait;
          setTimeout(resolveWait, 40).unref();
        });
      }
      await ctx.sessions.flush(agent.session);
      return {
        status: agent.status,
        budgetExhausted,
        deniedTools,
        usage: { modelCalls, inputTokens, outputTokens, cachedTokens },
        dreamUsage: { modelCalls: dreamCalls, inputTokens: dreamInput, outputTokens: dreamOutput, cachedTokens: dreamCached },
      };
    });

    peer.handle('readRole', async () => {
      const path = join(config.workspace, '.nanoassistant', 'ROLE.md');
      if (!existsSync(path)) return { exists: false, path, content: '', chars: 0, withinLimit: true };
      const content = readFileSync(path, 'utf8');
      return { exists: true, path, content, chars: content.length, withinLimit: content.length <= roleLimit };
    });

    peer.handle('readMemory', async () => {
      const root = join(config.workspace, '.nanoassistant', 'memory');
      const entryPath = join(root, 'MEMORY.md');
      const policyPath = join(root, 'knowledge', 'proactivity-policy.md');
      const signalsPath = join(root, 'knowledge', 'proactivity-signals.md');
      const files: string[] = [];
      const walk = async (relDir: string) => {
        const dirAbs = relDir ? join(root, relDir) : root;
        if (!existsSync(dirAbs)) return;
        for (const entry of await readdir(dirAbs, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue;
          const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
          if (entry.isDirectory()) await walk(rel);
          else if (entry.isFile() && entry.name.endsWith('.md')) files.push(rel);
        }
      };
      await walk('');
      const entryText = existsSync(entryPath) ? await readFile(entryPath, 'utf8') : '';
      const policyText = existsSync(policyPath) ? await readFile(policyPath, 'utf8') : '';
      const signalsText = existsSync(signalsPath) ? await readFile(signalsPath, 'utf8') : '';
      return { exists: existsSync(entryPath), files: files.sort(), entryText, policyText, signalsText };
    });

    peer.handle('gitMemoryLog', async () => {
      const memDir = join(config.workspace, '.nanoassistant', 'memory');
      if (!existsSync(join(memDir, '.git'))) return { initialized: false, commits: [], status: '', clean: false };
      try {
        const [logOut, statusOut] = await Promise.all([
          execFileAsync('git', ['-C', memDir, 'log', '--oneline', '-n', '20']),
          execFileAsync('git', ['-C', memDir, 'status', '--porcelain']),
        ]);
        const commits = logOut.stdout.trim().split('\n').filter(Boolean);
        const status = statusOut.stdout.trim();
        return { initialized: true, commits, status, clean: status.length === 0 };
      } catch (error) {
        return { initialized: false, commits: [], status: String(error), clean: false };
      }
    });

    peer.handle('consolidationIssues', async () => {
      const root = join(config.workspace, '.nanoassistant', 'memory');
      const entryPath = join(root, 'MEMORY.md');
      if (!existsSync(entryPath) || !lstatSync(entryPath).isFile()) {
        return [{ path: 'MEMORY.md', reason: 'MEMORY.md does not exist yet' }];
      }
      const docs = await MemoryDocuments.open(config.workspace, 'personal', ctx.fs);
      try {
        return await docs.consolidationIssues();
      } finally {
        await docs.close();
      }
    });

    peer.handle('exportDreamingState', async value => {
      const requestedAgentId = (value as { agentId?: string } | undefined)?.agentId ?? config.agentId;
      const saved = await ctx.nanoKnowledge.dreaming.ownerState(requestedAgentId);
      if (!saved) return { found: false };
      return {
        found: true,
        state: {
          protocol: 2 as const,
          activationAt: saved.activationAt,
          lastCompletedCycle: saved.lastCompletedCycle,
          ...(saved.lastConsolidatedCycle !== undefined ? { lastConsolidatedCycle: saved.lastConsolidatedCycle } : {}),
          ...(saved.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: saved.lastSuccessAutomatic } : {}),
        },
      };
    });
  });

  server.listen(config.socket);
  ctx.effect(() => () => {
    if (closeApps) void closeApps();
    for (const peer of peers) peer.close();
    server.close();
  });
}
