import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  isCustomAcpWorkerRuntime,
  type AgentConfiguration,
  type ExternalCliMainRuntime,
  type ResolvedAcpWorkerLaunchConfig,
} from '@nano/product-contracts';
import { openCliWorker, type CliEndState } from '../drivers/drivers.js';
import type { HostEventLedger } from '../ledger/event-ledger.js';
import type { DreamingReferences, DreamingRequest } from '../ledger/dreaming-sources.js';
import { createNodeDocumentFileSystem } from './atomic-write.js';
import { consolidationPrompt, extractionPromptForRole } from './dreaming-prompts.js';
import {
  MemoryDocuments,
  type MemoryConsolidationRole,
} from './memory-documents.js';
import { MEMORY_INDEX_FILENAME } from './memory-index.js';

const FORBIDDEN_STAGE_FILES = new Set([
  'knowledge/proactivity-signals.md',
  MEMORY_INDEX_FILENAME,
]);

export interface CliDreamingRunnerOptions {
  /** Retrieve current `AgentConfiguration` for `agentId`. */
  getConfig: (agentId: string) => AgentConfiguration | undefined;
  /** Runtime-owned state. The runner must not reopen or close the formal document owner. */
  getMemoryContext: (agentId: string) => Promise<{ ledger: HostEventLedger; documents: MemoryDocuments } | undefined>;
  references: DreamingReferences;
  /** Optional check: skip dreaming while agent is paused/degraded/disabled. */
  isAgentPaused?: (agentId: string) => boolean;
  /** Optional executable overrides per CLI runtime (for tests). */
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  /** Resolve custom ACP launch config for `acp:<slug>` main runtimes. */
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
  /** Optional text redactor for custom ACP env/secret scrubbing. */
  redact?: (text: string) => string;
  /** Maximum consolidation repair turns when `MemoryDocuments.consolidationIssues()` reports problems (default 2). */
  maxRepairTurns?: number;
  /** Callback invoked after validated memory changes are atomically committed to formal memory. */
  onMemoryUpdated?: (
    agentId: string,
    facts: Record<string, unknown>[],
    review: Record<string, unknown>,
  ) => void;
  /** Resolve the authoritative bound root session UUID for Work/Knowledge review attribution. */
  resolveRootSessionId?: (agentId: string) => string | undefined;
  /** Optional clock provider. */
  now?: () => number;
}

export interface CliDreamingRunResult {
  runId: string;
  agentId: string;
  status: 'completed' | 'skipped' | 'conflict' | 'failed';
  changedPaths: string[];
  repairTurnsUsed: number;
  more?: boolean;
  requestPending?: boolean;
  issues?: Array<{ path: string; reason: string }>;
  reason?: string;
}

function roleForConfig(cfg: AgentConfiguration): MemoryConsolidationRole {
  if (cfg.personal) return 'personal';
  return cfg.mode === 'global' ? 'global_expert' : 'single_thread_expert';
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function copyMemoryToStage(sourceMemoryDir: string, stageMemoryDir: string): void {
  mkdirSync(stageMemoryDir, { recursive: true });
  if (!existsSync(sourceMemoryDir)) return;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      const rel = relative(sourceMemoryDir, abs).replace(/\\/g, '/');
      if (rel === '.git' || rel.startsWith('.git/')) continue;
      if (FORBIDDEN_STAGE_FILES.has(rel)) continue;
      const dest = join(stageMemoryDir, rel);
      if (entry.isDirectory()) {
        mkdirSync(dest, { recursive: true });
        walk(abs);
      } else if (entry.isFile()) {
        cpSync(abs, dest);
      }
    }
  };
  walk(sourceMemoryDir);
}

function listStageMarkdownFiles(stageMemoryDir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(stageMemoryDir)) return out;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      const rel = relative(stageMemoryDir, abs).replace(/\\/g, '/');
      if (rel === '.git' || rel.startsWith('.git/')) continue;
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && rel.endsWith('.md')) {
        out.set(rel, readFileSync(abs, 'utf8'));
      }
    }
  };
  walk(stageMemoryDir);
  return out;
}

async function runStatelessCliTurn(options: {
  runtime: ExternalCliMainRuntime;
  acpLaunch?: ResolvedAcpWorkerLaunchConfig;
  redact?: (text: string) => string;
  cwd: string;
  model?: string;
  reasoningEffort?: string;
  instructions: string;
  prompt: string;
  executableOverride?: string;
}): Promise<{ state: CliEndState; text: string }> {
  const done = Promise.withResolvers<{ state: CliEndState; text: string }>();
  const worker = await openCliWorker({
    runtime: options.runtime,
    acpLaunch: options.acpLaunch,
    redact: options.redact,
    cwd: options.cwd,
    model: options.model && options.model !== options.runtime ? options.model : undefined,
    reasoningEffort: options.reasoningEffort,
    instructions: options.instructions,
    prohibitNativeSubagents: true,
    disallowedTools: options.runtime === 'claude' ? ['Agent', 'Task'] : undefined,
    executableOverride: options.executableOverride,
    onPermission: async () => ({
      allow: false,
      reason: 'Sandbox Dreaming runs without escalated host permissions.',
    }),
    onReport: async () => {},
    onDetail: async () => {},
    onEnd: async (_id, state, text) => {
      done.resolve({ state, text: options.redact ? options.redact(text) : text });
    },
  });
  try {
    await worker.send(options.prompt);
    return await done.promise;
  } finally {
    await worker.close().catch(() => {});
  }
}

/**
 * Sandbox 2-stage (`extract` -> `consolidate`) Dreaming runner for external CLI main agents.
 *
 * Isolation & correctness invariants:
 * - Copies ONLY `<agentHome>/memory/` into a fresh temp stage directory.
 * - Physically EXCLUDES `knowledge/proactivity-signals.md` and `_index.md` (plus `.git`) from the stage.
 * - Validates staged edits via `MemoryDocuments.consolidationIssues()` with up to 2 repair turns.
 * - Checks optimistic concurrency against formal Git HEAD before atomically applying & committing.
 * - Refreshes `_index.md` via `MemoryDocuments.syncMemoryIndex()` and notifies active main sessions.
 */
export class CliDreamingRunner {
  private readonly docFs = createNodeDocumentFileSystem();
  private readonly inFlight = new Map<string, Promise<CliDreamingRunResult>>();
  private readonly lastRunCycle = new Map<string, string>();
  private nowFn: () => number;

  constructor(private readonly options: CliDreamingRunnerOptions) {
    this.nowFn = options.now ?? (() => Date.now());
  }

  /** Switch to a monotonic logical clock for isolated E2E runs. */
  useClock(now: () => number): void {
    this.nowFn = now;
  }

  /** Wait until any active Dreaming run for `agentId` finishes. */
  async whenIdle(agentId: string): Promise<void> {
    const active = this.inFlight.get(agentId);
    if (active) await active.catch(() => {});
  }

  /** True if any Dreaming run is currently executing for `agentId` (or globally if omitted). */
  busy(agentId?: string): boolean {
    if (agentId) return this.inFlight.has(agentId);
    return this.inFlight.size > 0;
  }

  /** Trigger nightly Dreaming for an external CLI agent if not already executed in today's cycle. */
  async tick(agentId: string, nowMs = this.nowFn()): Promise<CliDreamingRunResult> {
    const dayKey = new Date(nowMs).toISOString().slice(0, 10);
    if (this.lastRunCycle.get(agentId) === dayKey) {
      return { runId: `skip-${dayKey}`, agentId, status: 'skipped', changedPaths: [], repairTurnsUsed: 0, reason: 'already_ran_cycle' };
    }
    const res = await this.run(agentId);
    if (res.status === 'completed' && !res.more) {
      this.lastRunCycle.set(agentId, dayKey);
    }
    return res;
  }

  /** Execute one sandboxed 2-stage (`extract` -> `consolidate`) Dreaming pass for `agentId`. */
  run(agentId: string, request?: DreamingRequest): Promise<CliDreamingRunResult> {
    const runId = `dream-${randomUUID().slice(0, 12)}`;
    if (this.busy(agentId)) {
      return Promise.resolve({ runId, agentId, status: 'skipped', changedPaths: [], repairTurnsUsed: 0, reason: 'busy' });
    }
    const task = this.execute(agentId, runId, request).finally(() => this.inFlight.delete(agentId));
    this.inFlight.set(agentId, task);
    return task;
  }

  private async execute(agentId: string, runId: string, request?: DreamingRequest): Promise<CliDreamingRunResult> {
    const changedPaths: string[] = [];
    const skip = (reason: string): CliDreamingRunResult =>
      ({ runId, agentId, status: 'skipped', changedPaths, repairTurnsUsed: 0, reason });
    const cfg = this.options.getConfig(agentId);
    if (!cfg || !cfg.mainRuntime || cfg.mainRuntime === 'dsh') return skip('not_external_cli');
    if (cfg.knowledge?.enabled === false || cfg.knowledge?.memoryMode === 'legacy') return skip('document_memory_disabled');
    if (!request && cfg.features?.dreaming === false) return skip('automatic_disabled');
    if (this.options.isAgentPaused?.(agentId)) return skip('agent_paused');
    const context = await this.options.getMemoryContext(agentId);
    if (!context) return skip('agent_unavailable');
    const { documents: formalDocs, ledger } = context;
    const policy = await formalDocs.status();
    if (cfg.personal && (policy.sourcesPending || !policy.sources)) return skip('sources_pending');
    const generation = cfg.personal ? policy.generation : undefined;
    const batch = ledger.dreamingBatch(agentId, this.options.references, cfg.personal ? policy.sources : undefined, request);
    if (batch.reason === 'invalid_request_ref') return { ...skip(batch.reason), status: 'failed' };
    if (batch.reason) return skip(batch.reason);
    const canPublish = async () => {
      const current = this.options.getConfig(agentId);
      if (!current || current.mainRuntime !== cfg.mainRuntime || current.knowledge?.enabled === false ||
          current.knowledge?.memoryMode === 'legacy' || (!request && current.features?.dreaming === false) ||
          this.options.isAgentPaused?.(agentId) || request?.signal?.aborted) return false;
      const status = await formalDocs.status();
      return generation === undefined || (!status.sourcesPending && status.generation === generation);
    };

    const runtime = cfg.mainRuntime;
    const acpLaunch = isCustomAcpWorkerRuntime(runtime)
      ? this.options.resolveAcpLaunch?.(runtime)
      : undefined;
    if (isCustomAcpWorkerRuntime(runtime) && !acpLaunch) {
      return {
        runId,
        agentId,
        status: 'failed',
        changedPaths: [],
        repairTurnsUsed: 0,
        reason: `custom_acp_unconfigured:${runtime}`,
      };
    }
    const role = roleForConfig(cfg);
    const agentHome = formalDocs.agentHome;
    const stageRoot = mkdtempSync(join(tmpdir(), 'nano-cli-dream-'));
    const stageMemoryDir = join(stageRoot, 'memory');
    const stageRolloutsDir = join(stageRoot, 'rollouts');
    const maxRepairTurns = this.options.maxRepairTurns ?? 2;
    const startedAt = this.nowFn();

    try {
      const beforeBatch = await formalDocs.batchStart();
      const beforeVersions = await formalDocs.versions();

      // Copy ONLY memory/ into sandbox stage, physically EXCLUDING proactivity-signals.md, _index.md, and .git.
      copyMemoryToStage(join(agentHome, 'memory'), stageMemoryDir);
      mkdirSync(stageRolloutsDir, { recursive: true });

      if (!await canPublish()) return skip('sources_changed');
      // Stage 1: Extract rollout summary (stateless, zero business tools).
      const extractOutcome = await runStatelessCliTurn({
        runtime,
        acpLaunch,
        redact: this.options.redact,
        cwd: stageRoot,
        model: cfg.model,
        reasoningEffort: cfg.reasoningEffort,
        instructions: extractionPromptForRole(role),
        prompt: [
          'Extract durable memory facts from the following recent conversation transcript.',
          'Return ONLY the JSON object with `rollout_summary` and `rollout_slug`.',
          '',
          '<recent-transcript>',
          batch.transcript,
          '</recent-transcript>',
        ].join('\n'),
        executableOverride: this.options.executableOverrides?.[runtime],
      });

      if (extractOutcome.state !== 'completed') {
        return {
          runId,
          agentId,
          status: 'failed',
          changedPaths: [],
          repairTurnsUsed: 0,
          reason: `extract_failed: ${extractOutcome.text}`,
        };
      }

      let rolloutSummary = extractOutcome.text.trim();
      let rolloutSlug = 'session';
      try {
        const cleaned = rolloutSummary.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
        const parsed = JSON.parse(cleaned) as { rollout_summary?: unknown; rollout_slug?: unknown };
        if (typeof parsed.rollout_summary === 'string') rolloutSummary = parsed.rollout_summary.trim();
        if (typeof parsed.rollout_slug === 'string' && parsed.rollout_slug.trim()) {
          rolloutSlug = parsed.rollout_slug.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
        }
      } catch {
        // Accept raw markdown if model returned prose instead of strict JSON wrapper.
      }
      if (!rolloutSummary) {
        if (!await canPublish()) return skip('sources_changed');
        ledger.confirmDreamingBatch(batch.keys);
        return { ...skip('nothing_to_retain'), more: batch.more, requestPending: batch.requestPending };
      }

      const rolloutPath = join(stageRolloutsDir, `${rolloutSlug}.md`);
      writeFileSync(rolloutPath, rolloutSummary + '\n', 'utf8');

      // Stage 2: Consolidate into sandbox stageMemoryDir.
      const consolidateSystem = [
        consolidationPrompt(role),
        '',
        'SANDBOX RULES:',
        `- Edit ONLY Markdown files under the current working directory (${stageMemoryDir}).`,
        '- NEVER create or edit `_index.md` or `knowledge/proactivity-signals.md` (those are host-managed).',
        '- Do NOT run git commands; the host validates and commits atomically after you finish.',
      ].join('\n');

      const consolidateOutcome = await runStatelessCliTurn({
        runtime,
        acpLaunch,
        redact: this.options.redact,
        cwd: stageMemoryDir,
        model: cfg.model,
        reasoningEffort: cfg.reasoningEffort,
        instructions: consolidateSystem,
        prompt: [
          `Consolidate the extracted rollout summary below into the staged memory repository at ${stageMemoryDir}.`,
          '',
          '<rollout-summary>',
          rolloutSummary,
          '</rollout-summary>',
        ].join('\n'),
        executableOverride: this.options.executableOverrides?.[runtime],
      });

      if (consolidateOutcome.state !== 'completed') {
        return {
          runId,
          agentId,
          status: 'failed',
          changedPaths: [],
          repairTurnsUsed: 0,
          reason: `consolidate_failed: ${consolidateOutcome.text}`,
        };
      }

      // Validate staged memory via MemoryDocuments.consolidationIssues() with up to `maxRepairTurns` repair turns.
      const validateStage = async (): Promise<Array<{ path: string; reason: string }>> => {
        const extraIssues: Array<{ path: string; reason: string }> = [];
        for (const forbidden of FORBIDDEN_STAGE_FILES) {
          const abs = join(stageMemoryDir, forbidden);
          if (existsSync(abs)) {
            rmSync(abs, { force: true });
            extraIssues.push({ path: forbidden, reason: `${forbidden} is host-managed and must not be created or modified.` });
          }
        }
        const stageDocs = await MemoryDocuments.open(stageRoot, role, this.docFs);
        try {
          const [repoIssues, consolIssues] = await Promise.all([
            stageDocs.repositoryIssues(),
            stageDocs.consolidationIssues(),
          ]);
          const contentRepoIssues = repoIssues.filter(
            i => i.reason !== 'Uncommitted change' && i.reason !== 'Ignored Markdown file is not recorded in Git',
          );
          return [...extraIssues, ...contentRepoIssues, ...consolIssues];
        } finally {
          await stageDocs.close();
        }
      };

      let issues = await validateStage();
      let repairTurnsUsed = 0;
      while (issues.length > 0 && repairTurnsUsed < maxRepairTurns) {
        repairTurnsUsed++;
        const repairOutcome = await runStatelessCliTurn({
          runtime,
          acpLaunch,
          redact: this.options.redact,
          cwd: stageMemoryDir,
          model: cfg.model,
          reasoningEffort: cfg.reasoningEffort,
          instructions: consolidateSystem,
          prompt: [
            `Validation found ${issues.length} issue(s) in the staged memory repository. Fix ALL of them in place:`,
            ...issues.map(i => `- ${i.path}: ${i.reason}`),
          ].join('\n'),
          executableOverride: this.options.executableOverrides?.[runtime],
        });
        if (repairOutcome.state !== 'completed') {
          return {
            runId,
            agentId,
            status: 'failed',
            changedPaths: [],
            repairTurnsUsed,
            issues,
            reason: `repair_failed: ${repairOutcome.text}`,
          };
        }
        issues = await validateStage();
      }

      if (issues.length > 0) {
        return {
          runId,
          agentId,
          status: 'failed',
          changedPaths: [],
          repairTurnsUsed,
          issues,
          reason: 'validation_failed_after_repairs',
        };
      }

      // Optimistic concurrency check against formal Git HEAD before writing back!
      const currentBatch = await formalDocs.batchStart();
      if (currentBatch.head !== beforeBatch.head) {
        return {
          runId,
          agentId,
          status: 'conflict',
          changedPaths: [],
          repairTurnsUsed,
          reason: 'concurrent_memory_update',
        };
      }

      // Atomically write back validated changed/added/deleted pages through formal MemoryDocuments.
      const resolvedRootSessionId = this.options.resolveRootSessionId?.(agentId) || `global:${agentId}`;
      const stagedFiles = listStageMarkdownFiles(stageMemoryDir);
      if (!await canPublish()) return skip('sources_changed');
      const facts: Record<string, unknown>[] = [];
      for (const [relPath, content] of stagedFiles) {
        if (FORBIDDEN_STAGE_FILES.has(relPath)) continue;
        const beforeHash = beforeVersions[relPath] ?? null;
        const afterHash = sha256(content);
        if (beforeHash === afterHash) continue;
        const receipt = await formalDocs.apply({
          operationId: `${runId}:${relPath}`,
          path: relPath,
          beforeHash,
          content,
        }, generation, request?.signal);
        if (!receipt.saved) {
          return {
            runId,
            agentId,
            status: 'failed',
            changedPaths,
            repairTurnsUsed,
            reason: `apply_failed:${relPath}:${receipt.error ?? 'unknown'}`,
          };
        }
        changedPaths.push(relPath);
        facts.push({
          id: `${runId}:${relPath}`,
          agentId,
          rootSessionId: resolvedRootSessionId,
          sessionId: resolvedRootSessionId,
          turn: 1,
          kind: 'memory',
          action: beforeHash === null ? 'add' : 'update',
          path: relPath,
          reviewId: runId,
        });
      }

      // Synchronize pages deleted inside the sandbox (never deleting MEMORY.md or protected host files).
      for (const [relPath, beforeHash] of Object.entries(beforeVersions)) {
        if (!beforeHash || relPath === 'MEMORY.md' || FORBIDDEN_STAGE_FILES.has(relPath)) continue;
        if (stagedFiles.has(relPath)) continue;
        const receipt = await formalDocs.remove({
          operationId: `${runId}:delete:${relPath}`,
          path: relPath,
          beforeHash,
        }, generation, request?.signal);
        if (!receipt.saved) {
          return {
            runId,
            agentId,
            status: 'failed',
            changedPaths,
            repairTurnsUsed,
            reason: `delete_failed:${relPath}:${receipt.error ?? 'unknown'}`,
          };
        }
        changedPaths.push(relPath);
        facts.push({
          id: `${runId}:delete:${relPath}`,
          agentId,
          rootSessionId: resolvedRootSessionId,
          sessionId: resolvedRootSessionId,
          turn: 1,
          kind: 'memory',
          action: 'delete',
          path: relPath,
          reviewId: runId,
        });
      }

      // Deterministically refresh host-managed `_index.md` without LLM tokens.
      await formalDocs.syncMemoryIndex();
      if (!await canPublish()) return { ...skip('sources_changed'), status: 'conflict', repairTurnsUsed };
      ledger.confirmDreamingBatch(batch.keys);

      const review = {
        id: runId,
        agentId,
        rootSessionId: resolvedRootSessionId,
        at: startedAt,
        endedAt: this.nowFn(),
        status: 'completed',
        kind: 'dreaming',
        stage: 'consolidate',
        summary: changedPaths.length
          ? `Dreaming updated ${changedPaths.length} memory page(s): ${changedPaths.join(', ')}`
          : 'Dreaming completed with no formal memory changes.',
      };
      if (changedPaths.length > 0) {
        this.options.onMemoryUpdated?.(agentId, facts, review);
      }

      return {
        runId,
        agentId,
        status: 'completed',
        changedPaths,
        more: batch.more,
        requestPending: batch.requestPending,
        repairTurnsUsed,
      };
    } catch (error) {
      return { runId, agentId, status: 'failed', changedPaths, repairTurnsUsed: 0,
        reason: error instanceof Error ? error.message : String(error) };
    } finally {
      rmSync(stageRoot, { recursive: true, force: true });
    }
  }
}
