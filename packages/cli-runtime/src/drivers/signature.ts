import { copyFile, link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ExternalCliMainRuntime, ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import { cliEnvironmentKey, cliSearchPath, mergeCliEnvironment, nativeCliEnvironment } from './cli-environment.js';
import { acknowledged, CliProcess } from './cli-process.js';
import { isWindowsBatch, resolveWorkerExecutable } from './worker-executable.js';

const unavailable = () => new Error('Signature unavailable');

/**
 * Expose Codex `auth.json` inside an isolated temporary `CODEX_HOME` without copying
 * credentials into the workspace, falling back to `copyFile` when Windows `link()` crosses drives (`EXDEV`).
 *
 * Args:
 *   authPath: Source `auth.json` path.
 *   targetPath: Destination `auth.json` path inside the ephemeral `0700` temp root.
 *   platform: Target OS platform.
 *   ops: Optional filesystem hooks for cross-platform unit tests.
 */
export async function stageCodexSignatureAuth(
  authPath: string,
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
  ops: {
    link: typeof link;
    copyFile: typeof copyFile;
    symlink: typeof symlink;
  } = { link, copyFile, symlink },
): Promise<void> {
  if (platform === 'win32') {
    try {
      await ops.link(authPath, targetPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (code === 'EXDEV') {
        await ops.copyFile(authPath, targetPath).catch((copyError: NodeJS.ErrnoException) => {
          if (copyError.code !== 'ENOENT') throw copyError;
        });
        return;
      }
      throw error;
    }
  } else {
    await ops.symlink(authPath, targetPath);
  }
}

/**
 * Format Codex `-c model_instructions_file=...` as valid TOML across POSIX and Windows.
 *
 * Non-batch executables receive `JSON.stringify(instructionsPath)` (a TOML basic string that
 * escapes Windows backslashes). Windows `.cmd`/`.bat` wrappers reject `"` in batch arguments,
 * so they use a TOML literal single-quoted string where backslashes are preserved verbatim.
 *
 * Args:
 *   instructionsPath: Absolute path to the temporary `instructions.md` file.
 *   windowsBatch: Whether the resolved Codex executable is a Windows `.cmd`/`.bat` shim.
 * Returns:
 *   TOML key-value override string for Codex `-c`.
 */
export function formatCodexModelInstructionsOverride(
  instructionsPath: string,
  windowsBatch = false,
): string {
  if (windowsBatch) {
    const literal = instructionsPath.includes("'")
      ? `'''${instructionsPath}'''`
      : `'${instructionsPath}'`;
    return `model_instructions_file=${literal}`;
  }
  return `model_instructions_file=${JSON.stringify(instructionsPath)}`;
}

// Ignoring config.toml alone still loads global AGENTS.md and skills. Expose only
// the CLI's own login file, without copying credentials into the working directory.
async function codexHome(root: string) {
  const env = nativeCliEnvironment();
  const home = join(root, 'codex');
  await mkdir(home);
  const configuredCodexHome = env[cliEnvironmentKey(env, 'CODEX_HOME')];
  const auth = resolve(configuredCodexHome || join(homedir(), '.codex'), 'auth.json');
  const target = join(home, 'auth.json');
  await stageCodexSignatureAuth(auth, target);
  return {CODEX_HOME:home, HOME:root, USERPROFILE:root};
}

function printSignature(proc: CliProcess, input: string) {
  const reply = Promise.withResolvers<string>();
  let text = '';
  proc.onExit = () => reply.reject(unavailable());
  proc.onMessage = event => {
    if (event.type === 'item.started' || event.type === 'item.completed') {
      const item = event.item;
      // Codex emits startup warnings as error items even on a successful turn.
      if (!['agent_message','reasoning','error'].includes(item.type)) reply.reject(unavailable());
      if (item.type === 'agent_message' && item.phase !== 'commentary') text = item.text;
    } else if (event.type === 'turn.completed') {
      reply.resolve(text);
    } else if (event.type === 'assistant') {
      if (event.message.content.some((part:{type:string}) => part.type.includes('tool'))) reply.reject(unavailable());
    } else if (event.type === 'result') {
      if (event.subtype !== 'success' || event.is_error || event.permission_denials?.length) reply.reject(unavailable());
      else reply.resolve(event.result);
    } else if (event.type === 'turn.failed') reply.reject(unavailable());
  };
  proc.endInput(input);
  return reply.promise;
}

async function acpSignature(proc: CliProcess, cwd: string, input: string, model: string) {
  let id = 0;
  let sessionId: string | undefined;
  let text = '';
  const request = <T>(method:string, params:unknown) =>
    proc.request<T>(++id, {jsonrpc:'2.0',id,method,params}, method);
  proc.onMessage = ({method, id:requestId, params, result, error}) => {
    if (!method) return proc.resolve(requestId, result, error);
    if (requestId != null) {
      const denied = method === 'session/request_permission'
        ? {result:{outcome:{outcome:'cancelled'}}}
        : {error:{code:-32601,message:'Not supported'}};
      void proc.write({jsonrpc:'2.0',id:requestId,...denied}).catch(() => {});
      proc.resolve(id, undefined, 'Tool request rejected');
      return;
    }
    if (method !== 'session/update' || !sessionId || params.sessionId !== sessionId) return;
    const update = params.update;
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
      proc.resolve(id, undefined, 'Tool request rejected');
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') text += update.content.text;
  };
  await request('initialize', {protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});
  const setup = await request<{sessionId:string;configOptions?:{id:string;category?:string;currentValue?:string}[]}>(
    'session/new', {cwd,mcpServers:[]});
  sessionId = setup.sessionId;
  if (!sessionId) throw unavailable();
  const option = setup.configOptions?.find(item => item.category === 'model' || item.id === 'model');
  if (model && model !== option?.currentValue)
    await request('session/set_config_option', {sessionId,configId:option?.id ?? 'model',value:model});
  const reply = await request<{stopReason:string}>('session/prompt', {sessionId,prompt:[{type:'text',text:input}]});
  if (reply.stopReason !== 'end_turn') throw unavailable();
  return text;
}

/**
 * Run one isolated read-only text turn without the main session, product tools or approvals.
 *
 * Args:
 *   runtime: Configured external main engine.
 *   model: Selected model, or empty for the native default.
 *   system: Public instructions.
 *   data: Untrusted JSON payload sent exclusively on stdin (or prompt body for ACP).
 *   launch: Resolved custom ACP command, when applicable.
 *   override: Test executable.
 *   timeoutMs: Maximum turn duration in milliseconds (defaults to 45s).
 * Returns:
 *   Completed text for validation by the node.
 */
export async function cliOneshotText(
  runtime: ExternalCliMainRuntime,
  model: string,
  system: string,
  data: string,
  launch?: ResolvedAcpWorkerLaunchConfig,
  override?: string,
  timeoutMs = 45_000,
): Promise<{ text: string }> {
  const command = launch?.command ?? (runtime === 'antigravity' ? 'agy' : runtime);
  const env = mergeCliEnvironment(nativeCliEnvironment(), launch?.env);
  const executable = override ?? await resolveWorkerExecutable(command, cliSearchPath(env));
  if (!executable || (runtime.startsWith('acp:') && !launch)) throw unavailable();
  const root = await mkdtemp(join(tmpdir(),'nano-signature-'));
  const cwd = join(root,'work');
  let proc: CliProcess | undefined;
  try {
    await mkdir(cwd);
    const selection = model ? ['--model',model] : [];
    let turn: Promise<string>;
    if (runtime === 'claude') {
      // --bare skips the native subscription login. Safe mode retains it without user customizations.
      let systemArgs: string[];
      if (isWindowsBatch(executable)) {
        const systemFile = join(root, 'system-prompt.txt');
        await writeFile(systemFile, system, 'utf8');
        systemArgs = ['--system-prompt-file', systemFile];
      } else {
        systemArgs = ['--system-prompt', system];
      }
      proc = new CliProcess(executable, ['--print','--safe-mode','--tools','','--disable-slash-commands',
        '--no-session-persistence','--strict-mcp-config','--permission-mode','dontAsk',...systemArgs,
        '--output-format','stream-json','--verbose',...selection], cwd,
        {env:{CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'}});
      turn = printSignature(proc, data);
    } else if (runtime === 'codex') {
      // Replace the CLI's coding brief with the public policy. The untrusted payload stays on stdin.
      const instructions = join(root, 'instructions.md');
      await writeFile(instructions, system);
      proc = new CliProcess(executable, ['exec','--json','--ephemeral','--ignore-user-config','--ignore-rules',
        '--skip-git-repo-check','--sandbox','read-only','-c','project_doc_max_bytes=0','-c','web_search=disabled',
        '-c',formatCodexModelInstructionsOverride(instructions, isWindowsBatch(executable)), '-c','skills.bundled.enabled=false',
        '-c','tools.experimental_request_user_input.enabled=false',
        ...['shell_tool','memories','apps','plugins','hooks','multi_agent','view_image','goals','image_generation']
          .flatMap(feature => ['--disable',feature]),...selection,'-'], cwd, {env:await codexHome(root)});
      turn = printSignature(proc, data);
    } else {
      const args = launch?.args ?? ['acp','--process-per-session','--include-default-customizations=false','--sandbox'];
      proc = new CliProcess(executable, args, cwd, {env:launch?.env});
      turn = acpSignature(proc, cwd, system + '\n\n' + data, model);
    }
    const text = await acknowledged(turn, 'signature', timeoutMs);
    if (!text) throw unavailable();
    return {text};
  } catch {
    throw unavailable();
  } finally {
    try { await proc?.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {}); }
  }
}

/**
 * Run one isolated signature turn without the main session, product tools or approvals.
 *
 * Args:
 *   runtime: Configured external main engine.
 *   model: Selected model, or empty for the native default.
 *   system: Public instructions.
 *   data: Untrusted name and ROLE JSON sent exclusively on stdin.
 *   launch: Resolved custom ACP command, when applicable.
 *   override: Test executable.
 * Returns:
 *   Completed text for validation by the node.
 */
export async function cliSignature(
  runtime: ExternalCliMainRuntime,
  model: string,
  system: string,
  data: string,
  launch?: ResolvedAcpWorkerLaunchConfig,
  override?: string,
): Promise<{ text: string }> {
  return cliOneshotText(runtime, model, system, data, launch, override, 50_000);
}
