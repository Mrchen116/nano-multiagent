import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type {
  ResolvedAcpWorkerLaunchConfig,
  WorkerModelOption,
  WorkerRuntime,
  RuntimeWorkerDetail,
  WorkUsage,
} from '@nano/product-contracts';
import { isCustomAcpWorkerRuntime } from '@nano/product-contracts';
import { WorkerTurnDetails, codexItem, type CodexItem } from './work-details.js';
import { findWindowsWorker, isWindowsBatch, resolveWorkerExecutable } from './worker-executable.js';
import { cliSearchPath, mergeCliEnvironment, nativeCliEnvironment } from './cli-environment.js';
import { CliProcess, acknowledged } from './cli-process.js';
import { isCodexActiveWriterError } from './error-classification.js';
import { runAcpV1Worker } from './acp-driver.js';
import {
  hostedWorkerMcp,
  WorkerPermissions,
  type HostedMcpServerSpec,
  type WorkerMcpLaunch,
  type WorkerPermissionHandler,
} from './worker-permissions.js';
import { isNativeSubagentToolName } from './auth-probe.js';

/** Default bounded exponential backoff delays (ms) when Codex `thread/resume` hits an active writer lock. */
export const DEFAULT_CODEX_RESUME_RETRY_DELAYS_MS = [500, 1000, 2000, 4000] as const;

export type CliEndState = 'completed' | 'failed' | 'interrupted';
export interface CliWorkerOptions {
  runtime: Exclude<WorkerRuntime, 'dsh'>;
  signal?: AbortSignal;
  /** Observe protocol activity without forwarding content (including reasoning). */
  onActivity?: () => void;
  /** Let the owner confirm termination even before protocol initialization returns a driver. */
  onSpawn?: (process: CliProcess) => void;
  /** Optional backoff schedule (ms) when Codex `thread/resume` encounters `already has an active writer`. */
  resumeRetryDelaysMs?: readonly number[];
  /** Optional hook run before each Codex `thread/resume` lock retry (e.g., to reap orphaned tracked PIDs). */
  onBeforeResumeRetry?: (attempt: number, error: Error) => void | Promise<void>;
  /** Use restricted native settings and suppress synthetic success summaries for a disposable reply probe. */
  verification?: boolean;
  acpLaunch?: ResolvedAcpWorkerLaunchConfig;
  redact?: (text: string) => string;
  cwd: string;
  sessionId?: string;
  model?: string;
  reasoningEffort?: string;
  instructions: string;
  mcp?: WorkerMcpLaunch;
  hostMcp?: HostedMcpServerSpec;
  thread?: WorkerMcpLaunch;
  computer?: WorkerMcpLaunch;
  plugins?: { launch: WorkerMcpLaunch; tools: string[] };
  addDirs?: string[];
  disallowedTools?: string[];
  prohibitNativeSubagents?: boolean;
  streamPartial?: boolean;
  runtimeEnv?: Record<string, string | undefined>;
  executableOverride?: string;
  onStreamDelta?: (turnId: string, delta: string) => void;
  onReasoningDelta?: (turnId: string, delta: string) => void;
  onPermission?: WorkerPermissionHandler;
  onModelsObserved?: (models: WorkerModelOption[], defaultModel: string | null) => void;
  onReport(id: string, message: string): Promise<void>;
  onDetail(id: string, detail: RuntimeWorkerDetail): Promise<void>;
  onEnd(id: string, state: CliEndState, text: string, usage?: number | WorkUsage | null): Promise<void>;
}

// Keep report order, including the terminal report after a refusal on the same stdout stream.
export class TurnEvents {
  active?: string;
  private delivery = Promise.resolve();
  private terminal = Promise.withResolvers<void>();
  readonly details: WorkerTurnDetails;
  readonly permissions: WorkerPermissions;
  constructor(private readonly options: CliWorkerOptions) {
    this.permissions = new WorkerPermissions(options.onPermission);
    this.details = new WorkerTurnDetails((id, detail) => this.deliver(() => options.onDetail(id, detail)));
  }

  begin(id: string, model?: string) {
    if (!this.active) this.terminal = Promise.withResolvers<void>();
    if (this.active !== id) this.permissions.begin();
    this.active = id;
    this.details.begin(id, model);
  }

  report(id: string, text: string) {
    this.details.message(id, 'system', text);
    this.deliver(() => this.options.onReport(id, text));
  }

  end(id: string, state: CliEndState, text: string, tokens: number | WorkUsage | null = null) {
    if (!this.active) return;
    this.permissions.stop();
    this.details.end(state, tokens, text);
    this.active = undefined;
    const terminal = this.terminal;
    this.deliver(() => this.options.onEnd(id, state, text, tokens));
    void this.delivery.then(terminal.resolve, terminal.resolve);
  }

  private deliver(action: () => Promise<void>) {
    this.delivery = this.delivery
      .then(action)
      .catch((error) => console.error('Local worker report delivery failed', error));
  }

  get finished() {
    return this.active ? this.terminal.promise : this.delivery;
  }
}

interface CodexTurn {
  id: string;
  status: string;
  items?: CodexItem[];
  error?: { message: string };
}
const finalMessage = (item: CodexItem) =>
  item.type === 'agentMessage' && (!item.phase || item.phase === 'final_answer');

const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function claudeResultTokens(usage?: Record<string, unknown>): number | null {
  if (!usage) return null;
  // result.usage aggregates the requests for this prompt. Cache detail fields subdivide these counts.
  const counts = [
    usage.input_tokens,
    usage.output_tokens,
    usage.cache_read_input_tokens ?? 0,
    usage.cache_creation_input_tokens ?? 0,
  ];
  return counts.every(tokenCount) ? counts.reduce((total, count) => total + count, 0) : null;
}

function details(subject: string, fields: Record<string, unknown>) {
  return `${subject} ${JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)))}`;
}

// A denied edit or tool call may contain file contents or other payloads. Report its target only.
function actionTarget(input: Record<string, unknown> = {}) {
  const keys = [
    'type',
    'command',
    'CommandLine',
    'command_line',
    'commandLine',
    'program',
    'argv',
    'processId',
    'cwd',
    'Cwd',
    'WorkingDirectory',
    'files',
    'file_path',
    'path',
    'Path',
    'paths',
    'Paths',
    'directory',
    'pattern',
    'url',
    'host',
    'protocol',
    'port',
    'permissions',
    'reason',
    'server',
    'ServerName',
    'toolName',
    'ToolName',
    'toolSummary',
    'resource',
    'target',
  ];
  return Object.fromEntries(
    keys.flatMap((key): [string, unknown][] => {
      const value = input[key];
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        (Array.isArray(value) && value.every((item) => typeof item === 'string'))
      )
        return [[key, value]];
      // Structured permissions use native Codex schemas; other nested tool inputs (including file bodies) stay private.
      if (key === 'permissions' && value && typeof value === 'object') {
        const { network, fileSystem } = value as Record<string, unknown>;
        return [[key, { network, fileSystem }]];
      }
      if (key === 'target' && value && typeof value === 'object') {
        const { host, protocol, port } = value as Record<string, unknown>;
        return [[key, { host, protocol, port }]];
      }
      return [];
    }),
  );
}

export interface CodexVerificationLaunchOptions {
  platform?: NodeJS.Platform;
  sandboxExecutable?: string;
}

/**
 * Resolve the executable and arguments for a disposable Codex verification probe.
 *
 * On macOS (`darwin`) when `/usr/bin/sandbox-exec` exists and global Codex instructions
 * (`AGENTS.md` or `AGENTS.override.md`) exist in `CODEX_HOME`, wraps the probe in `sandbox-exec`
 * denying reads of those files. On Windows, Linux, or hosts without `sandbox-exec`, launches
 * `codex app-server --listen stdio://` directly under the read-only, toolless, MCP-disabled,
 * `ephemeral: true` verification session configuration without rejecting the probe.
 *
 * Args:
 *   executable: Resolved Codex CLI executable path or command name.
 *   runtimeEnv: Optional environment overrides for the probe subprocess.
 *   host: Optional platform and sandbox binary overrides for deterministic cross-platform tests.
 * Returns:
 *   The launch `executable` and `args` list for `CliProcess`.
 */
export function resolveCodexVerificationLaunch(
  executable: string,
  runtimeEnv?: Record<string, string | undefined>,
  host: CodexVerificationLaunchOptions = {},
): { executable: string; args: string[] } {
  const args = ['app-server', '--listen', 'stdio://'];
  const platform = host.platform ?? process.platform;
  const sandbox = host.sandboxExecutable ?? '/usr/bin/sandbox-exec';
  if (platform !== 'darwin' || !existsSync(sandbox)) {
    return { executable, args };
  }
  const env = mergeCliEnvironment(nativeCliEnvironment(), runtimeEnv);
  const home = env.CODEX_HOME || join(env.HOME || homedir(), '.codex');
  const files = ['AGENTS.md', 'AGENTS.override.md'].map((name) => join(home, name));
  if (!files.some((file) => existsSync(file))) {
    return { executable, args };
  }
  const [main, override] = files.map((file) =>
    existsSync(file) ? realpathSync(file) : join(realpathSync(home), basename(file)),
  );
  return {
    executable: sandbox,
    args: [
      '-D',
      `MAIN=${main}`,
      '-D',
      `OVERRIDE=${override}`,
      '-p',
      '(version 1)(allow default)(deny file-read* (literal (param "MAIN")) (literal (param "OVERRIDE")))',
      executable,
      ...args,
    ],
  };
}

async function codex(options: CliWorkerOptions, executable: string) {
  let args = ['app-server', '--listen', 'stdio://'];
  if (options.verification) {
    // project_doc_max_bytes does not cover global instructions. On macOS with sandbox-exec, hide
    // global AGENTS files from the disposable process; on Windows/Linux proceed directly under
    // the read-only, toolless, MCP-disabled, ephemeral verification config without failing.
    ({ executable, args } = resolveCodexVerificationLaunch(executable, options.runtimeEnv));
  }
  const proc = new CliProcess(executable, args, options.cwd, {
    env: options.runtimeEnv, signal: options.signal, onActivity: options.onActivity, onSpawn: options.onSpawn,
  });
  const events = new TurnEvents(options);
  let threadId = options.sessionId;
  let nextId = 0;
  let errorCount = 0;
  let model: string | undefined;
  // LocalWorkers serializes sends. A full turn can finish within the stdout chunk containing its RPC reply.
  let inputRequest: { rpcId: number; messageId: string; text: string; turnId?: string } | undefined;
  function acceptInput(turnId: string) {
    if (!inputRequest || (inputRequest.turnId && inputRequest.turnId !== events.active)) return;
    events.begin(turnId, model);
    events.details.message(inputRequest.messageId, 'user', inputRequest.text);
    inputRequest = undefined;
  }
  let finalText = '';
  let stopping = false;
  let previousTotal = options.sessionId ? undefined : 0;
  let usage: { turnId: string; baseline?: number } | undefined;
  const items = new Map<string, CodexItem>();
  const deniedItems = new Set<string>();
  const request = <T>(method: string, params: unknown) => {
    const id = ++nextId;
    return proc.request<T>(id, { id, method, params }, method);
  };
  proc.onExit = (error) => {
    if (events.active) events.end(events.active, stopping ? 'interrupted' : 'failed', error.message);
  };
  proc.onMessage = ({ id, method, params, result, error }) => {
    if (!method) {
      if (inputRequest?.rpcId === id && !error) acceptInput(result.turn?.id ?? result.turnId);
      proc.resolve(id, result, error);
      return;
    }
    if (id !== undefined) {
      const p = params ?? {};
      const legacy = method === 'execCommandApproval' || method === 'applyPatchApproval';
      const call = legacy ? p.callId : p.itemId;
      const bound =
        threadId &&
        (legacy ? p.conversationId : p.threadId) === threadId &&
        events.active &&
        (legacy ? p.turnId === undefined || p.turnId === events.active : p.turnId === events.active);
      const reply = (result: unknown) => {
        if (!proc.ended) void proc.write({ id, result }).catch(console.error);
      };
      const report = (text: string) =>
        events.report(`request:${events.active ?? ''}:${call ?? id}:${id}`, text);
      const commandRequest =
        method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval';
      const fileRequest = method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval';
      if (commandRequest || fileRequest) {
        const item = bound ? items.get(call) : undefined;
        const command =
          p.command ?? (!p.approvalId && item?.type === 'commandExecution' ? item.command : undefined);
        const changes = item?.type === 'fileChange' ? item.changes : undefined;
        const files = legacy
          ? Object.keys(p.fileChanges ?? {}).flatMap((path) =>
              [path, p.fileChanges[path]?.move_path].filter(Boolean),
            )
          : changes?.flatMap((change) =>
              [change.path, (change as { kind?: { move_path?: string } }).kind?.move_path].filter(Boolean),
            );
        const summary = actionTarget({
          command,
          cwd: p.cwd ?? item?.cwd,
          files,
          reason: p.reason,
          target: p.networkApprovalContext ?? p.grantRoot,
          permissions: p.additionalPermissions,
        });
        const eligible =
          bound &&
          typeof call === 'string' &&
          call &&
          !deniedItems.has(call) &&
          !p.grantRoot &&
          (p.availableDecisions == null ||
            (Array.isArray(p.availableDecisions) && p.availableDecisions.includes('accept'))) &&
          (commandRequest
            ? (!p.kind || p.kind === 'command' || p.kind === 'humanCommand') &&
              (typeof command === 'string'
                ? !!command.trim()
                : legacy &&
                  Array.isArray(command) &&
                  command.length > 0 &&
                  command.every((arg) => typeof arg === 'string'))
            : files?.length);
        const decline = legacy ? 'abort' : 'decline';
        if (eligible) {
          events.permissions.request(
            id,
            call,
            { name: method, input: { ...p, command, changes }, summary },
            (decision) => {
              reply({ decision: decision.allow ? (legacy ? 'approved' : 'accept') : decline });
              if (!decision.allow || decision.report)
                report(
                  details(`Codex ${decision.allow ? 'allowed' : 'declined'} ${method}.`, {
                    ...summary,
                    decision: decision.reason,
                  }),
                );
            },
          );
        } else {
          reply({ decision: decline });
          if (bound) report(details(`Codex declined ${method}; no identifiable single-use action.`, summary));
        }
      } else if (method === 'item/permissions/requestApproval') {
        reply({ permissions: {}, scope: 'turn' });
        if (bound)
          report(
            details('Codex declined a broader grant. Request a specific command or file change.', {
              permissions: p.permissions,
              reason: p.reason,
            }),
          );
      } else if (method === 'item/tool/requestUserInput') {
        reply({ answers: {} });
        if (bound) report(details('Codex requested user input.', { questions: p.questions }));
      } else if (method === 'mcpServer/elicitation/request') {
        reply({ action: 'decline', content: null, _meta: null });
        if (threadId && p.threadId === threadId && events.active && (!p.turnId || p.turnId === events.active))
          report(
            details('Codex requested user input.', {
              server: p.serverName,
              message: p.message,
              url: p.url,
              schema: p.requestedSchema,
            }),
          );
      } else {
        void proc
          .write({ id, error: { code: -32601, message: 'Unsupported worker host request' } })
          .catch(console.error);
      }
      return;
    }
    if (!threadId || params?.threadId !== threadId) return;
    if (method === 'serverRequest/resolved') events.permissions.cancel(params.requestId);
    if (method === 'thread/tokenUsage/updated') {
      const total = params.tokenUsage.total.totalTokens;
      if (!tokenCount(total)) return;
      if (usage?.turnId !== params.turnId) {
        // Resume replays the previous turn's thread total. Without a replay, last is one model request.
        const last = params.tokenUsage.last?.totalTokens;
        const baseline = previousTotal ?? (tokenCount(last) ? total - last : undefined);
        usage = { turnId: params.turnId, baseline };
      }
      previousTotal = total;
    }
    if (method === 'turn/started' && !inputRequest?.turnId) acceptInput(params.turn.id);
    if (
      method === 'item/started' &&
      params.item.type === 'userMessage' &&
      inputRequest &&
      params.item.clientId === inputRequest.messageId
    )
      acceptInput(params.turnId);
    if (params.turnId && events.active && params.turnId === events.active) {
      if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta.length > 0) {
        options.onStreamDelta?.(events.active, params.delta);
      }
      if (
        (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') &&
        typeof params.delta === 'string' &&
        params.delta.length > 0
      ) {
        options.onReasoningDelta?.(events.active, params.delta);
      }
      if (method === 'item/started' || method === 'item/completed')
        codexItem(events.details, params.item, method === 'item/completed');
      if (method === 'error' && params.error?.message)
        events.details.message(`error:${++errorCount}`, 'system', params.error.message);
    }
    if (params.turnId && params.turnId === events.active) {
      if (method === 'item/started' && ['commandExecution', 'fileChange'].includes(params.item.type))
        items.set(params.item.id, params.item);
      if (method === 'item/fileChange/patchUpdated') {
        events.permissions.cancelCall(params.itemId);
        items.set(params.itemId, { id: params.itemId, type: 'fileChange', changes: params.changes });
      }
      if (method === 'item/completed') {
        if (finalMessage(params.item)) finalText = params.item.text;
        events.permissions.cancelCall(params.item.id);
        items.delete(params.item.id);
      }
    }
    if (
      method === 'item/autoApprovalReview/completed' &&
      params.turnId === events.active &&
      ['denied', 'timedOut', 'aborted'].includes(params.review.status)
    ) {
      if (params.targetItemId) {
        deniedItems.add(params.targetItemId);
        events.permissions.cancelCall(params.targetItemId);
      }
      events.report(
        `review:${params.reviewId}`,
        details(`Codex Auto review ${params.review.status}.`, {
          action: actionTarget(params.action),
          reason: params.review.rationale,
        }),
      );
    }
    if (method === 'turn/completed') {
      const turn = params.turn as CodexTurn;
      const tokens =
        usage?.turnId === turn.id && usage.baseline !== undefined && previousTotal !== undefined
          ? previousTotal - usage.baseline
          : null;
      if (turn.id !== events.active) return;
      for (const item of turn.items ?? []) codexItem(events.details, item, true);
      const state = !turn.error && (turn.status === 'completed' || turn.status === 'interrupted') ? turn.status : 'failed';
      events.end(
        turn.id,
        state,
        turn.error?.message ??
          (turn.items?.findLast(finalMessage)?.text || finalText || (options.verification ? '' : `Codex turn ${state}`)),
        tokenCount(tokens) ? tokens : null,
      );
      finalText = '';
      items.clear();
      deniedItems.clear();
    }
  };
  try {
    await request('initialize', {
      clientInfo: { name: 'nano_worker', title: 'Crewden worker', version: '1' },
      capabilities: { experimentalApi: true },
    });
    await proc.write({ method: 'initialized' });
    // Codex merges MCP tables, so an empty table would still launch user-configured servers.
    const disabledServers: Record<string, { enabled: false }> = Object.create(null);
    if (options.verification) {
      const { config } = await request<{ config: { mcp_servers?: object } }>('config/read', {
        includeLayers: false, cwd: options.cwd,
      }).catch(error => {
        if (error.code === -32601) throw Object.assign(new Error('Cannot disable local MCP servers'), { code: 'unsupported' });
        throw error;
      });
      for (const name of Object.keys(config.mcp_servers ?? {})) disabledServers[name] = { enabled: false };
    }
    const common = {
      cwd: options.cwd,
      ...(options.model ? { model: options.model } : {}),
      developerInstructions: options.instructions,
      sandbox: options.verification ? 'read-only' : 'workspace-write',
      approvalPolicy: options.verification ? 'never' : 'on-request',
      ...(options.verification ? { ephemeral: true, allowProviderModelFallback: false, baseInstructions: options.instructions } : { approvalsReviewer: 'auto_review' }),
      config: options.verification ? {
        mcp_servers: disabledServers, web_search: 'disabled', project_doc_max_bytes: 0, 'skills.include_instructions': false,
        'features.memories': false, 'features.plugins': false, 'features.skip_host_skill_discovery': true,
        'features.apps': false, 'features.hooks': false, 'features.shell_tool': false,
        'features.multi_agent': false, 'features.multi_agent_v2': false, 'features.goals': false,
        'features.view_image': false, 'features.image_generation': false,
      } : {
        ...(options.prohibitNativeSubagents ? { 'features.multi_agent': false, 'features.multi_agent_v2': false } : {}),
        ...Object.fromEntries(
          hostedWorkerMcp(options.mcp, options.computer, options.plugins, options.thread, options.hostMcp).map(
            ({ server, launch, tools, approveAll }) => [
              `mcp_servers.${server}`,
              {
                ...launch,
                required: true,
                ...(approveAll ? { approval_mode: 'approve' } : {}),
                tools: Object.fromEntries(tools.map((tool) => [tool, { approval_mode: 'approve' }])),
              },
            ],
          ),
        ),
      },
    };
    let response: { thread: { id: string }; model?: string };
    if (threadId) {
      const retryDelays = options.resumeRetryDelaysMs ?? DEFAULT_CODEX_RESUME_RETRY_DELAYS_MS;
      let attempt = 0;
      for (;;) {
        try {
          response = await request<{ thread: { id: string }; model?: string }>('thread/resume', { ...common, threadId });
          break;
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          if (!isCodexActiveWriterError(err.message) || options.signal?.aborted) throw err;
          if (attempt >= retryDelays.length) {
            throw Object.assign(
              new Error(`Codex thread "${threadId}" writer lock persisted after ${retryDelays.length} retries: ${err.message}`),
              { code: 'cli_writer_lock', codexActiveWriterRetriesExhausted: true },
            );
          }
          if (proc.ended) {
            // Do not spin against a dead process; report retries already spent so caller respawns within budget.
            throw Object.assign(err, { codexActiveWriterRetriesUsed: attempt });
          }
          const delayMs = retryDelays[attempt]!;
          attempt += 1;
          await options.onBeforeResumeRetry?.(attempt, err);
          if (options.signal?.aborted) throw err;
          await sleepWithAbort(delayMs, options.signal);
          if (proc.ended) {
            throw Object.assign(err, { codexActiveWriterRetriesUsed: attempt });
          }
        }
      }
    } else {
      response = await request<{ thread: { id: string }; model?: string }>('thread/start', common);
    }
    if (!response.thread.id || (threadId && threadId !== response.thread.id))
      throw new Error('Codex returned a different or empty thread id');
    threadId = response.thread.id;
    model = response.model;
  } catch (error) {
    await proc.close();
    throw error;
  }
  return {
    get ended() { return proc.ended; },
    sessionId: threadId,
    async send(text: string): Promise<string | void> {
      const input = [{ type: 'text', text, text_elements: [] }];
      const messageId = randomUUID();
      const turnId = events.active;
      inputRequest = { rpcId: nextId + 1, messageId, text, turnId };
      try {
        if (turnId)
          await request('turn/steer', {
            threadId,
            expectedTurnId: turnId,
            clientUserMessageId: messageId,
            input,
          });
        else {
          const started = await request<{turn?: {id:string}; turnId?:string}>('turn/start', {
            threadId,
            clientUserMessageId: messageId,
            input,
            ...(options.reasoningEffort ? { effort: options.reasoningEffort } : {}),
          });
          return started.turn?.id ?? started.turnId;
        }
      } catch (error) {
        if (!turnId && inputRequest) acceptInput(messageId);
        inputRequest = undefined;
        if (events.active) events.end(events.active, 'failed', String(error));
        throw error;
      }
    },
    async stop() {
      events.permissions.stop();
      const turnId = events.active;
      const finished = events.finished;
      if (turnId) {
        stopping = true;
        try {
          await request('turn/interrupt', { threadId, turnId });
          await acknowledged(finished, 'Codex turn to stop');
        } finally {
          stopping = false;
        }
      } else await finished;
    },
    async close() {
      events.permissions.stop();
      await proc.close();
      if (events.active) events.end(events.active, 'interrupted', 'Worker session closed');
      await events.finished;
    },
  };
}

async function claude(options: CliWorkerOptions, executable: string) {
  const hosted = hostedWorkerMcp(options.mcp, options.computer, options.plugins, options.thread, options.hostMcp);
  const payload = JSON.stringify({mcpServers: Object.fromEntries(hosted.map(({server, launch}) => [server, launch]))});
  const batch = isWindowsBatch(executable);
  const longPrompt = Buffer.byteLength(options.instructions, 'utf8') > 4096;
  const usePromptFile = batch || longPrompt;
  // Keep MCP credentials (including NANO_WORKER_THREAD_KEY / NANO_HOST_MCP_KEY) out of argv by writing 0o600 temp files.
  const directory = (options.hostMcp || options.computer || options.plugins || options.thread || usePromptFile) && await mkdtemp(join(tmpdir(), 'nano-claude-mcp-'));
  const config = directory ? join(directory, 'mcp.json') : payload;
  const prompt = usePromptFile && directory ? join(directory, 'prompt.txt') : options.instructions;
  const existingAddDirs = (options.addDirs ?? []).filter(dir => Boolean(dir) && existsSync(dir));
  const sessionId = options.sessionId ?? randomUUID();
  const allowedTools = hosted.flatMap(({ server, tools, approveAll }) => [
    ...(approveAll ? [`mcp__${server}__*`] : []),
    ...tools.map((tool) => `mcp__${server}__${tool}`),
  ]);
  const disallowedTools = options.disallowedTools?.filter(Boolean) ?? [];
  const buildArgs = (includeDisallowed: boolean) => [
    '--print',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    ...(options.streamPartial ? ['--include-partial-messages'] : []),
    '--replay-user-messages',
    '--permission-mode',
    options.verification ? 'dontAsk' : 'auto',
    ...(options.verification ? ['--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'] : []),
    '--permission-prompt-tool',
    'stdio',
    options.verification
      ? (usePromptFile ? '--system-prompt-file' : '--system-prompt')
      : (usePromptFile ? '--append-system-prompt-file' : '--append-system-prompt'),
    prompt,
    ...(allowedTools.length ? ['--allowedTools', ...allowedTools] : []),
    ...(includeDisallowed && disallowedTools.length ? ['--disallowedTools', ...disallowedTools] : []),
    '--mcp-config',
    config,
    ...existingAddDirs.flatMap(dir => ['--add-dir', dir]),
    ...(options.model ? ['--model', options.model] : []),
    ...(options.reasoningEffort ? ['--effort', options.reasoningEffort] : []),
    options.sessionId ? '--resume' : '--session-id',
    sessionId,
  ];
  const args = buildArgs(true);
  const cleanup = directory ? () => rm(directory, {recursive: true, force: true}) : undefined;
  let proc: CliProcess;
  try {
    // Keep MCP credentials out of argv and long/free-form text out of Windows batch command lines.
    if (directory) await writeFile(config, payload, {mode: 0o600});
    if (usePromptFile && directory) await writeFile(prompt, options.instructions, {mode: 0o600});
    proc = new CliProcess(executable, args, options.cwd, {
      env: options.runtimeEnv, signal: options.signal, onActivity: options.onActivity, onSpawn: options.onSpawn, onCleanup: cleanup,
    });
  } catch (error) {
    await cleanup?.();
    throw error;
  }
  const events = new TurnEvents(options);
  const unconsumed = new Map<string, string>();
  let model: string | undefined;
  let lastResultId: string | undefined;
  const consume = (id: string) => {
    const text = unconsumed.get(id);
    if (text !== undefined) events.details.message(id, 'user', text);
    unconsumed.delete(id);
  };
  const reportedDenials = new Set<string>();
  let stopping = false;
  const control = (subtype: string, params: Record<string, unknown> = {}) => {
    const id = randomUUID();
    return proc.request(
      id,
      { type: 'control_request', request_id: id, request: { subtype, ...params } },
      `Claude ${subtype}`,
    );
  };
  proc.onExit = (error) => {
    if (events.active) events.end(events.active, stopping ? 'interrupted' : 'failed', error.message);
  };
  proc.onMessage = (message) => {
    if (message.type === 'control_response') {
      const response = message.response;
      proc.resolve(
        response.request_id,
        response.response,
        response.subtype === 'error' ? String(response.error) : undefined,
      );
      return;
    }
    if (message.type === 'control_cancel_request') {
      if (!message.session_id || message.session_id === sessionId)
        events.permissions.cancel(message.request_id);
      return;
    }
    if (message.type === 'control_request') {
      const request = message.request;
      const id = message.request_id;
      const reply = (response: unknown) => {
        if (!proc.ended)
          void proc
            .write({ type: 'control_response', response: { request_id: id, subtype: 'success', response } })
            .catch(console.error);
      };
      const bound = events.active && (!message.session_id || message.session_id === sessionId);
      const report = (text: string) => events.report(`request:${request.tool_use_id ?? id}`, text);
      if (request.subtype === 'can_use_tool') {
        const deny = (message: string) => reply({ behavior: 'deny', message });
        if (!bound || !events.permissions.open) {
          deny('No matching live worker turn.');
        } else if (options.prohibitNativeSubagents && isNativeSubagentToolName(request.tool_name)) {
          reportedDenials.add(request.tool_use_id);
          deny('Native subagents are disabled for Crewden main agents. Use `delegate_worker` instead.');
        } else if (request.tool_name === 'AskUserQuestion') {
          deny('Question forwarded to the parent.');
          reportedDenials.add(request.tool_use_id);
          report(details('Claude requested user input.', { questions: request.input?.questions }));
        } else {
          const input = request.input;
          const target = actionTarget(input ?? {});
          const summary = {
            ...target,
            ...(request.blocked_path ? { target: request.blocked_path } : {}),
            ...(request.decision_reason || request.description
              ? { reason: request.decision_reason ?? request.description }
              : {}),
          };
          const hasTarget =
            request.blocked_path ||
            Object.keys(target).some((key) => !['reason', 'type', 'toolSummary'].includes(key));
          if (
            !id ||
            !request.tool_use_id ||
            !request.tool_name ||
            !input ||
            !hasTarget ||
            typeof input !== 'object' ||
            Array.isArray(input)
          ) {
            deny('Incomplete worker tool request.');
            report(details('Claude declined an incomplete tool request.', summary));
          } else {
            events.permissions.request(
              id,
              request.tool_use_id,
              { name: request.tool_name, input, summary },
              (decision) => {
                if (decision.allow) reply({ behavior: 'allow', updatedInput: input });
                else {
                  reportedDenials.add(request.tool_use_id);
                  deny(decision.reason);
                }
                if (!decision.allow || decision.report)
                  report(
                    details(`Claude ${decision.allow ? 'allowed' : 'declined'} ${request.tool_name}.`, {
                      ...summary,
                      decision: decision.reason,
                    }),
                  );
              },
            );
          }
        }
      } else if (request.subtype === 'elicitation') {
        reply({ action: 'decline' });
        if (bound)
          report(
            details('Claude requested user input.', {
              server: request.mcp_server_name,
              message: request.message,
              url: request.url,
              schema: request.requested_schema,
            }),
          );
      } else {
        void proc
          .write({
            type: 'control_response',
            response: { request_id: id, subtype: 'error', error: 'Unsupported worker host request' },
          })
          .catch(console.error);
      }
      return;
    }
    if (message.session_id && message.session_id !== sessionId)
      throw new Error('Claude returned a different session id');
    if (message.type === 'system' && message.subtype === 'init') {
      model = message.model;
      events.details.model = model;
    }
    if (!events.active || message.parent_tool_use_id) return;
    if (
      message.type === 'stream_event' &&
      message.event?.type === 'content_block_delta' &&
      message.event?.delta?.type === 'text_delta' &&
      typeof message.event?.delta?.text === 'string' &&
      message.event.delta.text.length > 0
    ) {
      options.onStreamDelta?.(events.active, message.event.delta.text);
      return;
    }
    if (
      message.type === 'stream_event' &&
      message.event?.type === 'content_block_delta' &&
      message.event?.delta?.type === 'thinking_delta' &&
      typeof message.event?.delta?.thinking === 'string' &&
      message.event.delta.thinking.length > 0
    ) {
      options.onReasoningDelta?.(events.active, message.event.delta.thinking);
      return;
    }
    if (message.type === 'user' && message.isReplay) consume(message.uuid);
    if (message.type === 'assistant' || message.type === 'user') {
      for (const [i, block] of (Array.isArray(message.message?.content)
        ? message.message.content
        : []
      ).entries()) {
        if (message.type === 'assistant' && block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim())
          events.details.message(`${message.uuid ?? message.message.id}:${i}:thinking`, 'assistant', '', block.thinking);
        if (message.type === 'assistant' && block.type === 'text')
          events.details.message(`${message.uuid ?? message.message.id}:${i}`, 'assistant', block.text);
        if (message.type === 'assistant' && block.type === 'tool_use')
          events.details.toolStart(block.id, block.name, block.input);
        if (message.type === 'user' && block.type === 'tool_result') {
          events.permissions.cancelCall(block.tool_use_id);
          events.details.toolEnd(block.tool_use_id, undefined, block.content, !!block.is_error);
        }
      }
    }
    if (message.type !== 'result' || (message.uuid && lastResultId === message.uuid)) return;
    lastResultId = message.uuid;
    events.permissions.stop();
    const tokens = claudeResultTokens(message.usage);
    const state = message.subtype === 'success' && !message.is_error && !message.errors?.length ? 'completed' : 'failed';
    const text = (message.errors ?? []).join('\n') || message.result || (options.verification ? '' : `Claude turn ${message.subtype}`);
    if (state === 'completed' && message.result)
      events.details.finalMessage(`result:${message.uuid ?? events.active}`, message.result);
    for (const denial of message.permission_denials ?? []) {
      if (reportedDenials.has(denial.tool_use_id)) continue;
      reportedDenials.add(denial.tool_use_id);
      events.report(
        `request:${denial.tool_use_id}`,
        details(`Claude denied ${denial.tool_name}.`, {
          input: actionTarget(denial.tool_input),
          reason: denial.decision_reason,
        }),
      );
    }
    // The CLI may queue steering behind the active turn. Retain the process until it consumes the correction.
    if (!stopping && state === 'completed' && unconsumed.size && !unconsumed.has(events.active)) {
      events.details.end(state, tokens);
      events.report(message.uuid, text);
      const [next, correction] = unconsumed.entries().next().value!;
      events.begin(next, model);
      events.details.message(next, 'user', correction);
      return;
    }
    events.end(
      message.uuid ?? events.active,
      stopping ? 'interrupted' : state,
      stopping ? 'Claude turn interrupted' : text,
      tokens,
    );
    unconsumed.clear();
  };
  try {
    await control('initialize');
    if (!options.verification) await control('set_permission_mode', { mode: 'auto' });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await proc.close();
    if (disallowedTools.length > 0 && /unknown option|unrecognized|disallowedTools/i.test(msg)) {
      return claude({ ...options, disallowedTools: undefined }, executable);
    }
    throw error;
  }
  return {
    get ended() { return proc.ended; },
    sessionId,
    async send(text: string): Promise<string | void> {
      const uuid = randomUUID();
      if (proc.ended) throw new Error('Worker process is closing');
      const startsTurn = !events.active;
      if (startsTurn) {
        events.begin(uuid, model);
        events.details.message(uuid, 'user', text);
      }
      unconsumed.set(uuid, text);
      await proc.write({
        type: 'user',
        uuid,
        session_id: sessionId,
        parent_tool_use_id: null,
        message: { role: 'user', content: text },
      });
      return startsTurn ? uuid : undefined;
    },
    async stop() {
      events.permissions.stop();
      if (!events.active) {
        await events.finished;
        return;
      }
      stopping = true;
      try {
        await control('interrupt');
        // interrupt acknowledges the active generation. Exit also fences any queued user messages.
        await proc.close();
        if (events.active) events.end(events.active, 'interrupted', 'Claude session interrupted');
        await events.finished;
      } finally {
        stopping = false;
      }
    },
    async close() {
      events.permissions.stop();
      await proc.close();
      if (events.active) events.end(events.active, 'interrupted', 'Worker session closed');
      await events.finished;
    },
  };
}

async function antigravity(options: CliWorkerOptions, executable: string) {
  return runAcpV1Worker({
    options,
    executable,
    args: ['acp', '--process-per-session', ...(options.verification ? ['--include-default-customizations=false', '--sandbox'] : [])],
    displayName: 'Antigravity',
    isAntigravity: true,
    mode: options.verification ? null : 'auto',
    events: new TurnEvents(options),
    actionTarget,
    redact: options.redact,
  });
}

async function customAcp(options: CliWorkerOptions, executable: string) {
  const launch = options.acpLaunch;
  if (!launch) {
    throw new Error(`Custom ACP worker "${options.runtime}" launch definition is unavailable on this node.`);
  }
  return runAcpV1Worker({
    options,
    executable,
    args: [...launch.args],
    displayName: launch.display_name,
    isAntigravity: false,
    mode: launch.mode ?? null,
    customEnv: launch.env,
    events: new TurnEvents(options),
    actionTarget,
    redact: options.redact,
  });
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('CLI operation aborted'));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('CLI operation aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const builtinCliDrivers = { codex, claude, antigravity };

/** Open the native CLI session in the assigned workspace and use its installed model and identity. */
export async function openCliWorker(options: CliWorkerOptions) {
  const env = mergeCliEnvironment(nativeCliEnvironment(), options.runtimeEnv);
  if (isCustomAcpWorkerRuntime(options.runtime)) {
    const launch = options.acpLaunch;
    if (!launch) {
      throw new Error(`Custom ACP worker "${options.runtime}" is not configured on this node.`);
    }
    if (options.executableOverride) {
      return customAcp(options, options.executableOverride);
    }
    const found = await resolveWorkerExecutable(launch.command, cliSearchPath(mergeCliEnvironment(env, launch.env)));
    if (!found) {
      throw new Error(`Custom ACP worker "${launch.display_name}" executable "${launch.command}" not found`);
    }
    return customAcp(options, found);
  }

  if (options.executableOverride) {
    return builtinCliDrivers[options.runtime](options, options.executableOverride);
  }
  const binary = options.runtime === 'antigravity' ? 'agy' : options.runtime;
  let executable: string = binary;
  if (process.platform === 'win32') {
    const found = await findWindowsWorker(binary, cliSearchPath(env));
    if (!found) throw new Error(`Worker ${binary} not found on PATH`);
    executable = found;
  }
  return builtinCliDrivers[options.runtime](options, executable);
}
