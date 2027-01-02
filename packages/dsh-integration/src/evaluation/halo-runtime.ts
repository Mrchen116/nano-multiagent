import { Session } from '@deepseek-ai/dsh-session-store';
import { ArraySessionData } from '@deepseek-ai/dsh-session-data';
import { evaluationApps } from './mcp-apps.js';
import {
  capEvaluationOutput,
  hideEvaluationSandboxTools,
  listenForEvaluationControl,
  SANDBOX_HIDDEN_INFRA_TOOLS,
} from './control.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Context } from '@deepseek-ai/cordis';
import { checkSessionLog, SessionId, SessionSeq, snapshotSessionEvent, type SessionEvent } from '@deepseek-ai/dsh-session';
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence';
import { CompactionId, compactCheckpointSource } from '@deepseek-ai/dsh-compaction';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-subagent';
import type { EvaluationLimits } from '@nano/product-contracts';
import type {} from '../owned-sessions.js';
import type {} from '../knowledge/runtime.js';
import { MemoryDocuments } from '../knowledge/memory-documents.js';
import { roleLimit, sameCanonicalPath } from '../knowledge/role-document.js';
import { contextTools } from '../agent-context.js';

const execFileAsync = promisify(execFile);

async function openWriter(ctx: Context, id: string) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try { return await ctx.sessionPersistence.open(SessionId(id), 'write'); }
    catch (error) {
      if (!(error instanceof SessionAlreadyOwnedError) || Date.now() >= deadline) throw error;
      await new Promise(resolveWait => setTimeout(resolveWait, 25));
    }
  }
}

export const name = 'nano-halo-evaluation';
export const inject = [
  'agents',
  'nanoKnowledge',
  'nanoSessions',
  'sessionData', 'sessionPersistence',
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
  disableScheduleTools?: boolean;
  /** Opt-in allowance for `computer_use` inside the evaluation sandbox guard (default false). */
  enableComputerUse?: boolean;
  /** Opt-in allowance for `bash` inside the evaluation sandbox guard (default false). */
  enableBash?: boolean;
}

export type { EvaluationAppServer as HaloAppServerSpec } from './mcp-apps.js';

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
 *   config: Sandbox paths, stage, limits, and local control endpoint location.
 */
export function apply(ctx: Context, config: HaloRuntimeConfig) {
  const started = Date.now();
  let modelCalls = 0;
  let turnModelCalls = 0;
  let usePerTurnBudget = false;
  let dreamCalls = 0;
  let approvalCalls = 0;
  let accountedCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let dreamInput = 0;
  let dreamOutput = 0;
  let dreamCached = 0;
  let approvalInput = 0;
  let approvalOutput = 0;
  let approvalCached = 0;
  let deniedTools = 0;
  let budgetExhausted = false;
  let turnCallLimit = config.limits.maxModelCalls;
  const insideApprovalStream = new AsyncLocalStorage<boolean>();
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
  const apps = evaluationApps(ctx, {
    clientName: 'nano-halo-eval', transport: spec => ({ cwd: spec.cwd, stderr: 'pipe' }),
    description: name => `HALO sandbox tool ${name}`, failure: name => `HALO MCP tool ${name} failed`,
    renderContent: normalizeTextContent,
    mounted: tools => logEvent({ event: 'mount_apps', tools }),
  });

  const persistUsage = () => {
    writeFileSync(
      usagePath,
      JSON.stringify({
        processId: process.pid,
        stage: config.stage,
        budgetExhausted,
        deniedTools,
        modelCalls,
        turnModelCalls,
        dreamCalls,
        approvalCalls,
        accountedCalls,
        inputTokens,
        outputTokens,
        cachedTokens,
        dreamInput,
        dreamOutput,
        dreamCached,
        approvalInput,
        approvalOutput,
        approvalCached,
        elapsedMs: Date.now() - started,
      }),
    );
  };
  persistUsage();

  ctx.on('agent/request', async (_payload, next) =>
    capEvaluationOutput(await next(), config), { prepend: true });

  hideEvaluationSandboxTools(ctx, SANDBOX_HIDDEN_INFRA_TOOLS, {
    shouldHide: agent => !String(agent.id).startsWith('dreaming-'),
  });

  ctx.on('llm/stream', async function* (options, next) {
    if (insideApprovalStream.getStore()) {
      yield* next();
      return;
    }
    const sid = String(options.sessionId ?? '');
    const isDream = sid.startsWith('dreaming-');
    // Only standalone CC classifiers (empty sessionId) and Codex ReviewSessions (nano-codex-*)
    // are approval calls; delegated workers/subagents remain governed by turnCallLimit.
    const isApproval = !isDream && (!sid || sid.startsWith('nano-codex-'));
    const activeBudgetCalls = usePerTurnBudget ? turnModelCalls : modelCalls;
    if (!isDream && !isApproval && activeBudgetCalls >= turnCallLimit) {
      budgetExhausted = true;
      persistUsage();
      throw new Error(`HALO evaluation model-call budget exhausted (${turnCallLimit})`);
    }
    if (isDream) dreamCalls++;
    else if (isApproval) approvalCalls++;
    else {
      modelCalls++;
      turnModelCalls++;
    }
    persistUsage();

    if (config.saveRawRequests !== false) {
      appendFileSync(
        requestsPath,
        JSON.stringify({
          stage: config.stage,
          sessionId: options.sessionId,
          isDream,
          isApproval,
          messages: options.messages,
          tools: options.tools,
          system: options.system,
          maxTokens: options.maxTokens,
        }) + '\n',
      );
    }

    let observed = false;
    try {
      const stream = isApproval ? insideApprovalStream.run(true, () => next()) : next();
      const iter = stream[Symbol.asyncIterator]();
      for (;;) {
        const step = isApproval ? await insideApprovalStream.run(true, () => iter.next()) : await iter.next();
        if (step.done) break;
        const chunk = step.value;
        if (chunk.type === 'usage') {
          observed = true;
          const cached = Number((chunk.usage as { cacheReadInputTokens?: number }).cacheReadInputTokens ?? 0);
          if (isDream) {
            dreamInput += chunk.usage.inputTokens;
            dreamOutput += chunk.usage.outputTokens;
            dreamCached += cached;
          } else if (isApproval) {
            approvalInput += chunk.usage.inputTokens;
            approvalOutput += chunk.usage.outputTokens;
            approvalCached += cached;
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
    'events',
    'conversations',
    'read_messages',
    'search_messages',
    'threads',
    'send_message',
    'send_user_message',
    'personal_sources',
    'crewden',
    'agent_creation',
    'agent_management',
    'node_management',
    'task_graph',
    'memory_maintenance',
    'skill',
    ...(config.disableScheduleTools ? [] : [
      'schedule_create',
      'schedule_list',
      'schedule_view',
      'schedule_edit',
    ]),
    'delegate_worker',
    'read_worker',
    'subagent',
    ...(config.enableComputerUse ? ['computer_use'] : []),
    ...(config.enableBash ? ['bash'] : []),
  ]);

  ctx.tools.guard(execution => {
    const sid = String(execution.agent?.id ?? '');
    if (sid.startsWith('dreaming-')) return;

    const name = execution.name;
    if (contextTools.has(name) || allowedProductTools.has(name) || apps.names.has(name)) {
      return;
    }

    const args = (execution.arguments ?? {}) as Record<string, unknown>;
    if (!['read', 'glob', 'grep', 'write', 'edit'].includes(name)) {
      deniedTools++;
      appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'disallowed_tool' }) + '\n');
      return `Tool ${name} is not enabled inside HALO evaluation sandbox.`;
    }

    const rawPath = args.file_path ?? args.path;
    const isSearchTool = name === 'glob' || name === 'grep';
    if (name === 'glob' && typeof args.pattern === 'string') {
      const pattern = args.pattern;
      if (isAbsolute(pattern) || /^[A-Za-z]:[\\/]/.test(pattern) || pattern.split(/[\\/]/).includes('..')) {
        deniedTools++;
        appendFileSync(deniedPath, JSON.stringify({ name, args, reason: 'glob_pattern_outside_sandbox' }) + '\n');
        return 'Glob pattern must stay inside the selected sandbox root.';
      }
    }
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      if (isSearchTool) return;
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
        if (!sameCanonicalPath(resolved, roleReal)) {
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

  return listenForEvaluationControl(ctx, config.socket, peer => {
    apps.bind(peer);

    peer.handle('beginTurn', async value => {
      const { maxModelCalls, resetTurn } = (value ?? {}) as { maxModelCalls?: number; resetTurn?: boolean };
      if (resetTurn) {
        usePerTurnBudget = true;
        turnModelCalls = 0;
        budgetExhausted = false;
      }
      if (maxModelCalls !== undefined) turnCallLimit = maxModelCalls;
      return { ok: true };
    });

    peer.handle('rolloverWindow', async value => {
      const { timestamp, windowIndex, summaryText } = value as {
        timestamp: number;
        windowIndex: number;
        summaryText?: string;
      };
      const live = ctx.sessions.get(SessionId(config.rootSessionId));
      if (live) {
        const parent = await ctx.nanoSessions.resolve(config.rootSessionId);
        await parent.whenIdle();
        await ctx.sessions.flush(parent.session);
      }
      await ctx.nanoSessions.disposeAgent(config.agentId);
      const handle = await openWriter(ctx, config.rootSessionId);
      try {
        const { events: prior } = await handle.read();
        if (!prior.length) return { rolledOver: false };
        const restored = snapshotSessionEvent({ type: 'session/end-seed', seq: SessionSeq(prior.length), time: timestamp, data: {} });
        const native = Session.fromData(new ArraySessionData(
          checkSessionLog(handle.id, handle.header, [...prior, restored], undefined, 'snapshot'), ctx.sessionData,
        ), {mode: 'restore'});
        const startIndex = prior[native.surface.nodes[0] ?? -1]?.type === 'system/message' ? 1 : 0;
        const nodes = native.surface.nodes.slice(startIndex);
        if (!nodes.length) return { rolledOver: false };
        if (nodes.length === 1) {
          const single = prior[nodes[0]!];
          if (single?.type === 'user/message' && single.data.source.kind === 'compact-checkpoint') {
            return { rolledOver: false };
          }
        }
        const events: SessionEvent[] = [restored];
        const record = <T extends SessionEvent>(event: T): T => {
          const stamped = snapshotSessionEvent({ ...event, time: timestamp });
          events.push(stamped);
          return stamped;
        };
        const start = nodes[0]!;
        const end = nodes.at(-1)!;
        const shadowedTokenCount = ctx.tokenMeter.measure(native).nodes.slice(startIndex).reduce((sum, node) => sum + node.heuristicTokens, 0);
        const compactionId = CompactionId(`eval-window-${windowIndex}`);
        const lifecycle = { compactionId, turn: null };
        const opening = record(native.append('compaction/start', lifecycle));
        const summary = [{
          type: 'text' as const,
          text: summaryText || 'Context compacted into a new conversation window. Durable tasks, schedules, memory, and message history remain available.',
        }];
        const summarized = record(native.append('compaction/summary', {
          compactionId,
          summary,
          shadowedRange: { start, end },
          shadowedSeqs: nodes,
          shadowedTokenCount,
          provider: 'nano-eval-harness',
          model: 'window-compaction-boundary',
        }));
        record(native.append('user/message', createUserMessage({ content: summary, source: compactCheckpointSource(compactionId) }),
          { surfaceOp: { op: 'replace', startSeq: start, endSeq: end }, sourceEventSeqs: [opening.seq, summarized.seq, ...nodes] }));
        record(native.append('compaction/end', lifecycle));
        await handle.append(events);
        await handle.flush();
        logEvent({ event: 'window_rollover', windowIndex, shadowedNodes: nodes.length, timestamp });
        return { rolledOver: true, windowId: `${config.rootSessionId}:${opening.seq}` };
      } finally {
        await handle.close();
      }
    });

    peer.handle('idle', async () => {
      const rootId = SessionId(config.rootSessionId);
      let agent = ctx.agents.get(rootId);
      if (!agent && await ctx.sessionPersistence.stat(rootId)) {
        agent = await ctx.nanoSessions.resolve(config.rootSessionId);
      }
      if (agent) {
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
      } else {
        await ctx.nanoKnowledge.dreaming.whenIdle(config.agentId);
      }
      return {
        status: agent?.status ?? 'idle',
        budgetExhausted,
        deniedTools,
        usage: { modelCalls, inputTokens, outputTokens, cachedTokens },
        turnUsage: { modelCalls: turnModelCalls },
        dreamUsage: { modelCalls: dreamCalls, inputTokens: dreamInput, outputTokens: dreamOutput, cachedTokens: dreamCached },
        approvalUsage: { modelCalls: approvalCalls, inputTokens: approvalInput, outputTokens: approvalOutput, cachedTokens: approvalCached },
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
          execFileAsync('git', ['-C', memDir, 'log', '--oneline', '-n', '20'], { windowsHide: true }),
          execFileAsync('git', ['-C', memDir, 'status', '--porcelain'], { windowsHide: true }),
        ]);
        const commits = logOut.stdout.trim().split(/\r?\n/).filter(Boolean);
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

    peer.handle('nextDreamingAt', async value => {
      const requestedAgentId = (value as { agentId?: string } | undefined)?.agentId ?? config.agentId;
      const rootId = SessionId(config.rootSessionId);
      // Align strictly with Dreaming.tick() activatability guards so we never return a timestamp
      // that tick() would silently skip or prematurely initialize a cold owner.
      const hasLiveAgent = Boolean(ctx.agents.get(rootId));
      if (!hasLiveAgent) {
        const savedOwner = await ctx.nanoKnowledge.dreaming.ownerState(requestedAgentId);
        if (!savedOwner) return { nextAt: undefined };
        const persisted = await ctx.sessionPersistence.stat(rootId);
        if (!persisted) return { nextAt: undefined };
      }
      const nextAt = await ctx.nanoKnowledge.dreaming.nextAutomaticAt(requestedAgentId);
      return { nextAt };
    });
  });
}
